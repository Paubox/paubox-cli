import * as fs from 'fs';
import * as path from 'path';
import { confirm } from '@inquirer/prompts';
import type { Command } from 'commander';
import { PauboxApiClient } from '../lib/api';
import * as credentials from '../lib/credentials';
import { AuthError, ConfigError, ValidationError } from '../lib/errors';
import { cell, printInfo, printJson, printList, printRecord, printSuccess } from '../lib/output';
import type { MarketingBody, MarketingDeleted, MarketingQuery, MarketingRef, OutputOptions } from '../types';

const MAX_MULTIPART_IMPORT_BYTES = 200 * 1024 * 1024;
const CONTACT_STATUSES = ['subscribed', 'unsubscribed', 'deleted'] as const;
const PROPERTY_TYPES = ['string', 'number', 'boolean', 'date'] as const;
const IMPORT_STATUSES = ['awaiting_upload', 'uploaded', 'queued', 'in_progress', 'completed', 'failed', 'stopped'] as const;
const ON_CONFLICT = ['upsert', 'skip'] as const;
const SEGMENT_TYPES = ['static', 'dynamic'] as const;
const SUBSCRIPTIONS = ['opt_in', 'opt_out'] as const;
const VISIBILITIES = ['public', 'private'] as const;
const BROADCAST_STATUSES = ['draft', 'scheduled', 'queued', 'sent', 'canceled', 'failed'] as const;
const RECIPIENT_TYPES = [
  'sent',
  'delivered',
  'delivery_delayed',
  'opened',
  'clicked',
  'bounced',
  'complained',
  'unsubscribed',
  'suppressed',
  'failed',
  'canceled',
] as const;
const BOUNCE_TYPES = ['permanent', 'transient', 'undetermined'] as const;
const GRANULARITIES = ['hourly', 'daily', 'weekly', 'monthly'] as const;
const AUTOMATION_STATUSES = ['enabled', 'disabled', 'draining'] as const;
const RUN_STATUSES = ['running', 'completed', 'failed', 'canceled'] as const;
const EXPORT_TYPES = ['contacts', 'broadcast_recipients', 'broadcast_report', 'broadcast_analytics'] as const;
const EXPORT_LAYOUTS = ['standard', 'classic'] as const;
const ACTOR_TYPES = ['user', 'api_key', 'system'] as const;

export async function requireClient(): Promise<PauboxApiClient> {
  const creds = await credentials.loadCredentials();
  if (!creds?.apiKey) throw AuthError.missing('email');
  return new PauboxApiClient(creds);
}

export function parseIntStrict(value: string, optionName: string): number {
  if (!/^-?\d+$/.test(value)) {
    throw new ValidationError(`${optionName} must be an integer. Got "${value}".`);
  }
  return parseInt(value, 10);
}

export function parseNumberStrict(value: string, optionName: string): number {
  const parsed = Number(value);
  if (value.trim() === '' || !Number.isFinite(parsed)) {
    throw new ValidationError(`${optionName} must be a number. Got "${value}".`);
  }
  return parsed;
}

export function parseBoolStrict(value: string, optionName: string): boolean {
  if (value !== 'true' && value !== 'false') {
    throw new ValidationError(`${optionName} must be "true" or "false". Got "${value}".`);
  }
  return value === 'true';
}

export function parseChoice<T extends string>(value: string, optionName: string, allowed: readonly T[]): T {
  if (!(allowed as readonly string[]).includes(value)) {
    throw new ValidationError(`${optionName} must be one of: ${allowed.join(', ')}. Got "${value}".`);
  }
  return value as T;
}

