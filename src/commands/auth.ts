import { password, select } from '@inquirer/prompts';
import type { Command } from 'commander';
import { PauboxApiClient } from '../lib/api';
import * as credentials from '../lib/credentials';
import { AuthError, PauboxError, ValidationError } from '../lib/errors';
import { printInfo, printJson, printNotice, printSuccess, printWarning } from '../lib/output';
import { keyScopes, revokeAuthorizedApp, signInWithBrowser } from '../lib/sign-in';
import type { OutputOptions, PauboxCredentials } from '../types';
import { readStdin } from './feedback';

/**
 * Reports where the credential actually landed, not where we hoped it would.
 * Saying "OS keychain" after falling back to a plaintext file would understate
 * how the secret is protected.
 */
function describeStorage(saved: credentials.SaveResult): string {
  if (saved.source === 'keychain') return 'OS keychain';
  if (saved.keychainError) return 'config file (OS keychain unavailable)';
  return 'config file';
}

function describeSource(source: credentials.CredentialSource | null): string {
  switch (source) {
    case 'environment':
      return 'environment';
    case 'keychain':
      return 'OS keychain';
    default:
      return 'config file';
  }
}

type LoginMethod = 'web' | 'key';

async function chooseLoginMethod(flags: { web?: boolean; key?: boolean }, opts: OutputOptions): Promise<LoginMethod> {
  if (flags.web && flags.key) throw new ValidationError('Pass --web or --key, not both.');
  if (flags.web) return 'web';
  if (flags.key) return 'key';
  // --json counts as no terminal: the prompt would write into the JSON on stdout.
  if (process.stdin.isTTY !== true || process.stdout.isTTY !== true || opts.json) {
    throw new ValidationError(
      'There is no terminal to ask how to sign in.',
      'Pass --web to sign in with your browser, or --key to read an API key from standard input. ' +
        'In CI, set PAUBOX_API_KEY instead.',
    );
  }
  return select<LoginMethod>({
    message: 'How do you want to sign in?',
    choices: [
      { name: 'Sign in with your browser', value: 'web' },
      { name: 'Paste an API key', value: 'key' },
    ],
  });
}

/**
 * Revokes the authorized app behind each key; IAM answers 404 for a pasted key, which is left alone.
 * Never throws. A failure is shown even under --quiet, since the key may still be live.
 */
async function revokeKeys(keys: Array<string | undefined>): Promise<{ revoked: boolean; failed: boolean }> {
  let revoked = false;
  let failed = false;
  for (const key of new Set(keys.filter((k): k is string => Boolean(k)))) {
    try {
      revoked = (await revokeAuthorizedApp(key)) || revoked;
    } catch (err) {
      failed = true;
      printWarning(
        `Couldn't reach Paubox to revoke a browser sign-in: ${err instanceof Error ? err.message : String(err)} ` +
          'Check Settings → Authorized Apps on next.paubox.com.',
      );
    }
  }
  return { revoked, failed };
}

/** A key login replaces is unreachable afterwards, so a browser sign-in behind it is revoked now. */
async function revokeReplaced(
  previous: PauboxCredentials | null,
  next: PauboxCredentials,
  opts: OutputOptions,
): Promise<void> {
  const kept = new Set([next.apiKey, next.formsApiKey]);
  const { revoked } = await revokeKeys([previous?.apiKey, previous?.formsApiKey].filter((k) => !kept.has(k)));
  if (revoked) printInfo('Revoked the browser sign-in this replaces.', opts);
}

const SCOPE_LABELS: Record<string, string> = {
  email_api: 'Email API',
  forms: 'Forms',
  marketing: 'Marketing',
  inbound_security: 'Inbound Security',
  full_access: 'Full Access',
};

