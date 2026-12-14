import { Readable } from 'stream';
import { password, select } from '@inquirer/prompts';
import { createProgram } from '../../src/index';
import * as credentials from '../../src/lib/credentials';
import { PauboxApiClient } from '../../src/lib/api';
import { AuthError, NetworkError } from '../../src/lib/errors';
import * as signIn from '../../src/lib/sign-in';

jest.mock('../../src/lib/credentials');
jest.mock('../../src/lib/api');
jest.mock('../../src/lib/sign-in');
jest.mock('@inquirer/prompts');

const mockCredentials = credentials as jest.Mocked<typeof credentials>;
const MockPauboxApiClient = PauboxApiClient as jest.MockedClass<typeof PauboxApiClient>;
const mockSignIn = signIn as jest.Mocked<typeof signIn>;
const mockPassword = password as jest.MockedFunction<typeof password>;
const mockSelect = select as jest.MockedFunction<typeof select>;

const BROWSER_KEY = 'browser-key-full-secret-7f3a';

/** Jest runs without a terminal; these tests decide whether there is one. */
function setTerminal(present: boolean): void {
  Object.defineProperty(process.stdin, 'isTTY', { value: present ? true : undefined, configurable: true });
  Object.defineProperty(process.stdout, 'isTTY', { value: present ? true : undefined, configurable: true });
}

function captureOutput(): { stdout: () => string; stderr: () => string } {
  const out = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
  const err = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
  return {
    stdout: () => out.mock.calls.map((c) => String(c[0])).join(''),
    stderr: () => err.mock.calls.map((c) => String(c[0])).join(''),
  };
}

function run(...args: string[]): Promise<unknown> {
  return createProgram().parseAsync(['node', 'paubox', ...args]);
}

afterEach(() => {
  jest.restoreAllMocks();
  setTerminal(false);
  delete process.env.PAUBOX_API_KEY;
});

beforeEach(() => {
  jest.clearAllMocks();
  // Null per key by default, so these tests keep exercising the overall
  // source they already set via credentialSource().
  mockCredentials.credentialSources.mockReturnValue({ apiKey: null, formsApiKey: null });
  mockCredentials.loadStoredCredentials.mockResolvedValue(null);
  setTerminal(false);
});

