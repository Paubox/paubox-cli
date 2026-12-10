import { parse as parseToml, TomlError } from 'smol-toml';
import { ValidationError } from '../errors';

/**
 * The in-memory shape of `paubox.toml`.
 *
 * A section that is absent from the file is *unmanaged*: push never touches
 * that kind of resource. A section that is present but empty (`webhooks = []`)
 * is managed and empty, so `push --prune` removes everything of that kind.
 * That distinction is why every section is optional rather than defaulting to
 * an empty array.
 */
export interface ProjectConfig {
  version: 1;
  project?: ProjectSettings;
  domains?: DomainConfig[];
  webhooks?: WebhookConfig[];
  receiving?: ReceivingDomainConfig[];
  templates?: TemplateConfig[];
  forms?: FormConfig[];
}

export interface ProjectSettings {
  /** The Forms customer id. Needed to list forms and to create new ones. */
  forms_customer_id?: number;
}

/** A DNS record Paubox expects for a sending domain. Written by pull; push only compares it. */
export interface DnsExpectation {
  purpose: string;
  type: string;
  name: string;
  value: string;
  required: boolean;
}

export interface DomainConfig {
  name: string;
  /** Ask Paubox to recheck DNS on push while the domain is unverified. Defaults to true. */
  verify?: boolean;
  dns?: DnsExpectation[];
}

export interface WebhookConfig {
  /** Absent for a subscription that push should create. */
  id?: string;
  url: string;
  events: string[];
  enabled?: boolean;
}

export interface MailboxConfig {
  name: string;
  quota_bytes?: number;
  /** Must be `env(VAR)`. Read only when push creates the mailbox. */
  password?: string;
}

export interface ReceivingDomainConfig {
  id?: number;
  /** The full receiving domain, as Paubox reports it. */
  domain?: string;
  /** For a new receiving domain: the slug Paubox builds the domain from. */
  slug?: string;
  mailboxes?: MailboxConfig[];
}

export interface TemplateConfig {
  /**
   * The template's id on the account. Names are not unique (an account can
   * hold several templates with one name), so pull always writes the id and
   * push matches on it; an entry without one is new, or adopts the only
   * remote template with its name.
   */
  id?: number;
  name: string;
  /** Path to the `.hbs` body, relative to paubox.toml. */
  file: string;
}

export interface FormConfig {
  /** Absent for a form that push should create. */
  id?: string;
  title: string;
  /** Path to the form definition (form_json), relative to paubox.toml. */
  schema: string;
  description?: string;
  recipient?: string;
  active?: boolean;
  vanity_url?: string;
  subscription_list_id?: string;
}

export const SECTIONS = ['domains', 'webhooks', 'receiving', 'templates', 'forms'] as const;
export type Section = (typeof SECTIONS)[number];

const ENV_REF = /^env\(([A-Za-z_][A-Za-z0-9_]*)\)$/;

/** `env(NAME)` → `NAME`, or null for anything else. */
export function envReference(value: string): string | null {
  const match = ENV_REF.exec(value);
  return match ? match[1] : null;
}

type Table = Record<string, unknown>;

/**
 * Collects every problem in one pass, like `validate.ts`, so an agent fixing
 * the file gets the whole list instead of one round trip per typo.
 */
class Checker {
  readonly problems: string[] = [];

  fail(path: string, message: string): void {
    this.problems.push(`${path}: ${message}`);
  }

  table(value: unknown, path: string): Table | null {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      this.fail(path, 'must be a table');
      return null;
    }
    return value as Table;
  }

  array(value: unknown, path: string): unknown[] | null {
    if (!Array.isArray(value)) {
      this.fail(path, 'must be an array');
      return null;
    }
    return value;
  }

  /** Unknown keys are errors: a misspelt `evnets` should not silently do nothing. */
  keys(table: Table, path: string, allowed: readonly string[]): void {
    for (const key of Object.keys(table)) {
      if (!allowed.includes(key)) {
        this.fail(`${path}.${key}`, `unknown key (expected one of: ${allowed.join(', ')})`);
      }
    }
  }

  string(table: Table, key: string, path: string, required: boolean): string | undefined {
    const value = table[key];
    if (value === undefined) {
      if (required) this.fail(`${path}.${key}`, 'is required');
      return undefined;
    }
    if (typeof value !== 'string' || (required && value.trim() === '')) {
      this.fail(`${path}.${key}`, required ? 'must be a non-empty string' : 'must be a string');
      return undefined;
    }
    return value;
  }

  boolean(table: Table, key: string, path: string): boolean | undefined {
    const value = table[key];
    if (value === undefined) return undefined;
    if (typeof value !== 'boolean') {
      this.fail(`${path}.${key}`, 'must be true or false');
      return undefined;
    }
    return value;
  }

  integer(table: Table, key: string, path: string): number | undefined {
    const value = table[key];
    if (value === undefined) return undefined;
    // smol-toml returns bigint only beyond 2^53; treat that as out of range.
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
      this.fail(`${path}.${key}`, 'must be a non-negative integer');
      return undefined;
    }
    return value;
  }

  stringArray(table: Table, key: string, path: string): string[] | undefined {
    const value = table[key];
    if (value === undefined) {
      this.fail(`${path}.${key}`, 'is required');
      return undefined;
    }
    if (!Array.isArray(value) || value.some((v) => typeof v !== 'string' || v === '')) {
      this.fail(`${path}.${key}`, 'must be an array of non-empty strings');
      return undefined;
    }
    return value as string[];
  }

  unique<T>(items: T[], keyOf: (item: T) => string | undefined, path: string, what: string): void {
    const seen = new Set<string>();
    for (const item of items) {
      const key = keyOf(item);
      if (key === undefined) continue;
      if (seen.has(key)) this.fail(path, `duplicate ${what} "${key}"`);
      seen.add(key);
    }
  }
}

