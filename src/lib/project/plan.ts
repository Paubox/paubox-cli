import type {
  CreateFormBody,
  DynamicTemplate,
  FormRecord,
  ReceivingMailbox,
  SendingDomain,
  UpdateFormBody,
  UpdateWebhookSubscriptionBody,
  WebhookSubscription,
} from '../../types';
import type { LoadedProject } from './files';
import { canonicalJson, dnsExpectations, normalizeFormJson } from './files';
import type { ProjectClients, RemoteReceivingDomain, RemoteState } from './remote';
import type { DnsExpectation, FormConfig, MailboxConfig, Section, WebhookConfig } from './schema';
import { envReference } from './schema';

export type Action = 'create' | 'update' | 'delete' | 'verify';

/** What applying a change reported back, for output. */
export interface ApplyResult {
  /** Lines for a human: DNS records to publish, a signing secret to store. */
  notes?: string[];
  /** Machine-readable result for --json. */
  data?: Record<string, unknown>;
}

export interface Change {
  section: Section;
  action: Action;
  /** What the change is to, as a person would name it: a domain, a URL, a form title. */
  target: string;
  /** One line per field that differs, `field: old → new`. */
  details: string[];
  /** Removes something, or stops mail flowing. Push confirms these separately. */
  destructive: boolean;
  apply(): Promise<ApplyResult | void>;
}

export interface Plan {
  changes: Change[];
  /** On the account but not in the file; kept because --prune was not given. */
  unmanaged: { section: Section; target: string }[];
  /** Worth knowing, but nothing push can or will change. */
  warnings: string[];
  /** The file and the account disagree in a way push cannot resolve. Push refuses while any exist. */
  errors: string[];
  /** Sections not compared, and why. */
  skipped: { section: Section; reason: string }[];
}

export interface PlanOptions {
  prune: boolean;
  env: NodeJS.ProcessEnv;
}

/** Strips apply() so a plan can be printed as JSON. */
export function serializePlan(plan: Plan): Record<string, unknown> {
  return {
    changes: plan.changes.map(({ section, action, target, details, destructive }) => ({
      section,
      action,
      target,
      details,
      destructive,
    })),
    unmanaged: plan.unmanaged,
    warnings: plan.warnings,
    errors: plan.errors,
    skipped: plan.skipped,
  };
}

function show(value: unknown): string {
  if (value === undefined || value === null || value === '') return '(none)';
  return typeof value === 'string' ? JSON.stringify(value) : JSON.stringify(value);
}

function sameSet(a: string[], b: string[]): boolean {
  const left = [...new Set(a)].sort();
  const right = [...new Set(b)].sort();
  return left.length === right.length && left.every((v, i) => v === right[i]);
}

function dnsKey(r: DnsExpectation): string {
  return [r.purpose, r.type.toUpperCase(), r.name.toLowerCase(), r.value, r.required].join('\u0000');
}

/** Requires a client that was available when the remote state was read. */
function need<T>(client: T | null): T {
  if (!client) throw new Error('internal: planned a change for a service with no client');
  return client;
}

class Planner {
  readonly plan: Plan;

  constructor(
    private readonly project: LoadedProject,
    private readonly remote: RemoteState,
    private readonly clients: ProjectClients,
    private readonly options: PlanOptions,
  ) {
    this.plan = { changes: [], unmanaged: [], warnings: [], errors: [], skipped: [...remote.skipped] };
  }

  private add(change: Change): void {
    this.plan.changes.push(change);
  }

  /** A remote resource absent from the file: deleted under --prune, otherwise reported. */
  private extra(section: Section, target: string, remove: () => Promise<void>, destructive = true): void {
    if (this.options.prune) {
      this.add({ section, action: 'delete', target, details: [], destructive, apply: remove });
    } else {
      this.plan.unmanaged.push({ section, target });
    }
  }