export function readTextFile(filePath: string, optionName: string): string {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    throw new ConfigError(
      `Cannot read ${optionName} "${filePath}": ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

export function parseJson(value: string, optionName: string): unknown {
  const raw = value.startsWith('@') ? readTextFile(value.slice(1), optionName) : value;
  try {
    return JSON.parse(raw);
  } catch {
    throw new ValidationError(
      `${optionName} is not valid JSON.`,
      `Pass JSON inline, or @path to read it from a file, e.g. ${optionName} @${optionName.replace(/^--/, '')}.json`,
    );
  }
}

export function parseJsonObject(value: string, optionName: string): Record<string, unknown> {
  const parsed = parseJson(value, optionName);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new ValidationError(`${optionName} must be a JSON object.`);
  }
  return parsed as Record<string, unknown>;
}

export function parseJsonArray(value: string, optionName: string): unknown[] {
  const parsed = parseJson(value, optionName);
  if (!Array.isArray(parsed)) {
    throw new ValidationError(`${optionName} must be a JSON array.`);
  }
  return parsed;
}

export function parseScalar(value: string): unknown {
  try {
    const parsed: unknown = JSON.parse(value);
    if (parsed === null || ['string', 'number', 'boolean'].includes(typeof parsed)) return parsed;
  } catch {
    return value;
  }
  return value;
}

export function compact(body: Record<string, unknown>): MarketingBody {
  return Object.fromEntries(Object.entries(body).filter(([, value]) => value !== undefined));
}

export function requireChanges(body: MarketingBody, flags: string): MarketingBody {
  if (Object.keys(body).length === 0) {
    throw new ConfigError('No update options provided.', `Pass at least one of ${flags}.`);
  }
  return body;
}

export interface PageCmdOptions {
  limit?: string;
  after?: string;
  before?: string;
}

export function withPaging(command: Command): Command {
  return command
    .option('--limit <n>', 'Results per page, 1-100 (default 20)')
    .option('--after <id>', 'Return the page after this id (the last id you have)')
    .option('--before <id>', 'Return the page before this id (the first id you have)');
}

export function pageQuery(cmdOpts: PageCmdOptions): MarketingQuery {
  if (cmdOpts.after !== undefined && cmdOpts.before !== undefined) {
    throw new ValidationError('Pass either --after or --before, not both.');
  }
  const query: MarketingQuery = { after: cmdOpts.after, before: cmdOpts.before };
  if (cmdOpts.limit !== undefined) {
    const limit = parseIntStrict(cmdOpts.limit, '--limit');
    if (limit < 1 || limit > 100) {
      throw new ValidationError(`--limit must be between 1 and 100. Got ${limit}.`);
    }
    query.limit = limit;
  }
  return query;
}

export function printRef(result: MarketingRef, message: string, opts: OutputOptions): void {
  if (opts.json) {
    printJson(result);
  } else {
    printSuccess(`${message}: ${cell(result.id)}`, opts);
  }
}

export function printDeleted(result: MarketingDeleted, label: string, opts: OutputOptions): void {
  if (opts.json) {
    printJson(result);
  } else {
    printSuccess(`${label} ${cell(result.id)} deleted.`, opts);
  }
}

function choices<T extends string>(values: string[] | undefined, optionName: string, allowed: readonly T[]): T[] | undefined {
  return values?.map((value) => parseChoice(value, optionName, allowed));
}

function topicSubscriptions(values: string[], optionName: string): { id: string; subscription: string }[] {
  return values.map((value) => {
    const idx = value.lastIndexOf('=');
    if (idx <= 0) {
      throw new ValidationError(
        `${optionName} must be <topicId>=<opt_in|opt_out>. Got "${value}".`,
        `Example: ${optionName} 0192f0c4-0000-7000-8000-000000000001=opt_in`,
      );
    }
    return {
      id: value.slice(0, idx),
      subscription: parseChoice(value.slice(idx + 1), optionName, SUBSCRIPTIONS),
    };
  });
}

function segmentRefs(ids: string[] | undefined): { id: string }[] | undefined {
  return ids?.map((id) => ({ id }));
}

export function textOption(inline: string | undefined, file: string | undefined, name: string): string | undefined {
  if (inline !== undefined && file !== undefined) {
    throw new ValidationError(`Pass either --${name} or --${name}-file, not both.`);
  }
  return file !== undefined ? readTextFile(file, `--${name}-file`) : inline;
}

function importContentType(filePath: string): string {
  return /\.gz$/i.test(filePath) ? 'application/gzip' : 'text/csv';
}

interface ContactWriteCmdOptions {
  email?: string;
  firstName?: string;
  lastName?: string;
  unsubscribed?: boolean | string;
  properties?: string;
  segment?: string[];
  topic?: string[];
}

interface ImportCmdOptions {
  columnMap?: string;
  onConflict?: string;
  segment?: string[];
  topic?: string[];
  triggerAutomations?: boolean;
}

interface BroadcastWriteCmdOptions {
  name?: string;
  segmentId?: string;
  topicId?: string;
  from?: string;
  replyTo?: string[];
  subject?: string;
  previewText?: string;
  html?: string;
  htmlFile?: string;
  text?: string;
  textFile?: string;
  templateId?: string;
}

interface MetricsCmdOptions {
  startDate?: string;
  endDate?: string;
  timezone?: string;
  granularity?: string;
  metrics?: string[];
  dimensions?: string[];
}

function importStartFields(cmdOpts: ImportCmdOptions): MarketingBody {
  return compact({
    on_conflict: cmdOpts.onConflict !== undefined ? parseChoice(cmdOpts.onConflict, '--on-conflict', ON_CONFLICT) : undefined,
    segments: segmentRefs(cmdOpts.segment),
    topics: cmdOpts.topic ? topicSubscriptions(cmdOpts.topic, '--topic') : undefined,
    trigger_automations: cmdOpts.triggerAutomations ? true : undefined,
  });
}

function broadcastBody(cmdOpts: BroadcastWriteCmdOptions): MarketingBody {
  return compact({
    name: cmdOpts.name,
    segment_id: cmdOpts.segmentId,
    topic_id: cmdOpts.topicId,
    from: cmdOpts.from,
    reply_to: cmdOpts.replyTo,
    subject: cmdOpts.subject,
    preview_text: cmdOpts.previewText,
    html: textOption(cmdOpts.html, cmdOpts.htmlFile, 'html'),
    text: textOption(cmdOpts.text, cmdOpts.textFile, 'text'),
    template_id: cmdOpts.templateId,
  });
}

function metricsQuery(cmdOpts: MetricsCmdOptions): MarketingQuery {
  return {
    start_date: cmdOpts.startDate,
    end_date: cmdOpts.endDate,
    timezone: cmdOpts.timezone,
    granularity:
      cmdOpts.granularity !== undefined ? parseChoice(cmdOpts.granularity, '--granularity', GRANULARITIES) : undefined,
    metrics: cmdOpts.metrics,
    dimensions: cmdOpts.dimensions,
  };
}

function withMetricsOptions(command: Command): Command {
  return command
    .option('--start-date <date>', 'Start of the range (YYYY-MM-DD or RFC 3339)')
    .option('--end-date <date>', 'End of the range (YYYY-MM-DD or RFC 3339)')
    .option('--timezone <tz>', 'IANA time zone for periods, e.g. America/New_York')
    .option('--granularity <g>', `Period size: ${GRANULARITIES.join(', ')}`)
    .option('--metrics <names...>', 'Metrics to return (default all)')
    .option('--dimensions <names...>', 'Dimensions to break down by');
}

function withBroadcastOptions(command: Command, create: boolean): Command {
  const add = (flags: string, description: string, required: boolean): Command =>
    required ? command.requiredOption(flags, description) : command.option(flags, description);
  add('--segment-id <id>', 'Segment to send to', create);
  add('--from <address>', 'Sender, e.g. "News <news@yourdomain.com>"', create);
  add('--subject <subject>', 'Subject line', create);
  return command
    .option('--name <name>', 'Internal name')
    .option('--topic-id <id>', 'Topic the broadcast belongs to (opted-out contacts are skipped)')
    .option('--reply-to <addresses...>', 'Reply-To addresses')
    .option('--preview-text <text>', 'Preview text shown after the subject')
    .option('--html <html>', 'HTML body')
    .option('--html-file <path>', 'Read the HTML body from a file')
    .option('--text <text>', 'Plain-text body')
    .option('--text-file <path>', 'Read the plain-text body from a file')
    .option('--template-id <id>', 'Send an Email API template (id or alias) instead of --html/--text');
}

function registerContactCommands(marketing: Command, program: Command): void {
  const contacts = marketing.command('contacts').description('Manage contacts (addressed by id or email)');

  withPaging(
    contacts
      .command('list')
      .description('List contacts, newest first')
      .option('--segment-id <id>', 'Only contacts in this segment')
      .option('--search <text>', 'Match email, first or last name')
      .option('--deleted', 'List soft-deleted contacts that can still be restored')
      .option('--status <statuses...>', `Only contacts in these states: ${CONTACT_STATUSES.join(', ')}`),
  ).action(async (cmdOpts: PageCmdOptions & { segmentId?: string; search?: string; deleted?: boolean; status?: string[] }) => {
    const opts = program.opts<OutputOptions>();
    const query: MarketingQuery = {
      ...pageQuery(cmdOpts),
      segment_id: cmdOpts.segmentId,
      search: cmdOpts.search,
      deleted: cmdOpts.deleted ? true : undefined,
      status: choices(cmdOpts.status, '--status', CONTACT_STATUSES),
    };
    const client = await requireClient();
    printList(
      await client.listContacts(query),
      ['id', 'email', 'first_name', 'last_name', 'unsubscribed', 'created_at'],
      opts,
      'No contacts found.',
      query,
    );
  });

  contacts
    .command('create')
    .description('Create a contact')
    .requiredOption('--email <email>', 'Email address')
    .option('--first-name <name>', 'First name')
    .option('--last-name <name>', 'Last name')
    .option('--unsubscribed', 'Create the contact unsubscribed from all marketing email')
    .option('--properties <json>', 'Property values as a JSON object, or @file.json')
    .option('--segment <ids...>', 'Static segments to add the contact to')
    .option('--topic <id=subscription...>', 'Topic subscriptions, e.g. <topicId>=opt_in')
    .action(async (cmdOpts: ContactWriteCmdOptions) => {
      const opts = program.opts<OutputOptions>();
      const body = compact({
        email: cmdOpts.email,
        first_name: cmdOpts.firstName,
        last_name: cmdOpts.lastName,
        unsubscribed: cmdOpts.unsubscribed ? true : undefined,
        properties: cmdOpts.properties !== undefined ? parseJsonObject(cmdOpts.properties, '--properties') : undefined,
        segments: segmentRefs(cmdOpts.segment),
        topics: cmdOpts.topic ? topicSubscriptions(cmdOpts.topic, '--topic') : undefined,
      });
      const client = await requireClient();
      printRef(await client.createContact(body), 'Contact created', opts);
    });

  contacts
    .command('get <contact>')
    .description('Get a contact by id or email')
    .action(async (contact: string) => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      printRecord(await client.getContact(contact), opts);
    });

  contacts
    .command('update <contact>')
    .description('Update a contact (only provided fields are sent)')
    .option('--first-name <name>', 'First name')
    .option('--last-name <name>', 'Last name')
    .option('--unsubscribed <true|false>', 'Unsubscribe from, or resubscribe to, all marketing email')
    .option('--properties <json>', 'Property values to merge, as a JSON object or @file.json (null clears a key)')
    .action(async (contact: string, cmdOpts: ContactWriteCmdOptions) => {
      const opts = program.opts<OutputOptions>();
      const body = requireChanges(
        compact({
          first_name: cmdOpts.firstName,
          last_name: cmdOpts.lastName,
          unsubscribed:
            typeof cmdOpts.unsubscribed === 'string' ? parseBoolStrict(cmdOpts.unsubscribed, '--unsubscribed') : undefined,
          properties: cmdOpts.properties !== undefined ? parseJsonObject(cmdOpts.properties, '--properties') : undefined,
        }),
        '--first-name, --last-name, --unsubscribed, --properties',
      );
      const client = await requireClient();
      printRef(await client.updateContact(contact, body), 'Contact updated', opts);
    });

  contacts
    .command('delete <contact>')
    .description('Soft-delete a contact (restorable for 30 days)')
    .action(async (contact: string) => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      printDeleted(await client.deleteContact(contact), 'Contact', opts);
    });

  contacts
    .command('restore <contact>')
    .description('Restore a soft-deleted contact')
    .action(async (contact: string) => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      printRef(await client.restoreContact(contact), 'Contact restored', opts);
    });

  withPaging(contacts.command('segments <contact>').description("List a contact's segments")).action(
    async (contact: string, cmdOpts: PageCmdOptions) => {
      const opts = program.opts<OutputOptions>();
      const query = pageQuery(cmdOpts);
      const client = await requireClient();
      printList(await client.listContactSegments(contact, query), ['id', 'name', 'type', 'created_at'], opts, 'No segments found.', query);
    },
  );

  contacts
    .command('add-segment <contact> <segmentId>')
    .description('Add a contact to a static segment')
    .action(async (contact: string, segmentId: string) => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      const result = await client.addContactToSegment(contact, segmentId);
      if (opts.json) printJson(result);
      else printSuccess(`Contact ${contact} added to segment ${segmentId}.`, opts);
    });

  contacts
    .command('remove-segment <contact> <segmentId>')
    .description('Remove a contact from a static segment')
    .action(async (contact: string, segmentId: string) => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      const result = await client.removeContactFromSegment(contact, segmentId);
      if (opts.json) printJson(result);
      else printSuccess(`Contact ${contact} removed from segment ${segmentId}.`, opts);
    });

  withPaging(contacts.command('topics <contact>').description("List a contact's topic subscriptions")).action(
    async (contact: string, cmdOpts: PageCmdOptions) => {
      const opts = program.opts<OutputOptions>();
      const query = pageQuery(cmdOpts);
      const client = await requireClient();
      printList(await client.listContactTopics(contact, query), ['id', 'name', 'subscription'], opts, 'No topics found.', query);
    },
  );

  contacts
    .command('set-topics <contact>')
    .description("Set a contact's topic subscriptions")
    .requiredOption('--topic <id=subscription...>', 'Subscriptions to set, e.g. <topicId>=opt_out')
    .action(async (contact: string, cmdOpts: { topic: string[] }) => {
      const opts = program.opts<OutputOptions>();
      const topics = topicSubscriptions(cmdOpts.topic, '--topic');
      const client = await requireClient();
      printRef(await client.updateContactTopics(contact, topics), 'Topic subscriptions updated', opts);
    });

  withPaging(
    contacts
      .command('activity <contact>')
      .description("List a contact's activity")
      .option('--type <type>', 'Only this activity type'),
  ).action(async (contact: string, cmdOpts: PageCmdOptions & { type?: string }) => {
    const opts = program.opts<OutputOptions>();
    const query = { ...pageQuery(cmdOpts), type: cmdOpts.type };
    const client = await requireClient();
    printList(await client.listContactActivity(contact, query), ['id', 'type', 'occurred_at', 'data'], opts, 'No activity found.', query);
  });

  contacts
    .command('engagement <contact>')
    .description("Show a contact's email engagement")
    .action(async (contact: string) => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      printRecord(await client.getContactEngagement(contact), opts);
    });

  withPaging(contacts.command('consent-history <contact>').description("List a contact's consent history")).action(
    async (contact: string, cmdOpts: PageCmdOptions) => {
      const opts = program.opts<OutputOptions>();
      const query = pageQuery(cmdOpts);
      const client = await requireClient();
      printList(
        await client.listContactConsentHistory(contact, query),
        ['occurred_at', 'scope', 'topic_id', 'action', 'source'],
        opts,
        'No consent history found.',
        query,
      );
    },
  );
}

function registerContactPropertyCommands(marketing: Command, program: Command): void {
  const properties = marketing.command('contact-properties').description('Manage contact properties');

  withPaging(properties.command('list').description('List contact properties')).action(async (cmdOpts: PageCmdOptions) => {
    const opts = program.opts<OutputOptions>();
    const query = pageQuery(cmdOpts);
    const client = await requireClient();
    printList(
      await client.listContactProperties(query),
      ['id', 'key', 'type', 'label', 'fallback_value'],
      opts,
      'No contact properties found.',
      query,
    );
  });

  properties
    .command('create')
    .description('Define a contact property')
    .requiredOption('--key <key>', 'Property key, used as {{contact.<key>}}')
    .requiredOption('--type <type>', `Value type: ${PROPERTY_TYPES.join(', ')}`)
    .option('--label <label>', 'Display label')
    .option('--fallback-value <value>', 'Value used when a contact has none')
    .action(async (cmdOpts: { key: string; type: string; label?: string; fallbackValue?: string }) => {
      const opts = program.opts<OutputOptions>();
      const body = compact({
        key: cmdOpts.key,
        type: parseChoice(cmdOpts.type, '--type', PROPERTY_TYPES),
        label: cmdOpts.label,
        fallback_value: cmdOpts.fallbackValue !== undefined ? parseScalar(cmdOpts.fallbackValue) : undefined,
      });
      const client = await requireClient();
      printRef(await client.createContactProperty(body), 'Contact property created', opts);
    });

  properties
    .command('get <id>')
    .description('Get a contact property')
    .action(async (id: string) => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      printRecord(await client.getContactProperty(id), opts);
    });

  properties
    .command('update <id>')
    .description('Update a contact property (only provided fields are sent)')
    .option('--label <label>', 'Display label')
    .option('--fallback-value <value>', 'Value used when a contact has none (null clears it)')
    .action(async (id: string, cmdOpts: { label?: string; fallbackValue?: string }) => {
      const opts = program.opts<OutputOptions>();
      const body = requireChanges(
        compact({
          label: cmdOpts.label,
          fallback_value: cmdOpts.fallbackValue !== undefined ? parseScalar(cmdOpts.fallbackValue) : undefined,
        }),
        '--label, --fallback-value',
      );
      const client = await requireClient();
      printRef(await client.updateContactProperty(id, body), 'Contact property updated', opts);
    });

  properties
    .command('delete <id>')
    .description('Delete a contact property')
    .action(async (id: string) => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      printDeleted(await client.deleteContactProperty(id), 'Contact property', opts);
    });
}

function withImportStartOptions(command: Command): Command {
  return command
    .option('--on-conflict <mode>', `Existing contacts: ${ON_CONFLICT.join(', ')} (default upsert)`)
    .option('--segment <ids...>', 'Static segments to add imported contacts to')
    .option('--topic <id=subscription...>', 'Topic subscriptions to set, e.g. <topicId>=opt_in')
    .option('--trigger-automations', 'Start matching automations for imported contacts');
}

function registerImportCommands(marketing: Command, program: Command): void {
  const imports = marketing.command('imports').description('Import contacts from a CSV file');

  withPaging(
    imports
      .command('list')
      .description('List contact imports')
      .option('--status <status>', `Only imports in this state: ${IMPORT_STATUSES.join(', ')}`),
  ).action(async (cmdOpts: PageCmdOptions & { status?: string }) => {
    const opts = program.opts<OutputOptions>();
    const query = {
      ...pageQuery(cmdOpts),
      status: cmdOpts.status !== undefined ? parseChoice(cmdOpts.status, '--status', IMPORT_STATUSES) : undefined,
    };
    const client = await requireClient();
    printList(await client.listContactImports(query), ['id', 'status', 'file_name', 'counts', 'created_at'], opts, 'No imports found.', query);
  });

  withImportStartOptions(
    imports
      .command('create')
      .description('Upload a CSV and start importing it, or with --presign get an upload URL for a large file')
      .requiredOption('--file <path>', 'CSV file (or .csv.gz)')
      .option('--column-map <json>', 'Column map as JSON or @file.json (default: matched from the headers)')
      .option('--presign', 'Create the import and print a presigned upload URL instead of uploading now'),
  ).action(async (cmdOpts: ImportCmdOptions & { file: string; presign?: boolean }) => {
    const opts = program.opts<OutputOptions>();
    let stat: fs.Stats;
    try {
      stat = fs.statSync(cmdOpts.file);
    } catch {
      throw new ValidationError(`File not found: ${cmdOpts.file}`);
    }
    const fileName = path.basename(cmdOpts.file);
    const contentType = importContentType(cmdOpts.file);

    if (cmdOpts.presign) {
      const startFields = importStartFields(cmdOpts);
      if (cmdOpts.columnMap !== undefined || Object.keys(startFields).length > 0) {
        throw new ValidationError(
          'With --presign, pass the column map and options to `imports start`, not `imports create`.',
        );
      }
      const client = await requireClient();
      const result = await client.createContactImport({
        file_name: fileName,
        content_type: contentType,
        size_bytes: stat.size,
      });
      if (opts.json) {
        printJson(result);
        return;
      }
      const upload = (result.upload ?? {}) as { url?: string; method?: string; headers?: Record<string, string> };
      printSuccess(`Contact import created: ${cell(result.id)} (${cell(result.status)})`, opts);
      const headers = Object.entries(upload.headers ?? {})
        .map(([key, value]) => ` -H ${JSON.stringify(`${key}: ${value}`)}`)
        .join('');
      printInfo(
        `Upload the file within an hour:\n  curl -X ${upload.method ?? 'PUT'} ${JSON.stringify(upload.url ?? '')}${headers} --data-binary @${cmdOpts.file}`,
        opts,
      );
      printInfo(`Then run \`paubox marketing imports preview ${cell(result.id)}\` and \`imports start\`.`, opts);
      return;
    }

    if (stat.size > MAX_MULTIPART_IMPORT_BYTES) {
      throw new ValidationError(
        `${fileName} is over 200 MB, the limit for a one-call import.`,
        'Re-run with --presign to upload it to a presigned URL.',
      );
    }
    const form = new FormData();
    form.append('file', new Blob([fs.readFileSync(cmdOpts.file)], { type: contentType }), fileName);
    if (cmdOpts.columnMap !== undefined) {
      form.append('column_map', JSON.stringify(parseJsonObject(cmdOpts.columnMap, '--column-map')));
    }
    for (const [key, value] of Object.entries(importStartFields(cmdOpts))) {
      form.append(key, typeof value === 'string' ? value : JSON.stringify(value));
    }
    const client = await requireClient();
    const result = await client.createContactImport(form);
    if (opts.json) {
      printJson(result);
    } else {
      printSuccess(`Contact import started: ${cell(result.id)} (${cell(result.status)})`, opts);
      printInfo(`Run \`paubox marketing imports get ${cell(result.id)}\` to follow it.`, opts);
    }
  });

  imports
    .command('get <id>')
    .description('Get a contact import (issues a fresh upload URL while awaiting upload)')
    .action(async (id: string) => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      printRecord(await client.getContactImport(id), opts);
    });

  imports
    .command('preview <id>')
    .description("Preview an uploaded file's headers, sample rows and suggested column map")
    .action(async (id: string) => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      printRecord(await client.previewContactImport(id), opts);
    });

  withImportStartOptions(
    imports
      .command('start <id>')
      .description('Start an uploaded import')
      .requiredOption('--column-map <json>', 'Column map as JSON or @file.json'),
  ).action(async (id: string, cmdOpts: ImportCmdOptions & { columnMap: string }) => {
    const opts = program.opts<OutputOptions>();
    const body = { column_map: parseJsonObject(cmdOpts.columnMap, '--column-map'), ...importStartFields(cmdOpts) };
    const client = await requireClient();
    const result = await client.startContactImport(id, body);
    if (opts.json) printJson(result);
    else printSuccess(`Contact import ${cell(result.id)} ${cell(result.status)}.`, opts);
  });
}

