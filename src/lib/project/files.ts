import * as fs from 'fs';
import * as path from 'path';
import { stringify as stringifyToml } from 'smol-toml';
import { ConfigError, ValidationError } from '../errors';
import type { FormRecord } from '../../types';
import type { RemoteState } from './remote';
import { parseProject } from './schema';
import type {
  DnsExpectation,
  DomainConfig,
  FormConfig,
  ProjectConfig,
  ReceivingDomainConfig,
  TemplateConfig,
  WebhookConfig,
} from './schema';

export const DEFAULT_FILE = 'paubox.toml';
/** Template bodies and form definitions live here, next to paubox.toml. */
export const ASSET_DIR = 'paubox';

/** A project as read from disk: the config plus the contents of the files it points at. */
export interface LoadedProject {
  file: string;
  dir: string;
  config: ProjectConfig;
  /** Index into config.templates → body. Keyed by position: template names repeat. */
  templateBodies: Map<number, string>;
  /** Index into config.forms → parsed form definition. */
  formSchemas: Map<number, unknown>;
}

export function loadProject(file: string): LoadedProject {
  if (!fs.existsSync(file)) {
    throw new ConfigError(
      `${file} not found.`,
      'Run `paubox config pull` to create it from your account, or pass --file <path>.',
    );
  }
  const config = parseProject(fs.readFileSync(file, 'utf8'));
  const dir = path.dirname(path.resolve(file));
  const problems: string[] = [];

  const read = (rel: string, where: string): string | null => {
    const full = path.resolve(dir, rel);
    try {
      return fs.readFileSync(full, 'utf8');
    } catch {
      problems.push(`${where}: cannot read ${rel}`);
      return null;
    }
  };

  const templateBodies = new Map<number, string>();
  config.templates?.forEach((t, i) => {
    const body = read(t.file, `templates[${i}].file`);
    if (body !== null) templateBodies.set(i, body);
  });

  const formSchemas = new Map<number, unknown>();
  config.forms?.forEach((f, i) => {
    const text = read(f.schema, `forms[${i}].schema`);
    if (text === null) return;
    try {
      formSchemas.set(i, JSON.parse(text));
    } catch (err) {
      problems.push(`forms[${i}].schema: ${f.schema} is not valid JSON (${(err as Error).message})`);
    }
  });

  if (problems.length > 0) {
    throw new ValidationError(
      problems.length === 1 ? problems[0] : `paubox.toml points at ${problems.length} unreadable files.`,
      'Paths in paubox.toml are relative to the file itself.',
      problems,
    );
  }
  return { file, dir, config, templateBodies, formSchemas };
}

/** A filesystem-safe, readable name: "Patient Intake (v2)" → "patient-intake-v2". */
export function slugify(value: string, fallback: string): string {
  const slug = value
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return slug || fallback;
}

function uniquePath(base: string, ext: string, used: Set<string>): string {
  let candidate = `${base}${ext}`;
  for (let n = 2; used.has(candidate); n++) candidate = `${base}-${n}${ext}`;
  used.add(candidate);
  return candidate;
}

/** Form definitions may arrive as a JSON string or as an object; store the object. */
export function normalizeFormJson(value: unknown): unknown {
  if (typeof value === 'string') {
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  }
  return value ?? null;
}

/** JSON with sorted keys, so two definitions compare equal regardless of key order. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );
}

export function dnsExpectations(records: SendingDomainRecord[]): DnsExpectation[] {
  return records.map((r) => ({
    purpose: r.purpose,
    type: r.type,
    name: r.name,
    value: r.value,
    required: r.required,
  }));
}

type SendingDomainRecord = { purpose: string; type: string; name: string; value: string; required: boolean };

export interface PulledProject {
  config: ProjectConfig;
  /** Path relative to paubox.toml → file content. */
  assets: Map<string, string>;
}

function formEntry(form: FormRecord, schema: string): FormConfig {
  const entry: FormConfig = { id: form.id, title: form.title, schema };
  if (form.description) entry.description = form.description;
  if (form.recipient) entry.recipient = form.recipient;
  entry.active = form.active;
  if (form.vanity_url) entry.vanity_url = form.vanity_url;
  if (form.subscription_list_id) entry.subscription_list_id = form.subscription_list_id;
  return entry;
}

/**
 * Turns the account's state into a project. Where `previous` (the file being
 * replaced) already names a path for a template or form, that path is kept, so
 * a pull never shuffles files the user has organised; it also keeps local-only
 * settings that the API has no field for (`verify`, mailbox passwords).
 */
