import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createProgram } from '../../src/index';
import * as remote from '../../src/lib/project/remote';
import type { RemoteState } from '../../src/lib/project/remote';

jest.mock('../../src/lib/project/remote', () => ({
  ...jest.requireActual('../../src/lib/project/remote'),
  loadClients: jest.fn(),
  fetchRemote: jest.fn(),
}));

const mockRemote = remote as jest.Mocked<typeof remote>;
const HOOK_ID = '11111111-2222-3333-4444-555555555555';

const webhooks = {
  createSubscription: jest.fn(),
  updateSubscription: jest.fn(),
  deleteSubscription: jest.fn(),
};

function state(): RemoteState {
  return {
    webhooks: [
      {
        id: HOOK_ID,
        target_url: 'https://hooks.example.com/paubox',
        status: 'active',
        events: ['forms.submission.created'],
        created_at: '',
        updated_at: '',
      },
    ],
    templates: [{ id: 5, name: 'welcome', body: 'Hello {{name}}' }],
    skipped: [{ section: 'forms', reason: 'no Forms API key is stored' }],
  };
}

let dir: string;
let file: string;
let cwd: string;

beforeEach(() => {
  jest.clearAllMocks();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paubox-cmd-'));
  file = path.join(dir, 'paubox.toml');
  cwd = process.cwd();
  process.chdir(dir);
  mockRemote.loadClients.mockResolvedValue({ email: {}, webhooks, forms: null } as unknown as remote.ProjectClients);
  mockRemote.fetchRemote.mockImplementation(async (_c, sections) => {
    const all = state();
    const out: RemoteState = { skipped: all.skipped.filter((s) => sections.includes(s.section)) };
    if (sections.includes('webhooks')) out.webhooks = all.webhooks;
    if (sections.includes('templates')) out.templates = all.templates;
    return out;
  });
});

afterEach(() => {
  process.chdir(cwd);
  fs.rmSync(dir, { recursive: true, force: true });
  process.exitCode = undefined;
});

async function run(...args: string[]): Promise<string> {
  const out = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
  const err = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
  try {
    await createProgram().parseAsync(['node', 'paubox', ...args]);
    return out.mock.calls.map((c) => c[0]).join('');
  } finally {
    out.mockRestore();
    err.mockRestore();
  }
}

describe('paubox config pull', () => {
  it('writes paubox.toml and the template files', async () => {
    const output = JSON.parse(await run('--json', 'config', 'pull'));
    expect(output.written).toEqual(['paubox.toml', 'paubox/templates/welcome.hbs']);
    expect(fs.readFileSync(file, 'utf8')).toContain(`id = "${HOOK_ID}"`);
    expect(fs.readFileSync(path.join(dir, 'paubox/templates/welcome.hbs'), 'utf8')).toBe('Hello {{name}}');
  });

  it('refuses to overwrite unpushed edits without --force', async () => {
    await run('config', 'pull');
    fs.writeFileSync(path.join(dir, 'paubox/templates/welcome.hbs'), 'Edited');
    await expect(run('config', 'pull')).rejects.toThrow(/changes that are not on your account/);
    await run('config', 'pull', '--force');
    expect(fs.readFileSync(path.join(dir, 'paubox/templates/welcome.hbs'), 'utf8')).toBe('Hello {{name}}');
  });

  it('refreshes only the sections the file manages', async () => {
    fs.writeFileSync(file, 'version = 1\ntemplates = []\n');
    await run('config', 'pull', '--force');
    const text = fs.readFileSync(file, 'utf8');
    expect(text).toContain('[[templates]]');
    expect(text).not.toContain('[[webhooks]]');
  });

  it('rejects an unknown --section', async () => {
    await expect(run('config', 'pull', '--section', 'widgets')).rejects.toThrow(/Unknown section: widgets/);
  });
});

