import { createProgram } from '../../src/index';
import { ValidationError } from '../../src/lib/errors';
import * as feedback from '../../src/lib/feedback';

jest.mock('../../src/lib/feedback', () => ({
  ...jest.requireActual('../../src/lib/feedback'),
  sendFeedback: jest.fn(),
  readLastError: jest.fn(),
}));

const mockFeedback = feedback as jest.Mocked<typeof feedback>;

function run(...args: string[]): Promise<unknown> {
  return createProgram().parseAsync(['node', 'paubox', ...args]);
}

let stdout: jest.SpyInstance;
let stderr: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();
  stdout = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
  stderr = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
  mockFeedback.sendFeedback.mockResolvedValue('pbfb-123');
  mockFeedback.readLastError.mockReturnValue(null);
});

afterEach(() => {
  stdout.mockRestore();
  stderr.mockRestore();
});

const out = () => stdout.mock.calls.map((c) => String(c[0])).join('');

describe('paubox feedback', () => {
  it('sends the joined message and prints the feedback id', async () => {
    await run('feedback', '-c', 'docs', 'The', 'forms', 'auth', 'page', 'is', 'wrong');
    const payload = mockFeedback.sendFeedback.mock.calls[0][0];
    expect(payload).toMatchObject({ category: 'docs', message: 'The forms auth page is wrong', source: 'cli' });
    expect(out()).toContain('pbfb-123');
  });

  it('prints JSON under --json', async () => {
    await run('--json', 'feedback', 'Something is clearly off here');
    expect(JSON.parse(out())).toEqual({ feedback_id: 'pbfb-123' });
  });

  it('shows the scrubbed payload and sends nothing under --dry-run', async () => {
    await run('feedback', '--dry-run', 'Recipient bob@example.com saw nothing');
    expect(mockFeedback.sendFeedback).not.toHaveBeenCalled();
    const printed = JSON.parse(out());
    expect(printed.dry_run).toBe(true);
    expect(printed.payload.message).toBe('Recipient [email] saw nothing');
  });

  it('attaches the last error with --last-error', async () => {
    mockFeedback.readLastError.mockReturnValue({
      command: 'forms submit',
      kind: 'api',
      exit_code: 4,
      status: 500,
      request_id: 'pbcli-123e4567-e89b-12d3-a456-426614174000',
      version: '2.1.1',
      at: '2026-12-05T00:00:00Z',
    });
    await run('feedback', '--last-error', 'Submitting a valid form returned 500');
    expect(mockFeedback.sendFeedback.mock.calls[0][0]).toMatchObject({
      category: 'bug',
      tool: 'forms submit',
      error_code: '500',
      request_id: 'pbcli-123e4567-e89b-12d3-a456-426614174000',
    });
  });

  it('warns and still sends when --last-error has nothing on record', async () => {
    await run('feedback', '--last-error', 'Something failed a moment ago');
    expect(mockFeedback.sendFeedback).toHaveBeenCalled();
    expect(stderr.mock.calls.map((c) => String(c[0])).join('')).toMatch(/No failed command on record/);
  });

  it('rejects a missing or too-short message before sending', async () => {
    const stdin = process.stdin as unknown as { isTTY?: boolean };
    const wasTTY = stdin.isTTY;
    stdin.isTTY = true;
    try {
      await expect(run('feedback')).rejects.toThrow(ValidationError);
      await expect(run('feedback', 'short')).rejects.toThrow(ValidationError);
    } finally {
      stdin.isTTY = wasTTY;
    }
    expect(mockFeedback.sendFeedback).not.toHaveBeenCalled();
  });
});