function registerSegmentCommands(marketing: Command, program: Command): void {
  const segments = marketing.command('segments').description('Manage segments');

  withPaging(
    segments
      .command('list')
      .description('List segments')
      .option('--type <type>', `Only ${SEGMENT_TYPES.join(' or ')} segments`),
  ).action(async (cmdOpts: PageCmdOptions & { type?: string }) => {
    const opts = program.opts<OutputOptions>();
    const query = {
      ...pageQuery(cmdOpts),
      type: cmdOpts.type !== undefined ? parseChoice(cmdOpts.type, '--type', SEGMENT_TYPES) : undefined,
    };
    const client = await requireClient();
    printList(await client.listSegments(query), ['id', 'name', 'type', 'created_at'], opts, 'No segments found.', query);
  });

  segments
    .command('create')
    .description('Create a segment (dynamic with --filter, otherwise static)')
    .requiredOption('--name <name>', 'Segment name')
    .option('--filter <json>', 'Filter rule as JSON or @file.json')
    .action(async (cmdOpts: { name: string; filter?: string }) => {
      const opts = program.opts<OutputOptions>();
      const body = compact({
        name: cmdOpts.name,
        filter: cmdOpts.filter !== undefined ? parseJsonObject(cmdOpts.filter, '--filter') : undefined,
      });
      const client = await requireClient();
      printRef(await client.createSegment(body), 'Segment created', opts);
    });

  segments
    .command('preview')
    .description('Count and sample the contacts a filter matches')
    .requiredOption('--filter <json>', 'Filter rule as JSON or @file.json')
    .action(async (cmdOpts: { filter: string }) => {
      const opts = program.opts<OutputOptions>();
      const filter = parseJsonObject(cmdOpts.filter, '--filter');
      const client = await requireClient();
      printRecord(await client.previewSegment(filter), opts);
    });

  segments
    .command('metrics')
    .description('Show contact counts for segments')
    .option('--metrics <names...>', 'all_contacts, subscribers, unsubscribers (default all)')
    .option('--dimensions <names...>', 'segment, to break down per segment')
    .option('--segment-id <ids...>', 'Restrict to these segments')
    .action(async (cmdOpts: { metrics?: string[]; dimensions?: string[]; segmentId?: string[] }) => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      printRecord(
        await client.getSegmentMetrics({
          metrics: cmdOpts.metrics,
          dimensions: cmdOpts.dimensions,
          segment_id: cmdOpts.segmentId,
        }),
        opts,
      );
    });

  segments
    .command('get <id>')
    .description('Get a segment')
    .action(async (id: string) => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      printRecord(await client.getSegment(id), opts);
    });

  segments
    .command('update <id>')
    .description('Update a segment (only provided fields are sent)')
    .option('--name <name>', 'Segment name')
    .option('--filter <json>', 'Filter rule as JSON or @file.json')
    .action(async (id: string, cmdOpts: { name?: string; filter?: string }) => {
      const opts = program.opts<OutputOptions>();
      const body = requireChanges(
        compact({
          name: cmdOpts.name,
          filter: cmdOpts.filter !== undefined ? parseJsonObject(cmdOpts.filter, '--filter') : undefined,
        }),
        '--name, --filter',
      );
      const client = await requireClient();
      printRef(await client.updateSegment(id, body), 'Segment updated', opts);
    });

  segments
    .command('delete <id>')
    .description('Delete a segment')
    .action(async (id: string) => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      printDeleted(await client.deleteSegment(id), 'Segment', opts);
    });

  withPaging(segments.command('contacts <id>').description("List a segment's contacts")).action(
    async (id: string, cmdOpts: PageCmdOptions) => {
      const opts = program.opts<OutputOptions>();
      const query = pageQuery(cmdOpts);
      const client = await requireClient();
      printList(
        await client.listSegmentContacts(id, query),
        ['id', 'email', 'first_name', 'last_name', 'unsubscribed'],
        opts,
        'No contacts found.',
        query,
      );
    },
  );

  segments
    .command('link-form <id> <formId>')
    .description("Link a form to a segment, so the form's submitters join it")
    .action(async (id: string, formId: string) => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      const result = await client.linkSegmentForm(id, formId);
      if (opts.json) printJson(result);
      else printSuccess(`Form ${formId} linked to segment ${id}.`, opts);
    });

  segments
    .command('unlink-form <id> <formId>')
    .description('Unlink a form from a segment')
    .action(async (id: string, formId: string) => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      const result = await client.unlinkSegmentForm(id, formId);
      if (opts.json) printJson(result);
      else printSuccess(`Form ${formId} unlinked from segment ${id}.`, opts);
    });
}

