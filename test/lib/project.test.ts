import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ValidationError } from '../../src/lib/errors';
import { loadProject, projectFromRemote, renderProject, slugify, writeProject } from '../../src/lib/project/files';
import { buildPlan, serializePlan } from '../../src/lib/project/plan';
import type { ProjectClients, RemoteState } from '../../src/lib/project/remote';
import { parseProject } from '../../src/lib/project/schema';
import type { FormRecord, SendingDomain, WebhookSubscription } from '../../src/types';

const HOOK_ID = '11111111-2222-3333-4444-555555555555';
const OTHER_HOOK_ID = '99999999-2222-3333-4444-555555555555';

function domain(overrides: Partial<SendingDomain> = {}): SendingDomain {
  return {
    id: 7,
    name: 'mail.example.com',
    status: 'verified',
    failure_reason: null,
    created_at: '',
    dns_records: [
      {
        purpose: 'dkim',
        type: 'TXT',
        name: 'paubox._domainkey.mail.example.com',
        value: 'v=DKIM1; p=KEY',
        ttl: 'Auto',
        required: true,
        status: 'verified',
        failure_reason: null,
        observed: [],
      },
    ],
    ...overrides,
  };
}

function hook(overrides: Partial<WebhookSubscription> = {}): WebhookSubscription {
  return {
    id: HOOK_ID,
    target_url: 'https://hooks.example.com/paubox',
    status: 'active',
    events: ['api_mail_log_delivered', 'forms.submission.created'],
    created_at: '',
    updated_at: '',
    ...overrides,
  };
}

function form(overrides: Partial<FormRecord> = {}): FormRecord {
  return {
    id: 'form-1',
    title: 'Patient Intake',
    description: 'New patients',
    form_html: null,
    form_json: { fields: [{ name: 'first_name' }] },
    form_css: null,
    vanity_url: null,
    version: 1,
    active: true,
    customer_id: 42,
    old_form_id: null,
    created_at: '',
    updated_at: '',
    recipient: 'intake@example.com',
    signable: false,
    signature_confirmation_label: null,
    submission_count: 0,
    type: null,
    subscription_list_id: null,
    deleted: false,
    archived: false,
    ...overrides,
  };
}

function remoteState(overrides: Partial<RemoteState> = {}): RemoteState {
  return {
    domains: [domain()],
    webhooks: [hook()],
    receiving: [{ domain: { id: 3, domain: 'acme.inbound.paubox.com' }, mailboxes: [{ id: 9, name: 'intake' }] }],
    templates: [{ id: 5, name: 'welcome', body: 'Hello {{name}}' }],
    forms: [form()],
    skipped: [],
    ...overrides,
  };
}

function fakeClients() {
  const email = {
    addDomain: jest.fn().mockResolvedValue({ created: true, data: domain({ id: 8, name: 'new.example.com' }) }),
    verifyDomain: jest.fn().mockResolvedValue({ data: domain() }),
    deleteDomain: jest.fn().mockResolvedValue(undefined),
    createReceivingDomain: jest.fn().mockResolvedValue({ data: { id: 4, domain: 'new.inbound.paubox.com' } }),
    createMailbox: jest.fn().mockResolvedValue({ data: { id: 10, name: 'x' } }),
    deleteMailbox: jest.fn().mockResolvedValue(undefined),
    deleteReceivingDomain: jest.fn().mockResolvedValue(undefined),
    createTemplate: jest.fn().mockResolvedValue({ id: 6, name: 'n', body: 'b' }),
    updateTemplate: jest.fn().mockResolvedValue({ id: 5, name: 'welcome', body: 'b' }),
    deleteTemplate: jest.fn().mockResolvedValue(undefined),
  };
  const webhooks = {
    createSubscription: jest.fn().mockResolvedValue({ ...hook({ id: OTHER_HOOK_ID }), signing_secret: 'whsec_1' }),
    updateSubscription: jest.fn().mockResolvedValue(hook()),
    deleteSubscription: jest.fn().mockResolvedValue(undefined),
  };
  const forms = {
    createForm: jest.fn().mockResolvedValue({ id: 'form-2' }),
    updateForm: jest.fn().mockResolvedValue(undefined),
    archiveForm: jest.fn().mockResolvedValue(undefined),
  };
  return { email, webhooks, forms, clients: { email, webhooks, forms } as unknown as ProjectClients };
}

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paubox-project-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Pull the remote state into a temp project, then load it back from disk. */
function pulledProject(remote = remoteState()) {
  const file = path.join(dir, 'paubox.toml');
  writeProject(file, projectFromRemote(remote));
  return { file, project: loadProject(file) };
}

