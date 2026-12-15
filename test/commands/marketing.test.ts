import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { confirm } from '@inquirer/prompts';
import { createProgram } from '../../src/index';
import * as credentials from '../../src/lib/credentials';
import { PauboxApiClient } from '../../src/lib/api';

jest.mock('../../src/lib/credentials');
jest.mock('../../src/lib/api');
jest.mock('@inquirer/prompts');

const mockCredentials = credentials as jest.Mocked<typeof credentials>;
const MockPauboxApiClient = PauboxApiClient as jest.MockedClass<typeof PauboxApiClient>;
const mockConfirm = confirm as jest.MockedFunction<typeof confirm>;

const ID = '0192f0c4-0000-7000-8000-000000000001';
const ID2 = '0192f0c4-0000-7000-8000-000000000002';

let stdout: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();
  mockCredentials.loadCredentials.mockResolvedValue({ apiKey: 'k' });
  stdout = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
});

afterEach(() => {
  stdout.mockRestore();
});

function output(): string {
  return stdout.mock.calls.map((c: unknown[]) => c[0]).join('');
}

function mockMethod(name: keyof PauboxApiClient, value: unknown): jest.Mock {
  const fn = jest.fn().mockResolvedValue(value);
  (MockPauboxApiClient.prototype as unknown as Record<string, jest.Mock>)[name] = fn;
  return fn;
}

function run(...args: string[]): Promise<unknown> {
  return createProgram().parseAsync(['node', 'paubox', ...args]);
}