async function loginWithKey(opts: OutputOptions): Promise<void> {
  const raw = process.stdin.isTTY ? await password({ message: 'API key:', mask: '*' }) : await readStdin();
  const apiKey = raw.trim();
  if (!apiKey) {
    throw new AuthError('API key is required.');
  }

  printInfo('Validating credentials…', opts);
  const client = new PauboxApiClient({ apiKey });
  const valid = await client.validateCredentials();
  if (!valid) {
    throw AuthError.invalid('email');
  }

  const existing = await credentials.loadStoredCredentials();
  const next = { apiKey, ...(existing?.formsApiKey ? { formsApiKey: existing.formsApiKey } : {}) };
  const saved = await credentials.saveCredentials(next);
  await revokeReplaced(existing, next, opts);

  const storage = describeStorage(saved);
  const masked = credentials.maskApiKey(apiKey);
  if (opts.json) {
    printJson({ status: 'ok', apiKey: masked, storage });
  } else {
    printSuccess(`Authenticated (API key: ${masked}, stored in ${storage})`, opts);
  }
}

async function loginWithBrowser(opts: OutputOptions): Promise<void> {
  const apiKey = await signInWithBrowser({
    onUrl: (url) => printNotice(`Opening your browser to sign in. If it doesn't open, visit:\n\n  ${url}\n`),
  });

  // Stored even when the scopes can't be read: the key exists now, and logout can revoke it.
  let scopes: string[] | null = null;
  try {
    scopes = await keyScopes(apiKey);
  } catch (err) {
    printWarning(
      `Signed in, but couldn't read the key's scopes: ${err instanceof Error ? err.message : String(err)} ` +
        'Forms commands will need `paubox auth set-forms-key` until you sign in again.',
      opts,
    );
  }

  // A key approved for Forms serves the Forms commands too, so no separate set-forms-key.
  const existing = await credentials.loadStoredCredentials();
  const formsApiKey = scopes?.includes('forms') ? apiKey : existing?.formsApiKey;
  const next = { apiKey, ...(formsApiKey ? { formsApiKey } : {}) };
  const saved = await credentials.saveCredentials(next).catch(async (err: unknown) => {
    // Unstored, the new key would stay live with nothing on this computer to revoke it.
    await revokeAuthorizedApp(apiKey).catch(() => false);
    throw err;
  });
  await revokeReplaced(existing, next, opts);

  const storage = describeStorage(saved);
  const masked = credentials.maskApiKey(apiKey);
  if (opts.json) {
    printJson({
      status: 'ok',
      method: 'web',
      apiKey: masked,
      scopes,
      formsApiKey: formsApiKey ? credentials.maskApiKey(formsApiKey) : null,
      storage,
    });
    return;
  }
  const access = scopes?.length ? `, access: ${scopes.map((s) => SCOPE_LABELS[s] ?? s).join(', ')}` : '';
  printSuccess(`Signed in (API key: ${masked}${access}, stored in ${storage})`, opts);
}