describe('paubox auth status', () => {
  it('reports not authenticated when no creds', async () => {
    mockCredentials.loadCredentials.mockResolvedValue(null);
    const writeSpy = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);

    await createProgram().parseAsync(['node', 'paubox', 'auth', 'status']);

    const output = writeSpy.mock.calls.map((c) => c[0]).join('');
    expect(output).toContain('Not authenticated');
    writeSpy.mockRestore();
  });

  it('outputs { authenticated: false, formsApiKey: null } JSON when no creds', async () => {
    mockCredentials.loadCredentials.mockResolvedValue(null);
    const writeSpy = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);

    await createProgram().parseAsync(['node', 'paubox', '--json', 'auth', 'status']);

    const parsed = JSON.parse(writeSpy.mock.calls.map((c) => c[0]).join(''));
    expect(parsed).toEqual({ authenticated: false, formsApiKey: null });
    writeSpy.mockRestore();
  });

  it('treats an empty-string apiKey with no forms key as not authenticated', async () => {
    mockCredentials.loadCredentials.mockResolvedValue({ apiKey: '' });
    const writeSpy = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);

    await createProgram().parseAsync(['node', 'paubox', '--json', 'auth', 'status']);

    const parsed = JSON.parse(writeSpy.mock.calls.map((c) => c[0]).join(''));
    expect(parsed).toEqual({ authenticated: false, formsApiKey: null });
    writeSpy.mockRestore();
  });

  it('shows the masked API key when authenticated', async () => {
    mockCredentials.loadCredentials.mockResolvedValue({ apiKey: 'sekret' });
    mockCredentials.maskApiKey.mockReturnValue('****ret');
    mockCredentials.usingKeychain.mockReturnValue(false);
    mockCredentials.credentialSource.mockReturnValue('file');
    const writeSpy = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);

    await createProgram().parseAsync(['node', 'paubox', 'auth', 'status']);

    const output = writeSpy.mock.calls.map((c) => c[0]).join('');
    expect(output).toContain('Authenticated');
    expect(output).toContain('****ret');
    writeSpy.mockRestore();
  });

  it('outputs JSON with --json flag', async () => {
    mockCredentials.loadCredentials.mockResolvedValue({ apiKey: 'sekret' });
    mockCredentials.maskApiKey.mockReturnValue('****ret');
    mockCredentials.usingKeychain.mockReturnValue(true);
    mockCredentials.credentialSource.mockReturnValue('keychain');
    const writeSpy = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);

    await createProgram().parseAsync(['node', 'paubox', '--json', 'auth', 'status']);

    const output = writeSpy.mock.calls.map((c) => c[0]).join('');
    const parsed = JSON.parse(output);
    expect(parsed.authenticated).toBe(true);
    expect(parsed).not.toHaveProperty('apiUsername');
    writeSpy.mockRestore();
  });

  it('JSON reports formsApiKey null when email-authenticated without a forms key', async () => {
    mockCredentials.loadCredentials.mockResolvedValue({ apiKey: 'sekret' });
    mockCredentials.maskApiKey.mockImplementation((k: string) => '****' + k.slice(-4));
    mockCredentials.usingKeychain.mockReturnValue(true);
    mockCredentials.credentialSource.mockReturnValue('keychain');
    const writeSpy = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);

    await createProgram().parseAsync(['node', 'paubox', '--json', 'auth', 'status']);

    const parsed = JSON.parse(writeSpy.mock.calls.map((c) => c[0]).join(''));
    expect(parsed).toEqual({
      authenticated: true,
      apiKey: '****kret',
      formsApiKey: null,
      storage: 'OS keychain',
    });
    writeSpy.mockRestore();
  });

  it('JSON includes masked formsApiKey when email-authenticated with a forms key', async () => {
    mockCredentials.loadCredentials.mockResolvedValue({
      apiKey: 'sekret',
      formsApiKey: 'forms-key-9876',
    });
    mockCredentials.maskApiKey.mockImplementation((k: string) => '****' + k.slice(-4));
    mockCredentials.usingKeychain.mockReturnValue(false);
    mockCredentials.credentialSource.mockReturnValue('file');
    const writeSpy = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);

    await createProgram().parseAsync(['node', 'paubox', '--json', 'auth', 'status']);

    const parsed = JSON.parse(writeSpy.mock.calls.map((c) => c[0]).join(''));
    expect(parsed).toEqual({
      authenticated: true,
      apiKey: '****kret',
      formsApiKey: '****9876',
      storage: 'config file',
      // Reported separately: the two keys can come from different stores.
      formsStorage: 'config file',
    });
    writeSpy.mockRestore();
  });

  it('ignores a leftover apiUsername field from an old stored blob', async () => {
    // Back-compat: blobs saved by older versions may still carry apiUsername.
    mockCredentials.loadCredentials.mockResolvedValue({
      apiUsername: 'olduser',
      apiKey: 'sekret',
      formsApiKey: 'forms-key-9876',
    } as never);
    mockCredentials.maskApiKey.mockImplementation((k: string) => '****' + k.slice(-4));
    mockCredentials.usingKeychain.mockReturnValue(false);
    mockCredentials.credentialSource.mockReturnValue('file');
    const writeSpy = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);

    await createProgram().parseAsync(['node', 'paubox', '--json', 'auth', 'status']);

    const parsed = JSON.parse(writeSpy.mock.calls.map((c) => c[0]).join(''));
    expect(parsed).toEqual({
      authenticated: true,
      apiKey: '****kret',
      formsApiKey: '****9876',
      storage: 'config file',
      // Reported separately: the two keys can come from different stores.
      formsStorage: 'config file',
    });
    expect(parsed).not.toHaveProperty('apiUsername');
    writeSpy.mockRestore();
  });

  it('human output shows the forms key line when set', async () => {
    mockCredentials.loadCredentials.mockResolvedValue({
      apiKey: 'sekret',
      formsApiKey: 'forms-key-9876',
    });
    mockCredentials.maskApiKey.mockImplementation((k: string) => '****' + k.slice(-4));
    mockCredentials.usingKeychain.mockReturnValue(false);
    mockCredentials.credentialSource.mockReturnValue('file');
    const writeSpy = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);

    await createProgram().parseAsync(['node', 'paubox', 'auth', 'status']);

    const output = writeSpy.mock.calls.map((c) => c[0]).join('');
    expect(output).toContain('Authenticated');
    expect(output).toContain('Forms API key: ****9876');
    writeSpy.mockRestore();
  });

  it('human output suggests set-forms-key when authenticated without a forms key', async () => {
    mockCredentials.loadCredentials.mockResolvedValue({ apiKey: 'sekret' });
    mockCredentials.maskApiKey.mockImplementation((k: string) => '****' + k.slice(-4));
    mockCredentials.usingKeychain.mockReturnValue(false);
    mockCredentials.credentialSource.mockReturnValue('file');
    const writeSpy = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);

    await createProgram().parseAsync(['node', 'paubox', 'auth', 'status']);

    const output = writeSpy.mock.calls.map((c) => c[0]).join('');
    expect(output).toContain(
      'Forms API key: not set. Run `paubox auth login --web` and approve Forms, or `paubox auth set-forms-key`.',
    );
    expect(output).not.toContain('Forms API key: not set. Run `paubox auth set-forms-key`.');
    writeSpy.mockRestore();
  });

  it('reports forms-only credentials (empty apiKey) as not email-authenticated', async () => {
    mockCredentials.loadCredentials.mockResolvedValue({
      apiKey: '',
      formsApiKey: 'forms-key-9876',
    });
    mockCredentials.maskApiKey.mockImplementation((k: string) => '****' + k.slice(-4));
    mockCredentials.usingKeychain.mockReturnValue(false);
    mockCredentials.credentialSource.mockReturnValue('file');
    const writeSpy = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);

    await createProgram().parseAsync(['node', 'paubox', 'auth', 'status']);

    const output = writeSpy.mock.calls.map((c) => c[0]).join('');
    expect(output).toContain('Email API: not authenticated');
    expect(output).toContain('paubox auth login');
    expect(output).toContain('Forms API key: ****9876');
    writeSpy.mockRestore();
  });

  it('outputs forms-only JSON shape with authenticated false', async () => {
    mockCredentials.loadCredentials.mockResolvedValue({
      apiKey: '',
      formsApiKey: 'forms-key-9876',
    });
    mockCredentials.maskApiKey.mockImplementation((k: string) => '****' + k.slice(-4));
    mockCredentials.usingKeychain.mockReturnValue(true);
    mockCredentials.credentialSource.mockReturnValue('keychain');
    const writeSpy = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);

    await createProgram().parseAsync(['node', 'paubox', '--json', 'auth', 'status']);

    const parsed = JSON.parse(writeSpy.mock.calls.map((c) => c[0]).join(''));
    expect(parsed).toEqual({
      authenticated: false,
      formsApiKey: '****9876',
      storage: 'OS keychain',
    });
    writeSpy.mockRestore();
  });
});