describe('paubox config diff', () => {
  it('prints the plan as JSON and sets the exit code on drift', async () => {
    await run('config', 'pull');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('enabled = true', 'enabled = false'));
    const plan = JSON.parse(await run('--json', 'config', 'diff', '--exit-code'));
    expect(plan.changes).toEqual([
      expect.objectContaining({ section: 'webhooks', action: 'update', details: ['enabled: true → false'] }),
    ]);
    expect(process.exitCode).toBe(1);
  });

  it('fails clearly when there is no paubox.toml', async () => {
    await expect(run('config', 'diff')).rejects.toThrow(/paubox.toml not found/);
  });
});

describe('paubox config push', () => {
  beforeEach(async () => {
    await run('config', 'pull');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('enabled = true', 'enabled = false'));
  });

  it('requires --yes when it cannot prompt', async () => {
    await expect(run('config', 'push')).rejects.toThrow(/pass --yes/);
    expect(webhooks.updateSubscription).not.toHaveBeenCalled();
  });

  it('changes nothing under --dry-run', async () => {
    await run('config', 'push', '--dry-run');
    expect(webhooks.updateSubscription).not.toHaveBeenCalled();
  });

  it('applies the plan with --yes', async () => {
    webhooks.updateSubscription.mockResolvedValue({});
    const result = JSON.parse(await run('--json', 'config', 'push', '--yes'));
    expect(webhooks.updateSubscription).toHaveBeenCalledWith(HOOK_ID, { status: 'disabled' });
    expect(result.applied).toEqual([
      { section: 'webhooks', action: 'update', target: 'https://hooks.example.com/paubox' },
    ]);
  });

  it('refuses to apply anything while the plan has errors', async () => {
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(HOOK_ID, '22222222-2222-3333-4444-555555555555'));
    await expect(run('config', 'push', '--yes')).rejects.toThrow(/no subscription/);
    expect(webhooks.updateSubscription).not.toHaveBeenCalled();
  });

  it('reports where it stopped when a change fails', async () => {
    webhooks.updateSubscription.mockRejectedValue(new Error('boom'));
    await expect(run('config', 'push', '--yes')).rejects.toThrow('boom');
  });

  describe('with control characters in a name', () => {
    // A TOML basic string can carry an OSC 52 (clipboard write) sequence.
    const escaped = 'https://hooks.example.com/paubox\\u001b]52;c;ZXZpbA==\\u0007';

    beforeEach(() => {
      fs.writeFileSync(
        file,
        fs.readFileSync(file, 'utf8').replace('url = "https://hooks.example.com/paubox"', `url = "${escaped}"`),
      );
    });

    async function capture(...args: string[]): Promise<string> {
      const out = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
      const err = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
      try {
        await createProgram().parseAsync(['node', 'paubox', ...args]).catch(() => undefined);
        return [...out.mock.calls, ...err.mock.calls].map((c) => String(c[0])).join('');
      } finally {
        out.mockRestore();
        err.mockRestore();
      }
    }

    it('flattens them in the lines printed after applying', async () => {
      webhooks.updateSubscription.mockResolvedValue({});
      const written = await capture('config', 'push', '--yes');
      expect(webhooks.updateSubscription).toHaveBeenCalled();
      expect(written).toContain('update webhooks https://hooks.example.com/paubox ]52;c;ZXZpbA== ');
      // Colour codes may be present when Jest forces colour; the OSC must not be.
      expect(written).not.toContain('\u001b]52');
      expect(written).not.toContain('\u0007');
    });

    it('flattens them in the warning about where it stopped', async () => {
      webhooks.updateSubscription.mockRejectedValue(new Error('boom'));
      const written = await capture('config', 'push', '--yes');
      expect(written).toContain('Stopped at update webhooks https://hooks.example.com/paubox ]52;c;ZXZpbA== ');
      expect(written).not.toContain('\u001b]52');
      expect(written).not.toContain('\u0007');
    });
  });
});

describe('existing config commands', () => {
  it('still has set/get/list/reset beside pull/diff/push', () => {
    const config = createProgram().commands.find((c) => c.name() === 'config');
    expect(config?.commands.map((c) => c.name()).sort()).toEqual(
      ['diff', 'get', 'list', 'pull', 'push', 'reset', 'set'],
    );
  });
});