  domains(remote: SendingDomain[]): void {
    const local = this.project.config.domains ?? [];
    const byName = new Map(remote.map((d) => [d.name.toLowerCase(), d]));
    const email = () => need(this.clients.email);

    for (const domain of local) {
      const existing = byName.get(domain.name);
      byName.delete(domain.name);

      if (!existing) {
        this.add({
          section: 'domains',
          action: 'create',
          target: domain.name,
          details: [],
          destructive: false,
          apply: async () => {
            const result = await email().addDomain(domain.name);
            const records = result.data.dns_records;
            return {
              notes: [
                `Publish these records for ${domain.name}, then run \`paubox config push\` again to verify:`,
                ...records.map((r) => `  ${r.type} ${r.name}  ${r.value}`),
                'Run `paubox config pull` to record them in paubox.toml.',
              ],
              data: { id: result.data.id, dns_records: dnsExpectations(records) },
            };
          },
        });
        continue;
      }

      if (domain.dns) {
        const expected = new Set(dnsExpectations(existing.dns_records).map(dnsKey));
        const recorded = new Set(domain.dns.map(dnsKey));
        const drift = expected.size !== recorded.size || [...expected].some((k) => !recorded.has(k));
        if (drift) {
          this.plan.warnings.push(
            `domains: Paubox now expects different DNS records for ${domain.name} than paubox.toml lists. ` +
              'DNS records are set by Paubox, not by push; run `paubox config pull` to refresh them.',
          );
        }
      }

      if (existing.status !== 'verified') {
        const failing = existing.dns_records
          .filter((r) => r.required && r.status !== 'verified')
          .map((r) => `${r.purpose.toUpperCase()} ${r.type} ${r.name}: ${r.failure_reason ?? r.status}`);
        if (domain.verify === false) {
          this.plan.warnings.push(`domains: ${domain.name} is ${existing.status} (verify = false, so push leaves it).`);
        } else {
          this.add({
            section: 'domains',
            action: 'verify',
            target: domain.name,
            details: [`status: ${existing.status}`, ...failing],
            destructive: false,
            apply: async () => {
              await email().verifyDomain(String(existing.id));
              return { notes: [`Paubox is rechecking DNS for ${domain.name}; results in about a minute.`] };
            },
          });
        }
      }
    }

    for (const [name, existing] of byName) {
      this.extra('domains', name, () => email().deleteDomain(String(existing.id)));
    }
  }

  webhooks(remote: WebhookSubscription[]): void {
    const local = this.project.config.webhooks ?? [];
    const unmatched = new Map(remote.map((w) => [w.id, w]));
    const client = () => need(this.clients.webhooks);

    const pairs: [WebhookConfig, WebhookSubscription | undefined][] = [];
    // Explicit ids first, so a URL match below can't claim a subscription
    // that another entry names by id.
    for (const hook of local.filter((h) => h.id)) {
      const existing = unmatched.get(hook.id as string);
      if (!existing) {
        this.plan.errors.push(
          `webhooks: no subscription ${hook.id} on this account (${hook.url}). ` +
            'Remove the id to create it, or run `paubox config pull` to refresh ids.',
        );
        continue;
      }
      unmatched.delete(existing.id);
      pairs.push([hook, existing]);
    }
    for (const hook of local.filter((h) => !h.id)) {
      const sameUrl = [...unmatched.values()].filter((w) => w.target_url === hook.url);
      const existing = sameUrl.length === 1 ? sameUrl[0] : undefined;
      if (existing) unmatched.delete(existing.id);
      pairs.push([hook, existing]);
    }

    for (const [hook, existing] of pairs) {
      const wantStatus = hook.enabled === false ? 'disabled' : 'active';
      if (!existing) {
        this.add({
          section: 'webhooks',
          action: 'create',
          target: hook.url,
          details: [`events: ${show(hook.events)}`],
          destructive: false,
          apply: async () => {
            const created = await client().createSubscription({ target_url: hook.url, events: hook.events });
            if (wantStatus === 'disabled') await client().updateSubscription(created.id, { status: 'disabled' });
            return {
              notes: [
                `Signing secret for ${hook.url} (shown once; store it now): ${created.signing_secret}`,
                'Run `paubox config pull` to record the new id in paubox.toml.',
              ],
              data: { id: created.id, signing_secret: created.signing_secret },
            };
          },
        });
        continue;
      }

      const changes: UpdateWebhookSubscriptionBody = {};
      const details: string[] = [];
      if (existing.target_url !== hook.url) {
        changes.target_url = hook.url;
        details.push(`url: ${show(existing.target_url)} → ${show(hook.url)}`);
      }
      if (!sameSet(existing.events, hook.events)) {
        changes.events = hook.events;
        details.push(`events: ${show([...existing.events].sort())} → ${show([...hook.events].sort())}`);
      }
      const currentStatus = existing.status === 'disabled' ? 'disabled' : 'active';
      if (currentStatus !== wantStatus) {
        changes.status = wantStatus;
        details.push(`enabled: ${currentStatus === 'active'} → ${wantStatus === 'active'}`);
      }
      if (details.length > 0) {
        this.add({
          section: 'webhooks',
          action: 'update',
          target: hook.url,
          details,
          destructive: false,
          apply: async () => {
            await client().updateSubscription(existing.id, changes);
          },
        });
      }
    }

    for (const existing of unmatched.values()) {
      this.extra('webhooks', existing.target_url, () => client().deleteSubscription(existing.id));
    }
  }