describe('paubox auth set-forms-key', () => {
  it('saves the forms key standalone with an empty apiKey when no creds exist', async () => {
    const { password } = await import('@inquirer/prompts');
    (password as jest.Mock).mockResolvedValue('forms-key-9876');
    mockCredentials.loadStoredCredentials.mockResolvedValue(null);
    mockCredentials.saveCredentials.mockResolvedValue({ source: 'file' });
    mockCredentials.maskApiKey.mockImplementation((k: string) => '****' + k.slice(-4));
    mockCredentials.usingKeychain.mockReturnValue(false);
    mockCredentials.credentialSource.mockReturnValue('file');
    const writeSpy = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);

    await createProgram().parseAsync(['node', 'paubox', 'auth', 'set-forms-key']);

    expect(mockCredentials.saveCredentials).toHaveBeenCalledWith({
      apiKey: '',
      formsApiKey: 'forms-key-9876',
    });
    const output = writeSpy.mock.calls.map((c) => c[0]).join('');
    expect(output).toContain('Forms API key saved');
    expect(output).toContain('****9876');
    expect(output).toContain('config file');
    writeSpy.mockRestore();
  });

  it('preserves the existing apiKey when saving the forms key', async () => {
    const { password } = await import('@inquirer/prompts');
    (password as jest.Mock).mockResolvedValue('forms-key-9876');
    mockCredentials.loadStoredCredentials.mockResolvedValue({ apiKey: 'sekret' });
    mockCredentials.saveCredentials.mockResolvedValue({ source: 'keychain' });
    mockCredentials.maskApiKey.mockImplementation((k: string) => '****' + k.slice(-4));
    mockCredentials.usingKeychain.mockReturnValue(true);
    mockCredentials.credentialSource.mockReturnValue('keychain');
    jest.spyOn(process.stdout, 'write').mockImplementation(() => true);

    await createProgram().parseAsync(['node', 'paubox', 'auth', 'set-forms-key']);

    expect(mockCredentials.saveCredentials).toHaveBeenCalledWith({
      apiKey: 'sekret',
      formsApiKey: 'forms-key-9876',
    });
  });

  it('trims whitespace from the entered key', async () => {
    const { password } = await import('@inquirer/prompts');
    (password as jest.Mock).mockResolvedValue('  forms-key-9876  ');
    mockCredentials.loadStoredCredentials.mockResolvedValue(null);
    mockCredentials.saveCredentials.mockResolvedValue({ source: 'file' });
    mockCredentials.maskApiKey.mockImplementation((k: string) => '****' + k.slice(-4));
    mockCredentials.usingKeychain.mockReturnValue(false);
    mockCredentials.credentialSource.mockReturnValue('file');
    jest.spyOn(process.stdout, 'write').mockImplementation(() => true);

    await createProgram().parseAsync(['node', 'paubox', 'auth', 'set-forms-key']);

    expect(mockCredentials.saveCredentials).toHaveBeenCalledWith({
      apiKey: '',
      formsApiKey: 'forms-key-9876',
    });
  });

  it('rejects with AuthError when the key is empty', async () => {
    const { password } = await import('@inquirer/prompts');
    (password as jest.Mock).mockResolvedValue('   ');

    await expect(
      createProgram().parseAsync(['node', 'paubox', 'auth', 'set-forms-key']),
    ).rejects.toThrow('Forms API key is required.');
    expect(mockCredentials.saveCredentials).not.toHaveBeenCalled();
  });

  it('outputs JSON shape with --json flag', async () => {
    const { password } = await import('@inquirer/prompts');
    (password as jest.Mock).mockResolvedValue('forms-key-9876');
    mockCredentials.loadStoredCredentials.mockResolvedValue(null);
    mockCredentials.saveCredentials.mockResolvedValue({ source: 'keychain' });
    mockCredentials.maskApiKey.mockImplementation((k: string) => '****' + k.slice(-4));
    mockCredentials.usingKeychain.mockReturnValue(true);
    mockCredentials.credentialSource.mockReturnValue('keychain');
    const writeSpy = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);

    await createProgram().parseAsync(['node', 'paubox', '--json', 'auth', 'set-forms-key']);

    const parsed = JSON.parse(writeSpy.mock.calls.map((c) => c[0]).join(''));
    expect(parsed).toEqual({
      status: 'ok',
      formsApiKey: '****9876',
      storage: 'OS keychain',
    });
    writeSpy.mockRestore();
  });

  it('keeps PAUBOX_API_KEY out of the keychain, so logout never revokes it', async () => {
    mockPassword.mockResolvedValue('forms-key-9876');
    mockCredentials.loadCredentials.mockResolvedValue({ apiKey: 'env-key' });
    mockCredentials.loadStoredCredentials.mockResolvedValue(null);
    mockCredentials.saveCredentials.mockResolvedValue({ source: 'keychain' });
    mockCredentials.maskApiKey.mockImplementation((k: string) => '****' + k.slice(-4));
    captureOutput();

    await run('auth', 'set-forms-key');

    expect(mockCredentials.saveCredentials).toHaveBeenCalledWith({ apiKey: '', formsApiKey: 'forms-key-9876' });
  });
});