export function registerAuthCommands(program: Command): void {
  const auth = program
    .command('auth')
    .description('Manage Paubox API authentication');

  auth
    .command('login')
    .description('Sign in with your browser, or paste an API key')
    .option('--web', 'Sign in with your browser')
    .option('--key', 'Paste an API key (read from standard input when there is no terminal)')
    .action(async (cmdOpts: { web?: boolean; key?: boolean }) => {
      const opts = program.opts<OutputOptions>();
      try {
        const method = await chooseLoginMethod(cmdOpts, opts);
        if (method === 'web') await loginWithBrowser(opts);
        else await loginWithKey(opts);
        if (process.env[credentials.ENV_API_KEY]?.trim()) {
          printWarning(
            `${credentials.ENV_API_KEY} is set and takes precedence over the stored key. Unset it to use the key you just stored.`,
            opts,
          );
        }
      } catch (err) {
        // Only an unrecognised failure becomes an AuthError. Flattening a
        // NetworkError into "credentials are invalid" is how a DNS outage used
        // to read as a bad API key.
        if (err instanceof PauboxError) throw err;
        throw new AuthError(String(err));
      }
    });

  auth
    .command('set-forms-key')
    .description('Save a Forms API key (scoped key with the "forms" scope)')
    .action(async () => {
      const opts = program.opts<OutputOptions>();
      try {
        const formsApiKey = await password({
          message: "Forms API key (scoped key with the 'forms' scope):",
          mask: '*',
        });

        if (!formsApiKey.trim()) {
          throw new AuthError('Forms API key is required.');
        }

        // Build the object explicitly (no spread) so legacy fields from
        // pre-key-only stored blobs are dropped rather than re-persisted.
        // Stored only: a PAUBOX_API_KEY copied in here would later be revoked by logout.
        const existing = await credentials.loadStoredCredentials();
        const saved = await credentials.saveCredentials({
          apiKey: existing?.apiKey ?? '',
          formsApiKey: formsApiKey.trim(),
        });

        const storage = describeStorage(saved);
        const masked = credentials.maskApiKey(formsApiKey.trim());
        if (opts.json) {
          printJson({ status: 'ok', formsApiKey: masked, storage });
        } else {
          printSuccess(`Forms API key saved (${masked}, stored in ${storage})`, opts);
        }
      } catch (err) {
        // Only an unrecognised failure becomes an AuthError. Flattening a
        // NetworkError into "credentials are invalid" is how a DNS outage used
        // to read as a bad API key.
        if (err instanceof PauboxError) throw err;
        throw new AuthError(String(err));
      }
    });

  auth
    .command('logout')
    .description('Revoke a browser sign-in and remove stored credentials')
    .action(async () => {
      const opts = program.opts<OutputOptions>();
      // The stored keys only: a key from the environment is not ours to revoke.
      const stored = await credentials.loadStoredCredentials();
      // Still signs out locally on failure: keeping the key would not make revoking it later any easier.
      const { revoked, failed } = await revokeKeys([stored?.apiKey, stored?.formsApiKey]);
      await credentials.clearCredentials();
      if (opts.json) {
        printJson({ status: 'ok', revoked, revokeFailed: failed });
      } else {
        printSuccess(revoked ? 'Signed out: sign-in revoked and credentials removed.' : 'Credentials removed.', opts);
      }
    });

  auth
    .command('status')
    .description('Show authentication status')
    .action(async () => {
      const opts = program.opts<OutputOptions>();
      const creds = await credentials.loadCredentials();
      const emailAuthenticated = Boolean(creds && creds.apiKey);
      const maskedFormsKey = creds?.formsApiKey
        ? credentials.maskApiKey(creds.formsApiKey)
        : null;

      if (!creds || (!emailAuthenticated && !maskedFormsKey)) {
        if (opts.json) {
          printJson({ authenticated: false, formsApiKey: null });
        } else {
          printInfo('Not authenticated. Run `paubox auth login`.', opts);
        }
        return;
      }

      // Reported per key: with only PAUBOX_API_KEY set, the Email key comes
      // from the environment while the Forms key is still read from the
      // keychain, and one label for both would be wrong about one of them.
      const sources = credentials.credentialSources();
      const storage = describeSource(sources.apiKey ?? credentials.credentialSource());
      const formsStorage = describeSource(sources.formsApiKey ?? credentials.credentialSource());
      if (opts.json) {
        if (emailAuthenticated) {
          printJson({
            authenticated: true,
            apiKey: credentials.maskApiKey(creds.apiKey),
            formsApiKey: maskedFormsKey,
            storage,
            ...(maskedFormsKey ? { formsStorage } : {}),
          });
        } else {
          printJson({ authenticated: false, formsApiKey: maskedFormsKey, storage: formsStorage });
        }
        return;
      }

      if (emailAuthenticated) {
        const masked = credentials.maskApiKey(creds.apiKey);
        printSuccess(`Authenticated (API key: ${masked}, stored in ${storage})`, opts);
        if (maskedFormsKey) {
          printSuccess(`Forms API key: ${maskedFormsKey} (stored in ${formsStorage})`, opts);
        } else {
          printInfo('Forms API key: not set. Run `paubox auth login --web` and approve Forms, or `paubox auth set-forms-key`.', opts);
        }
      } else {
        printInfo('Email API: not authenticated. Run `paubox auth login`.', opts);
        printSuccess(`Forms API key: ${maskedFormsKey} (stored in ${formsStorage})`, opts);
      }
    });
}