function registerTopicCommands(marketing: Command, program: Command): void {
  const topics = marketing.command('topics').description('Manage subscription topics');

  withPaging(topics.command('list').description('List topics')).action(async (cmdOpts: PageCmdOptions) => {
    const opts = program.opts<OutputOptions>();
    const query = pageQuery(cmdOpts);
    const client = await requireClient();
    printList(
      await client.listTopics(query),
      ['id', 'name', 'default_subscription', 'visibility', 'created_at'],
      opts,
      'No topics found.',
      query,
    );
  });

  topics
    .command('create')
    .description('Create a topic')
    .requiredOption('--name <name>', 'Topic name')
    .requiredOption('--default-subscription <s>', `${SUBSCRIPTIONS.join(' or ')}; cannot change later`)
    .option('--description <text>', 'Description shown on the preferences page')
    .option('--visibility <v>', `${VISIBILITIES.join(' or ')} (default public)`)
    .action(async (cmdOpts: { name: string; defaultSubscription: string; description?: string; visibility?: string }) => {
      const opts = program.opts<OutputOptions>();
      const body = compact({
        name: cmdOpts.name,
        default_subscription: parseChoice(cmdOpts.defaultSubscription, '--default-subscription', SUBSCRIPTIONS),
        description: cmdOpts.description,
        visibility: cmdOpts.visibility !== undefined ? parseChoice(cmdOpts.visibility, '--visibility', VISIBILITIES) : undefined,
      });
      const client = await requireClient();
      printRef(await client.createTopic(body), 'Topic created', opts);
    });

  topics
    .command('get <id>')
    .description('Get a topic')
    .action(async (id: string) => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      printRecord(await client.getTopic(id), opts);
    });

  topics
    .command('update <id>')
    .description('Update a topic (only provided fields are sent)')
    .option('--name <name>', 'Topic name')
    .option('--description <text>', 'Description')
    .option('--visibility <v>', VISIBILITIES.join(' or '))
    .action(async (id: string, cmdOpts: { name?: string; description?: string; visibility?: string }) => {
      const opts = program.opts<OutputOptions>();
      const body = requireChanges(
        compact({
          name: cmdOpts.name,
          description: cmdOpts.description,
          visibility: cmdOpts.visibility !== undefined ? parseChoice(cmdOpts.visibility, '--visibility', VISIBILITIES) : undefined,
        }),
        '--name, --description, --visibility',
      );
      const client = await requireClient();
      printRef(await client.updateTopic(id, body), 'Topic updated', opts);
    });

  topics
    .command('delete <id>')
    .description('Delete a topic')
    .action(async (id: string) => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      printDeleted(await client.deleteTopic(id), 'Topic', opts);
    });
}