describe('paubox auth login: choosing how to sign in', () => {
  beforeEach(() => {
    mockCredentials.saveCredentials.mockResolvedValue({ source: 'keychain' });
    mockCredentials.maskApiKey.mockImplementation((k: string) => '****' + k.slice(-4));
    mockSignIn.signInWithBrowser.mockResolvedValue(BROWSER_KEY);
    mockSignIn.keyScopes.mockResolvedValue(['email_api']);
    MockPauboxApiClient.prototype.validateCredentials = jest.fn().mockResolvedValue(true);
  });

  it('asks how to sign in when there is a terminal', async () => {
    setTerminal(true);
    mockSelect.mockResolvedValue('web');
    captureOutput();

    await run('auth', 'login');

    expect(mockSelect).toHaveBeenCalledWith({
      message: 'How do you want to sign in?',
      choices: [
        { name: 'Sign in with your browser', value: 'web' },
        { name: 'Paste an API key', value: 'key' },
      ],
    });
  });

  it('signs in with the browser when that is chosen', async () => {
    setTerminal(true);
    mockSelect.mockResolvedValue('web');
    captureOutput();

    await run('auth', 'login');

    expect(mockSignIn.signInWithBrowser).toHaveBeenCalledTimes(1);
    expect(mockPassword).not.toHaveBeenCalled();
    expect(mockCredentials.saveCredentials).toHaveBeenCalledWith({ apiKey: BROWSER_KEY });
  });

  it('prompts for a key when pasting is chosen', async () => {
    setTerminal(true);
    mockSelect.mockResolvedValue('key');
    mockPassword.mockResolvedValue('pasted-key');
    captureOutput();

    await run('auth', 'login');

    expect(mockPassword).toHaveBeenCalledWith({ message: 'API key:', mask: '*' });
    expect(mockSignIn.signInWithBrowser).not.toHaveBeenCalled();
    expect(mockCredentials.saveCredentials).toHaveBeenCalledWith({ apiKey: 'pasted-key' });
  });

  it('--web skips the question', async () => {
    setTerminal(true);
    captureOutput();

    await run('auth', 'login', '--web');

    expect(mockSelect).not.toHaveBeenCalled();
    expect(mockSignIn.signInWithBrowser).toHaveBeenCalledTimes(1);
  });

  it('--web works with no terminal', async () => {
    captureOutput();

    await run('auth', 'login', '--web');

    expect(mockSignIn.signInWithBrowser).toHaveBeenCalledTimes(1);
  });

  it('--key skips the question and prompts in a terminal', async () => {
    setTerminal(true);
    mockPassword.mockResolvedValue('pasted-key');
    captureOutput();

    await run('auth', 'login', '--key');

    expect(mockSelect).not.toHaveBeenCalled();
    expect(mockPassword).toHaveBeenCalledTimes(1);
    expect(mockCredentials.saveCredentials).toHaveBeenCalledWith({ apiKey: 'pasted-key' });
  });

  it('--key reads the key from standard input with no terminal', async () => {
    const stdin = Readable.from(['piped-key\n']);
    jest.spyOn(process, 'stdin', 'get').mockReturnValue(stdin as unknown as typeof process.stdin);
    captureOutput();

    await run('auth', 'login', '--key');

    expect(mockPassword).not.toHaveBeenCalled();
    expect(mockCredentials.saveCredentials).toHaveBeenCalledWith({ apiKey: 'piped-key' });
  });

  it('refuses --web with --key', async () => {
    await expect(run('auth', 'login', '--web', '--key')).rejects.toThrow('Pass --web or --key, not both.');
    expect(mockSignIn.signInWithBrowser).not.toHaveBeenCalled();
  });

  it('with no terminal and no flag, fails and names both flags', async () => {
    const failure = run('auth', 'login');

    await expect(failure).rejects.toThrow('There is no terminal to ask how to sign in.');
    await expect(failure).rejects.toMatchObject({
      kind: 'validation',
      suggestion: expect.stringContaining('Pass --web to sign in with your browser, or --key'),
    });
    expect(mockSelect).not.toHaveBeenCalled();
    expect(mockCredentials.saveCredentials).not.toHaveBeenCalled();
  });

  it('treats --json as no terminal, so the question never lands in the JSON', async () => {
    setTerminal(true);

    await expect(run('--json', 'auth', 'login')).rejects.toThrow('There is no terminal to ask how to sign in.');
    expect(mockSelect).not.toHaveBeenCalled();
  });

  it('warns that PAUBOX_API_KEY outranks the key it just stored', async () => {
    process.env.PAUBOX_API_KEY = 'env-key';
    const output = captureOutput();

    await run('auth', 'login', '--web');

    expect(output.stderr()).toContain('PAUBOX_API_KEY is set and takes precedence over the stored key');
  });

  it('says nothing about PAUBOX_API_KEY when it is unset', async () => {
    const output = captureOutput();

    await run('auth', 'login', '--web');

    expect(output.stderr()).not.toContain('PAUBOX_API_KEY');
  });
});