  /** Resolves `env(VAR)` now, so a missing variable stops the push before anything is applied. */
  private mailboxPassword(box: MailboxConfig, where: string): string | null {
    if (!box.password) {
      this.plan.errors.push(`${where}: a new mailbox needs password = "env(VAR_NAME)".`);
      return null;
    }
    const variable = envReference(box.password) as string;
    const value = this.options.env[variable];
    if (!value) {
      this.plan.errors.push(`${where}: environment variable ${variable} is not set.`);
      return null;
    }
    return value;
  }

  receiving(remote: RemoteReceivingDomain[]): void {
    const local = this.project.config.receiving ?? [];
    const email = () => need(this.clients.email);
    const unmatched = new Map(remote.map((r) => [r.domain.id, r]));

    local.forEach((entry, i) => {
      const where = `receiving[${i}]`;
      let existing: RemoteReceivingDomain | undefined;
      if (entry.id !== undefined) existing = unmatched.get(entry.id);
      if (!existing && entry.domain) {
        existing = [...unmatched.values()].find((r) => String(r.domain.domain).toLowerCase() === entry.domain);
      }

      if (!existing) {
        if (entry.slug === undefined) {
          this.plan.errors.push(
            `${where}: receiving domain ${entry.domain ?? entry.id} is not on this account. ` +
              'Give a `slug` to create one, or run `paubox config pull`.',
          );
          return;
        }
        const boxes = (entry.mailboxes ?? []).map((box, j) => ({
          box,
          password: this.mailboxPassword(box, `${where}.mailboxes[${j}]`),
        }));
        const label = entry.domain ?? `slug ${entry.slug}`;
        this.add({
          section: 'receiving',
          action: 'create',
          target: label,
          details: boxes.map(({ box }) => `mailbox: ${box.name}`),
          destructive: false,
          apply: async () => {
            const created = (await email().createReceivingDomain(entry.slug)).data;
            for (const { box, password } of boxes) {
              await email().createMailbox(String(created.id), {
                name: box.name,
                password: password as string,
                ...(box.quota_bytes !== undefined ? { quota_bytes: box.quota_bytes } : {}),
              });
            }
            return {
              notes: [`Receiving domain created: ${created.domain}. Run \`paubox config pull\` to record it.`],
              data: { id: created.id, domain: created.domain },
            };
          },
        });
        return;
      }

      unmatched.delete(existing.domain.id);
      const domainId = String(existing.domain.id);
      const label = String(existing.domain.domain);
      if (entry.mailboxes === undefined) return;

      const remoteBoxes = new Map<string, ReceivingMailbox>(existing.mailboxes.map((m) => [m.name, m]));
      entry.mailboxes.forEach((box, j) => {
        const current = remoteBoxes.get(box.name);
        remoteBoxes.delete(box.name);
        const boxWhere = `${where}.mailboxes[${j}]`;
        if (!current) {
          const password = this.mailboxPassword(box, boxWhere);
          this.add({
            section: 'receiving',
            action: 'create',
            target: `${box.name}@${label}`,
            details: box.quota_bytes !== undefined ? [`quota_bytes: ${box.quota_bytes}`] : [],
            destructive: false,
            apply: async () => {
              await email().createMailbox(domainId, {
                name: box.name,
                password: password as string,
                ...(box.quota_bytes !== undefined ? { quota_bytes: box.quota_bytes } : {}),
              });
            },
          });
          return;
        }
        if (
          box.quota_bytes !== undefined &&
          typeof current.quota_bytes === 'number' &&
          current.quota_bytes !== box.quota_bytes
        ) {
          this.plan.warnings.push(
            `${boxWhere}: quota_bytes differs (${current.quota_bytes} on the account), ` +
              'but the API cannot change a mailbox quota; push leaves it.',
          );
        }
      });
      for (const [name, mailbox] of remoteBoxes) {
        this.extra('receiving', `${name}@${label}`, () =>
          email().deleteMailbox(domainId, String(mailbox.id)),
        );
      }
    });

    for (const r of unmatched.values()) {
      this.extra('receiving', String(r.domain.domain), () => email().deleteReceivingDomain(String(r.domain.id)));
    }
  }