function registerEventCommands(marketing: Command, program: Command): void {
  const events = marketing.command('events').description('Define and send events that drive automations');

  withPaging(
    events
      .command('list')
      .description('List event definitions')
      .option('--system <true|false>', 'Only system events, or only your own')
      .option('--search <text>', 'Match the event name'),
  ).action(async (cmdOpts: PageCmdOptions & { system?: string; search?: string }) => {
    const opts = program.opts<OutputOptions>();
    const query = {
      ...pageQuery(cmdOpts),
      system: cmdOpts.system !== undefined ? parseBoolStrict(cmdOpts.system, '--system') : undefined,
      search: cmdOpts.search,
    };
    const client = await requireClient();
    printList(await client.listEvents(query), ['id', 'name', 'system', 'created_at'], opts, 'No events found.', query);
  });

  events
    .command('create')
    .description('Define an event')
    .requiredOption('--name <name>', 'Event name')
    .option('--schema <json>', 'Payload schema as JSON or @file.json, e.g. {"plan":"string"}')
    .action(async (cmdOpts: { name: string; schema?: string }) => {
      const opts = program.opts<OutputOptions>();
      const body = compact({
        name: cmdOpts.name,
        schema: cmdOpts.schema !== undefined ? parseJsonObject(cmdOpts.schema, '--schema') : undefined,
      });
      const client = await requireClient();
      printRef(await client.createEvent(body), 'Event created', opts);
    });

  events
    .command('send')
    .description('Send an event for one contact, or every member of a segment')
    .requiredOption('--event <name>', 'Event name')
    .option('--contact-id <id>', 'Contact to send it for')
    .option('--email <email>', 'Contact email to send it for')
    .option('--segment-id <id>', 'Send it for every current member of this segment')
    .option('--payload <json>', 'Payload as JSON or @file.json')
    .option('--create-contact', 'Create the contact (by --email) if it does not exist')
    .option('--first-name <name>', 'First name for a created contact')
    .option('--last-name <name>', 'Last name for a created contact')
    .action(
      async (cmdOpts: {
        event: string;
        contactId?: string;
        email?: string;
        segmentId?: string;
        payload?: string;
        createContact?: boolean;
        firstName?: string;
        lastName?: string;
      }) => {
        const opts = program.opts<OutputOptions>();
        const targets = [cmdOpts.contactId, cmdOpts.email, cmdOpts.segmentId].filter((t) => t !== undefined);
        if (targets.length !== 1) {
          throw new ValidationError('Pass exactly one of --contact-id, --email or --segment-id.');
        }
        const body = compact({
          event: cmdOpts.event,
          contact_id: cmdOpts.contactId,
          email: cmdOpts.email,
          segment_id: cmdOpts.segmentId,
          payload: cmdOpts.payload !== undefined ? parseJsonObject(cmdOpts.payload, '--payload') : undefined,
          create_contact: cmdOpts.createContact ? true : undefined,
          first_name: cmdOpts.firstName,
          last_name: cmdOpts.lastName,
        });
        const client = await requireClient();
        const result = await client.sendEvent(body);
        if (opts.json) printJson(result);
        else printSuccess(`Event ${cmdOpts.event} accepted.`, opts);
      },
    );

  events
    .command('get <event>')
    .description('Get an event definition by id or name')
    .action(async (event: string) => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      printRecord(await client.getEvent(event), opts);
    });

  events
    .command('update <event>')
    .description("Replace an event's schema")
    .requiredOption('--schema <json>', 'Payload schema as JSON or @file.json (null removes it)')
    .action(async (event: string, cmdOpts: { schema: string }) => {
      const opts = program.opts<OutputOptions>();
      const schema = parseJson(cmdOpts.schema, '--schema');
      if (schema !== null && (typeof schema !== 'object' || Array.isArray(schema))) {
        throw new ValidationError('--schema must be a JSON object or null.');
      }
      const client = await requireClient();
      printRef(await client.updateEvent(event, schema as Record<string, unknown> | null), 'Event updated', opts);
    });

  events
    .command('delete <event>')
    .description('Delete an event definition')
    .action(async (event: string) => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      printDeleted(await client.deleteEvent(event), 'Event', opts);
    });
}