describe('paubox auth login --web', () => {
  beforeEach(() => {
    mockCredentials.saveCredentials.mockResolvedValue({ source: 'keychain' });
    mockCredentials.maskApiKey.mockImplementation((k: string) => '****' + k.slice(-4));
    mockSignIn.signInWithBrowser.mockResolvedValue(BROWSER_KEY);
  });

  it('prints the approval URL to stderr, not stdout', async () => {
    mockSignIn.signInWithBrowser.mockImplementation(async ({ onUrl }) => {
      onUrl('https://next.paubox.test/mcp/approval?client=paubox-cli');
      return BROWSER_KEY;
    });
    mockSignIn.keyScopes.mockResolvedValue(['email_api']);
    const output = captureOutput();

    await run('--quiet', 'auth', 'login', '--web');

    expect(output.stderr()).toContain('https://next.paubox.test/mcp/approval?client=paubox-cli');
    expect(output.stdout()).not.toContain('next.paubox.test');
  });

  it('uses a key approved for Forms as the Forms key too', async () => {
    mockSignIn.keyScopes.mockResolvedValue(['email_api', 'forms']);
    mockCredentials.loadStoredCredentials.mockResolvedValue({ apiKey: 'old', formsApiKey: 'pasted-forms-key' });
    const output = captureOutput();

    await run('auth', 'login', '--web');

    expect(mockSignIn.keyScopes).toHaveBeenCalledWith(BROWSER_KEY);
    expect(mockCredentials.saveCredentials).toHaveBeenCalledWith({ apiKey: BROWSER_KEY, formsApiKey: BROWSER_KEY });
    expect(output.stdout()).toContain('Signed in (API key: ****7f3a, access: Email API, Forms, stored in OS keychain)');
  });

  it('keeps a stored Forms key when the new key has no Forms scope', async () => {
    mockSignIn.keyScopes.mockResolvedValue(['marketing']);
    mockCredentials.loadStoredCredentials.mockResolvedValue({ apiKey: 'old', formsApiKey: 'pasted-forms-key' });
    captureOutput();

    await run('auth', 'login', '--web');

    expect(mockCredentials.saveCredentials).toHaveBeenCalledWith({
      apiKey: BROWSER_KEY,
      formsApiKey: 'pasted-forms-key',
    });
  });

  it('outputs JSON with the method, scopes and masked keys', async () => {
    mockSignIn.keyScopes.mockResolvedValue(['email_api', 'forms']);
    const output = captureOutput();

    await run('--json', 'auth', 'login', '--web');

    expect(JSON.parse(output.stdout())).toEqual({
      status: 'ok',
      method: 'web',
      apiKey: '****7f3a',
      scopes: ['email_api', 'forms'],
      formsApiKey: '****7f3a',
      storage: 'OS keychain',
    });
  });

  it('still stores the key when its scopes cannot be read, and says Forms needs a key', async () => {
    mockSignIn.keyScopes.mockRejectedValue(new NetworkError('Could not reach Paubox.'));
    const output = captureOutput();

    await run('--json', 'auth', 'login', '--web');

    expect(mockCredentials.saveCredentials).toHaveBeenCalledWith({ apiKey: BROWSER_KEY });
    expect(JSON.parse(output.stdout())).toMatchObject({ scopes: null, formsApiKey: null });
    expect(output.stderr()).toContain("couldn't read the key's scopes: Could not reach Paubox.");
    expect(output.stderr()).toContain('paubox auth set-forms-key');
  });

  it('stores nothing when sign-in fails', async () => {
    mockSignIn.signInWithBrowser.mockRejectedValue(new AuthError('Sign-in was cancelled in the browser.'));

    await expect(run('auth', 'login', '--web')).rejects.toThrow('Sign-in was cancelled in the browser.');
    expect(mockCredentials.saveCredentials).not.toHaveBeenCalled();
  });

  it('never prints the key', async () => {
    mockSignIn.signInWithBrowser.mockImplementation(async ({ onUrl }) => {
      onUrl('https://next.paubox.test/mcp/approval');
      return BROWSER_KEY;
    });
    mockSignIn.keyScopes.mockResolvedValue(['email_api', 'forms']);
    for (const args of [['auth', 'login', '--web'], ['--json', 'auth', 'login', '--web']]) {
      const output = captureOutput();
      await run(...args);
      expect(output.stdout() + output.stderr()).not.toContain(BROWSER_KEY);
      jest.restoreAllMocks();
    }
  });
});

