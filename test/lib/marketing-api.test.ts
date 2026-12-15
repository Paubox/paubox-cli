import { PauboxApiClient } from '../../src/lib/api';
import { ApiError, AuthError, ValidationError } from '../../src/lib/errors';
import { fakeResponse } from '../helpers/fake-response';

const BASE = 'https://api.paubox.com/v1/email';
const ID = '0192f0c4-0000-7000-8000-000000000001';
const ID2 = '0192f0c4-0000-7000-8000-000000000002';

function clientWith(status: number, body: unknown): { client: PauboxApiClient; fetchFn: jest.Mock } {
  const fetchFn = jest.fn().mockResolvedValue(fakeResponse(status, body as object));
  return { client: new PauboxApiClient({ apiKey: 'testapikey' }, fetchFn as unknown as typeof fetch), fetchFn };
}

type Case = [string, unknown[], string, string, unknown?];

const CASES: Case[] = [
  ['listContacts', [{ limit: 10 }], 'GET', '/contacts?limit=10'],
  ['createContact', [{ email: 'jane@example.com' }], 'POST', '/contacts', { email: 'jane@example.com' }],
  ['getContact', ['jane@example.com'], 'GET', '/contacts/jane%40example.com'],
  ['updateContact', [ID, { first_name: 'Jane' }], 'PATCH', `/contacts/${ID}`, { first_name: 'Jane' }],
  ['deleteContact', [ID], 'DELETE', `/contacts/${ID}`],
  ['restoreContact', [ID], 'POST', `/contacts/${ID}/restore`],
  ['listContactSegments', [ID, {}], 'GET', `/contacts/${ID}/segments`],
  ['addContactToSegment', [ID, ID2], 'POST', `/contacts/${ID}/segments/${ID2}`],
  ['removeContactFromSegment', [ID, ID2], 'DELETE', `/contacts/${ID}/segments/${ID2}`],
  ['listContactTopics', [ID], 'GET', `/contacts/${ID}/topics`],
  [
    'updateContactTopics',
    [ID, [{ id: ID2, subscription: 'opt_out' }]],
    'PATCH',
    `/contacts/${ID}/topics`,
    { topics: [{ id: ID2, subscription: 'opt_out' }] },
  ],
  ['listContactActivity', [ID, { type: 'email.opened' }], 'GET', `/contacts/${ID}/activity?type=email.opened`],
  ['getContactEngagement', [ID], 'GET', `/contacts/${ID}/engagement`],
  ['listContactConsentHistory', [ID], 'GET', `/contacts/${ID}/consent-history`],
  ['listContactProperties', [], 'GET', '/contact-properties'],
  ['createContactProperty', [{ key: 'plan', type: 'string' }], 'POST', '/contact-properties', { key: 'plan', type: 'string' }],
  ['getContactProperty', [ID], 'GET', `/contact-properties/${ID}`],
  ['updateContactProperty', [ID, { label: 'Plan' }], 'PATCH', `/contact-properties/${ID}`, { label: 'Plan' }],
  ['deleteContactProperty', [ID], 'DELETE', `/contact-properties/${ID}`],
  ['listContactImports', [{ status: 'completed' }], 'GET', '/contacts/imports?status=completed'],
  [
    'createContactImport',
    [{ file_name: 'c.csv', content_type: 'text/csv', size_bytes: 10 }],
    'POST',
    '/contacts/imports',
    { file_name: 'c.csv', content_type: 'text/csv', size_bytes: 10 },
  ],
  ['getContactImport', [ID], 'GET', `/contacts/imports/${ID}`],
  ['previewContactImport', [ID], 'GET', `/contacts/imports/${ID}/preview`],
  [
    'startContactImport',
    [ID, { column_map: { email: 'Email' } }],
    'POST',
    `/contacts/imports/${ID}/start`,
    { column_map: { email: 'Email' } },
  ],
  ['listSegments', [{ type: 'static' }], 'GET', '/segments?type=static'],
  ['createSegment', [{ name: 'Pro' }], 'POST', '/segments', { name: 'Pro' }],
  ['previewSegment', [{ type: 'and', rules: [] }], 'POST', '/segments/preview', { filter: { type: 'and', rules: [] } }],
  [
    'getSegmentMetrics',
    [{ metrics: ['subscribers', 'unsubscribers'], segment_id: [ID, ID2] }],
    'GET',
    `/segments/metrics?metrics=subscribers%2Cunsubscribers&segment_id=${ID}%2C${ID2}`,
  ],
  ['getSegment', [ID], 'GET', `/segments/${ID}`],
  ['updateSegment', [ID, { name: 'Pro' }], 'PATCH', `/segments/${ID}`, { name: 'Pro' }],
  ['deleteSegment', [ID], 'DELETE', `/segments/${ID}`],
  ['listSegmentContacts', [ID], 'GET', `/segments/${ID}/contacts`],
  ['linkSegmentForm', [ID, ID2], 'POST', `/segments/${ID}/forms`, { form_id: ID2 }],
  ['unlinkSegmentForm', [ID, ID2], 'DELETE', `/segments/${ID}/forms/${ID2}`],
  ['listTopics', [], 'GET', '/topics'],
  [
    'createTopic',
    [{ name: 'News', default_subscription: 'opt_in' }],
    'POST',
    '/topics',
    { name: 'News', default_subscription: 'opt_in' },
  ],
  ['getTopic', [ID], 'GET', `/topics/${ID}`],
  ['updateTopic', [ID, { name: 'News' }], 'PATCH', `/topics/${ID}`, { name: 'News' }],
  ['deleteTopic', [ID], 'DELETE', `/topics/${ID}`],
  ['listEvents', [{ system: false }], 'GET', '/events?system=false'],
  ['createEvent', [{ name: 'plan_upgraded' }], 'POST', '/events', { name: 'plan_upgraded' }],
  [
    'sendEvent',
    [{ event: 'plan_upgraded', email: 'jane@example.com' }],
    'POST',
    '/events/send',
    { event: 'plan_upgraded', email: 'jane@example.com' },
  ],
  ['getEvent', ['plan_upgraded'], 'GET', '/events/plan_upgraded'],
  ['updateEvent', ['plan_upgraded', null], 'PATCH', '/events/plan_upgraded', { schema: null }],
  ['deleteEvent', [ID], 'DELETE', `/events/${ID}`],
  ['listBroadcasts', [{ status: 'draft' }], 'GET', '/broadcasts?status=draft'],
  ['createBroadcast', [{ subject: 'Hi' }], 'POST', '/broadcasts', { subject: 'Hi' }],
  [
    'getBroadcastMetrics',
    [{ granularity: 'daily', dimensions: ['period', 'broadcast'] }],
    'GET',
    '/broadcasts/metrics?granularity=daily&dimensions=period%2Cbroadcast',
  ],
  ['getBroadcast', [ID], 'GET', `/broadcasts/${ID}`],
  ['updateBroadcast', [ID, { subject: 'Hi' }], 'PATCH', `/broadcasts/${ID}`, { subject: 'Hi' }],
  ['deleteBroadcast', [ID], 'DELETE', `/broadcasts/${ID}`],
  ['duplicateBroadcast', [ID], 'POST', `/broadcasts/${ID}/duplicate`],
  ['getBroadcastAudience', [ID], 'GET', `/broadcasts/${ID}/audience`],
  ['previewBroadcast', [ID, { contact_id: ID2 }], 'POST', `/broadcasts/${ID}/preview`, { contact_id: ID2 }],
  ['testBroadcast', [ID, { to: ['a@example.com'] }], 'POST', `/broadcasts/${ID}/test`, { to: ['a@example.com'] }],
  [
    'sendBroadcast',
    [ID, { scheduled_at: 'in 2 hours', expected_recipients_count: 1200 }],
    'POST',
    `/broadcasts/${ID}/send`,
    { scheduled_at: 'in 2 hours', expected_recipients_count: 1200 },
  ],
  ['cancelBroadcast', [ID], 'POST', `/broadcasts/${ID}/cancel`],
  [
    'listBroadcastRecipients',
    [ID, 'opened', { email: 'jane@example.com' }],
    'GET',
    `/broadcasts/${ID}/recipients?email=jane%40example.com&type=opened`,
  ],
  ['listBroadcastClickedLinks', [ID], 'GET', `/broadcasts/${ID}/clicked-links`],
  ['listAutomations', [{ status: 'enabled' }], 'GET', '/automations?status=enabled'],
  ['createAutomation', [{ name: 'Follow-up' }], 'POST', '/automations', { name: 'Follow-up' }],
  ['getAutomationMetrics', [{ automation_id: [ID] }], 'GET', `/automations/metrics?automation_id=${ID}`],
  ['getAutomation', [ID], 'GET', `/automations/${ID}`],
  ['updateAutomation', [ID, { status: 'enabled' }], 'PATCH', `/automations/${ID}`, { status: 'enabled' }],
  ['deleteAutomation', [ID], 'DELETE', `/automations/${ID}`],
  ['duplicateAutomation', [ID], 'POST', `/automations/${ID}/duplicate`],
  ['stopAutomation', [ID, { cancel_runs: true }], 'POST', `/automations/${ID}/stop`, { cancel_runs: true }],
  [
    'listAutomationRuns',
    [ID, { status: ['running', 'failed'] }],
    'GET',
    `/automations/${ID}/runs?status=running%2Cfailed`,
  ],
  ['getAutomationRun', [ID, ID2], 'GET', `/automations/${ID}/runs/${ID2}`],
  ['listExports', [], 'GET', '/exports'],
  ['createExport', [{ type: 'contacts' }], 'POST', '/exports', { type: 'contacts' }],
  ['getExport', [ID], 'GET', `/exports/${ID}`],
  [
    'listAuditLog',
    [{ action: 'broadcast.scheduled', start_date: '2026-10-01' }],
    'GET',
    '/audit-log?action=broadcast.scheduled&start_date=2026-10-01',
  ],
  ['getMarketingSettings', [], 'GET', '/settings'],
  [
    'updateMarketingSettings',
    [{ business: { physical_address: '1 Main St' } }],
    'PATCH',
    '/settings',
    { business: { physical_address: '1 Main St' } },
  ],
  ['listEmailTemplates', [{ folder_id: ID }], 'GET', `/templates?folder_id=${ID}`],
  ['createEmailTemplate', [{ name: 'Welcome', html: '<p>Hi</p>' }], 'POST', '/templates', { name: 'Welcome', html: '<p>Hi</p>' }],
  ['getEmailTemplate', ['welcome'], 'GET', '/templates/welcome'],
  ['updateEmailTemplate', ['welcome', { subject: 'Hi' }], 'PATCH', '/templates/welcome', { subject: 'Hi' }],
  ['deleteEmailTemplate', [ID], 'DELETE', `/templates/${ID}`],
  ['publishEmailTemplate', [ID], 'POST', `/templates/${ID}/publish`],
  ['duplicateEmailTemplate', [ID], 'POST', `/templates/${ID}/duplicate`],
  ['renderEmailTemplate', [ID, { version: 'draft' }], 'POST', `/templates/${ID}/render`, { version: 'draft' }],
  ['revertEmailTemplate', [ID, ID2], 'POST', `/templates/${ID}/revert`, { version_id: ID2 }],
  ['listEmailTemplateVersions', [ID], 'GET', `/templates/${ID}/versions`],
  ['getEmailTemplateVersion', [ID, ID2], 'GET', `/templates/${ID}/versions/${ID2}`],
  ['listTemplateFolders', [], 'GET', '/template-folders'],
  ['createTemplateFolder', ['Onboarding'], 'POST', '/template-folders', { name: 'Onboarding' }],
  ['getTemplateFolder', [ID], 'GET', `/template-folders/${ID}`],
  ['updateTemplateFolder', [ID, 'Onboarding'], 'PATCH', `/template-folders/${ID}`, { name: 'Onboarding' }],
  ['deleteTemplateFolder', [ID], 'DELETE', `/template-folders/${ID}`],
  ['listSuppressions', [{ reason: 'hard_bounce' }], 'GET', '/suppressions?reason=hard_bounce'],
  ['createSuppression', [{ email: 'a@example.com' }], 'POST', '/suppressions', { email: 'a@example.com' }],
  ['getSuppression', ['a@example.com'], 'GET', '/suppressions/a%40example.com'],
  ['deleteSuppression', [ID], 'DELETE', `/suppressions/${ID}`],
  ['addSuppressions', [['a@example.com', 'b@example.com']], 'POST', '/suppressions/batch/add', { emails: ['a@example.com', 'b@example.com'] }],
  ['removeSuppressions', [{ ids: [ID] }], 'POST', '/suppressions/batch/remove', { ids: [ID] }],
];

