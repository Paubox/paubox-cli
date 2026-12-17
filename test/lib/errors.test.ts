import { AuthError } from '../../src/lib/errors';

describe('AuthError.missing', () => {
  it('offers browser sign-in or a pasted key when no key is stored', () => {
    const err = AuthError.missing('email');
    expect(err.suggestion).toBe('Run `paubox auth login` to sign in with your browser or paste an API key.');
    expect(err.suggestion).not.toContain('paste an Email API key from the Paubox dashboard');
  });

  it('offers a Forms-approved browser sign-in before set-forms-key', () => {
    const err = AuthError.missing('forms');
    expect(err.suggestion).toBe(
      'Run `paubox auth login --web` and approve Forms, or `paubox auth set-forms-key` with a ' +
        'scoped API key that carries the "forms" scope.',
    );
    expect(err.suggestion).not.toMatch(/^Run `paubox auth set-forms-key`/);
  });
});