function registerBroadcastCommands(marketing: Command, program: Command): void {
  const broadcasts = marketing.command('broadcasts').description('Create, test, send and measure broadcasts');

  withPaging(
    broadcasts
      .command('list')
      .description('List broadcasts')
      .option('--status <status>', `Only broadcasts in this state: ${BROADCAST_STATUSES.join(', ')}`),
  ).action(async (cmdOpts: PageCmdOptions & { status?: string }) => {
    const opts = program.opts<OutputOptions>();
    const query = {
      ...pageQuery(cmdOpts),
      status: cmdOpts.status !== undefined ? parseChoice(cmdOpts.status, '--status', BROADCAST_STATUSES) : undefined,
    };
    const client = await requireClient();
    printList(
      await client.listBroadcasts(query),
      ['id', 'name', 'status', 'scheduled_at', 'sent_at'],
      opts,
      'No broadcasts found.',
      query,
    );
  });

  withBroadcastOptions(broadcasts.command('create').description('Create a draft broadcast'), true).action(
    async (cmdOpts: BroadcastWriteCmdOptions) => {
      const opts = program.opts<OutputOptions>();
      const body = broadcastBody(cmdOpts);
      const client = await requireClient();
      const result = await client.createBroadcast(body);
      printRef(result, 'Draft broadcast created', opts);
      printInfo(`Check it with \`paubox marketing broadcasts audience ${cell(result.id)}\`, then \`broadcasts send\`.`, opts);
    },
  );

  withMetricsOptions(
    broadcasts
      .command('metrics')
      .description('Show broadcast email metrics')
      .option('--broadcast-id <ids...>', 'Restrict to these broadcasts')
      .option('--domain <domains...>', 'Restrict to broadcasts sent from these domains'),
  ).action(async (cmdOpts: MetricsCmdOptions & { broadcastId?: string[]; domain?: string[] }) => {
    const opts = program.opts<OutputOptions>();
    const query = { ...metricsQuery(cmdOpts), broadcast_id: cmdOpts.broadcastId, domain: cmdOpts.domain };
    const client = await requireClient();
    printRecord(await client.getBroadcastMetrics(query), opts);
  });

  broadcasts
    .command('get <id>')
    .description('Get a broadcast')
    .action(async (id: string) => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      printRecord(await client.getBroadcast(id), opts);
    });

  withBroadcastOptions(
    broadcasts.command('update <id>').description('Update a draft broadcast (only provided fields are sent)'),
    false,
  ).action(async (id: string, cmdOpts: BroadcastWriteCmdOptions) => {
    const opts = program.opts<OutputOptions>();
    const body = requireChanges(broadcastBody(cmdOpts), 'the broadcast options (see --help)');
    const client = await requireClient();
    printRef(await client.updateBroadcast(id, body), 'Broadcast updated', opts);
  });

  broadcasts
    .command('delete <id>')
    .description('Delete a draft broadcast')
    .action(async (id: string) => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      printDeleted(await client.deleteBroadcast(id), 'Broadcast', opts);
    });

  broadcasts
    .command('duplicate <id>')
    .description('Copy a broadcast into a new draft')
    .action(async (id: string) => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      printRef(await client.duplicateBroadcast(id), 'Draft broadcast created', opts);
    });

  broadcasts
    .command('audience <id>')
    .description('Show who would receive a broadcast now')
    .action(async (id: string) => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      printRecord(await client.getBroadcastAudience(id), opts);
    });

  broadcasts
    .command('preview <id>')
    .description('Render a broadcast for a contact')
    .option('--contact-id <id>', 'Contact to render it for')
    .option('--test-values <json>', 'Property values to use, as JSON or @file.json')
    .action(async (id: string, cmdOpts: { contactId?: string; testValues?: string }) => {
      const opts = program.opts<OutputOptions>();
      const body = compact({
        contact_id: cmdOpts.contactId,
        test_values: cmdOpts.testValues !== undefined ? parseJsonObject(cmdOpts.testValues, '--test-values') : undefined,
      });
      const client = await requireClient();
      printRecord(await client.previewBroadcast(id, body), opts);
    });

  broadcasts
    .command('test <id>')
    .description('Send a test of a broadcast to up to 5 addresses')
    .requiredOption('--to <addresses...>', 'Recipients (up to 5)')
    .option('--test-values <json>', 'Property values to use, as JSON or @file.json')
    .action(async (id: string, cmdOpts: { to: string[]; testValues?: string }) => {
      const opts = program.opts<OutputOptions>();
      const body = compact({
        to: cmdOpts.to,
        test_values: cmdOpts.testValues !== undefined ? parseJsonObject(cmdOpts.testValues, '--test-values') : undefined,
      });
      const client = await requireClient();
      const result = await client.testBroadcast(id, body);
      if (opts.json) printJson(result);
      else printSuccess(`Test of broadcast ${id} sent to ${cmdOpts.to.join(', ')}.`, opts);
    });

  broadcasts
    .command('send <id>')
    .description('Send or schedule a broadcast, after confirming its audience')
    .option('--scheduled-at <time>', 'RFC 3339 time or "in <n> minutes|hours|days" (default: now)')
    .option('--expected-recipients-count <n>', 'The audience count you approved (default: fetched and confirmed)')
    .option('-y, --yes', 'Send without asking (required when not running in a terminal)')
    .action(async (id: string, cmdOpts: { scheduledAt?: string; expectedRecipientsCount?: string; yes?: boolean }) => {
      const opts = program.opts<OutputOptions>();
      let expected =
        cmdOpts.expectedRecipientsCount !== undefined
          ? parseIntStrict(cmdOpts.expectedRecipientsCount, '--expected-recipients-count')
          : undefined;
      const client = await requireClient();
      if (expected === undefined) {
        const audience = await client.getBroadcastAudience(id);
        expected = typeof audience.recipients_count === 'number' ? audience.recipients_count : undefined;
      }
      if (!cmdOpts.yes) {
        const interactive = process.stdin.isTTY === true && process.stdout.isTTY === true && !opts.json;
        if (!interactive) {
          throw new ValidationError(
            'Sending a broadcast needs confirmation; pass --yes to send without a prompt.',
            `Run \`paubox marketing broadcasts audience ${id}\` first to check who it goes to.`,
          );
        }
        const ok = await confirm({
          message:
            `${cmdOpts.scheduledAt ? 'Schedule' : 'Send'} broadcast ${id} to ` +
            `${expected === undefined ? 'its audience' : `${expected} recipients`}` +
            `${cmdOpts.scheduledAt ? ` (${cmdOpts.scheduledAt})` : ''}?`,
          default: false,
        });
        if (!ok) {
          printInfo('Nothing sent.', opts);
          return;
        }
      }
      const result = await client.sendBroadcast(
        id,
        compact({ scheduled_at: cmdOpts.scheduledAt, expected_recipients_count: expected }),
      );
      if (opts.json) {
        printJson(result);
      } else {
        const when = result.scheduled_at ? ` for ${cell(result.scheduled_at)}` : '';
        printSuccess(`Broadcast ${cell(result.id)} ${cell(result.status)}${when}.`, opts);
      }
    });

  broadcasts
    .command('cancel <id>')
    .description('Cancel a scheduled or sending broadcast')
    .action(async (id: string) => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      const result = await client.cancelBroadcast(id);
      if (opts.json) printJson(result);
      else printSuccess(`Broadcast ${cell(result.id)} ${cell(result.status)}.`, opts);
    });

  withPaging(
    broadcasts
      .command('recipients <id>')
      .description("List a broadcast's recipients by outcome")
      .requiredOption('--type <type>', `Outcome: ${RECIPIENT_TYPES.join(', ')}`)
      .option('--email <email>', 'Only this recipient (the exact address, ignoring case)')
      .option('--bounce-type <type>', `With --type bounced: ${BOUNCE_TYPES.join(', ')}`)
      .option('--url <url>', 'With --type clicked: only clicks on this link'),
  ).action(async (id: string, cmdOpts: PageCmdOptions & { type: string; email?: string; bounceType?: string; url?: string }) => {
    const opts = program.opts<OutputOptions>();
    const type = parseChoice(cmdOpts.type, '--type', RECIPIENT_TYPES);
    const query: MarketingQuery = {
      ...pageQuery(cmdOpts),
      email: cmdOpts.email,
      bounce_type: cmdOpts.bounceType !== undefined ? parseChoice(cmdOpts.bounceType, '--bounce-type', BOUNCE_TYPES) : undefined,
      url: cmdOpts.url,
    };
    const client = await requireClient();
    let result = await client.listBroadcastRecipients(id, type, query);
    if (cmdOpts.email !== undefined) {
      const wanted = cmdOpts.email.toLowerCase();
      const backwards = query.before !== undefined;
      const data = [];
      let page = result;
      for (;;) {
        data.push(...page.data.filter((row) => typeof row.email === 'string' && row.email.toLowerCase() === wanted));
        const edge = backwards ? page.data[0] : page.data[page.data.length - 1];
        if (!page.has_more || typeof edge?.id !== 'string') break;
        page = await client.listBroadcastRecipients(id, type, {
          ...query,
          ...(backwards ? { before: edge.id } : { after: edge.id }),
        });
      }
      result = { ...result, has_more: false, data };
    }
    printList(
      result,
      ['contact_id', 'email', 'count', 'bounce_type', 'first_occurred_at'],
      opts,
      'No recipients found.',
      query,
    );
  });

  withPaging(broadcasts.command('clicked-links <id>').description("List a broadcast's clicked links")).action(
    async (id: string, cmdOpts: PageCmdOptions) => {
      const opts = program.opts<OutputOptions>();
      const query = pageQuery(cmdOpts);
      const client = await requireClient();
      printList(
        await client.listBroadcastClickedLinks(id, query),
        ['url', 'clicks', 'unique_clicks'],
        opts,
        'No clicked links found.',
        query,
      );
    },
  );
}

