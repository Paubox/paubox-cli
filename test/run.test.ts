import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { run } from '../src/index';
import { PauboxApiClient } from '../src/lib/api';
import * as configStore from '../src/lib/config-store';
import * as credentials from '../src/lib/credentials';
import { ApiError, ValidationError } from '../src/lib/errors';
import { FEEDBACK_HINT } from '../src/lib/feedback';

jest.mock('../src/lib/credentials');
jest.mock('../src/lib/api');

const mockCredentials = credentials as jest.Mocked<typeof credentials>;
const MockPauboxApiClient = PauboxApiClient as jest.MockedClass<typeof PauboxApiClient>;

let tmpDir: string;
let stderr: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paubox-run-'));
  configStore.setConfigDir(tmpDir);
  mockCredentials.loadCredentials.mockResolvedValue({ apiKey: 'k' });
  jest.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
  jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
  stderr = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
});

afterEach(() => {
  jest.restoreAllMocks();
  configStore.setConfigDir('');
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function failListWith(err: Error): void {
  MockPauboxApiClient.prototype.listDomains.mockRejectedValue(err);
}

const errOut = () => stderr.mock.calls.map((c) => String(c[0])).join('');

describe('run() on a failed command', () => {
  it('nudges toward feedback after an API failure and records identifiers only', async () => {
    const err = new ApiError('Recipient jane@clinic.org rejected', 500);
    err.requestId = 'pbcli-123e4567-e89b-12d3-a456-426614174000';
    failListWith(err);

    await run(['node', 'paubox', 'domains', 'list']);

    expect(errOut()).toContain(FEEDBACK_HINT);
    expect(process.exit).toHaveBeenCalledWith(4);
    const recorded = fs.readFileSync(path.join(tmpDir, 'last-error.json'), 'utf8');
    expect(recorded).not.toContain('jane@clinic.org');
    expect(JSON.parse(recorded)).toMatchObject({ command: 'domains list', kind: 'api', status: 500 });
  });

  it.each([
    ['--json', ['--json', 'domains', 'list'], new ApiError('boom', 500)],
    ['--quiet', ['--quiet', 'domains', 'list'], new ApiError('boom', 500)],
    ['a validation error', ['domains', 'list'], new ValidationError('bad input')],
  ])('does not nudge under %s', async (_label, args, err) => {
    failListWith(err);
    await run(['node', 'paubox', ...args]);
    expect(errOut()).not.toContain(FEEDBACK_HINT);
  });
});