describe('paubox auth login --key (pasting a key)', () => {
  beforeEach(() => {
    setTerminal(true);
    MockPauboxApiClient.prototype.validateCredentials = jest.fn().mockResolvedValue(true);
    mockCredentials.saveCredentials.mockResolvedValue({ source: 'file' });
    mockCredentials.maskApiKey.mockImplementation((k: string) => '****' + k.slice(-4));
  });

  it('preserves an existing formsApiKey on re-login', async () => {
    mockPassword.mockResolvedValue('new-sekret');
    mockCredentials.loadStoredCredentials.mockResolvedValue({
      apiKey: 'old-sekret',
      formsApiKey: 'forms-key-9876',
    });
    captureOutput();

    await run('auth', 'login', '--key');

    expect(mockCredentials.saveCredentials).toHaveBeenCalledWith({
      apiKey: 'new-sekret',
      formsApiKey: 'forms-key-9876',
    });
  });

  it('keeps the stored Forms key, not one from PAUBOX_FORMS_API_KEY', async () => {
    mockPassword.mockResolvedValue('new-sekret');
    mockCredentials.loadStoredCredentials.mockResolvedValue({ apiKey: 'old-sekret' });
    mockCredentials.loadCredentials.mockResolvedValue({ apiKey: 'old-sekret', formsApiKey: 'env-forms-key' });
    captureOutput();

    await run('auth', 'login', '--key');

    expect(mockCredentials.saveCredentials).toHaveBeenCalledWith({ apiKey: 'new-sekret' });
  });

  it('saves only the apiKey when no prior credentials exist', async () => {
    mockPassword.mockResolvedValue('sekret');
    mockCredentials.loadStoredCredentials.mockResolvedValue(null);
    captureOutput();

    await run('auth', 'login', '--key');

    expect(mockCredentials.saveCredentials).toHaveBeenCalledWith({
      apiKey: 'sekret',
    });
  });

  it('prints the masked key and storage location on success', async () => {
    mockPassword.mockResolvedValue('sekret');
    const output = captureOutput();

    await run('auth', 'login', '--key');

    expect(output.stdout()).toContain('Authenticated (API key: ****kret, stored in config file)');
    expect(output.stdout() + output.stderr()).not.toContain('sekret');
  });

  it('outputs { status, apiKey, storage } JSON with --json flag', async () => {
    mockPassword.mockResolvedValue('sekret');
    mockCredentials.saveCredentials.mockResolvedValue({ source: 'keychain' });
    const output = captureOutput();

    await run('--json', 'auth', 'login', '--key');

    expect(JSON.parse(output.stdout())).toEqual({
      status: 'ok',
      apiKey: '****kret',
      storage: 'OS keychain',
    });
  });

  it('rejects with AuthError when the key is empty', async () => {
    mockPassword.mockResolvedValue('   ');

    await expect(run('auth', 'login', '--key')).rejects.toThrow('API key is required.');
    expect(mockCredentials.saveCredentials).not.toHaveBeenCalled();
  });

  it('throws AuthError on invalid credentials', async () => {
    mockPassword.mockResolvedValue('badkey');
    MockPauboxApiClient.prototype.validateCredentials = jest.fn().mockResolvedValue(false);

    await expect(run('auth', 'login', '--key')).rejects.toMatchObject({ kind: 'auth' });
    expect(mockCredentials.saveCredentials).not.toHaveBeenCalled();
  });
});