describe('paubox marketing contacts', () => {
  it('needs a stored Email API key', async () => {
    mockCredentials.loadCredentials.mockResolvedValue(null);
    await expect(run('marketing', 'contacts', 'list')).rejects.toThrow(/No Paubox API key is stored/);
  });

  it('lists contacts as a table, with filters, paging and a next-page hint', async () => {
    const list = mockMethod('listContacts', {
      object: 'list',
      has_more: true,
      data: [{ id: ID, email: 'jane@example.com', first_name: 'Jane', last_name: null, unsubscribed: false }],
    });

    await run('marketing', 'contacts', 'list', '--limit', '1', '--status', 'subscribed', 'deleted', '--search', 'jane');

    expect(list).toHaveBeenCalledWith({
      limit: 1,
      after: undefined,
      before: undefined,
      segment_id: undefined,
      search: 'jane',
      deleted: undefined,
      status: ['subscribed', 'deleted'],
    });
    expect(output()).toContain('jane@example.com');
    expect(output()).toContain(`More results: --after ${ID}`);
  });

  it('prints the raw list under --json', async () => {
    const list = { object: 'list', has_more: false, data: [] };
    mockMethod('listContacts', list);

    await run('--json', 'marketing', 'contacts', 'list');

    expect(JSON.parse(output())).toEqual(list);
  });

  it('points the next-page hint backwards when paging with --before', async () => {
    mockMethod('listContacts', {
      object: 'list',
      has_more: true,
      data: [
        { id: ID, email: 'a@example.com' },
        { id: ID2, email: 'b@example.com' },
      ],
    });

    await run('marketing', 'contacts', 'list', '--before', '0192f0c4-0000-7000-8000-000000000009');

    expect(output()).toContain(`More results: --before ${ID}`);
    expect(output()).not.toContain('--after');
  });

  it('rejects a --limit outside 1-100 and --after with --before before any request', async () => {
    const list = mockMethod('listContacts', {});
    await expect(run('marketing', 'contacts', 'list', '--limit', '101')).rejects.toThrow(/between 1 and 100/);
    await expect(run('marketing', 'contacts', 'list', '--after', ID, '--before', ID2)).rejects.toThrow(
      /either --after or --before/,
    );
    expect(list).not.toHaveBeenCalled();
  });

  it('creates a contact with properties, segments and topics', async () => {
    const create = mockMethod('createContact', { object: 'contact', id: ID });

    await run(
      'marketing', 'contacts', 'create',
      '--email', 'jane@example.com',
      '--first-name', 'Jane',
      '--properties', '{"plan":"pro","seats":5}',
      '--segment', ID2,
      '--topic', `${ID2}=opt_in`,
    );

    expect(create).toHaveBeenCalledWith({
      email: 'jane@example.com',
      first_name: 'Jane',
      properties: { plan: 'pro', seats: 5 },
      segments: [{ id: ID2 }],
      topics: [{ id: ID2, subscription: 'opt_in' }],
    });
    expect(output()).toContain(`Contact created: ${ID}`);
  });

  it('reads JSON flags from @file', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pbcli-marketing-'));
    const file = path.join(dir, 'props.json');
    fs.writeFileSync(file, '{"plan":null}');
    const update = mockMethod('updateContact', { object: 'contact', id: ID });

    await run('marketing', 'contacts', 'update', 'jane@example.com', '--properties', `@${file}`, '--unsubscribed', 'true');

    expect(update).toHaveBeenCalledWith('jane@example.com', { unsubscribed: true, properties: { plan: null } });
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('rejects invalid JSON and a malformed --topic', async () => {
    await expect(run('marketing', 'contacts', 'create', '--email', 'a@example.com', '--properties', '{nope')).rejects.toThrow(
      /--properties is not valid JSON/,
    );
    await expect(run('marketing', 'contacts', 'set-topics', ID, '--topic', `${ID2}=maybe`)).rejects.toThrow(
      /must be one of: opt_in, opt_out/,
    );
  });

  it('refuses an update with nothing to change', async () => {
    await expect(run('marketing', 'contacts', 'update', ID)).rejects.toThrow(/No update options provided/);
  });

  it('prints the delete envelope under --json', async () => {
    const deleted = { object: 'contact', id: ID, deleted: true };
    mockMethod('deleteContact', deleted);

    await run('--json', 'marketing', 'contacts', 'delete', ID);

    expect(JSON.parse(output())).toEqual(deleted);
  });

  it('prints a deleted message otherwise', async () => {
    mockMethod('deleteContact', { object: 'contact', id: ID, deleted: true });

    await run('marketing', 'contacts', 'delete', ID);

    expect(output()).toContain(`Contact ${ID} deleted.`);
  });

  it('manages segment membership and topic subscriptions', async () => {
    const add = mockMethod('addContactToSegment', { id: ID2 });
    const topics = mockMethod('updateContactTopics', { object: 'contact_topics', id: ID });

    await run('marketing', 'contacts', 'add-segment', 'jane@example.com', ID2);
    await run('marketing', 'contacts', 'set-topics', ID, '--topic', `${ID2}=opt_out`);

    expect(add).toHaveBeenCalledWith('jane@example.com', ID2);
    expect(topics).toHaveBeenCalledWith(ID, [{ id: ID2, subscription: 'opt_out' }]);
  });

  it('prints a single contact field by field', async () => {
    mockMethod('getContact', { object: 'contact', id: ID, email: 'jane@example.com', properties: { plan: { value: 'pro', type: 'string' } } });

    await run('marketing', 'contacts', 'get', 'jane@example.com');

    expect(output()).toContain('email:');
    expect(output()).toContain('{"plan":{"value":"pro","type":"string"}}');
    expect(output()).not.toContain('object:');
  });
});

describe('paubox marketing contact-properties', () => {
  it('creates a property, sending the fallback as a typed value', async () => {
    const create = mockMethod('createContactProperty', { object: 'contact_property', id: ID });

    await run('marketing', 'contact-properties', 'create', '--key', 'seats', '--type', 'number', '--fallback-value', '1');

    expect(create).toHaveBeenCalledWith({ key: 'seats', type: 'number', fallback_value: 1 });
  });

  it('rejects an unknown type', async () => {
    await expect(run('marketing', 'contact-properties', 'create', '--key', 'x', '--type', 'text')).rejects.toThrow(
      /--type must be one of/,
    );
  });
});

describe('paubox marketing imports', () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pbcli-import-'));
    file = path.join(dir, 'contacts.csv');
    fs.writeFileSync(file, 'Email,First name\njane@example.com,Jane\n');
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('uploads the file in one multipart call', async () => {
    const create = mockMethod('createContactImport', { object: 'contact_import', id: ID, status: 'queued' });

    await run('marketing', 'imports', 'create', '--file', file, '--column-map', '{"email":"Email"}', '--segment', ID2);

    const form = create.mock.calls[0][0] as FormData;
    expect(form).toBeInstanceOf(FormData);
    expect((form.get('file') as File).name).toBe('contacts.csv');
    expect(form.get('column_map')).toBe('{"email":"Email"}');
    expect(form.get('segments')).toBe(JSON.stringify([{ id: ID2 }]));
    expect(output()).toContain(`Contact import started: ${ID}`);
  });

  it('with --presign creates the import from the file size and prints the upload command', async () => {
    const create = mockMethod('createContactImport', {
      object: 'contact_import',
      id: ID,
      status: 'awaiting_upload',
      upload: { url: 'https://uploads.example.com/x', method: 'PUT', headers: { 'Content-Type': 'text/csv' } },
    });

    await run('marketing', 'imports', 'create', '--file', file, '--presign');

    expect(create).toHaveBeenCalledWith({
      file_name: 'contacts.csv',
      content_type: 'text/csv',
      size_bytes: fs.statSync(file).size,
    });
    expect(output()).toContain('curl -X PUT "https://uploads.example.com/x" -H "Content-Type: text/csv"');
  });

  it('rejects start options with --presign', async () => {
    await expect(run('marketing', 'imports', 'create', '--file', file, '--presign', '--on-conflict', 'skip')).rejects.toThrow(
      /pass the column map and options to `imports start`/,
    );
  });

  it('starts an import with a column map', async () => {
    const start = mockMethod('startContactImport', { object: 'contact_import', id: ID, status: 'queued' });

    await run('marketing', 'imports', 'start', ID, '--column-map', '{"email":"Email"}', '--on-conflict', 'skip', '--trigger-automations');

    expect(start).toHaveBeenCalledWith(ID, { column_map: { email: 'Email' }, on_conflict: 'skip', trigger_automations: true });
  });
});