export function projectFromRemote(remote: RemoteState, previous?: ProjectConfig): PulledProject {
  const config: ProjectConfig = { version: 1 };
  const assets = new Map<string, string>();
  const usedPaths = new Set<string>();

  if (previous?.project) config.project = { ...previous.project };
  const customerId = remote.forms?.find((f) => f.customer_id != null)?.customer_id;
  if (customerId != null && config.project?.forms_customer_id === undefined) {
    config.project = { ...config.project, forms_customer_id: customerId };
  }

  // Sections that could not be read stay exactly as they were, rather than
  // vanishing (which would make them unmanaged) or emptying (which --prune
  // would read as "delete everything").
  for (const { section } of remote.skipped) {
    const kept = previous?.[section];
    if (kept !== undefined) (config as unknown as Record<string, unknown>)[section] = kept;
  }

  if (remote.domains) {
    const before = new Map(previous?.domains?.map((d) => [d.name, d]));
    config.domains = remote.domains
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((d): DomainConfig => {
        const entry: DomainConfig = { name: d.name.toLowerCase() };
        const verify = before.get(entry.name)?.verify;
        if (verify !== undefined) entry.verify = verify;
        entry.dns = dnsExpectations(d.dns_records);
        return entry;
      });
  }

  if (remote.webhooks) {
    config.webhooks = remote.webhooks
      .slice()
      .sort((a, b) => a.target_url.localeCompare(b.target_url) || a.id.localeCompare(b.id))
      .map((w): WebhookConfig => ({
        id: w.id,
        url: w.target_url,
        events: [...w.events].sort(),
        enabled: w.status !== 'disabled',
      }));
  }

  if (remote.receiving) {
    const beforeBoxes = new Map<string, Map<string, string | undefined>>();
    for (const d of previous?.receiving ?? []) {
      if (d.domain) beforeBoxes.set(d.domain, new Map(d.mailboxes?.map((m) => [m.name, m.password])));
    }
    config.receiving = remote.receiving
      .slice()
      .sort((a, b) => String(a.domain.domain).localeCompare(String(b.domain.domain)))
      .map(({ domain, mailboxes }): ReceivingDomainConfig => {
        const name = String(domain.domain).toLowerCase();
        const passwords = beforeBoxes.get(name);
        return {
          id: domain.id,
          domain: name,
          mailboxes: mailboxes
            .slice()
            .sort((a, b) => a.name.localeCompare(b.name))
            .map((m) => {
              const box: { name: string; quota_bytes?: number; password?: string } = { name: m.name };
              if (typeof m.quota_bytes === 'number') box.quota_bytes = m.quota_bytes;
              const password = passwords?.get(m.name);
              if (password) box.password = password;
              return box;
            }),
        };
      });
  }

  if (remote.templates) {
    // Keep the paths the previous file chose, matched by id: names repeat.
    const before = new Map(
      previous?.templates?.filter((t) => t.id !== undefined).map((t) => [t.id as number, t.file]),
    );
    config.templates = remote.templates
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id)
      .map((t): TemplateConfig => {
        const kept = before.get(t.id);
        // Two templates sharing a name get -2, -3… so neither overwrites the other.
        const file =
          kept && !usedPaths.has(kept)
            ? kept
            : uniquePath(`${ASSET_DIR}/templates/${slugify(t.name, `template-${t.id}`)}`, '.hbs', usedPaths);
        usedPaths.add(file);
        assets.set(file, t.body);
        return { id: t.id, name: t.name, file };
      });
  }

  if (remote.forms) {
    const before = new Map(previous?.forms?.filter((f) => f.id).map((f) => [f.id as string, f.schema]));
    config.forms = remote.forms
      .slice()
      .sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id))
      .map((f) => {
        const schema =
          before.get(f.id) ??
          uniquePath(`${ASSET_DIR}/forms/${slugify(f.title, `form-${f.id.slice(0, 8)}`)}`, '.json', usedPaths);
        usedPaths.add(schema);
        assets.set(schema, `${JSON.stringify(normalizeFormJson(f.form_json), null, 2)}\n`);
        return formEntry(f, schema);
      });
  }

  return { config, assets };
}

const HEADER = `# paubox.toml — declarative configuration for your Paubox account.
#
# \`paubox config pull\` writes this file from your account; edit it and run
# \`paubox config diff\` to preview, then \`paubox config push\` to apply.
#
# A section left out of this file is not managed: push never touches it.
# Resources on the account but missing from a section are kept unless you
# push with --prune. [[domains.dns]] records are what Paubox expects you to
# publish; push compares them but cannot change them.
#
# Never write a secret here. Mailbox passwords take env(VAR_NAME), read from
# the environment only when push creates the mailbox.
`;

export function renderProject(config: ProjectConfig): string {
  // Fixed section order, so a pull produces a stable diff in version control.
  const ordered: Record<string, unknown> = { version: config.version };
  if (config.project && Object.keys(config.project).length > 0) ordered.project = config.project;
  for (const key of ['domains', 'webhooks', 'receiving', 'templates', 'forms'] as const) {
    if (config[key] !== undefined) ordered[key] = config[key];
  }
  return `${HEADER}\n${stringifyToml(ordered)}\n`;
}

/** Writes paubox.toml and its asset files. Paths are relative to the toml's directory. */
export function writeProject(file: string, pulled: PulledProject): string[] {
  const dir = path.dirname(path.resolve(file));
  const written: string[] = [];
  for (const [rel, content] of pulled.assets) {
    const full = path.resolve(dir, rel);
    // Paths come from slugify or from the user's own file; refuse anything
    // that escapes the project directory all the same.
    if (path.relative(dir, full).startsWith('..')) {
      throw new ConfigError(`Refusing to write ${rel}: it is outside ${dir}.`);
    }
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
    written.push(rel);
  }
  fs.writeFileSync(file, renderProject(pulled.config));
  written.unshift(path.relative(process.cwd(), path.resolve(file)) || file);
  return written;
}