function registerAutomationCommands(marketing: Command, program: Command): void {
  const automations = marketing.command('automations').description('Manage automations and their runs');

  withPaging(
    automations
      .command('list')
      .description('List automations')
      .option('--status <status>', `Only automations in this state: ${AUTOMATION_STATUSES.join(', ')}`),
  ).action(async (cmdOpts: PageCmdOptions & { status?: string }) => {
    const opts = program.opts<OutputOptions>();
    const query = {
      ...pageQuery(cmdOpts),
      status: cmdOpts.status !== undefined ? parseChoice(cmdOpts.status, '--status', AUTOMATION_STATUSES) : undefined,
    };
    const client = await requireClient();
    printList(
      await client.listAutomations(query),
      ['id', 'name', 'status', 'created_at', 'updated_at'],
      opts,
      'No automations found.',
      query,
    );
  });

  automations
    .command('create')
    .description('Create an automation (always created disabled)')
    .requiredOption('--name <name>', 'Automation name')
    .option('--steps <json>', 'Steps as a JSON array or @file.json')
    .option('--connections <json>', 'Connections as a JSON array or @file.json')
    .action(async (cmdOpts: { name: string; steps?: string; connections?: string }) => {
      const opts = program.opts<OutputOptions>();
      const body = compact({
        name: cmdOpts.name,
        steps: cmdOpts.steps !== undefined ? parseJsonArray(cmdOpts.steps, '--steps') : undefined,
        connections: cmdOpts.connections !== undefined ? parseJsonArray(cmdOpts.connections, '--connections') : undefined,
      });
      const client = await requireClient();
      const result = await client.createAutomation(body);
      printRef(result, 'Automation created (disabled)', opts);
      printInfo(`Enable it with \`paubox marketing automations update ${cell(result.id)} --status enabled\`.`, opts);
    });

  withMetricsOptions(
    automations
      .command('metrics')
      .description('Show automation email metrics')
      .option('--automation-id <ids...>', 'Restrict to these automations'),
  ).action(async (cmdOpts: MetricsCmdOptions & { automationId?: string[] }) => {
    const opts = program.opts<OutputOptions>();
    const query = { ...metricsQuery(cmdOpts), automation_id: cmdOpts.automationId };
    const client = await requireClient();
    printRecord(await client.getAutomationMetrics(query), opts);
  });

  automations
    .command('get <id>')
    .description('Get an automation')
    .action(async (id: string) => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      printRecord(await client.getAutomation(id), opts);
    });

  automations
    .command('update <id>')
    .description('Update, enable or disable an automation (only provided fields are sent)')
    .option('--name <name>', 'Automation name')
    .option('--status <status>', 'enabled or disabled')
    .option('--steps <json>', 'Steps as a JSON array or @file.json (only while disabled)')
    .option('--connections <json>', 'Connections as a JSON array or @file.json (only while disabled)')
    .action(async (id: string, cmdOpts: { name?: string; status?: string; steps?: string; connections?: string }) => {
      const opts = program.opts<OutputOptions>();
      const body = requireChanges(
        compact({
          name: cmdOpts.name,
          status: cmdOpts.status !== undefined ? parseChoice(cmdOpts.status, '--status', ['enabled', 'disabled'] as const) : undefined,
          steps: cmdOpts.steps !== undefined ? parseJsonArray(cmdOpts.steps, '--steps') : undefined,
          connections: cmdOpts.connections !== undefined ? parseJsonArray(cmdOpts.connections, '--connections') : undefined,
        }),
        '--name, --status, --steps, --connections',
      );
      const client = await requireClient();
      printRef(await client.updateAutomation(id, body), 'Automation updated', opts);
    });

  automations
    .command('delete <id>')
    .description('Delete an automation')
    .action(async (id: string) => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      printDeleted(await client.deleteAutomation(id), 'Automation', opts);
    });

  automations
    .command('duplicate <id>')
    .description('Copy an automation (the copy is disabled)')
    .action(async (id: string) => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      printRef(await client.duplicateAutomation(id), 'Automation created', opts);
    });

  automations
    .command('stop <id>')
    .description('Stop an automation, letting open runs finish unless --cancel-runs')
    .option('--cancel-runs', 'Cancel every open run now')
    .action(async (id: string, cmdOpts: { cancelRuns?: boolean }) => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      const result = await client.stopAutomation(id, compact({ cancel_runs: cmdOpts.cancelRuns ? true : undefined }));
      if (opts.json) printJson(result);
      else printSuccess(`Automation ${cell(result.id)} ${cell(result.status)}.`, opts);
    });

  withPaging(
    automations
      .command('runs <id>')
      .description("List an automation's runs")
      .option('--status <statuses...>', `Only runs in these states: ${RUN_STATUSES.join(', ')}`)
      .option('--contact-id <id>', 'Only runs for this contact'),
  ).action(async (id: string, cmdOpts: PageCmdOptions & { status?: string[]; contactId?: string }) => {
    const opts = program.opts<OutputOptions>();
    const query = {
      ...pageQuery(cmdOpts),
      status: choices(cmdOpts.status, '--status', RUN_STATUSES),
      contact_id: cmdOpts.contactId,
    };
    const client = await requireClient();
    printList(
      await client.listAutomationRuns(id, query),
      ['id', 'status', 'contact_id', 'automation_version', 'started_at', 'completed_at'],
      opts,
      'No runs found.',
      query,
    );
  });

  automations
    .command('run <id> <runId>')
    .description('Get an automation run with its step history')
    .action(async (id: string, runId: string) => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      printRecord(await client.getAutomationRun(id, runId), opts);
    });
}