describe('parseProject', () => {
  it('requires version = 1', () => {
    expect(() => parseProject('')).toThrow(/version/);
  });

  it('collects every problem in one pass', () => {
    const text = `
version = 1
[[webhooks]]
url = "http://insecure.example.com"
evnets = ["x"]

[[receiving]]
[[receiving.mailboxes]]
name = "intake"
password = "hunter2"
`;
    let error: ValidationError | undefined;
    try {
      parseProject(text);
    } catch (err) {
      error = err as ValidationError;
    }
    expect(error).toBeInstanceOf(ValidationError);
    expect(error?.problems).toEqual(
      expect.arrayContaining([
        expect.stringContaining('webhooks[0].evnets: unknown key'),
        expect.stringContaining('webhooks[0].events: is required'),
        expect.stringContaining('webhooks[0].url: must be an https URL'),
        expect.stringContaining('receiving[0]: needs `domain`'),
        expect.stringContaining('never a literal password'),
      ]),
    );
  });

  it('reports invalid TOML as a validation error', () => {
    expect(() => parseProject('version = ')).toThrow(/not valid TOML/);
  });

  it('keeps absent sections absent, so they stay unmanaged', () => {
    const config = parseProject('version = 1\nwebhooks = []\n');
    expect(config.webhooks).toEqual([]);
    expect(config.domains).toBeUndefined();
  });
});

