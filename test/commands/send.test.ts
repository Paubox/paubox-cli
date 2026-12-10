import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createProgram } from '../../src/index';
import * as credentials from '../../src/lib/credentials';
import * as configStore from '../../src/lib/config-store';
import { PauboxApiClient } from '../../src/lib/api';
import { ValidationError } from '../../src/lib/errors';
import type { PauboxCredentials } from '../../src/types';

jest.mock('../../src/lib/credentials');
jest.mock('../../src/lib/api', () => ({
  PauboxApiClient: jest.fn(),
  resolveAttachments: jest.requireActual('../../src/lib/api').resolveAttachments,
}));

const mockCredentials = credentials as jest.Mocked<typeof credentials>;
const MockPauboxApiClient = PauboxApiClient as jest.MockedClass<typeof PauboxApiClient>;

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paubox-send-'));
  configStore.setConfigDir(tmpDir);
  jest.clearAllMocks();
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
  configStore.setConfigDir('');
});

describe('paubox send', () => {
  const baseCreds = { apiKey: 'key' };

  it('throws AuthError when not authenticated', async () => {
    mockCredentials.loadCredentials.mockResolvedValue(null);
    await expect(
      createProgram().parseAsync([
        'node', 'paubox', 'send',
        '--to', 'to@example.com',
        '--from', 'from@example.com',
        '--subject', 'Hi',
        '--text', 'Hello',
      ]),
    ).rejects.toThrow();
  });

  it('reports a malformed message before a missing key', async () => {
    mockCredentials.loadCredentials.mockResolvedValue(null);
    await expect(
      createProgram().parseAsync([
        'node', 'paubox', 'send',
        '--to', 'not-an-address',
        '--from', 'from@example.com',
        '--subject', 'Hi',
        '--text', 'Hello',
      ]),
    ).rejects.toThrow(ValidationError);
    expect(mockCredentials.loadCredentials).not.toHaveBeenCalled();
  });

  it('throws AuthError when only forms API key is configured (empty apiKey)', async () => {
    mockCredentials.loadCredentials.mockResolvedValue({
      apiKey: '',
      formsApiKey: 'forms-key-9876',
    });
    MockPauboxApiClient.prototype.sendEmail = jest.fn();
    await expect(
      createProgram().parseAsync([
        'node', 'paubox', 'send',
        '--to', 'to@example.com',
        '--from', 'from@example.com',
        '--subject', 'Hi',
        '--text', 'Hello',
      ]),
    ).rejects.toThrow(/No Paubox API key is stored/);
    expect(MockPauboxApiClient.prototype.sendEmail).not.toHaveBeenCalled();
  });

  it('sends when a legacy stored blob still contains apiUsername (back-compat)', async () => {
    mockCredentials.loadCredentials.mockResolvedValue(
      { apiUsername: 'old-user', apiKey: 'key' } as PauboxCredentials,
    );
    MockPauboxApiClient.prototype.sendEmail = jest.fn().mockResolvedValue({
      sourceTrackingId: 'legacy-1',
      data: 'ok',
    });
    const writeSpy = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);

    await createProgram().parseAsync([
      'node', 'paubox', 'send',
      '--to', 'to@example.com',
      '--from', 'from@example.com',
      '--subject', 'Hi',
      '--text', 'Hello',
    ]);

    const output = writeSpy.mock.calls.map((c) => c[0]).join('');
    expect(output).toContain('legacy-1');
    writeSpy.mockRestore();
  });

  it('sends email and prints tracking ID', async () => {
    mockCredentials.loadCredentials.mockResolvedValue(baseCreds);
    MockPauboxApiClient.prototype.sendEmail = jest.fn().mockResolvedValue({
      sourceTrackingId: 'abc-123',
      data: 'Service accepted',
    });
    const writeSpy = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);

    await createProgram().parseAsync([
      'node', 'paubox', 'send',
      '--to', 'to@example.com',
      '--from', 'from@example.com',
      '--subject', 'Hi',
      '--text', 'Hello',
    ]);

    const output = writeSpy.mock.calls.map((c) => c[0]).join('');
    expect(output).toContain('abc-123');
    writeSpy.mockRestore();
  });

  it('sends a fresh pbcli- idempotency key per run when none is given', async () => {
    mockCredentials.loadCredentials.mockResolvedValue(baseCreds);
    const sendEmail = jest.fn().mockResolvedValue({ sourceTrackingId: 'abc-123', data: 'ok' });
    MockPauboxApiClient.prototype.sendEmail = sendEmail;
    const writeSpy = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);

    const args = ['node', 'paubox', 'send', '--to', 'to@example.com', '--from', 'from@example.com', '--subject', 'Hi', '--text', 'Hello'];
    await createProgram().parseAsync(args);
    await createProgram().parseAsync(args);

    const [first, second] = sendEmail.mock.calls.map((call) => call[1].idempotencyKey as string);
    expect(first).toMatch(/^pbcli-[0-9a-f-]{36}$/);
    expect(second).toMatch(/^pbcli-/);
    expect(first).not.toBe(second);
    expect(sendEmail.mock.calls[0][0]).not.toHaveProperty('externalId', expect.anything());
    writeSpy.mockRestore();
  });

  it('passes --idempotency-key and --external-id through and echoes them in --json', async () => {
    mockCredentials.loadCredentials.mockResolvedValue(baseCreds);
    const sendEmail = jest.fn().mockResolvedValue({ sourceTrackingId: 'abc-123', data: 'ok' });
    MockPauboxApiClient.prototype.sendEmail = sendEmail;
    const writeSpy = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);

    await createProgram().parseAsync([
      'node', 'paubox', '--json', 'send',
      '--to', 'to@example.com',
      '--from', 'from@example.com',
      '--subject', 'Hi',
      '--text', 'Hello',
      '--idempotency-key', 'ghl-wf-8812-step-3',
      '--external-id', ' ghl:contact:551 ',
    ]);

    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ externalId: 'ghl:contact:551' }),
      { idempotencyKey: 'ghl-wf-8812-step-3' },
    );
    const output = JSON.parse(writeSpy.mock.calls.map((c) => c[0]).join(''));
    expect(output).toEqual({
      sourceTrackingId: 'abc-123',
      idempotencyKey: 'ghl-wf-8812-step-3',
      externalId: 'ghl:contact:551',
    });
    writeSpy.mockRestore();
  });

  it('rejects a malformed --idempotency-key before sending', async () => {
    mockCredentials.loadCredentials.mockResolvedValue(baseCreds);
    const sendEmail = jest.fn();
    MockPauboxApiClient.prototype.sendEmail = sendEmail;

    await expect(
      createProgram().parseAsync([
        'node', 'paubox', 'send',
        '--to', 'to@example.com',
        '--from', 'from@example.com',
        '--subject', 'Hi',
        '--text', 'Hello',
        '--idempotency-key', 'has space',
      ]),
    ).rejects.toThrow(ValidationError);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('uses defaultFrom from config when --from is omitted', async () => {
    configStore.setConfigValue('defaultFrom', 'default@example.com');
    mockCredentials.loadCredentials.mockResolvedValue(baseCreds);
    MockPauboxApiClient.prototype.sendEmail = jest.fn().mockResolvedValue({
      sourceTrackingId: 'xyz',
      data: 'ok',
    });
    jest.spyOn(process.stdout, 'write').mockImplementation(() => true);

    await createProgram().parseAsync([
      'node', 'paubox', 'send',
      '--to', 'to@example.com',
      '--subject', 'Hi',
      '--text', 'Hello',
    ]);

    const callArg = (MockPauboxApiClient.prototype.sendEmail as jest.Mock).mock.calls[0][0];
    expect(callArg.from).toBe('default@example.com');
  });

  it('outputs JSON with --json flag', async () => {
    mockCredentials.loadCredentials.mockResolvedValue(baseCreds);
    MockPauboxApiClient.prototype.sendEmail = jest.fn().mockResolvedValue({
      sourceTrackingId: 'abc-123',
      data: 'ok',
    });
    const writeSpy = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);

    await createProgram().parseAsync([
      'node', 'paubox', '--json', 'send',
      '--to', 'to@example.com',
      '--from', 'from@example.com',
      '--subject', 'Hi',
      '--text', 'Hello',
    ]);

    const output = writeSpy.mock.calls.map((c) => c[0]).join('');
    const parsed = JSON.parse(output);
    expect(parsed.sourceTrackingId).toBe('abc-123');
    writeSpy.mockRestore();
  });

  it('throws when no body provided', async () => {
    mockCredentials.loadCredentials.mockResolvedValue(baseCreds);
    await expect(
      createProgram().parseAsync([
        'node', 'paubox', 'send',
        '--to', 'to@example.com',
        '--from', 'from@example.com',
        '--subject', 'Hi',
      ]),
    ).rejects.toThrow();
  });

  it('sends with attachment', async () => {
    const filePath = path.join(tmpDir, 'doc.txt');
    fs.writeFileSync(filePath, 'content');
    mockCredentials.loadCredentials.mockResolvedValue(baseCreds);
    MockPauboxApiClient.prototype.sendEmail = jest.fn().mockResolvedValue({ sourceTrackingId: 'x', data: 'ok' });
    jest.spyOn(process.stdout, 'write').mockImplementation(() => true);

    await createProgram().parseAsync([
      'node', 'paubox', 'send',
      '--to', 'to@example.com',
      '--from', 'from@example.com',
      '--subject', 'Hi',
      '--text', 'Hello',
      '--attachment', filePath,
    ]);

    const callArg = (MockPauboxApiClient.prototype.sendEmail as jest.Mock).mock.calls[0][0];
    expect(callArg.attachments).toHaveLength(1);
    expect(callArg.attachments[0].fileName).toBe('doc.txt');
  });
});