describe('paubox marketing segments', () => {
  it('creates a dynamic segment from a filter', async () => {
    const create = mockMethod('createSegment', { object: 'segment', id: ID });
    const filter = { type: 'rule', field: 'contact.properties.plan', operator: 'eq', value: 'pro' };

    await run('marketing', 'segments', 'create', '--name', 'Pro', '--filter', JSON.stringify(filter));

    expect(create).toHaveBeenCalledWith({ name: 'Pro', filter });
  });

  it('passes metrics filters as arrays', async () => {
    const metrics = mockMethod('getSegmentMetrics', { object: 'segment_metrics', totals: {} });

    await run('marketing', 'segments', 'metrics', '--metrics', 'subscribers', '--segment-id', ID, ID2);

    expect(metrics).toHaveBeenCalledWith({ metrics: ['subscribers'], dimensions: undefined, segment_id: [ID, ID2] });
  });

  it('links and unlinks a form', async () => {
    const link = mockMethod('linkSegmentForm', { object: 'segment', id: ID });
    const unlink = mockMethod('unlinkSegmentForm', { object: 'segment', id: ID });

    await run('marketing', 'segments', 'link-form', ID, ID2);
    await run('marketing', 'segments', 'unlink-form', ID, ID2);

    expect(link).toHaveBeenCalledWith(ID, ID2);
    expect(unlink).toHaveBeenCalledWith(ID, ID2);
    expect(output()).toContain(`Form ${ID2} linked to segment ${ID}.`);
  });
});

describe('path segments', () => {
  const { PauboxApiClient: ActualClient } = jest.requireActual<typeof import('../../src/lib/api')>('../../src/lib/api');

  it.each([
    ['contacts', 'remove-segment', 'c1', '..'],
    ['contacts', 'remove-segment', 'c1', '.'],
    ['segments', 'unlink-form', 's', '..'],
    ['segments', 'delete', '..'],
  ])('marketing %s %s %s %s fails locally without a request', async (...args: string[]) => {
    const fetchFn = jest.fn();
    MockPauboxApiClient.mockImplementationOnce(
      () => new ActualClient({ apiKey: 'k' }, fetchFn as unknown as typeof fetch) as unknown as PauboxApiClient,
    );

    await expect(run('marketing', ...args)).rejects.toMatchObject({
      kind: 'validation',
      message: expect.stringContaining('cannot be used as an id, email or name in a request path'),
    });
    expect(fetchFn).not.toHaveBeenCalled();
  });
});