function eachTable(c: Checker, root: Table, key: string): { table: Table; path: string }[] | undefined {
  if (root[key] === undefined) return undefined;
  const items = c.array(root[key], key);
  if (!items) return [];
  return items
    .map((item, i) => ({ table: c.table(item, `${key}[${i}]`), path: `${key}[${i}]` }))
    .filter((e): e is { table: Table; path: string } => e.table !== null);
}

function checkDomains(c: Checker, root: Table): DomainConfig[] | undefined {
  const entries = eachTable(c, root, 'domains');
  if (!entries) return undefined;
  const domains = entries.map(({ table, path }) => {
    c.keys(table, path, ['name', 'verify', 'dns']);
    const name = c.string(table, 'name', path, true) ?? '';
    const domain: DomainConfig = { name: name.toLowerCase() };
    const verify = c.boolean(table, 'verify', path);
    if (verify !== undefined) domain.verify = verify;
    if (table.dns !== undefined) {
      const records = c.array(table.dns, `${path}.dns`) ?? [];
      domain.dns = records.flatMap((r, i) => {
        const rpath = `${path}.dns[${i}]`;
        const record = c.table(r, rpath);
        if (!record) return [];
        c.keys(record, rpath, ['purpose', 'type', 'name', 'value', 'required']);
        return [{
          purpose: c.string(record, 'purpose', rpath, true) ?? '',
          type: c.string(record, 'type', rpath, true) ?? '',
          name: c.string(record, 'name', rpath, true) ?? '',
          value: c.string(record, 'value', rpath, true) ?? '',
          required: c.boolean(record, 'required', rpath) ?? true,
        }];
      });
    }
    return domain;
  });
  c.unique(domains, (d) => d.name || undefined, 'domains', 'domain');
  return domains;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function checkWebhooks(c: Checker, root: Table): WebhookConfig[] | undefined {
  const entries = eachTable(c, root, 'webhooks');
  if (!entries) return undefined;
  const webhooks = entries.map(({ table, path }) => {
    c.keys(table, path, ['id', 'url', 'events', 'enabled']);
    const webhook: WebhookConfig = {
      url: c.string(table, 'url', path, true) ?? '',
      events: c.stringArray(table, 'events', path) ?? [],
    };
    const id = c.string(table, 'id', path, false);
    if (id !== undefined) {
      if (!UUID_RE.test(id)) c.fail(`${path}.id`, 'must be a UUID (omit it for a new subscription)');
      webhook.id = id;
    }
    if (webhook.url && !/^https:\/\//i.test(webhook.url)) c.fail(`${path}.url`, 'must be an https URL');
    const enabled = c.boolean(table, 'enabled', path);
    if (enabled !== undefined) webhook.enabled = enabled;
    return webhook;
  });
  c.unique(webhooks, (w) => w.id, 'webhooks', 'id');
  return webhooks;
}

function checkReceiving(c: Checker, root: Table): ReceivingDomainConfig[] | undefined {
  const entries = eachTable(c, root, 'receiving');
  if (!entries) return undefined;
  const domains = entries.map(({ table, path }) => {
    c.keys(table, path, ['id', 'domain', 'slug', 'mailboxes']);
    const domain: ReceivingDomainConfig = {};
    const id = c.integer(table, 'id', path);
    if (id !== undefined) domain.id = id;
    const name = c.string(table, 'domain', path, false);
    if (name !== undefined) domain.domain = name.toLowerCase();
    const slug = c.string(table, 'slug', path, false);
    if (slug !== undefined) domain.slug = slug;
    if (domain.id === undefined && domain.domain === undefined && domain.slug === undefined) {
      c.fail(path, 'needs `domain` (an existing receiving domain) or `slug` (a new one)');
    }
    if (table.mailboxes !== undefined) {
      const boxes = c.array(table.mailboxes, `${path}.mailboxes`) ?? [];
      domain.mailboxes = boxes.flatMap((b, i) => {
        const bpath = `${path}.mailboxes[${i}]`;
        const box = c.table(b, bpath);
        if (!box) return [];
        c.keys(box, bpath, ['name', 'quota_bytes', 'password']);
        const mailbox: MailboxConfig = { name: c.string(box, 'name', bpath, true) ?? '' };
        const quota = c.integer(box, 'quota_bytes', bpath);
        if (quota !== undefined) mailbox.quota_bytes = quota;
        const password = c.string(box, 'password', bpath, false);
        if (password !== undefined) {
          // A literal password in a file meant to be committed is the mistake
          // this refuses; the value comes from the environment at push time.
          if (envReference(password) === null) {
            c.fail(`${bpath}.password`, 'must be env(VAR_NAME), never a literal password');
          }
          mailbox.password = password;
        }
        return [mailbox];
      });
      c.unique(domain.mailboxes, (m) => m.name || undefined, `${path}.mailboxes`, 'mailbox');
    }
    return domain;
  });
  c.unique(domains, (d) => d.domain, 'receiving', 'domain');
  return domains;
}

function checkTemplates(c: Checker, root: Table): TemplateConfig[] | undefined {
  const entries = eachTable(c, root, 'templates');
  if (!entries) return undefined;
  const templates = entries.map(({ table, path }) => {
    c.keys(table, path, ['id', 'name', 'file']);
    const template: TemplateConfig = {
      name: c.string(table, 'name', path, true) ?? '',
      file: c.string(table, 'file', path, true) ?? '',
    };
    const id = c.integer(table, 'id', path);
    if (id !== undefined) template.id = id;
    return template;
  });
  // Ids, not names: names repeat on real accounts.
  c.unique(templates, (t) => (t.id === undefined ? undefined : String(t.id)), 'templates', 'id');
  return templates;
}

function checkForms(c: Checker, root: Table): FormConfig[] | undefined {
  const entries = eachTable(c, root, 'forms');
  if (!entries) return undefined;
  const forms = entries.map(({ table, path }) => {
    c.keys(table, path, [
      'id', 'title', 'schema', 'description', 'recipient', 'active', 'vanity_url', 'subscription_list_id',
    ]);
    const form: FormConfig = {
      title: c.string(table, 'title', path, true) ?? '',
      schema: c.string(table, 'schema', path, true) ?? '',
    };
    const id = c.string(table, 'id', path, false);
    if (id !== undefined) form.id = id;
    for (const key of ['description', 'recipient', 'vanity_url', 'subscription_list_id'] as const) {
      const value = c.string(table, key, path, false);
      if (value !== undefined) form[key] = value;
    }
    const active = c.boolean(table, 'active', path);
    if (active !== undefined) form.active = active;
    return form;
  });
  c.unique(forms, (f) => f.id, 'forms', 'id');
  return forms;
}

/** Validates an already-parsed TOML document. */
export function validateProject(doc: unknown): ProjectConfig {
  const c = new Checker();
  const root = c.table(doc, 'paubox.toml') ?? {};
  c.keys(root, 'paubox.toml', ['version', 'project', ...SECTIONS]);

  if (root.version !== 1) {
    c.fail('version', root.version === undefined ? 'is required (set `version = 1`)' : 'must be 1');
  }

  const config: ProjectConfig = { version: 1 };

  if (root.project !== undefined) {
    const project = c.table(root.project, 'project');
    if (project) {
      c.keys(project, 'project', ['forms_customer_id']);
      const customerId = c.integer(project, 'forms_customer_id', 'project');
      config.project = customerId !== undefined ? { forms_customer_id: customerId } : {};
    }
  }

  const domains = checkDomains(c, root);
  if (domains) config.domains = domains;
  const webhooks = checkWebhooks(c, root);
  if (webhooks) config.webhooks = webhooks;
  const receiving = checkReceiving(c, root);
  if (receiving) config.receiving = receiving;
  const templates = checkTemplates(c, root);
  if (templates) config.templates = templates;
  const forms = checkForms(c, root);
  if (forms) config.forms = forms;

  if (c.problems.length > 0) {
    throw new ValidationError(
      c.problems.length === 1 ? `paubox.toml is invalid: ${c.problems[0]}` : `paubox.toml has ${c.problems.length} problems.`,
      'Fix the listed keys, or run `paubox config pull --force` to regenerate the file from your account.',
      c.problems,
    );
  }
  return config;
}

export function parseProject(text: string): ProjectConfig {
  let doc: unknown;
  try {
    doc = parseToml(text);
  } catch (err) {
    const message = err instanceof TomlError ? err.message.split('\n')[0] : String(err);
    throw new ValidationError(
      `paubox.toml is not valid TOML: ${message}`,
      'Check the line it names; TOML strings need double quotes and tables need [[brackets]].',
    );
  }
  return validateProject(doc);
}
