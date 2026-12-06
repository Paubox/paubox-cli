import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as configStore from '../../src/lib/config-store';
import { ApiError, AuthError, ConfigError, NetworkError, ValidationError } from '../../src/lib/errors';
import {
  DEFAULT_FEEDBACK_URL,
  buildPayload,
  detectAgent,
  readLastError,
  recordLastError,
  resolveFeedbackUrl,
  scrubText,
  sendFeedback,
  suggestsFeedback,
} from '../../src/lib/feedback';
import { fakeResponse } from '../helpers/fake-response';

const NO_AGENT_ENV = {} as NodeJS.ProcessEnv;

describe('scrubText', () => {
  it.each([
    ['send to jane.doe@clinic.org failed', 'send to [email] failed'],
    ['SSN 123-45-6789 here', 'SSN [ssn] here'],
    ['DOB 1984-03-17 and appt 3/4/2027', 'DOB [date] and appt [date]'],
    ['call (808) 555-1234', 'call [phone]'],
    ['MRN 00482913 rejected', 'MRN [number] rejected'],
    ['key pk_live_abcdefghijklmnopqrstuvwxyz0123456789 leaked', 'key [token] leaked'],
    ['see https://docs.paubox.com/forms/index?email=a@b.co#x.', 'see https://docs.paubox.com/forms/index.'],
  ])('scrubs %s', (input, expected) => {
    expect(scrubText(input)).toBe(expected);
  });

  it('leaves ordinary text alone', () => {
    const text = 'forms submit returned 422 on 2.1.1';
    expect(scrubText(text)).toBe(text);
  });
});

describe('buildPayload', () => {
  it('builds a scrubbed payload with defaults', () => {
    const payload = buildPayload('Bounce for bob@example.com never showed', {}, null, NO_AGENT_ENV);
    expect(payload).toMatchObject({
      category: 'other',
      message: 'Bounce for [email] never showed',
      source: 'cli',
      platform: `${process.platform} ${process.arch}`,
    });
    expect(payload.client_version).toMatch(/^\d+\.\d+\.\d+/);
    expect(payload).not.toHaveProperty('agent');
  });

  it('fills tool, request id, error code and category from the last error', () => {
    const payload = buildPayload(
      'Expected a 202 here, not a 500',
      {},
      {
        command: 'schedule',
        kind: 'api',
        exit_code: 4,
        status: 500,
        request_id: 'pbcli-123e4567-e89b-12d3-a456-426614174000',
        version: '2.1.1',
        at: '2026-12-05T00:00:00Z',
      },
      NO_AGENT_ENV,
    );
    expect(payload).toMatchObject({
      category: 'bug',
      tool: 'schedule',
      error_code: '500',
      request_id: 'pbcli-123e4567-e89b-12d3-a456-426614174000',
    });
  });

  it('lets explicit flags win over the last error', () => {
    const payload = buildPayload(
      'The docs page has the wrong header',
      { category: 'docs', tool: 'forms submit' },
      { command: 'send', kind: 'api', exit_code: 4, status: 400, version: '2.1.1', at: 'x' },
      NO_AGENT_ENV,
    );
    expect(payload.category).toBe('docs');
    expect(payload.tool).toBe('forms submit');
  });

  it('collects every problem in one ValidationError', () => {
    try {
      buildPayload('short', { category: 'rant', requestId: 'nope', docUrl: 'http://x' }, null, NO_AGENT_ENV);
      throw new Error('expected a throw');
    } catch (err) {
      expect(err).toBeInstanceOf(ValidationError);
      expect((err as ValidationError).problems).toHaveLength(4);
    }
  });

  it('normalizes doc URLs and detects the agent', () => {
    const payload = buildPayload(
      'Missing example for attachments',
      { docUrl: 'https://docs.paubox.com/email-api/send?x=1' },
      null,
      { CLAUDECODE: '1' } as NodeJS.ProcessEnv,
    );
    expect(payload.doc_url).toBe('https://docs.paubox.com/email-api/send');
    expect(payload.agent).toBe('claude-code');
  });
});