  templates(remote: DynamicTemplate[]): void {
    const local = this.project.config.templates ?? [];
    const email = () => need(this.clients.email);
    const unmatched = new Map(remote.map((t) => [t.id, t]));

    // Ids first, then names: an entry without an id adopts the one remote
    // template with its name. With several, which one it means is a guess,
    // so that is an error rather than a fourth template.
    const pairs: [number, DynamicTemplate | undefined][] = [];
    local.forEach((template, i) => {
      if (template.id === undefined) return;
      const existing = unmatched.get(template.id);
      if (!existing) {
        this.plan.errors.push(
          `templates[${i}]: no template ${template.id} on this account ("${template.name}"). ` +
            'Remove the id to create it, or run `paubox config pull` to refresh ids.',
        );
        return;
      }
      unmatched.delete(existing.id);
      pairs.push([i, existing]);
    });
    local.forEach((template, i) => {
      if (template.id !== undefined) return;
      const sameName = [...unmatched.values()].filter((t) => t.name === template.name);
      if (sameName.length > 1) {
        this.plan.errors.push(
          `templates[${i}]: ${sameName.length} templates on this account are named "${template.name}" ` +
            `(ids ${sameName.map((t) => t.id).join(', ')}). Add the id of the one this entry is.`,
        );
        return;
      }
      const existing = sameName[0];
      if (existing) unmatched.delete(existing.id);
      pairs.push([i, existing]);
    });
    pairs.sort(([a], [b]) => a - b);

    for (const [i, existing] of pairs) {
      const template = local[i];
      const body = this.project.templateBodies.get(i) as string;
      if (!existing) {
        this.add({
          section: 'templates',
          action: 'create',
          target: template.name,
          details: [`body: ${template.file}`],
          destructive: false,
          apply: async () => {
            const created = await email().createTemplate(template.name, body);
            return {
              notes: ['Run `paubox config pull` to record its id in paubox.toml.'],
              data: { id: created.id },
            };
          },
        });
        continue;
      }
      const details: string[] = [];
      if (existing.name !== template.name) details.push(`name: ${show(existing.name)} → ${show(template.name)}`);
      if (existing.body !== body) details.push(`body: changed (${template.file})`);
      if (details.length === 0) continue;
      this.add({
        section: 'templates',
        action: 'update',
        target: `${template.name} (${existing.id})`,
        details,
        destructive: false,
        apply: async () => {
          await email().updateTemplate(existing.id, { name: template.name, body });
        },
      });
    }

    for (const existing of unmatched.values()) {
      this.extra('templates', `${existing.name} (${existing.id})`, () => email().deleteTemplate(existing.id));
    }
  }

