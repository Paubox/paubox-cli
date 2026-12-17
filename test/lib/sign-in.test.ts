import { createHash } from 'crypto';
import { connect, type Socket } from 'net';
import {
  CALLBACK_TIMEOUT_MS,
  DEFAULT_IAM_URL,
  DEFAULT_SIGN_IN_URL,
  buildApprovalUrl,
  keyScopes,
  newPkcePair,
  newState,
  resolveIamUrl,
  resolveSignInUrl,
  revokeAuthorizedApp,
  signInWithBrowser,
} from '../../src/lib/sign-in';
import { ApiError, AuthError, ConfigError, NetworkError } from '../../src/lib/errors';
import { fakeResponse, transportFailure } from '../helpers/fake-response';

const IAM = 'https://iam.paubox.test/iam';
const APPROVAL = 'https://next.paubox.test/mcp/approval';

beforeEach(() => {
  process.env.PAUBOX_IAM_URL = IAM;
  process.env.PAUBOX_SIGN_IN_URL = APPROVAL;
});

afterEach(() => {
  delete process.env.PAUBOX_IAM_URL;
  delete process.env.PAUBOX_SIGN_IN_URL;
});

const sha256 = (s: string): string => createHash('sha256').update(s).digest('base64url');

/** Plays the approval page: sends the browser back to the CLI's callback with these params. */
function approve(params: (approvalUrl: URL) => Record<string, string>) {
  const visited: URL[] = [];
  const done: Promise<Response>[] = [];
  const open = (url: string): void => {
    const approval = new URL(url);
    visited.push(approval);
    const callback = new URL(approval.searchParams.get('redirect_uri') ?? '');
    for (const [k, v] of Object.entries(params(approval))) callback.searchParams.set(k, v);
    done.push(fetch(callback));
  };
  return { open, visited, done };
}

async function failure(attempt: Promise<unknown>): Promise<AuthError> {
  try {
    await attempt;
  } catch (err) {
    return err as AuthError;
  }
  throw new Error('expected sign-in to fail');
}

const withState = (code: string) => (approval: URL) => ({ code, state: approval.searchParams.get('state') ?? '' });

describe('PKCE and state', () => {
  it('makes an S256 challenge from a 43-character verifier', () => {
    const { verifier, challenge } = newPkcePair();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(challenge).toBe(sha256(verifier));
  });

  it('never repeats a verifier or a state', () => {
    expect(newPkcePair().verifier).not.toBe(newPkcePair().verifier);
    expect(newState()).not.toBe(newState());
    expect(newState()).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
});

describe('buildApprovalUrl', () => {
  it("sends paubox-mcp's request as client paubox-cli, plus the loopback redirect_uri", () => {
    const url = new URL(buildApprovalUrl(APPROVAL, 'c'.repeat(43), 's t&', 'http://127.0.0.1:5000/callback'));
    expect(`${url.origin}${url.pathname}`).toBe(APPROVAL);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client: 'paubox-cli',
      code_challenge: 'c'.repeat(43),
      state: 's t&',
      redirect_uri: 'http://127.0.0.1:5000/callback',
    });
  });
});

describe('base URLs', () => {
  it('default to production', () => {
    expect(resolveIamUrl({})).toBe(DEFAULT_IAM_URL);
    expect(DEFAULT_IAM_URL).toBe('https://apx.paubox.com/iam');
    expect(resolveSignInUrl({})).toBe(DEFAULT_SIGN_IN_URL);
    expect(DEFAULT_SIGN_IN_URL).toBe('https://next.paubox.com/mcp/approval');
  });

  it('take an override without its trailing slash', () => {
    expect(resolveIamUrl({ PAUBOX_IAM_URL: 'https://api.stg.pauboxlab.com/iam/' })).toBe('https://api.stg.pauboxlab.com/iam');
    expect(resolveSignInUrl({ PAUBOX_SIGN_IN_URL: ' https://next.stg.pauboxlab.com/mcp/approval ' })).toBe(
      'https://next.stg.pauboxlab.com/mcp/approval',
    );
  });

  it.each(['not a url', 'ftp://iam.paubox.test'])('refuse %p', (value) => {
    expect(() => resolveIamUrl({ PAUBOX_IAM_URL: value })).toThrow(ConfigError);
    expect(() => resolveSignInUrl({ PAUBOX_SIGN_IN_URL: value })).toThrow(ConfigError);
  });
});

