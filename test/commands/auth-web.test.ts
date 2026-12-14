// `paubox auth login --web` and `auth logout` end to end: the real loopback
// server and HTTP client against a fake IAM, with only the browser and the
// keychain stubbed.
import { spawn } from 'child_process';
import { createHash } from 'crypto';
import { createServer, type IncomingHttpHeaders, type Server } from 'http';
import type { AddressInfo } from 'net';
import { createProgram } from '../../src/index';
import * as credentials from '../../src/lib/credentials';

jest.mock('child_process', () => ({ spawn: jest.fn() }));
jest.mock('../../src/lib/credentials');

const mockSpawn = spawn as jest.MockedFunction<typeof spawn>;
const mockCredentials = credentials as jest.Mocked<typeof credentials>;

const KEY = 'pb_live_sign-in-key-do-not-print-91c2';
const CODE = 'one-time-code';

interface Seen {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  body: string;
}

let iam: Server;
let seen: Seen[];
let challenge: string | null;
let revoked: boolean;

beforeAll(async () => {
  iam = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      seen.push({ method: req.method ?? '', path: req.url ?? '', headers: req.headers, body });
      const bearer = req.headers.authorization === `Bearer ${KEY}`;
      const json = (status: number, payload?: object): void => {
        res.writeHead(status, { 'content-type': 'application/json' }).end(payload ? JSON.stringify(payload) : '');
      };
      if (req.method === 'POST' && req.url === '/iam/v2/api_key_grants/redeem') {
        const { code, code_verifier: verifier } = JSON.parse(body);
        const matches = code === CODE && createHash('sha256').update(verifier).digest('base64url') === challenge;
        return matches ? json(201, { id: 42, api_key: KEY }) : json(400, { error: 'invalid_grant' });
      }
      if (req.method === 'GET' && req.url === '/iam/v1/api_key_entitlements') {
        return bearer
          ? json(200, { customer_id: 1, key_id: 42, scopes: [{ scope: 'email_api' }, { scope: 'forms' }] })
          : json(401, { message: 'Invalid API key' });
      }
      if (req.method === 'DELETE' && req.url === '/iam/v2/authorized_apps/current') {
        if (bearer && !revoked) {
          revoked = true;
          return json(204);
        }
        return json(404, { message: "This key isn't an authorized app" });
      }
      json(404);
    });
  });
  await new Promise<void>((resolve) => iam.listen(0, '127.0.0.1', resolve));
  process.env.PAUBOX_IAM_URL = `http://127.0.0.1:${(iam.address() as AddressInfo).port}/iam`;
  process.env.PAUBOX_SIGN_IN_URL = 'https://next.paubox.test/mcp/approval';
});

afterAll(async () => {
  delete process.env.PAUBOX_IAM_URL;
  delete process.env.PAUBOX_SIGN_IN_URL;
  await new Promise((resolve) => iam.close(resolve));
});

let output: string;

beforeEach(() => {
  seen = [];
  challenge = null;
  revoked = false;
  output = '';
  jest.clearAllMocks();
  jest.spyOn(process.stdout, 'write').mockImplementation((chunk) => ((output += String(chunk)), true));
  jest.spyOn(process.stderr, 'write').mockImplementation((chunk) => ((output += String(chunk)), true));
  mockCredentials.saveCredentials.mockResolvedValue({ source: 'keychain' });
  mockCredentials.loadStoredCredentials.mockResolvedValue(null);
  mockCredentials.clearCredentials.mockResolvedValue();
  mockCredentials.maskApiKey.mockImplementation((k: string) => '****' + k.slice(-4));
});

afterEach(() => jest.restoreAllMocks());

/** The opener the CLI spawns, playing a user who approves on the page. */
function browserApproves(): void {
  mockSpawn.mockImplementation(((_command: string, args: string[]) => {
    const approval = new URL(args[args.length - 1]);
    challenge = approval.searchParams.get('code_challenge');
    const callback = new URL(approval.searchParams.get('redirect_uri') ?? '');
    callback.searchParams.set('code', CODE);
    callback.searchParams.set('state', approval.searchParams.get('state') ?? '');
    void fetch(callback);
    return { on: jest.fn(), unref: jest.fn() };
  }) as unknown as typeof spawn);
}

const run = (...args: string[]): Promise<unknown> => createProgram().parseAsync(['node', 'paubox', ...args]);

describe('paubox auth login --web, end to end', () => {
  it('redeems the approved code at IAM and stores the key for Email and Forms', async () => {
    browserApproves();

    await run('auth', 'login', '--web');

    expect(mockCredentials.saveCredentials).toHaveBeenCalledWith({ apiKey: KEY, formsApiKey: KEY });
    expect(output).toContain('Signed in (API key: ****91c2, access: Email API, Forms, stored in OS keychain)');
  });

  it('opens the browser without a shell, as client paubox-cli', async () => {
    browserApproves();

    await run('auth', 'login', '--web');

    const [command, args, options] = mockSpawn.mock.calls[0] as unknown as [string, string[], object];
    expect(command).toBe({ darwin: 'open', win32: 'rundll32' }[process.platform as string] ?? 'xdg-open');
    expect(options).not.toHaveProperty('shell');
    const approval = new URL(args[args.length - 1]);
    expect(approval.searchParams.get('client')).toBe('paubox-cli');
    expect(output).toContain(approval.toString());
  });

  it('redeems with no credentials and no AWS identity, and identifies the CLI', async () => {
    browserApproves();

    await run('auth', 'login', '--web');

    const redeem = seen.find((r) => r.path.endsWith('/redeem'));
    expect(redeem?.headers.authorization).toBeUndefined();
    expect(redeem?.headers['x-aws-auth']).toBeUndefined();
    expect(redeem?.headers['x-paubox-client']).toBe('paubox-cli');
    expect(redeem?.headers['x-paubox-client-command']).toBe('auth login');
  });

  it('never prints the key', async () => {
    browserApproves();

    await run('auth', 'login', '--web');
    await run('--json', 'auth', 'login', '--web');

    expect(output).not.toContain(KEY);
  });
});

describe('paubox auth logout, end to end', () => {
  it('revokes a browser sign-in at IAM before removing the key', async () => {
    mockCredentials.loadStoredCredentials.mockResolvedValue({ apiKey: KEY, formsApiKey: KEY });

    await run('auth', 'logout');

    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ method: 'DELETE', path: '/iam/v2/authorized_apps/current' });
    expect(seen[0].headers.authorization).toBe(`Bearer ${KEY}`);
    expect(revoked).toBe(true);
    expect(mockCredentials.clearCredentials).toHaveBeenCalledTimes(1);
    expect(output).toContain('Signed out: sign-in revoked and credentials removed.');
    expect(output).not.toContain(KEY);
  });

  it('removes a pasted dashboard key, which IAM answers 404 for', async () => {
    mockCredentials.loadStoredCredentials.mockResolvedValue({ apiKey: 'pasted-dashboard-key' });

    await run('auth', 'logout');

    expect(revoked).toBe(false);
    expect(mockCredentials.clearCredentials).toHaveBeenCalledTimes(1);
    expect(output).toContain('Credentials removed.');
    expect(output).not.toContain('pasted-dashboard-key');
  });
});