describe('paubox marketing topics', () => {
  it('creates a topic', async () => {
    const create = mockMethod('createTopic', { object: 'topic', id: ID });

    await run('marketing', 'topics', 'create', '--name', 'News', '--default-subscription', 'opt_in', '--visibility', 'private');

    expect(create).toHaveBeenCalledWith({ name: 'News', default_subscription: 'opt_in', visibility: 'private' });
  });
});

describe('paubox marketing events', () => {
  it('sends an event for a contact by email', async () => {
    const send = mockMethod('sendEvent', { object: 'event', event: 'plan_upgraded', contact_id: ID });

    await run('marketing', 'events', 'send', '--event', 'plan_upgraded', '--email', 'jane@example.com', '--payload', '{"seats":5}', '--create-contact');

    expect(send).toHaveBeenCalledWith({
      event: 'plan_upgraded',
      email: 'jane@example.com',
      payload: { seats: 5 },
      create_contact: true,
    });
  });

  it('needs exactly one target', async () => {
    await expect(run('marketing', 'events', 'send', '--event', 'x')).rejects.toThrow(/exactly one of/);
    await expect(run('marketing', 'events', 'send', '--event', 'x', '--email', 'a@example.com', '--contact-id', ID)).rejects.toThrow(
      /exactly one of/,
    );
  });

  it('clears a schema with null', async () => {
    const update = mockMethod('updateEvent', { object: 'event', id: ID });

    await run('marketing', 'events', 'update', 'plan_upgraded', '--schema', 'null');

    expect(update).toHaveBeenCalledWith('plan_upgraded', null);
  });
});