describe('paubox auth logout', () => {
  beforeEach(() => {
    mockCredentials.clearCredentials.mockResolvedValue();
  });

  it('revokes a browser sign-in, then removes the stored credentials', async () => {
    mockCredentials.loadStoredCredentials.mockResolvedValue({ apiKey: BROWSER_KEY, formsApiKey: BROWSER_KEY });
    mockSignIn.revokeAuthorizedApp.mockResolvedValue(true);
    const output = captureOutput();

    await run('auth', 'logout');

    expect(mockSignIn.revokeAuthorizedApp).toHaveBeenCalledTimes(1);
    expect(mockSignIn.revokeAuthorizedApp).toHaveBeenCalledWith(BROWSER_KEY);
    expect(mockSignIn.revokeAuthorizedApp.mock.invocationCallOrder[0]).toBeLessThan(
      mockCredentials.clearCredentials.mock.invocationCallOrder[0],
    );
    expect(output.stdout()).toContain('Signed out: sign-in revoked and credentials removed.');
  });

  it('removes a pasted key without revoking it', async () => {
    mockCredentials.loadStoredCredentials.mockResolvedValue({ apiKey: 'pasted-key' });
    mockSignIn.revokeAuthorizedApp.mockResolvedValue(false);
    const output = captureOutput();

    await run('auth', 'logout');

    expect(mockSignIn.revokeAuthorizedApp).toHaveBeenCalledWith('pasted-key');
    expect(mockCredentials.clearCredentials).toHaveBeenCalledTimes(1);
    expect(output.stdout()).toContain('Credentials removed.');
    expect(output.stdout()).not.toContain('revoked');
  });

  it('also tries a separate stored Forms key, which may be an earlier sign-in', async () => {
    mockCredentials.loadStoredCredentials.mockResolvedValue({ apiKey: 'pasted-key', formsApiKey: BROWSER_KEY });
    mockSignIn.revokeAuthorizedApp.mockImplementation(async (key) => key === BROWSER_KEY);
    const output = captureOutput();

    await run('--json', 'auth', 'logout');

    expect(mockSignIn.revokeAuthorizedApp.mock.calls).toEqual([['pasted-key'], [BROWSER_KEY]]);
    expect(JSON.parse(output.stdout())).toEqual({ status: 'ok', revoked: true, revokeFailed: false });
  });

  it('revokes only stored keys, never one from the environment', async () => {
    mockCredentials.loadStoredCredentials.mockResolvedValue(null);
    mockCredentials.loadCredentials.mockResolvedValue({ apiKey: 'env-key' });
    const output = captureOutput();

    await run('--json', 'auth', 'logout');

    expect(mockSignIn.revokeAuthorizedApp).not.toHaveBeenCalled();
    expect(mockCredentials.clearCredentials).toHaveBeenCalledTimes(1);
    expect(JSON.parse(output.stdout())).toEqual({ status: 'ok', revoked: false, revokeFailed: false });
  });

  it('still removes the credentials when Paubox cannot be reached, and says where to revoke', async () => {
    mockCredentials.loadStoredCredentials.mockResolvedValue({ apiKey: BROWSER_KEY });
    mockSignIn.revokeAuthorizedApp.mockRejectedValue(new NetworkError('Could not reach Paubox.'));
    const output = captureOutput();

    await run('auth', 'logout');

    expect(mockCredentials.clearCredentials).toHaveBeenCalledTimes(1);
    expect(output.stderr()).toContain("Couldn't reach Paubox to revoke a browser sign-in: Could not reach Paubox.");
    expect(output.stderr()).toContain('Settings → Authorized Apps');
    expect(output.stdout()).toContain('Credentials removed.');
    expect(output.stdout() + output.stderr()).not.toContain(BROWSER_KEY);
  });

  it('shows a failed revoke under --quiet, and flags it in JSON', async () => {
    mockCredentials.loadStoredCredentials.mockResolvedValue({ apiKey: BROWSER_KEY });
    mockSignIn.revokeAuthorizedApp.mockRejectedValue(new NetworkError('Could not reach Paubox.'));
    const output = captureOutput();

    await run('--quiet', '--json', 'auth', 'logout');

    expect(output.stderr()).toContain("Couldn't reach Paubox to revoke a browser sign-in");
    expect(JSON.parse(output.stdout())).toEqual({ status: 'ok', revoked: false, revokeFailed: true });
    expect(mockCredentials.clearCredentials).toHaveBeenCalledTimes(1);
  });
});