describe('PauboxApiClient marketing', () => {
  it('covers every published operation in the customer contract', () => {
    expect(CASES).toHaveLength(97);
    expect(new Set(CASES.map(([name]) => name)).size).toBe(97);
  });

  it.each(CASES.map(([name, args, method, path, body]) => [name, args, method, path, body ?? null] as const))(
    '%s sends the right request',
    async (name, args, method, path, body) => {
      const response = { object: 'thing', id: ID };
      const { client, fetchFn } = clientWith(200, response);
      const fn = (client as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[name];

      const result = await fn.apply(client, args);

      expect(result).toEqual(response);
      const [url, init] = fetchFn.mock.calls[0];
      expect(url).toBe(`${BASE}${path}`);
      expect(init.method).toBe(method);
      expect(init.headers.Authorization).toBe('Token token=testapikey');
      if (body === null) {
        expect(init.body).toBeUndefined();
      } else {
        expect(init.headers['Content-Type']).toBe('application/json');
        expect(JSON.parse(init.body)).toEqual(body);
      }
    },
  );

  it('sends paging params and comma-joins array params', async () => {
    const list = { object: 'list', has_more: true, data: [{ id: ID }] };
    const { client, fetchFn } = clientWith(200, list);

    const result = await client.listContacts({
      limit: 100,
      after: ID,
      status: ['subscribed', 'deleted'],
      search: undefined,
    });

    expect(result).toEqual(list);
    expect(fetchFn.mock.calls[0][0]).toBe(`${BASE}/contacts?limit=100&after=${ID}&status=subscribed%2Cdeleted`);
  });

  it('returns the delete envelope', async () => {
    const deleted = { object: 'topic', id: ID, deleted: true };
    const { client } = clientWith(200, deleted);

    await expect(client.deleteTopic(ID)).resolves.toEqual(deleted);
  });

  it('uploads a one-call import as multipart without a JSON content type', async () => {
    const { client, fetchFn } = clientWith(201, { object: 'contact_import', id: ID, status: 'queued' });
    const form = new FormData();
    form.append('file', new Blob(['email\na@example.com\n'], { type: 'text/csv' }), 'contacts.csv');

    await client.createContactImport(form);

    const init = fetchFn.mock.calls[0][1];
    expect(init.body).toBe(form);
    expect(init.headers['Content-Type']).toBeUndefined();
  });

  it('maps a marketing error envelope onto ApiError, keeping its name', async () => {
    const { client } = clientWith(409, { statusCode: 409, name: 'conflict', message: 'a topic named News already exists' });

    const err = await client.createTopic({ name: 'News' }).catch((e: unknown) => e as ApiError);

    expect(err).toBeInstanceOf(ApiError);
    expect(err.statusCode).toBe(409);
    expect(err.apiName).toBe('conflict');
    expect(err.message).toBe('Create topic failed (409 Conflict): a topic named News already exists');
  });

  it('adds a resource hint to a 404', async () => {
    const { client } = clientWith(404, { statusCode: 404, name: 'not_found', message: 'contact not found' });

    await expect(client.getContact('nobody@example.com')).rejects.toMatchObject({
      statusCode: 404,
      apiName: 'not_found',
      suggestion: expect.stringContaining('paubox marketing contacts list'),
    });
  });

  it('maps 401 missing_api_key and 403 invalid_api_key to AuthError', async () => {
    const missing = clientWith(401, { statusCode: 401, name: 'missing_api_key', message: 'missing API key' });
    await expect(missing.client.listSegments()).rejects.toThrow(AuthError);

    const invalid = clientWith(403, { statusCode: 403, name: 'invalid_api_key', message: 'invalid API key' });
    await expect(invalid.client.listSegments()).rejects.toMatchObject({ kind: 'auth', apiName: 'invalid_api_key' });
  });

  it('maps the real 403 invalid_api_key body from a marketing resource', async () => {
    const { client } = clientWith(403, { statusCode: 403, name: 'invalid_api_key', message: 'API key is invalid' });

    const err = (await client.listContacts().catch((e: unknown) => e)) as AuthError;

    expect(err).toBeInstanceOf(AuthError);
    expect(err.message).toBe('List contacts failed (403 Forbidden): API key is invalid');
    expect(err.toJson().error).toMatchObject({ type: 'auth', status: 403, name: 'invalid_api_key' });
    expect(err.toJson().error).not.toHaveProperty('details');
  });

  it.each([
    ['listEmailTemplates', []],
    ['createTemplateFolder', ['Onboarding']],
    ['listSuppressions', []],
  ] as [string, unknown[]][])('maps the real 401 errors[] body from %s, falling back to title, details and code', async (name, args) => {
    const body = {
      errors: [
        {
          code: 401,
          details: 'Access token is missing or does not match endpoint username',
          title: 'Invalid Access Token',
        },
      ],
    };
    const { client } = clientWith(401, body);
    const fn = (client as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[name];

    const err = (await fn.apply(client, args).catch((e: unknown) => e)) as AuthError;

    expect(err).toBeInstanceOf(AuthError);
    expect(err.message).toBe(
      'The Paubox API key was rejected: Access token is missing or does not match endpoint username',
    );
    expect(err.apiName).toBe('Invalid Access Token');
    expect(err.toJson().error).toMatchObject({
      type: 'auth',
      status: 401,
      name: 'Invalid Access Token',
      details: 'Access token is missing or does not match endpoint username',
      code: 401,
    });
  });

  it('returns full objects from template, folder, suppression, export and import creates', async () => {
    const template = { object: 'template', id: ID, name: 'Welcome', alias: 'welcome', status: 'draft', html: '<p>Hi</p>' };
    await expect(clientWith(201, template).client.createEmailTemplate({ name: 'Welcome' })).resolves.toEqual(template);

    const folder = { object: 'template_folder', id: ID, name: 'Onboarding', created_at: 'x', updated_at: 'x' };
    await expect(clientWith(201, folder).client.createTemplateFolder('Onboarding')).resolves.toEqual(folder);

    const suppression = { object: 'suppression', id: ID, email: 'a@example.com', reason: 'manual', origin: 'manual' };
    await expect(clientWith(201, suppression).client.createSuppression({ email: 'a@example.com' })).resolves.toEqual(
      suppression,
    );

    const exp = { object: 'export', id: ID, type: 'contacts', layout: 'standard', status: 'queued', created_at: 'x' };
    await expect(clientWith(202, exp).client.createExport({ type: 'contacts' })).resolves.toEqual(exp);

    const imp = { object: 'contact_import', id: ID, status: 'awaiting_upload', upload: { url: 'https://u', method: 'PUT' } };
    await expect(clientWith(201, imp).client.createContactImport({ file_name: 'c.csv' })).resolves.toEqual(imp);
  });

  it.each([
    ['removeContactFromSegment', ['c1', '..']],
    ['removeContactFromSegment', ['c1', '.']],
    ['unlinkSegmentForm', ['s', '..']],
    ['getContact', ['']],
    ['deleteSegment', ['..']],
    ['getEmailTemplate', ['.']],
    ['deleteSuppression', ['..']],
    ['cancelScheduledMessage', ['..']],
    ['deleteDomain', ['..']],
  ] as [string, unknown[]][])('%s rejects %j before sending anything', async (name, args) => {
    const { client, fetchFn } = clientWith(200, {});
    const fn = (client as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[name];

    await expect(fn.apply(client, args)).rejects.toThrow(ValidationError);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('percent-encodes spaces and slashes in path segments as %20 and %2F', async () => {
    const { client, fetchFn } = clientWith(200, {});

    await client.getEvent('plan upgraded/v2');

    expect(fetchFn.mock.calls[0][0]).toBe(`${BASE}/events/plan%20upgraded%2Fv2`);
  });

  it('refuses to send without a stored Email API key', async () => {
    const fetchFn = jest.fn();
    const client = new PauboxApiClient({ apiKey: '' }, fetchFn as unknown as typeof fetch);

    await expect(client.listTopics()).rejects.toThrow(/No Paubox API key is stored/);
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
