/**
 * `paubox feedback`: report a docs problem, a failed command, a setup blocker
 * or a missing capability straight to the Paubox team.
 *
 * The payload, validation and scrubbing mirror paubox-mcp's src/feedback.ts,
 * and both post to the same endpoint (the hosted MCP server's /api/feedback),
 * so CLI and MCP feedback land in one queue. Keep the two in step.
 *
 * HIPAA: feedback is free text, often written by an agent working in a
 * healthcare account. It is scrubbed for the obvious shapes of PHI before it
 * leaves this machine and again on the server. `--last-error` attaches only
 * identifiers of the last failure (command name, error kind, status, request
 * id), never its message, which can quote recipients or content.
 */
import * as fs from 'fs';
import * as path from 'path';
import { getConfigPath } from './config-store';
import { ApiError, ConfigError, NetworkError, PauboxError, ValidationError } from './errors';
import { clientHeaders, newRequestId } from './http';
import type { FetchFn } from './http';
import { readPackageVersion } from './version';

export const FEEDBACK_CATEGORIES = ['docs', 'bug', 'tool', 'setup', 'feature', 'other'] as const;
export type FeedbackCategory = (typeof FEEDBACK_CATEGORIES)[number];

export const DEFAULT_FEEDBACK_URL = 'https://mcp.paubox.com/api/feedback';
export const MESSAGE_MIN_LENGTH = 10;
export const MESSAGE_MAX_LENGTH = 2000;
const FEEDBACK_TIMEOUT_MS = 15_000;

export interface FeedbackPayload {
  category: FeedbackCategory;
  message: string;
  source: 'cli';
  client_version: string;
  platform?: string;
  tool?: string;
  doc_url?: string;
  request_id?: string;
  error_code?: string;
  agent?: string;
}

export interface FeedbackOptions {
  category?: string;
  tool?: string;
  docUrl?: string;
  requestId?: string;
  errorCode?: string;
  agent?: string;
}

// ---------------------------------------------------------------------------
// Scrubbing
// ---------------------------------------------------------------------------

function stripUrl(raw: string): string {
  const trailing = /[).,;:!?]+$/.exec(raw)?.[0] ?? '';
  const candidate = trailing ? raw.slice(0, -trailing.length) : raw;
  try {
    const url = new URL(candidate);
    if (url.username || url.password) return '[url]' + trailing;
    return `${url.protocol}//${url.host}${url.pathname}` + trailing;
  } catch {
    return '[url]' + trailing;
  }
}