describe('paubox marketing broadcasts', () => {
  const stdin = process.stdin as unknown as { isTTY?: boolean };
  const stdoutStream = process.stdout as unknown as { isTTY?: boolean };
  const originalStdinTTY = stdin.isTTY;
  const originalStdoutTTY = stdoutStream.isTTY;

  afterEach(() => {
    stdin.isTTY = originalStdinTTY;
    stdoutStream.isTTY = originalStdoutTTY;
  });

  function interactive(): void {
    stdin.isTTY = true;
    stdoutStream.isTTY = true;
  }

  it('creates a draft from flags and files', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pbcli-broadcast-'));
    const html = path.join(dir, 'body.html');
    fs.writeFileSync(html, '<p>Hi</p>');
    const create = mockMethod('createBroadcast', { object: 'broadcast', id: ID });

    await run(
      'marketing', 'broadcasts', 'create',
      '--segment-id', ID2, '--from', 'news@example.com', '--subject', 'October', '--html-file', html, '--reply-to', 'a@example.com',
    );

    expect(create).toHaveBeenCalledWith({
      segment_id: ID2,
      from: 'news@example.com',
      reply_to: ['a@example.com'],
      subject: 'October',
      html: '<p>Hi</p>',
    });
    expect(output()).toContain(`Draft broadcast created: ${ID}`);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('refuses to send without confirmation when not in a terminal', async () => {
    stdin.isTTY = false;
    mockMethod('getBroadcastAudience', { recipients_count: 1200 });
    const send = mockMethod('sendBroadcast', {});

    await expect(run('marketing', 'broadcasts', 'send', ID)).rejects.toThrow(/pass --yes/);
    expect(send).not.toHaveBeenCalled();
  });

  it('with --yes sends with the audience count as the expected count', async () => {
    const audience = mockMethod('getBroadcastAudience', { recipients_count: 1200 });
    const send = mockMethod('sendBroadcast', { object: 'broadcast', id: ID, status: 'scheduled', scheduled_at: '2026-12-15T20:00:00Z' });

    await run('marketing', 'broadcasts', 'send', ID, '--scheduled-at', 'in 2 hours', '--yes');

    expect(audience).toHaveBeenCalledWith(ID);
    expect(send).toHaveBeenCalledWith(ID, { scheduled_at: 'in 2 hours', expected_recipients_count: 1200 });
    expect(output()).toContain(`Broadcast ${ID} scheduled for 2026-12-15T20:00:00Z.`);
  });

  it('uses an explicit --expected-recipients-count without fetching the audience', async () => {
    const audience = mockMethod('getBroadcastAudience', {});
    const send = mockMethod('sendBroadcast', { object: 'broadcast', id: ID, status: 'queued', scheduled_at: null });

    await run('marketing', 'broadcasts', 'send', ID, '--expected-recipients-count', '900', '--yes');

    expect(audience).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledWith(ID, { expected_recipients_count: 900 });
  });

  it('asks in a terminal, and sends nothing when declined', async () => {
    interactive();
    mockMethod('getBroadcastAudience', { recipients_count: 12 });
    const send = mockMethod('sendBroadcast', {});
    mockConfirm.mockResolvedValue(false);

    await run('marketing', 'broadcasts', 'send', ID);

    expect(mockConfirm).toHaveBeenCalledWith(expect.objectContaining({ message: `Send broadcast ${ID} to 12 recipients?` }));
    expect(send).not.toHaveBeenCalled();
    expect(output()).toContain('Nothing sent.');
  });

  it('sends a test and cancels', async () => {
    const test = mockMethod('testBroadcast', { object: 'list', data: [] });
    const cancel = mockMethod('cancelBroadcast', { object: 'broadcast', id: ID, status: 'draft' });

    await run('marketing', 'broadcasts', 'test', ID, '--to', 'a@example.com', 'b@example.com');
    await run('marketing', 'broadcasts', 'cancel', ID);

    expect(test).toHaveBeenCalledWith(ID, { to: ['a@example.com', 'b@example.com'] });
    expect(cancel).toHaveBeenCalledWith(ID);
    expect(output()).toContain(`Broadcast ${ID} draft.`);
  });

  it('passes metrics options', async () => {
    const metrics = mockMethod('getBroadcastMetrics', { object: 'metrics' });

    await run('marketing', 'broadcasts', 'metrics', '--granularity', 'daily', '--dimensions', 'period', '--broadcast-id', ID);

    expect(metrics).toHaveBeenCalledWith({
      start_date: undefined,
      end_date: undefined,
      timezone: undefined,
      granularity: 'daily',
      metrics: undefined,
      dimensions: ['period'],
      broadcast_id: [ID],
      domain: undefined,
    });
  });

  it('filters recipients', async () => {
    const recipients = mockMethod('listBroadcastRecipients', { object: 'list', has_more: false, data: [] });

    await run('marketing', 'broadcasts', 'recipients', ID, '--type', 'bounced', '--bounce-type', 'permanent');

    expect(recipients).toHaveBeenCalledWith(ID, 'bounced', expect.objectContaining({ bounce_type: 'permanent' }));
    expect(output()).toContain('No recipients found.');
  });

  it('requires --type on recipients', async () => {
    const recipients = mockMethod('listBroadcastRecipients', { object: 'list', has_more: false, data: [] });
    const stderr = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const exit = jest.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);

    try {
      await expect(run('marketing', 'broadcasts', 'recipients', ID)).rejects.toThrow('exit 1');
      expect(stderr.mock.calls.map((c: unknown[]) => c[0]).join('')).toContain("required option '--type <type>'");
    } finally {
      exit.mockRestore();
      stderr.mockRestore();
    }
    expect(recipients).not.toHaveBeenCalled();
  });

  it('matches --email exactly, following pages of substring matches', async () => {
    const recipients = mockMethod('listBroadcastRecipients', undefined);
    recipients
      .mockResolvedValueOnce({
        object: 'list',
        has_more: true,
        data: [
          { id: 'r1', email: 'ann@example.com' },
          { id: 'r2', email: 'joann@example.com' },
        ],
      })
      .mockResolvedValueOnce({
        object: 'list',
        has_more: false,
        data: [{ id: 'r3', email: 'Ann@Example.com' }],
      });

    await run('--json', 'marketing', 'broadcasts', 'recipients', ID, '--type', 'opened', '--email', 'ann@example.com');

    expect(recipients).toHaveBeenNthCalledWith(1, ID, 'opened', expect.objectContaining({ email: 'ann@example.com' }));
    expect(recipients).toHaveBeenNthCalledWith(2, ID, 'opened', expect.objectContaining({ after: 'r2' }));
    expect(JSON.parse(output())).toEqual({
      object: 'list',
      has_more: false,
      data: [
        { id: 'r1', email: 'ann@example.com' },
        { id: 'r3', email: 'Ann@Example.com' },
      ],
    });
  });

  it('follows --before backwards when matching --email', async () => {
    const recipients = mockMethod('listBroadcastRecipients', undefined);
    recipients
      .mockResolvedValueOnce({ object: 'list', has_more: true, data: [{ id: 'r5', email: 'x@example.com' }, { id: 'r6', email: 'y@example.com' }] })
      .mockResolvedValueOnce({ object: 'list', has_more: false, data: [{ id: 'r4', email: 'y@example.com' }] });

    await run('marketing', 'broadcasts', 'recipients', ID, '--type', 'sent', '--email', 'y@example.com', '--before', 'r7');

    expect(recipients).toHaveBeenNthCalledWith(2, ID, 'sent', expect.objectContaining({ before: 'r5' }));
    expect(output()).not.toContain('More results');
  });
});

