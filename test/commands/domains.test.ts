import { createProgram } from '../../src/index';
import * as credentials from '../../src/lib/credentials';
import { PauboxApiClient } from '../../src/lib/api';

jest.mock('../../src/lib/credentials');
jest.mock('../../src/lib/api');

const mockCredentials = credentials as jest.Mocked<typeof credentials>;
const MockPauboxApiClient = PauboxApiClient as jest.MockedClass<typeof PauboxApiClient>;

beforeEach(() => {
  jest.clearAllMocks();
  mockCredentials.loadCredentials.mockResolvedValue({ apiKey: 'k' });
});

function captureStdout(): jest.SpyInstance {
  return jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
}

function collectOutput(spy: jest.SpyInstance): string {
  return spy.mock.calls.map((c: unknown[]) => c[0]).join('');
}

async function run(...args: string[]): Promise<string> {
  const spy = captureStdout();
  try {
    await createProgram().parseAsync(['node', 'paubox', ...args]);
    return collectOutput(spy);
  } finally {
    spy.mockRestore();
  }
}

function domain(overrides: Record<string, unknown> = {}) {
  return {
    id: 1000560,
    name: 'mail.example.com',
    status: 'pending',
    failure_reason: null,
    created_at: 'Tue, 08 Dec 2026 18:17:31 +0000',
    dns_records: [
      {
        purpose: 'dkim',
        type: 'TXT',
        name: 'paubox._domainkey.mail.example.com',
        value: 'v=DKIM1; k=rsa; p=KEY',
        ttl: 'Auto',
        required: true,
        status: 'pending',
        failure_reason: 'record_not_found',
        observed: [],
      },
      {
        purpose: 'spf',
        type: 'TXT',
        name: 'mail.example.com',
        value: 'v=spf1 include:_spf.google.com include:_spf.paubox.com ~all',
        ttl: 'Auto',
        required: true,
        status: 'pending',
        failure_reason: 'spf_missing_include',
        observed: ['v=spf1 include:_spf.google.com ~all'],
      },
      {
        purpose: 'dmarc',
        type: 'TXT',
        name: '_dmarc.mail.example.com',
        value: 'v=DMARC1; p=none;',
        ttl: 'Auto',
        required: false,
        status: 'not_started',
        failure_reason: null,
        observed: [],
      },
    ],
    ...overrides,
  };
}

describe('paubox domains list', () => {
  it('throws AuthError when not authenticated', async () => {
    mockCredentials.loadCredentials.mockResolvedValue(null);
    await expect(run('domains', 'list')).rejects.toThrow(/No Paubox API key is stored/);
  });

  it('prints a table of domains with their status', async () => {
    MockPauboxApiClient.prototype.listDomains = jest.fn().mockResolvedValue({
      data: [domain(), domain({ id: 8, name: 'old.example.com', status: 'failed', failure_reason: 'records_missing' })],
    });

    const output = await run('domains', 'list');

    expect(output).toContain('mail.example.com');
    expect(output).toContain('pending');
    expect(output).toContain('failed (records_missing)');
  });

  it('says how to add one when there are none', async () => {
    MockPauboxApiClient.prototype.listDomains = jest.fn().mockResolvedValue({ data: [] });
    expect(await run('domains', 'list')).toContain('paubox domains add <name>');
  });

  it('outputs JSON with --json', async () => {
    const data = { data: [domain()] };
    MockPauboxApiClient.prototype.listDomains = jest.fn().mockResolvedValue(data);
    expect(JSON.parse(await run('--json', 'domains', 'list'))).toEqual(data);
  });
});

describe('paubox domains add', () => {
  it('adds the domain and shows the records to publish', async () => {
    MockPauboxApiClient.prototype.addDomain = jest
      .fn()
      .mockResolvedValue({ created: true, data: domain({ status: 'not_started' }) });

    const output = await run('domains', 'add', 'mail.example.com');

    expect(MockPauboxApiClient.prototype.addDomain).toHaveBeenCalledWith('mail.example.com');
    expect(output).toContain('Domain added: mail.example.com (1000560)');
    expect(output).toContain('TXT paubox._domainkey.mail.example.com');
    expect(output).toContain('v=DKIM1; k=rsa; p=KEY');
    expect(output).toContain('DMARC (recommended)');
    expect(output).toContain('paubox domains verify 1000560');
  });

  it('says when the domain was already on the account', async () => {
    MockPauboxApiClient.prototype.addDomain = jest.fn().mockResolvedValue({ created: false, data: domain() });
    expect(await run('domains', 'add', 'mail.example.com')).toContain(
      'mail.example.com is already on this account (1000560)',
    );
  });

  it('outputs JSON with --json, including whether it was new', async () => {
    const result = { created: true, data: domain() };
    MockPauboxApiClient.prototype.addDomain = jest.fn().mockResolvedValue(result);
    expect(JSON.parse(await run('--json', 'domains', 'add', 'mail.example.com'))).toEqual(result);
  });
});

describe('paubox domains get', () => {
  it('shows each record with why it failed and what DNS held', async () => {
    MockPauboxApiClient.prototype.getDomain = jest.fn().mockResolvedValue({ data: domain() });

    const output = await run('domains', 'get', '1000560');

    expect(MockPauboxApiClient.prototype.getDomain).toHaveBeenCalledWith('1000560');
    expect(output).toContain('Status:  pending');
    expect(output).toContain('DKIM: pending (record_not_found)');
    expect(output).toContain('SPF: pending (spf_missing_include)');
    expect(output).toContain('Found in DNS: v=spf1 include:_spf.google.com ~all');
  });

  it('strips control characters from values that came from DNS', async () => {
    const tampered = domain();
    tampered.dns_records[1].observed = ['v=spf1 \u001b[2Jinclude:evil.com ~all'];
    MockPauboxApiClient.prototype.getDomain = jest.fn().mockResolvedValue({ data: tampered });

    const output = await run('domains', 'get', '1000560');

    expect(output).not.toContain('\u001b');
    expect(output).toContain('Found in DNS: v=spf1  [2Jinclude:evil.com ~all');
  });
});

describe('paubox domains verify', () => {
  it('starts verification and says how to see the result', async () => {
    MockPauboxApiClient.prototype.verifyDomain = jest.fn().mockResolvedValue({ data: domain() });

    const output = await run('domains', 'verify', '1000560');

    expect(MockPauboxApiClient.prototype.verifyDomain).toHaveBeenCalledWith('1000560');
    expect(output).toContain('Verification started for mail.example.com.');
    expect(output).toContain('paubox domains get 1000560');
  });
});

describe('paubox domains delete', () => {
  it('deletes the domain', async () => {
    MockPauboxApiClient.prototype.deleteDomain = jest.fn().mockResolvedValue(undefined);

    const output = await run('domains', 'delete', '1000560');

    expect(MockPauboxApiClient.prototype.deleteDomain).toHaveBeenCalledWith('1000560');
    expect(output).toContain('Domain 1000560 deleted.');
  });

  it('outputs JSON with --json', async () => {
    MockPauboxApiClient.prototype.deleteDomain = jest.fn().mockResolvedValue(undefined);
    expect(JSON.parse(await run('--json', 'domains', 'delete', '1000560'))).toEqual({ status: 'ok', id: '1000560' });
  });
});