function registerExportCommands(marketing: Command, program: Command): void {
  const exportsCmd = marketing.command('exports').description('Export contacts and broadcast results as files');

  withPaging(exportsCmd.command('list').description('List exports')).action(async (cmdOpts: PageCmdOptions) => {
    const opts = program.opts<OutputOptions>();
    const query = pageQuery(cmdOpts);
    const client = await requireClient();
    printList(await client.listExports(query), ['id', 'type', 'status', 'rows', 'created_at'], opts, 'No exports found.', query);
  });

  exportsCmd
    .command('create')
    .description('Request an export')
    .requiredOption('--type <type>', EXPORT_TYPES.join(', '))
    .option('--layout <layout>', `${EXPORT_LAYOUTS.join(' or ')} (default standard)`)
    .option('--segment-id <id>', 'contacts: only this segment')
    .option('--search <text>', 'contacts: only contacts matching this text')
    .option('--contact-status <status>', 'contacts: subscribed or unsubscribed')
    .option('--contact-ids <ids...>', 'contacts: only these contacts (up to 100)')
    .option('--broadcast-id <id>', 'broadcast_recipients, broadcast_analytics: the broadcast')
    .option('--broadcast-ids <ids...>', 'broadcast_report: up to 20 broadcasts')
    .option('--start-date <date>', 'broadcast_report: start of the range')
    .option('--end-date <date>', 'broadcast_report: end of the range')
    .action(
      async (cmdOpts: {
        type: string;
        layout?: string;
        segmentId?: string;
        search?: string;
        contactStatus?: string;
        contactIds?: string[];
        broadcastId?: string;
        broadcastIds?: string[];
        startDate?: string;
        endDate?: string;
      }) => {
        const opts = program.opts<OutputOptions>();
        const body = compact({
          type: parseChoice(cmdOpts.type, '--type', EXPORT_TYPES),
          layout: cmdOpts.layout !== undefined ? parseChoice(cmdOpts.layout, '--layout', EXPORT_LAYOUTS) : undefined,
          segment_id: cmdOpts.segmentId,
          search: cmdOpts.search,
          contact_status:
            cmdOpts.contactStatus !== undefined
              ? parseChoice(cmdOpts.contactStatus, '--contact-status', ['subscribed', 'unsubscribed'] as const)
              : undefined,
          contact_ids: cmdOpts.contactIds,
          broadcast_id: cmdOpts.broadcastId,
          broadcast_ids: cmdOpts.broadcastIds,
          start_date: cmdOpts.startDate,
          end_date: cmdOpts.endDate,
        });
        const client = await requireClient();
        const result = await client.createExport(body);
        if (opts.json) {
          printJson(result);
        } else {
          printSuccess(`Export ${cell(result.id)} ${cell(result.status)}.`, opts);
          printInfo(`Run \`paubox marketing exports get ${cell(result.id)}\` for its download URL once completed.`, opts);
        }
      },
    );

  exportsCmd
    .command('get <id>')
    .description('Get an export (a completed one carries a fresh download URL)')
    .action(async (id: string) => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      printRecord(await client.getExport(id), opts);
    });
}

function registerAuditLogCommands(marketing: Command, program: Command): void {
  const auditLog = marketing.command('audit-log').description('Read who changed what');

  withPaging(
    auditLog
      .command('list')
      .description('List audit log entries, newest first')
      .option('--actor-type <type>', ACTOR_TYPES.join(', '))
      .option('--actor-id <id>', 'Actor id (Email API key id or user id)')
      .option('--action <action>', 'Action, e.g. broadcast.scheduled')
      .option('--resource-type <type>', 'Resource type, e.g. broadcast')
      .option('--resource-id <id>', 'Resource id')
      .option('--resource-name <name>', 'Resource name')
      .option('--start-date <date>', 'Earliest date (YYYY-MM-DD)')
      .option('--end-date <date>', 'Latest date (YYYY-MM-DD)'),
  ).action(
    async (
      cmdOpts: PageCmdOptions & {
        actorType?: string;
        actorId?: string;
        action?: string;
        resourceType?: string;
        resourceId?: string;
        resourceName?: string;
        startDate?: string;
        endDate?: string;
      },
    ) => {
      const opts = program.opts<OutputOptions>();
      const query = {
        ...pageQuery(cmdOpts),
        actor_type: cmdOpts.actorType !== undefined ? parseChoice(cmdOpts.actorType, '--actor-type', ACTOR_TYPES) : undefined,
        actor_id: cmdOpts.actorId,
        action: cmdOpts.action,
        resource_type: cmdOpts.resourceType,
        resource_id: cmdOpts.resourceId,
        resource_name: cmdOpts.resourceName,
        start_date: cmdOpts.startDate,
        end_date: cmdOpts.endDate,
      };
      const client = await requireClient();
      printList(
        await client.listAuditLog(query),
        ['id', 'occurred_at', 'actor', 'action', 'resource'],
        opts,
        'No audit log entries found.',
        query,
      );
    },
  );
}

function registerSettingsCommands(marketing: Command, program: Command): void {
  const settings = marketing.command('settings').description('Business address, sending defaults, unsubscribe page and auto-pause');

  settings
    .command('get')
    .description('Show settings')
    .action(async () => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      printRecord(await client.getMarketingSettings(), opts);
    });

  settings
    .command('update')
    .description('Update settings (only provided fields are sent)')
    .option('--company-name <name>', 'Company name')
    .option('--physical-address <address>', 'Physical address; required before sending')
    .option('--default-from <address>', 'Default sender')
    .option('--default-reply-to <address>', 'Default Reply-To')
    .option('--unsubscribe-page <json>', 'Unsubscribe page branding as JSON or @file.json')
    .option('--auto-pause <true|false>', 'Fail a broadcast whose bounce or complaint rate crosses the threshold')
    .option('--bounce-rate <percent>', 'Auto-pause bounce rate threshold, 0-100')
    .option('--complaint-rate <percent>', 'Auto-pause complaint rate threshold, 0-100')
    .action(
      async (cmdOpts: {
        companyName?: string;
        physicalAddress?: string;
        defaultFrom?: string;
        defaultReplyTo?: string;
        unsubscribePage?: string;
        autoPause?: string;
        bounceRate?: string;
        complaintRate?: string;
      }) => {
        const opts = program.opts<OutputOptions>();
        const section = (fields: Record<string, unknown>): MarketingBody | undefined => {
          const body = compact(fields);
          return Object.keys(body).length > 0 ? body : undefined;
        };
        const body = requireChanges(
          compact({
            business: section({ company_name: cmdOpts.companyName, physical_address: cmdOpts.physicalAddress }),
            sending: section({ default_from: cmdOpts.defaultFrom, default_reply_to: cmdOpts.defaultReplyTo }),
            unsubscribe_page:
              cmdOpts.unsubscribePage !== undefined ? parseJsonObject(cmdOpts.unsubscribePage, '--unsubscribe-page') : undefined,
            auto_pause: section({
              enabled: cmdOpts.autoPause !== undefined ? parseBoolStrict(cmdOpts.autoPause, '--auto-pause') : undefined,
              bounce_rate: cmdOpts.bounceRate !== undefined ? parseNumberStrict(cmdOpts.bounceRate, '--bounce-rate') : undefined,
              complaint_rate:
                cmdOpts.complaintRate !== undefined ? parseNumberStrict(cmdOpts.complaintRate, '--complaint-rate') : undefined,
            }),
          }),
          'the settings options (see --help)',
        );
        const client = await requireClient();
        const result = await client.updateMarketingSettings(body);
        if (opts.json) {
          printJson(result);
        } else {
          printSuccess('Settings updated.', opts);
          printRecord(result, opts);
        }
      },
    );
}

export function registerMarketingCommands(program: Command): void {
  const marketing = program
    .command('marketing')
    .description('Email API marketing: contacts, segments, topics, events, broadcasts, automations and more');

  registerContactCommands(marketing, program);
  registerContactPropertyCommands(marketing, program);
  registerImportCommands(marketing, program);
  registerSegmentCommands(marketing, program);
  registerTopicCommands(marketing, program);
  registerEventCommands(marketing, program);
  registerBroadcastCommands(marketing, program);
  registerAutomationCommands(marketing, program);
  registerExportCommands(marketing, program);
  registerAuditLogCommands(marketing, program);
  registerSettingsCommands(marketing, program);
}