describe('signInWithBrowser', () => {
  const redeemed = () => jest.fn().mockResolvedValue(fakeResponse(201, { id: 7, api_key: 'new-key' }));

  it('opens the approval page, listens on 127.0.0.1 and redeems the code with its verifier', async () => {
    const fetchFn = redeemed();
    const browser = approve(withState('one-time-code'));
    const onUrl = jest.fn();

    await expect(signInWithBrowser({ onUrl, open: browser.open, fetchFn })).resolves.toBe('new-key');

    const approval = browser.visited[0];
    expect(onUrl).toHaveBeenCalledWith(approval.toString());
    expect(approval.searchParams.get('client')).toBe('paubox-cli');
    expect(approval.searchParams.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);

    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe(`${IAM}/v2/api_key_grants/redeem`);
    expect(init.method).toBe('POST');
    const body = JSON.parse(init.body);
    expect(body).toEqual({ code: 'one-time-code', code_verifier: expect.any(String) });
    expect(sha256(body.code_verifier)).toBe(approval.searchParams.get('code_challenge'));
    expect(init.headers).not.toHaveProperty('Authorization');
    expect(init.headers).not.toHaveProperty('x-aws-auth');

    const page = await browser.done[0];
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('You can close this tab');
  });

  it('refuses a callback with the wrong state and never redeems', async () => {
    const fetchFn = redeemed();
    const browser = approve(() => ({ code: 'stolen', state: 'someone-else' }));

    await expect(signInWithBrowser({ onUrl: jest.fn(), open: browser.open, fetchFn })).rejects.toThrow(
      'Sign-in failed: the browser answered for a different sign-in (state mismatch).',
    );
    expect(fetchFn).not.toHaveBeenCalled();
    expect((await browser.done[0]).status).toBe(400);
  });

  it('refuses a callback with no state', async () => {
    const fetchFn = redeemed();
    const browser = approve(() => ({ code: 'c' }));

    await expect(signInWithBrowser({ onUrl: jest.fn(), open: browser.open, fetchFn })).rejects.toThrow('state mismatch');
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('reports a cancelled approval', async () => {
    const fetchFn = redeemed();
    const browser = approve((a) => ({ error: 'access_denied', state: a.searchParams.get('state') ?? '' }));

    await expect(signInWithBrowser({ onUrl: jest.fn(), open: browser.open, fetchFn })).rejects.toThrow(
      'Sign-in was cancelled in the browser.',
    );
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('reports another error from the page, flattened to one line', async () => {
    const browser = approve((a) => ({ error: 'server_error\n\u001b[2J', state: a.searchParams.get('state') ?? '' }));

    await expect(signInWithBrowser({ onUrl: jest.fn(), open: browser.open, fetchFn: redeemed() })).rejects.toThrow(
      /^Sign-in failed in the browser: server_error {2}\[2J\.$/,
    );
  });

  it('reports a callback with no code', async () => {
    const browser = approve((a) => ({ state: a.searchParams.get('state') ?? '' }));

    await expect(signInWithBrowser({ onUrl: jest.fn(), open: browser.open, fetchFn: redeemed() })).rejects.toThrow(
      'Sign-in failed: the browser returned no code.',
    );
  });

  it('answers 404 to other paths and keeps waiting for /callback', async () => {
    const fetchFn = redeemed();
    let favicon: Promise<Response> | undefined;
    const browser = approve(withState('c'));
    const open = (url: string): void => {
      const callback = new URL(new URL(url).searchParams.get('redirect_uri') ?? '');
      favicon = fetch(new URL('/favicon.ico', callback)).then((res) => {
        browser.open(url);
        return res;
      });
    };

    await expect(signInWithBrowser({ onUrl: jest.fn(), open, fetchFn })).resolves.toBe('new-key');
    expect((await favicon)?.status).toBe(404);
  });

  it('times out when the browser never comes back, and stops listening', async () => {
    let callbackUrl = '';
    const open = (url: string): void => {
      callbackUrl = new URL(url).searchParams.get('redirect_uri') ?? '';
    };

    await expect(signInWithBrowser({ onUrl: jest.fn(), open, fetchFn: redeemed(), timeoutMs: 50 })).rejects.toThrow(
      AuthError,
    );
    await expect(fetch(callbackUrl)).rejects.toThrow();
  });

  it('waits 5 minutes by default', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    try {
      let listening!: () => void;
      const ready = new Promise<void>((resolve) => (listening = resolve));
      const result = failure(signInWithBrowser({ onUrl: () => listening(), open: () => undefined, fetchFn: redeemed() }));
      await ready;

      await jest.advanceTimersByTimeAsync(CALLBACK_TIMEOUT_MS - 1);
      let settled = false;
      void result.then(() => (settled = true));
      await Promise.resolve();
      expect(settled).toBe(false);

      await jest.advanceTimersByTimeAsync(1);
      expect((await result).message).toBe('Sign-in timed out: no approval within 5 minutes.');
    } finally {
      jest.useRealTimers();
    }
  });

  it("turns IAM's invalid_grant into an auth error that keeps the request id", async () => {
    const fetchFn = jest.fn().mockResolvedValue(fakeResponse(400, { error: 'invalid_grant' }));
    const browser = approve(withState('expired'));

    const err = await failure(signInWithBrowser({ onUrl: jest.fn(), open: browser.open, fetchFn }));

    expect(err).toBeInstanceOf(AuthError);
    expect(err.message).toBe("Sign-in failed: Paubox didn't accept the sign-in code (HTTP 400).");
    expect(err.requestId).toMatch(/^pbcli-/);
    expect(err.suggestion).toContain('paubox auth login --web');
  });

  it.each([401, 403])('turns a %i from redeem into an auth error', async (status) => {
    const fetchFn = jest.fn().mockResolvedValue(fakeResponse(status, { error: 'nope' }));
    const browser = approve(withState('c'));

    await expect(signInWithBrowser({ onUrl: jest.fn(), open: browser.open, fetchFn })).rejects.toThrow(`(HTTP ${status})`);
  });

  it('passes a 503 from redeem through, without retrying the one-time code', async () => {
    const fetchFn = jest.fn().mockResolvedValue(fakeResponse(503, { error: 'busy' }));
    const browser = approve(withState('c'));

    await expect(signInWithBrowser({ onUrl: jest.fn(), open: browser.open, fetchFn })).rejects.toBeInstanceOf(ApiError);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('on a lost redeem, says a key may exist and where to revoke it, without retrying', async () => {
    const fetchFn = jest.fn().mockRejectedValue(transportFailure('ECONNRESET'));
    const browser = approve(withState('c'));

    const err = await failure(signInWithBrowser({ onUrl: jest.fn(), open: browser.open, fetchFn }));

    expect(err).toBeInstanceOf(NetworkError);
    expect(err.suggestion).toContain('Settings → Authorized Apps');
    expect(err.requestId).toMatch(/^pbcli-/);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("closes a browser's idle preconnect socket, so the CLI can exit", async () => {
    let idle: Socket | undefined;
    const browser = approve(withState('c'));
    const open = (url: string): void => {
      const port = Number(new URL(new URL(url).searchParams.get('redirect_uri') ?? '').port);
      idle = connect(port, '127.0.0.1', () => browser.open(url));
    };

    await signInWithBrowser({ onUrl: jest.fn(), open, fetchFn: redeemed() });

    await new Promise<void>((resolve, reject) => {
      if (idle?.destroyed) return resolve();
      const timer = setTimeout(() => {
        idle?.destroy();
        reject(new Error('preconnect socket still open'));
      }, 1000);
      idle?.once('close', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  });

  it('redeems once when the browser hits /callback twice', async () => {
    const fetchFn = redeemed();
    const browser = approve(withState('c'));
    const open = (url: string): void => {
      browser.open(url);
      browser.open(url);
    };

    await expect(signInWithBrowser({ onUrl: jest.fn(), open, fetchFn })).resolves.toBe('new-key');
    await Promise.allSettled(browser.done);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('fails when redeem returns no key', async () => {
    const fetchFn = jest.fn().mockResolvedValue(fakeResponse(201, { id: 7 }));
    const browser = approve(withState('c'));

    await expect(signInWithBrowser({ onUrl: jest.fn(), open: browser.open, fetchFn })).rejects.toThrow(
      'Sign-in failed: Paubox returned no API key.',
    );
  });

  it('rejects a bad PAUBOX_IAM_URL before opening anything', async () => {
    process.env.PAUBOX_IAM_URL = 'nope';
    const open = jest.fn();

    await expect(signInWithBrowser({ onUrl: jest.fn(), open, fetchFn: redeemed() })).rejects.toThrow(ConfigError);
    expect(open).not.toHaveBeenCalled();
  });
});

describe('keyScopes', () => {
  it("reads the key's scopes from IAM with the key as Bearer", async () => {
    const fetchFn = jest.fn().mockResolvedValue(
      fakeResponse(200, {
        customer_id: 1,
        key_id: 2,
        scopes: [{ scope: 'email_api', resources: [{ type: 'domain', id: 3 }] }, { scope: 'forms' }],
      }),
    );

    await expect(keyScopes('the-key', fetchFn)).resolves.toEqual(['email_api', 'forms']);
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe(`${IAM}/v1/api_key_entitlements`);
    expect(init.headers.Authorization).toBe('Bearer the-key');
  });

  it('treats a body without scopes as none', async () => {
    const fetchFn = jest.fn().mockResolvedValue(fakeResponse(200, {}));
    await expect(keyScopes('k', fetchFn)).resolves.toEqual([]);
  });
});

describe('revokeAuthorizedApp', () => {
  it('revokes the app the key belongs to', async () => {
    const fetchFn = jest.fn().mockResolvedValue(fakeResponse(204));

    await expect(revokeAuthorizedApp('the-key', fetchFn)).resolves.toBe(true);
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe(`${IAM}/v2/authorized_apps/current`);
    expect(init.method).toBe('DELETE');
    expect(init.headers.Authorization).toBe('Bearer the-key');
  });

  it('returns false for a 404: a key pasted from the dashboard, not an app', async () => {
    const fetchFn = jest.fn().mockResolvedValue(fakeResponse(404, { message: "This key isn't an authorized app" }));
    await expect(revokeAuthorizedApp('k', fetchFn)).resolves.toBe(false);
  });

  it('returns false for a 401: the key is already gone', async () => {
    const fetchFn = jest.fn().mockResolvedValue(fakeResponse(401, { message: 'Invalid API key' }));
    await expect(revokeAuthorizedApp('k', fetchFn)).resolves.toBe(false);
  });

  it('throws on a server error', async () => {
    const fetchFn = jest.fn().mockResolvedValue(fakeResponse(500, { message: 'Internal error' }));
    await expect(revokeAuthorizedApp('k', fetchFn)).rejects.toBeInstanceOf(ApiError);
  });
});
