// Browser sign-in (ADR-054 §7): approve on next.paubox.com, then redeem the
// one-time code at IAM for a scoped API key. The approval request mirrors
// paubox-mcp's `lib/paubox-sign-in.ts`, plus our loopback `redirect_uri`.
import { spawn } from 'child_process';
import { createHash, randomBytes } from 'crypto';
import { createServer } from 'http';
import type { AddressInfo } from 'net';
import { ApiError, AuthError, ConfigError, NetworkError, PauboxError } from './errors';
import { HttpClient, type FetchFn } from './http';
import { oneLine } from './output';

export const DEFAULT_SIGN_IN_URL = 'https://next.paubox.com/mcp/approval';
export const DEFAULT_IAM_URL = 'https://apx.paubox.com/iam';
export const SIGN_IN_CLIENT = 'paubox-cli';
export const CALLBACK_TIMEOUT_MS = 5 * 60 * 1000;
/** Short, so a logout against an IAM that drops connections doesn't hang for minutes. */
const IAM_TIMEOUT_MS = 10_000;

const RETRY = 'Run `paubox auth login --web` again, or `paubox auth login --key` to paste an API key.';

function resolveUrl(name: string, fallback: string, env: NodeJS.ProcessEnv): string {
  const override = env[name]?.trim();
  if (!override) return fallback;
  if (!URL.canParse(override) || !/^https?:$/.test(new URL(override).protocol)) {
    throw new ConfigError(`${name} must be a full http or https URL, got "${override}".`, `For example ${fallback}.`);
  }
  return override.replace(/\/+$/, '');
}

export const resolveIamUrl = (env: NodeJS.ProcessEnv = process.env): string =>
  resolveUrl('PAUBOX_IAM_URL', DEFAULT_IAM_URL, env);

export const resolveSignInUrl = (env: NodeJS.ProcessEnv = process.env): string =>
  resolveUrl('PAUBOX_SIGN_IN_URL', DEFAULT_SIGN_IN_URL, env);

export function newPkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

export function newState(): string {
  return randomBytes(32).toString('base64url');
}

export function buildApprovalUrl(base: string, codeChallenge: string, state: string, redirectUri: string): string {
  const url = new URL(base);
  url.searchParams.set('client', SIGN_IN_CLIENT);
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('state', state);
  url.searchParams.set('redirect_uri', redirectUri);
  return url.toString();
}

/** No shell, so the URL is never parsed as a command. A failure is silent: the URL is already on stderr. */
export function openBrowser(url: string): void {
  const [command, args] =
    process.platform === 'darwin'
      ? ['open', [url]]
      : process.platform === 'win32'
        ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
        : ['xdg-open', [url]];
  const child = spawn(command, args, { stdio: 'ignore', detached: true });
  child.on('error', () => undefined);
  child.unref();
}

type CallbackOutcome = { code: string } | { error: AuthError };

function callbackOutcome(params: URLSearchParams, expectedState: string): CallbackOutcome {
  if (params.get('state') !== expectedState) {
    return { error: new AuthError('Sign-in failed: the browser answered for a different sign-in (state mismatch).', RETRY) };
  }
  const error = params.get('error');
  if (error === 'access_denied') return { error: new AuthError('Sign-in was cancelled in the browser.', RETRY) };
  if (error) return { error: new AuthError(`Sign-in failed in the browser: ${oneLine(error)}.`, RETRY) };
  const code = params.get('code');
  if (!code) return { error: new AuthError('Sign-in failed: the browser returned no code.', RETRY) };
  return { code };
}

function page(message: string): string {
  return `<!doctype html><meta charset="utf-8"><title>Paubox CLI</title><p>${message}</p>`;
}

export interface BrowserSignInOptions {
  /** Shows the approval URL. Called before the browser is opened. */
  onUrl: (url: string) => void;
  open?: (url: string) => void;
  fetchFn?: FetchFn;
  timeoutMs?: number;
}