describe('pull', () => {
  it('writes a file that parses back and round-trips with no changes', () => {
    const { project } = pulledProject();
    expect(project.config.domains?.[0].dns?.[0].purpose).toBe('dkim');
    expect(project.config.project?.forms_customer_id).toBe(42);
    expect(project.templateBodies.get(0)).toBe('Hello {{name}}');
    expect(fs.existsSync(path.join(dir, 'paubox/templates/welcome.hbs'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'paubox/forms/patient-intake.json'))).toBe(true);

    const plan = buildPlan(project, remoteState(), fakeClients().clients, { prune: true, env: {} });
    expect(serializePlan(plan)).toMatchObject({ changes: [], unmanaged: [], errors: [] });
  });

  it('keeps sections it could not read, and the paths the user chose', () => {
    const previous = parseProject(`
version = 1
[[forms]]
id = "form-1"
title = "Patient Intake"
schema = "my/forms/intake.json"
`);
    const pulled = projectFromRemote(
      remoteState({ forms: undefined, skipped: [{ section: 'forms', reason: 'no key' }] }),
      previous,
    );
    expect(pulled.config.forms).toEqual(previous.forms);

    const again = projectFromRemote(remoteState(), previous);
    expect(again.config.forms?.[0].schema).toBe('my/forms/intake.json');
  });

  it('renders sections in a fixed order with a header', () => {
    const text = renderProject(projectFromRemote(remoteState()).config);
    expect(text.startsWith('# paubox.toml')).toBe(true);
    const order = ['[[domains]]', '[[webhooks]]', '[[receiving]]', '[[templates]]', '[[forms]]'].map((s) =>
      text.indexOf(s),
    );
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it('slugifies names into safe file names', () => {
    expect(slugify('Patient Intake (v2)', 'x')).toBe('patient-intake-v2');
    expect(slugify('../../etc', 'x')).toBe('etc');
    expect(slugify('***', 'fallback')).toBe('fallback');
  });
});

describe('buildPlan', () => {
  function edit(file: string, from: string | RegExp, to: string): void {
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(from, to));
  }

  it('plans creates and updates from edits, and applies them', async () => {
    const { file } = pulledProject();
    edit(file, '"forms.submission.created"', '"email.inbound.received"');
    fs.appendFileSync(
      file,
      '\n[[webhooks]]\nurl = "https://new.example.com/hook"\nevents = ["api_mail_log_opened"]\n' +
        '\n[[templates]]\nname = "reminder"\nfile = "paubox/templates/welcome.hbs"\n',
    );
    fs.writeFileSync(path.join(dir, 'paubox/templates/welcome.hbs'), 'Hi {{name}}');
    edit(file, 'title = "Patient Intake"', 'title = "Patient Intake v2"');

    const fakes = fakeClients();
    const plan = buildPlan(loadProject(file), remoteState(), fakes.clients, { prune: false, env: {} });
    const summary = plan.changes.map((c) => `${c.action} ${c.section} ${c.target}`);
    expect(summary).toEqual([
      'create webhooks https://new.example.com/hook',
      'create templates reminder',
      'update webhooks https://hooks.example.com/paubox',
      'update templates welcome (5)',
      'update forms Patient Intake v2',
    ]);

    const results = [];
    for (const change of plan.changes) results.push(await change.apply());
    expect(fakes.webhooks.createSubscription).toHaveBeenCalledWith({
      target_url: 'https://new.example.com/hook',
      events: ['api_mail_log_opened'],
    });
    expect(results[0]?.notes?.[0]).toContain('whsec_1');
    expect(fakes.webhooks.updateSubscription).toHaveBeenCalledWith(HOOK_ID, {
      events: ['api_mail_log_delivered', 'email.inbound.received'],
    });
    expect(fakes.email.updateTemplate).toHaveBeenCalledWith(5, { name: 'welcome', body: 'Hi {{name}}' });
    expect(fakes.forms.updateForm).toHaveBeenCalledWith('form-1', { title: 'Patient Intake v2' });
  });

  it('lists remote-only resources as unmanaged, and deletes them only with prune', async () => {
    const { project } = pulledProject(remoteState({ webhooks: [] }));
    const remote = remoteState({ webhooks: [hook()] });

    const kept = buildPlan(project, remote, fakeClients().clients, { prune: false, env: {} });
    expect(kept.changes).toEqual([]);
    expect(kept.unmanaged).toEqual([{ section: 'webhooks', target: 'https://hooks.example.com/paubox' }]);

    const fakes = fakeClients();
    const pruned = buildPlan(project, remote, fakes.clients, { prune: true, env: {} });
    expect(pruned.changes).toHaveLength(1);
    expect(pruned.changes[0]).toMatchObject({ action: 'delete', destructive: true });
    await pruned.changes[0].apply();
    expect(fakes.webhooks.deleteSubscription).toHaveBeenCalledWith(HOOK_ID);
  });

  it('never touches a section the file leaves out', () => {
    const file = path.join(dir, 'paubox.toml');
    fs.writeFileSync(file, 'version = 1\ntemplates = []\n');
    const plan = buildPlan(loadProject(file), remoteState(), fakeClients().clients, { prune: true, env: {} });
    expect(plan.changes.map((c) => c.section)).toEqual(['templates']);
  });

  it('asks Paubox to verify an unverified domain and warns on DNS drift', async () => {
    const { project } = pulledProject();
    const unverified = domain({
      status: 'pending',
      dns_records: [{ ...domain().dns_records[0], value: 'v=DKIM1; p=ROTATED', status: 'pending', failure_reason: 'record_not_found' }],
    });
    const fakes = fakeClients();
    const plan = buildPlan(project, remoteState({ domains: [unverified] }), fakes.clients, { prune: false, env: {} });
    expect(plan.changes[0]).toMatchObject({ action: 'verify', target: 'mail.example.com' });
    expect(plan.changes[0].details).toContain('DKIM TXT paubox._domainkey.mail.example.com: record_not_found');
    expect(plan.warnings[0]).toMatch(/different DNS records/);
    await plan.changes[0].apply();
    expect(fakes.email.verifyDomain).toHaveBeenCalledWith('7');
  });

  it('resolves mailbox passwords from the environment, and blocks the push when one is missing', async () => {
    const { file } = pulledProject();
    edit(file, /name = "intake"\n/, 'name = "intake"\n\n[[receiving.mailboxes]]\nname = "billing"\npassword = "env(BILLING_PW)"\n');

    const missing = buildPlan(loadProject(file), remoteState(), fakeClients().clients, { prune: false, env: {} });
    expect(missing.errors).toEqual([expect.stringContaining('BILLING_PW is not set')]);

    const fakes = fakeClients();
    const plan = buildPlan(loadProject(file), remoteState(), fakes.clients, { prune: false, env: { BILLING_PW: 's3cret' } });
    expect(plan.errors).toEqual([]);
    expect(plan.changes.map((c) => c.target)).toEqual(['billing@acme.inbound.paubox.com']);
    await plan.changes[0].apply();
    expect(fakes.email.createMailbox).toHaveBeenCalledWith('3', { name: 'billing', password: 's3cret' });
    expect(JSON.stringify(serializePlan(plan))).not.toContain('s3cret');
  });

  it('errors when the file names ids the account does not have', () => {
    const { project } = pulledProject();
    const plan = buildPlan(project, remoteState({ webhooks: [], forms: [] }), fakeClients().clients, {
      prune: false,
      env: {},
    });
    expect(plan.errors).toEqual([
      expect.stringContaining(`no subscription ${HOOK_ID}`),
      expect.stringContaining('no active form form-1'),
    ]);
  });

  it('adopts an existing subscription by URL when the entry has no id', () => {
    const file = path.join(dir, 'paubox.toml');
    fs.writeFileSync(
      file,
      'version = 1\n[[webhooks]]\nurl = "https://hooks.example.com/paubox"\n' +
        'events = ["forms.submission.created", "api_mail_log_delivered"]\n',
    );
    const plan = buildPlan(loadProject(file), remoteState(), fakeClients().clients, { prune: true, env: {} });
    expect(plan.changes).toEqual([]);
  });

  it('needs a customer id to create a form', () => {
    const file = path.join(dir, 'paubox.toml');
    fs.mkdirSync(path.join(dir, 'f'));
    fs.writeFileSync(path.join(dir, 'f/new.json'), '{"fields":[]}');
    fs.writeFileSync(file, 'version = 1\n[[forms]]\ntitle = "New"\nschema = "f/new.json"\n');
    const plan = buildPlan(loadProject(file), remoteState({ forms: [] }), fakeClients().clients, { prune: false, env: {} });
    expect(plan.errors).toEqual([expect.stringContaining('forms_customer_id')]);
  });
});

describe('loadProject', () => {
  it('reports unreadable and malformed referenced files together', () => {
    const file = path.join(dir, 'paubox.toml');
    fs.writeFileSync(path.join(dir, 'bad.json'), '{nope');
    fs.writeFileSync(
      file,
      'version = 1\n[[templates]]\nname = "a"\nfile = "missing.hbs"\n' +
        '[[forms]]\ntitle = "b"\nschema = "bad.json"\n',
    );
    try {
      loadProject(file);
      throw new Error('expected a throw');
    } catch (err) {
      expect((err as ValidationError).problems).toEqual([
        'templates[0].file: cannot read missing.hbs',
        expect.stringContaining('forms[0].schema: bad.json is not valid JSON'),
      ]);
    }
  });
});

describe('templates with repeated names (seen on staging)', () => {
  const dupes = [
    { id: 11, name: 'secure_message_template', body: 'one' },
    { id: 12, name: 'secure_message_template', body: 'two' },
    { id: 13, name: 'secure_message_template', body: 'three' },
  ];

  it('pulls every one to its own file, keyed by id, and round-trips with no changes', () => {
    const { file, project } = pulledProject(remoteState({ templates: dupes }));
    expect(project.config.templates).toEqual([
      { id: 11, name: 'secure_message_template', file: 'paubox/templates/secure-message-template.hbs' },
      { id: 12, name: 'secure_message_template', file: 'paubox/templates/secure-message-template-2.hbs' },
      { id: 13, name: 'secure_message_template', file: 'paubox/templates/secure-message-template-3.hbs' },
    ]);
    expect([0, 1, 2].map((i) => project.templateBodies.get(i))).toEqual(['one', 'two', 'three']);

    const plan = buildPlan(loadProject(file), remoteState({ templates: dupes }), fakeClients().clients, {
      prune: true,
      env: {},
    });
    expect(serializePlan(plan)).toMatchObject({ changes: [], unmanaged: [], errors: [] });
  });

  it('updates only the one whose file changed, by id', async () => {
    const { file } = pulledProject(remoteState({ templates: dupes }));
    fs.writeFileSync(path.join(dir, 'paubox/templates/secure-message-template-2.hbs'), 'TWO');
    const fakes = fakeClients();
    const plan = buildPlan(loadProject(file), remoteState({ templates: dupes }), fakes.clients, { prune: false, env: {} });
    expect(plan.changes.map((c) => c.target)).toEqual(['secure_message_template (12)']);
    await plan.changes[0].apply();
    expect(fakes.email.updateTemplate).toHaveBeenCalledWith(12, { name: 'secure_message_template', body: 'TWO' });
  });

  it('renames a template in place when its name changes', () => {
    const { file } = pulledProject();
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('name = "welcome"', 'name = "welcome-v2"'));
    const plan = buildPlan(loadProject(file), remoteState(), fakeClients().clients, { prune: true, env: {} });
    expect(plan.changes).toEqual([
      expect.objectContaining({ action: 'update', details: ['name: "welcome" → "welcome-v2"'] }),
    ]);
  });

  it('refuses to guess which of several same-named templates an id-less entry means', () => {
    const file = path.join(dir, 'paubox.toml');
    fs.writeFileSync(path.join(dir, 'b.hbs'), 'x');
    fs.writeFileSync(file, 'version = 1\n[[templates]]\nname = "secure_message_template"\nfile = "b.hbs"\n');
    const plan = buildPlan(loadProject(file), remoteState({ templates: dupes }), fakeClients().clients, {
      prune: false,
      env: {},
    });
    expect(plan.errors).toEqual([expect.stringContaining('3 templates on this account are named "secure_message_template" (ids 11, 12, 13)')]);
  });

  it('errors on an id the account does not have, and on duplicate ids', () => {
    const { file } = pulledProject();
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('id = 5', 'id = 99'));
    const plan = buildPlan(loadProject(file), remoteState(), fakeClients().clients, { prune: false, env: {} });
    expect(plan.errors).toEqual([expect.stringContaining('no template 99')]);

    expect(() =>
      parseProject('version = 1\n[[templates]]\nid = 1\nname = "a"\nfile = "a"\n[[templates]]\nid = 1\nname = "b"\nfile = "b"\n'),
    ).toThrow(/templates: duplicate id "1"/);
    expect(() =>
      parseProject('version = 1\n[[templates]]\nname = "a"\nfile = "a"\n[[templates]]\nname = "a"\nfile = "b"\n'),
    ).not.toThrow();
  });
});