// Order matters: URLs first (so docs links survive minus their query string),
// then emails, then the specific number shapes before the generic digit run.
const SCRUBBERS: Array<[RegExp, string | ((match: string) => string)]> = [
  [/\bhttps?:\/\/[^\s<>"']+/gi, stripUrl],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]'],
  [/\b\d{3}-\d{2}-\d{4}\b/g, '[ssn]'],
  [/\b\d{4}-\d{1,2}-\d{1,2}\b/g, '[date]'],
  [/\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g, '[date]'],
  [/(?:\+?1[\s.-]?)?\(?\b\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/g, '[phone]'],
  [/\b[A-Za-z0-9_-]{32,}\b/g, '[token]'],
  [/\b\d{6,}\b/g, '[number]'],
];

/**
 * Remove the obvious shapes of PHI and secrets from free text. Best effort:
 * names and diagnoses in prose cannot be caught by pattern, which is why the
 * help text tells users never to include them.
 */
export function scrubText(text: string): string {
  let out = text;
  for (const [pattern, replacement] of SCRUBBERS) {
    out =
      typeof replacement === 'string'
        ? out.replace(pattern, replacement)
        : out.replace(pattern, (match) => replacement(match));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Last error: identifiers of the most recent failed command
// ---------------------------------------------------------------------------

export interface LastError {
  command: string;
  kind: string;
  exit_code: number;
  status?: number;
  request_id?: string;
  version: string;
  at: string;
}

function lastErrorPath(): string {
  return path.join(path.dirname(getConfigPath()), 'last-error.json');
}

/**
 * Remember the identifiers of a failure so `paubox feedback --last-error` can
 * attach them. Never throws: failing to record must not mask the real error.
 */
export function recordLastError(command: string, err: PauboxError): void {
  if (!command || command === 'feedback') return;
  const record: LastError = {
    command,
    kind: err.kind,
    exit_code: err.exitCode,
    ...(err.statusCode !== undefined ? { status: err.statusCode } : {}),
    ...(err.requestId ? { request_id: err.requestId } : {}),
    version: readPackageVersion(),
    at: new Date().toISOString(),
  };
  try {
    const file = lastErrorPath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(record, null, 2), { mode: 0o600 });
  } catch {
    // ignore
  }
}

export function readLastError(): LastError | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(lastErrorPath(), 'utf8')) as LastError;
    return parsed && typeof parsed.command === 'string' ? parsed : null;
  } catch {
    return null;
  }
}

/** Kinds worth nudging toward feedback: failures that are plausibly ours. */
export function suggestsFeedback(err: PauboxError): boolean {
  return err.kind === 'api' || err.kind === 'network' || err.kind === 'general';
}

export const FEEDBACK_HINT = 'If this looks like a Paubox bug or a docs problem: paubox feedback --last-error "what you expected"';

// ---------------------------------------------------------------------------
// Payload
// ---------------------------------------------------------------------------

const TOOL_PATTERN = /^[a-z0-9_ -]{1,64}$/;
const REQUEST_ID_PATTERN = /^(pbmcp|pbcli)-[0-9a-f-]{36}$/;
const ERROR_CODE_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/;
const SHORT_LABEL_PATTERN = /^[A-Za-z0-9_./ ()+-]{1,64}$/;

/** Known agent environments, checked in order. The first variable set wins. */
const AGENT_ENV: Array<[string, string]> = [
  ['CLAUDECODE', 'claude-code'],
  ['CURSOR_TRACE_ID', 'cursor'],
  ['CODEX_SANDBOX', 'codex'],
  ['GEMINI_CLI', 'gemini-cli'],
  ['AIDER_MODEL', 'aider'],
];

export function detectAgent(env: NodeJS.ProcessEnv = process.env): string | undefined {
  for (const [name, agent] of AGENT_ENV) {
    if (env[name]) return agent;
  }
  return undefined;
}

/** Build and validate the payload. Collects every problem in one pass. */
export function buildPayload(
  message: string,
  opts: FeedbackOptions,
  lastError: LastError | null = null,
  env: NodeJS.ProcessEnv = process.env,
): FeedbackPayload {
  const problems: string[] = [];
  const trimmed = message.trim();

  const category = opts.category ?? (lastError ? 'bug' : 'other');
  if (!(FEEDBACK_CATEGORIES as readonly string[]).includes(category)) {
    problems.push(`--category must be one of: ${FEEDBACK_CATEGORIES.join(', ')}`);
  }
  if (trimmed.length < MESSAGE_MIN_LENGTH) {
    problems.push(`message must be at least ${MESSAGE_MIN_LENGTH} characters`);
  } else if (trimmed.length > MESSAGE_MAX_LENGTH) {
    problems.push(`message must be at most ${MESSAGE_MAX_LENGTH} characters`);
  }

  const check = (value: string | undefined, pattern: RegExp, flag: string, hint: string) => {
    const v = value?.trim();
    if (!v) return undefined;
    if (!pattern.test(v)) {
      problems.push(`${flag} ${hint}`);
      return undefined;
    }
    return v;
  };

  const tool = check(opts.tool ?? lastError?.command, TOOL_PATTERN, '--tool', 'must be a command name such as "forms submit"');
  const requestId = check(opts.requestId ?? lastError?.request_id, REQUEST_ID_PATTERN, '--request-id', 'must be a pbcli- or pbmcp- request id');
  const fallbackCode = lastError ? String(lastError.status ?? lastError.kind) : undefined;
  const errorCode = check(opts.errorCode ?? fallbackCode, ERROR_CODE_PATTERN, '--error-code', 'must be a short code such as 422 or ValidationError');
  const agent = check(opts.agent ?? detectAgent(env), SHORT_LABEL_PATTERN, '--agent', 'must be a short name such as claude-code');

  let docUrl: string | undefined;
  if (opts.docUrl) {
    try {
      const url = new URL(opts.docUrl);
      if (url.protocol !== 'https:') throw new Error('not https');
      docUrl = `${url.protocol}//${url.host}${url.pathname}`;
    } catch {
      problems.push('--doc-url must be an https URL');
    }
  }

  if (problems.length > 0) {
    throw new ValidationError(
      problems.length === 1 ? `Feedback not sent: ${problems[0]}` : 'Feedback not sent: fix these and try again.',
      'Run `paubox feedback --help` for the options.',
      problems,
    );
  }

  const payload: FeedbackPayload = {
    category: category as FeedbackCategory,
    message: scrubText(trimmed),
    source: 'cli',
    client_version: readPackageVersion(),
    platform: `${process.platform} ${process.arch}`,
  };
  if (tool) payload.tool = tool;
  if (docUrl) payload.doc_url = docUrl;
  if (requestId) payload.request_id = requestId;
  if (errorCode) payload.error_code = errorCode;
  if (agent) payload.agent = agent;
  return payload;
}

// ---------------------------------------------------------------------------
// Delivery
// ---------------------------------------------------------------------------

/** PAUBOX_FEEDBACK_URL, when set, must be https (or plain http to localhost). */
export function resolveFeedbackUrl(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.PAUBOX_FEEDBACK_URL?.trim();
  if (!override) return DEFAULT_FEEDBACK_URL;
  let url: URL;
  try {
    url = new URL(override);
  } catch {
    throw new ConfigError(`PAUBOX_FEEDBACK_URL is not a valid URL: ${override}`, 'Unset it to use the default endpoint.');
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) {
    throw new ConfigError('PAUBOX_FEEDBACK_URL must use https.', 'Unset it to use the default endpoint.');
  }
  return url.toString();
}

/** POST the payload; returns the feedback id. No API key is sent or needed. */
export async function sendFeedback(
  payload: FeedbackPayload,
  url: string = resolveFeedbackUrl(),
  fetchFn: FetchFn = globalThis.fetch,
): Promise<string> {
  const requestId = newRequestId();
  let response: Response;
  try {
    response = await fetchFn(url, {
      method: 'POST',
      headers: { ...clientHeaders(requestId), 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(FEEDBACK_TIMEOUT_MS),
    });
  } catch (err) {
    const reason = err instanceof Error ? (err.name === 'TimeoutError' ? 'timed out' : err.message) : String(err);
    throw new NetworkError(`Could not reach the Paubox feedback endpoint: ${reason}`, 'Check your connection and try again.');
  }

  let body: { feedback_id?: string; error?: string; errors?: string[] } = {};
  try {
    body = (await response.json()) as typeof body;
  } catch {
    // non-JSON body: handled by status below
  }

  if (response.ok && body.feedback_id) return body.feedback_id;

  const error = (() => {
    switch (response.status) {
      case 400:
        return new ValidationError(
          'Feedback was rejected by the server.',
          'Run `paubox feedback --help` for the options.',
          body.errors ?? [],
        );
      case 429:
        return new ApiError('Too much feedback from this network in the last few minutes.', 429, 'Wait ten minutes and try again.');
      case 503:
        return new ApiError('Paubox feedback is not available right now.', 503, 'Try again later, or email support@paubox.com.');
      default:
        return new ApiError(`Feedback was not accepted (HTTP ${response.status}).`, response.status, 'Try again later, or email support@paubox.com.');
    }
  })();
  error.requestId = requestId;
  throw error;
}