  forms(remote: FormRecord[]): void {
    const local = this.project.config.forms ?? [];
    const client = () => need(this.clients.forms);
    const byId = new Map(remote.map((f) => [f.id, f]));
    const customerId = this.project.config.project?.forms_customer_id;

    local.forEach((form, i) => {
      const schema = this.project.formSchemas.get(i);
      if (!form.id) {
        if (customerId === undefined) {
          this.plan.errors.push(
            `forms[${i}]: creating "${form.title}" needs [project] forms_customer_id in paubox.toml.`,
          );
          return;
        }
        const body: CreateFormBody = { title: form.title, customer_id: customerId, form_json: schema, version: 1 };
        if (form.description !== undefined) body.description = form.description;
        if (form.recipient !== undefined) body.recipient = form.recipient;
        if (form.active !== undefined) body.active = form.active;
        if (form.subscription_list_id !== undefined) body.subscription_list_id = form.subscription_list_id;
        this.add({
          section: 'forms',
          action: 'create',
          target: form.title,
          details: [`schema: ${form.schema}`],
          destructive: false,
          apply: async () => {
            const created = await client().createForm(body);
            // vanity_url is not accepted on create; set it straight after.
            if (form.vanity_url) await client().updateForm(created.id, { vanity_url: form.vanity_url });
            return {
              notes: [`Form created: ${form.title} (${created.id}). Run \`paubox config pull\` to record its id.`],
              data: { id: created.id },
            };
          },
        });
        return;
      }

      const existing = byId.get(form.id);
      if (!existing) {
        this.plan.errors.push(
          `forms[${i}]: no active form ${form.id} on this account ("${form.title}"). ` +
            'It may be archived; remove the id to create a new form, or run `paubox config pull`.',
        );
        return;
      }
      byId.delete(form.id);
      this.formUpdate(form, existing, schema);
    });

    for (const [id, existing] of byId) {
      this.extra('forms', `${existing.title} (${id})`, () => client().archiveForm(id));
    }
  }

  private formUpdate(form: FormConfig, existing: FormRecord, schema: unknown): void {
    const changes: UpdateFormBody = {};
    const details: string[] = [];
    const text = (field: 'title' | 'description' | 'recipient' | 'vanity_url' | 'subscription_list_id') => {
      const want = form[field] ?? '';
      const have = existing[field] ?? '';
      if (want !== have) {
        changes[field] = want;
        details.push(`${field}: ${show(have)} → ${show(want)}`);
      }
    };
    text('title');
    text('description');
    text('recipient');
    text('vanity_url');
    text('subscription_list_id');
    if (form.active !== undefined && form.active !== existing.active) {
      changes.active = form.active;
      details.push(`active: ${existing.active} → ${form.active}`);
    }
    if (canonicalJson(schema) !== canonicalJson(normalizeFormJson(existing.form_json))) {
      changes.form_json = schema;
      details.push(`schema: changed (${form.schema})`);
    }
    if (details.length === 0) return;
    this.add({
      section: 'forms',
      action: 'update',
      target: form.title,
      details,
      destructive: false,
      apply: async () => {
        await need(this.clients.forms).updateForm(existing.id, changes);
      },
    });
  }
}

const ORDER: Record<Action, number> = { create: 0, update: 1, verify: 2, delete: 3 };

/**
 * Compares the file with the account. Only sections present in both are
 * compared: a section absent from the file is unmanaged, and one the account
 * could not be read for is listed in `skipped`.
 */
export function buildPlan(
  project: LoadedProject,
  remote: RemoteState,
  clients: ProjectClients,
  options: PlanOptions,
): Plan {
  const planner = new Planner(project, remote, clients, options);
  const config = project.config;
  if (config.domains && remote.domains) planner.domains(remote.domains);
  if (config.webhooks && remote.webhooks) planner.webhooks(remote.webhooks);
  if (config.receiving && remote.receiving) planner.receiving(remote.receiving);
  if (config.templates && remote.templates) planner.templates(remote.templates);
  if (config.forms && remote.forms) planner.forms(remote.forms);

  // Deletions last, so a push that fails part-way has only added things.
  planner.plan.changes.sort((a, b) => ORDER[a.action] - ORDER[b.action]);
  return planner.plan;
}

/** The sections the file manages: the only ones worth reading from the account. */
export function managedSections(project: LoadedProject): Section[] {
  return (['domains', 'webhooks', 'receiving', 'templates', 'forms'] as const).filter(
    (s) => project.config[s] !== undefined,
  );
}