describe('paubox marketing automations', () => {
  it('creates an automation from step and connection files', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pbcli-automation-'));
    fs.writeFileSync(path.join(dir, 'steps.json'), '[{"key":"start","type":"trigger","config":{"event_name":"x"}}]');
    fs.writeFileSync(path.join(dir, 'connections.json'), '[]');
    const create = mockMethod('createAutomation', { object: 'automation', id: ID });

    await run(
      'marketing', 'automations', 'create', '--name', 'Follow-up',
      '--steps', `@${path.join(dir, 'steps.json')}`, '--connections', `@${path.join(dir, 'connections.json')}`,
    );

    expect(create).toHaveBeenCalledWith({
      name: 'Follow-up',
      steps: [{ key: 'start', type: 'trigger', config: { event_name: 'x' } }],
      connections: [],
    });
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('enables, stops and lists runs', async () => {
    const update = mockMethod('updateAutomation', { object: 'automation', id: ID });
    const stop = mockMethod('stopAutomation', { object: 'automation', id: ID, status: 'disabled' });
    const runs = mockMethod('listAutomationRuns', { object: 'list', has_more: false, data: [{ id: ID2, status: 'running' }] });

    await run('marketing', 'automations', 'update', ID, '--status', 'enabled');
    await run('marketing', 'automations', 'stop', ID, '--cancel-runs');
    await run('marketing', 'automations', 'runs', ID, '--status', 'running', 'failed');

    expect(update).toHaveBeenCalledWith(ID, { status: 'enabled' });
    expect(stop).toHaveBeenCalledWith(ID, { cancel_runs: true });
    expect(runs).toHaveBeenCalledWith(ID, expect.objectContaining({ status: ['running', 'failed'] }));
  });

  it('rejects --status draining on update', async () => {
    await expect(run('marketing', 'automations', 'update', ID, '--status', 'draining')).rejects.toThrow(/enabled, disabled/);
  });
});

describe('paubox marketing exports, audit-log and settings', () => {
  it('creates an export', async () => {
    const create = mockMethod('createExport', { object: 'export', id: ID, status: 'queued' });

    await run('marketing', 'exports', 'create', '--type', 'contacts', '--segment-id', ID2, '--layout', 'classic');

    expect(create).toHaveBeenCalledWith({ type: 'contacts', layout: 'classic', segment_id: ID2 });
    expect(output()).toContain(`Export ${ID} queued.`);
  });

  it('filters the audit log', async () => {
    const list = mockMethod('listAuditLog', { object: 'list', has_more: false, data: [] });

    await run('marketing', 'audit-log', 'list', '--action', 'broadcast.scheduled', '--actor-type', 'api_key', '--limit', '50');

    expect(list).toHaveBeenCalledWith(expect.objectContaining({ action: 'broadcast.scheduled', actor_type: 'api_key', limit: 50 }));
  });

  it('updates only the settings sections given', async () => {
    const update = mockMethod('updateMarketingSettings', { object: 'settings' });

    await run('marketing', 'settings', 'update', '--physical-address', '1 Main St', '--auto-pause', 'true', '--bounce-rate', '4.5');

    expect(update).toHaveBeenCalledWith({
      business: { physical_address: '1 Main St' },
      auto_pause: { enabled: true, bounce_rate: 4.5 },
    });
  });
});

describe('paubox templates', () => {
  it('creates a template', async () => {
    const create = mockMethod('createEmailTemplate', { object: 'template', id: ID });

    await run('templates', 'create', '--name', 'Welcome', '--html', '<p>Hi</p>', '--alias', 'welcome');

    expect(create).toHaveBeenCalledWith({ name: 'Welcome', alias: 'welcome', html: '<p>Hi</p>' });
  });

  it('prints the full template object returned by create under --json', async () => {
    const template = { object: 'template', id: ID, name: 'Welcome', alias: 'welcome', status: 'draft', html: '<p>Hi</p>' };
    mockMethod('createEmailTemplate', template);

    await run('--json', 'templates', 'create', '--name', 'Welcome', '--html', '<p>Hi</p>');

    expect(JSON.parse(output())).toEqual(template);
  });

  it('names the template in the create message', async () => {
    mockMethod('createEmailTemplate', { object: 'template', id: ID, name: 'Welcome', status: 'draft' });

    await run('templates', 'create', '--name', 'Welcome', '--html', '<p>Hi</p>');

    expect(output()).toContain(`Template Welcome created (draft): ${ID}`);
  });

  it('needs a body on create', async () => {
    await expect(run('templates', 'create', '--name', 'Welcome')).rejects.toThrow(/--html or --html-file/);
  });

  it('publishes, renders a draft and reverts', async () => {
    const publish = mockMethod('publishEmailTemplate', { object: 'template', id: ID, current_version: 3 });
    const render = mockMethod('renderEmailTemplate', { object: 'rendered_template', subject: 'Hi' });
    const revert = mockMethod('revertEmailTemplate', { object: 'template', id: ID });

    await run('templates', 'publish', 'welcome');
    await run('templates', 'render', 'welcome', '--draft', '--variables', '{"name":"Jane"}');
    await run('templates', 'revert', 'welcome', ID2);

    expect(publish).toHaveBeenCalledWith('welcome');
    expect(render).toHaveBeenCalledWith('welcome', { variables: { name: 'Jane' }, version: 'draft' });
    expect(revert).toHaveBeenCalledWith('welcome', ID2);
    expect(output()).toContain(`Template ${ID} published (version 3).`);
  });

  it('manages folders', async () => {
    const create = mockMethod('createTemplateFolder', { object: 'template_folder', id: ID, name: 'Onboarding' });
    const list = mockMethod('listTemplateFolders', { object: 'list', has_more: false, data: [{ id: ID, name: 'Onboarding' }] });

    await run('templates', 'folders', 'create', '--name', 'Onboarding');
    await run('templates', 'folders', 'list');

    expect(create).toHaveBeenCalledWith('Onboarding');
    expect(output()).toContain(`Template folder Onboarding created: ${ID}`);
    expect(list).toHaveBeenCalled();
    expect(output()).toContain('Onboarding');
  });
});

describe('paubox suppressions', () => {
  it('lists with filters', async () => {
    const list = mockMethod('listSuppressions', { object: 'list', has_more: false, data: [{ id: ID, email: 'a@example.com', reason: 'manual' }] });

    await run('suppressions', 'list', '--reason', 'manual');

    expect(list).toHaveBeenCalledWith(expect.objectContaining({ reason: 'manual', origin: undefined }));
    expect(output()).toContain('a@example.com');
  });

  it('adds and removes in batches', async () => {
    const add = mockMethod('addSuppressions', { data: [{ object: 'suppression', id: ID }, { object: 'suppression', id: ID2 }] });
    const remove = mockMethod('removeSuppressions', { data: [{ object: 'suppression', id: ID, deleted: true }] });

    await run('suppressions', 'batch-add', 'a@example.com', 'b@example.com');
    await run('suppressions', 'batch-remove', '--ids', ID);

    expect(add).toHaveBeenCalledWith(['a@example.com', 'b@example.com']);
    expect(remove).toHaveBeenCalledWith({ ids: [ID] });
    expect(output()).toContain('2 address(es) suppressed.');
    expect(output()).toContain('1 suppression(s) removed.');
  });

  it('needs exactly one of --emails or --ids to batch-remove', async () => {
    await expect(run('suppressions', 'batch-remove')).rejects.toThrow(/exactly one of --emails or --ids/);
  });

  it('removes one suppression by email', async () => {
    const remove = mockMethod('deleteSuppression', { object: 'suppression', id: ID, deleted: true });

    await run('--json', 'suppressions', 'delete', 'a@example.com');

    expect(remove).toHaveBeenCalledWith('a@example.com');
    expect(JSON.parse(output())).toEqual({ object: 'suppression', id: ID, deleted: true });
  });
});