describe('paubox auth login: replacing a stored key', () => {
  beforeEach(() => {
    mockCredentials.saveCredentials.mockResolvedValue({ source: 'keychain' });
    mockCredentials.maskApiKey.mockImplementation((k: string) => '****' + k.slice(-4));
    mockSignIn.signInWithBrowser.mockResolvedValue(BROWSER_KEY);
    mockSignIn.keyScopes.mockResolvedValue(['email_api']);
    MockPauboxApiClient.prototype.validateCredentials = jest.fn().mockResolvedValue(true);
  });

  it('revokes the browser sign-in a new browser sign-in replaces, after saving', async () => {
    mockCredentials.loadStoredCredentials.mockResolvedValue({ apiKey: 'old-browser-key' });
    mockSignIn.revokeAuthorizedApp.mockResolvedValue(true);
    const output = captureOutput();

    await run('auth', 'login', '--web');

    expect(mockSignIn.revokeAuthorizedApp.mock.calls).toEqual([['old-browser-key']]);
    expect(mockCredentials.saveCredentials.mock.invocationCallOrder[0]).toBeLessThan(
      mockSignIn.revokeAuthorizedApp.mock.invocationCallOrder[0],
    );
    expect(output.stdout()).toContain('Revoked the browser sign-in this replaces.');
  });

  it('revokes a replaced browser sign-in when a key is pasted', async () => {
    setTerminal(true);
    mockPassword.mockResolvedValue('pasted-key');
    mockCredentials.loadStoredCredentials.mockResolvedValue({ apiKey: 'old-browser-key' });
    mockSignIn.revokeAuthorizedApp.mockResolvedValue(true);
    captureOutput();

    await run('auth', 'login', '--key');

    expect(mockSignIn.revokeAuthorizedApp.mock.calls).toEqual([['old-browser-key']]);
  });

  it('leaves a replaced key alone when it stays on as the Forms key', async () => {
    setTerminal(true);
    mockPassword.mockResolvedValue('pasted-key');
    mockCredentials.loadStoredCredentials.mockResolvedValue({ apiKey: 'old-browser-key', formsApiKey: 'old-browser-key' });
    captureOutput();

    await run('auth', 'login', '--key');

    expect(mockCredentials.saveCredentials).toHaveBeenCalledWith({ apiKey: 'pasted-key', formsApiKey: 'old-browser-key' });
    expect(mockSignIn.revokeAuthorizedApp).not.toHaveBeenCalled();
  });

  it('says nothing when the replaced key was pasted (404)', async () => {
    mockCredentials.loadStoredCredentials.mockResolvedValue({ apiKey: 'old-pasted-key' });
    mockSignIn.revokeAuthorizedApp.mockResolvedValue(false);
    const output = captureOutput();

    await run('auth', 'login', '--web');

    expect(output.stdout()).not.toContain('Revoked');
    expect(output.stderr()).toBe('');
  });

  it('still signs in when the replaced key cannot be revoked, and says where to check', async () => {
    mockCredentials.loadStoredCredentials.mockResolvedValue({ apiKey: 'old-browser-key' });
    mockSignIn.revokeAuthorizedApp.mockRejectedValue(new NetworkError('Could not reach Paubox.'));
    const output = captureOutput();

    await run('auth', 'login', '--web');

    expect(mockCredentials.saveCredentials).toHaveBeenCalledWith({ apiKey: BROWSER_KEY });
    expect(output.stderr()).toContain('Settings → Authorized Apps');
  });

  it('revokes the new key when it cannot be stored, then fails', async () => {
    mockCredentials.loadStoredCredentials.mockResolvedValue({ apiKey: 'old-browser-key' });
    mockCredentials.saveCredentials.mockRejectedValue(new Error('EACCES: permission denied'));
    mockSignIn.revokeAuthorizedApp.mockResolvedValue(true);

    await expect(run('auth', 'login', '--web')).rejects.toThrow('EACCES: permission denied');
    expect(mockSignIn.revokeAuthorizedApp.mock.calls).toEqual([[BROWSER_KEY]]);
  });
});