/** Resolves with the new API key. The key is never logged or shown. */
export async function signInWithBrowser(options: BrowserSignInOptions): Promise<string> {
  const approvalBase = resolveSignInUrl();
  const iamUrl = resolveIamUrl();
  const { verifier, challenge } = newPkcePair();
  const state = newState();

  let settle!: (outcome: CallbackOutcome) => void;
  const callback = new Promise<CallbackOutcome>((resolve) => (settle = resolve));
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method !== 'GET' || url.pathname !== '/callback') {
      res.writeHead(404, { connection: 'close' }).end();
      return;
    }
    const outcome = callbackOutcome(url.searchParams, state);
    res
      .writeHead('code' in outcome ? 200 : 400, { 'content-type': 'text/html; charset=utf-8', connection: 'close' })
      .end(
        page('code' in outcome
          ? 'Approved. You can close this tab and return to your terminal.'
          : 'Sign-in failed. Return to your terminal for details.'),
        () => settle(outcome),
      );
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  let timer: NodeJS.Timeout | undefined;
  try {
    const { port } = server.address() as AddressInfo;
    const url = buildApprovalUrl(approvalBase, challenge, state, `http://127.0.0.1:${port}/callback`);
    options.onUrl(url);
    (options.open ?? openBrowser)(url);

    const timeoutMs = options.timeoutMs ?? CALLBACK_TIMEOUT_MS;
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new AuthError(`Sign-in timed out: no approval within ${Math.round(timeoutMs / 60_000)} minutes.`, RETRY)),
        timeoutMs,
      );
    });
    const outcome = await Promise.race([callback, timedOut]);
    if ('error' in outcome) throw outcome.error;
    return await redeem(iamUrl, outcome.code, verifier, options.fetchFn);
  } finally {
    clearTimeout(timer);
    server.close();
    // All, not idle: a browser's unused preconnect socket would otherwise keep the CLI from exiting.
    server.closeAllConnections();
  }
}

function iamClient(apiKey: string, fetchFn?: FetchFn): HttpClient {
  return new HttpClient({
    service: 'email',
    fetchFn,
    timeoutMs: IAM_TIMEOUT_MS,
    authHeaders: () => ({ Authorization: `Bearer ${apiKey}` }),
  });
}

/** `paubox-cli` grants need no `x-aws-auth`: PKCE, the loopback callback and the 5-minute code protect them. */
async function redeem(iamUrl: string, code: string, verifier: string, fetchFn?: FetchFn): Promise<string> {
  let response: Response;
  try {
    response = await iamClient('', fetchFn).request(
      `${iamUrl}/v2/api_key_grants/redeem`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, code_verifier: verifier }),
      },
      { operation: 'Redeem the sign-in code', anonymous: true },
    );
  } catch (err) {
    // 400 is IAM's invalid_grant: an expired, used or mismatched code.
    if (err instanceof PauboxError && [400, 401, 403].includes(err.statusCode ?? 0)) {
      const refused = new AuthError(`Sign-in failed: Paubox didn't accept the sign-in code (HTTP ${err.statusCode}).`, RETRY);
      refused.requestId = err.requestId;
      throw refused;
    }
    if (err instanceof NetworkError) {
      const lost = new NetworkError(
        err.message,
        'If IAM got the code, it made a key this computer never received: revoke "Paubox CLI" under ' +
          'Settings → Authorized Apps on next.paubox.com, then sign in again.',
        err.code,
      );
      lost.requestId = err.requestId;
      throw lost;
    }
    throw err;
  }
  const body = (await response.json().catch(() => null)) as { api_key?: unknown } | null;
  if (typeof body?.api_key !== 'string' || !body.api_key) {
    throw new ApiError('Sign-in failed: Paubox returned no API key.', response.status, RETRY);
  }
  return body.api_key;
}

/** The key's scope names, e.g. `["email_api", "forms"]`, from IAM's `GET /v1/api_key_entitlements`. */
export async function keyScopes(apiKey: string, fetchFn?: FetchFn): Promise<string[]> {
  const response = await iamClient(apiKey, fetchFn).request(
    `${resolveIamUrl()}/v1/api_key_entitlements`,
    {},
    { operation: "Read the key's scopes" },
  );
  const body = (await response.json().catch(() => null)) as { scopes?: Array<{ scope?: unknown }> } | null;
  return (body?.scopes ?? []).map((s) => s.scope).filter((s): s is string => typeof s === 'string');
}

/**
 * Revokes the authorized app this key belongs to. False when there was nothing
 * to revoke: 404 is a key pasted from the dashboard, 401 a key already revoked.
 */
export async function revokeAuthorizedApp(apiKey: string, fetchFn?: FetchFn): Promise<boolean> {
  try {
    await iamClient(apiKey, fetchFn).request(
      `${resolveIamUrl()}/v2/authorized_apps/current`,
      { method: 'DELETE' },
      { operation: 'Revoke this sign-in', idempotent: true },
    );
    return true;
  } catch (err) {
    if (err instanceof PauboxError && (err.statusCode === 404 || err.statusCode === 401)) return false;
    throw err;
  }
}