describe('detectAgent', () => {
  it('returns undefined outside known agents', () => {
    expect(detectAgent(NO_AGENT_ENV)).toBeUndefined();
    expect(detectAgent({ CURSOR_TRACE_ID: 'abc' } as NodeJS.ProcessEnv)).toBe('cursor');
  });
});

describe('resolveFeedbackUrl', () => {
  it('defaults, accepts https and localhost, and rejects plain http elsewhere', () => {
    expect(resolveFeedbackUrl({} as NodeJS.ProcessEnv)).toBe(DEFAULT_FEEDBACK_URL);
    expect(resolveFeedbackUrl({ PAUBOX_FEEDBACK_URL: 'http://localhost:3000/api/feedback' } as NodeJS.ProcessEnv)).toBe(
      'http://localhost:3000/api/feedback',
    );
    expect(() => resolveFeedbackUrl({ PAUBOX_FEEDBACK_URL: 'http://evil.example' } as NodeJS.ProcessEnv)).toThrow(ConfigError);
    expect(() => resolveFeedbackUrl({ PAUBOX_FEEDBACK_URL: 'not a url' } as NodeJS.ProcessEnv)).toThrow(ConfigError);
  });
});

describe('sendFeedback', () => {
  const payload = buildPayload('Something went sideways', {}, null, NO_AGENT_ENV);

  it('posts JSON without an API key and returns the id', async () => {
    const fetchFn = jest.fn().mockResolvedValue(fakeResponse(202, { feedback_id: 'pbfb-1' }));
    await expect(sendFeedback(payload, 'https://mcp.paubox.com/api/feedback', fetchFn)).resolves.toBe('pbfb-1');
    const [, init] = fetchFn.mock.calls[0];
    expect(JSON.parse(init.body)).toEqual(payload);
    expect(init.headers.Authorization).toBeUndefined();
    expect(init.headers['X-Request-Id']).toMatch(/^pbcli-/);
  });

  it.each([
    [400, { error: 'invalid_feedback', errors: ['message too short'] }, ValidationError],
    [429, { error: 'rate_limited' }, ApiError],
    [503, { error: 'feedback_unavailable' }, ApiError],
    [500, 'oops', ApiError],
  ])('maps HTTP %s to the right error', async (status, body, type) => {
    const fetchFn = jest.fn().mockResolvedValue(fakeResponse(status, body));
    const err = await sendFeedback(payload, 'https://x.paubox.com', fetchFn).catch((e) => e);
    expect(err).toBeInstanceOf(type);
    expect(err.requestId).toMatch(/^pbcli-/);
  });

  it('maps transport failures to NetworkError', async () => {
    const fetchFn = jest.fn().mockRejectedValue(new TypeError('fetch failed'));
    await expect(sendFeedback(payload, 'https://x.paubox.com', fetchFn)).rejects.toBeInstanceOf(NetworkError);
  });
});

describe('last error', () => {
  let tmpDir: string;
  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paubox-feedback-'));
    configStore.setConfigDir(tmpDir);
  });
  afterEach(() => {
    configStore.setConfigDir('');
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('records identifiers only, never the message', () => {
    const err = new ApiError('Recipient jane@clinic.org rejected', 422, 'Check the address');
    err.requestId = 'pbcli-123e4567-e89b-12d3-a456-426614174000';
    recordLastError('send', err);

    const raw = fs.readFileSync(path.join(tmpDir, 'last-error.json'), 'utf8');
    expect(raw).not.toContain('jane@clinic.org');
    expect(readLastError()).toMatchObject({
      command: 'send',
      kind: 'api',
      exit_code: 4,
      status: 422,
      request_id: 'pbcli-123e4567-e89b-12d3-a456-426614174000',
    });
  });

  it('does not record failures of feedback itself, and reads null when absent', () => {
    recordLastError('feedback', new ApiError('x', 503));
    expect(readLastError()).toBeNull();
  });
});

describe('suggestsFeedback', () => {
  it('nudges for api, network and general failures, not user mistakes', () => {
    expect(suggestsFeedback(new ApiError('x', 500))).toBe(true);
    expect(suggestsFeedback(new NetworkError('x'))).toBe(true);
    expect(suggestsFeedback(new ValidationError('x'))).toBe(false);
    expect(suggestsFeedback(AuthError.missing('email'))).toBe(false);
  });
});
