import * as fs from 'fs';
import { confirm } from '@inquirer/prompts';
import type { Command } from 'commander';
import { ValidationError } from '../lib/errors';
import { oneLine, printInfo, printJson, printSuccess, printWarning } from '../lib/output';
import { DEFAULT_FILE, loadProject, projectFromRemote, writeProject } from '../lib/project/files';
import type { LoadedProject } from '../lib/project/files';
import { buildPlan, managedSections, serializePlan } from '../lib/project/plan';
import type { ApplyResult, Plan } from '../lib/project/plan';
import { fetchRemote, loadClients } from '../lib/project/remote';
import type { ProjectClients } from '../lib/project/remote';
import { countsAsDrift, printPlan, summarize } from '../lib/project/render';
import { parseProject, SECTIONS } from '../lib/project/schema';
import type { ProjectConfig, Section } from '../lib/project/schema';
import type { OutputOptions } from '../types';

interface FileOption {
  file: string;
}

function parseSections(values: string[] | undefined): Section[] | undefined {
  if (!values || values.length === 0) return undefined;
  const sections = values.flatMap((v) => v.split(',')).map((v) => v.trim()).filter(Boolean);
  const unknown = sections.filter((s) => !(SECTIONS as readonly string[]).includes(s));
  if (unknown.length > 0) {
    throw new ValidationError(
      `Unknown section: ${unknown.join(', ')}.`,
      `Sections are: ${SECTIONS.join(', ')}.`,
    );
  }
  return [...new Set(sections)] as Section[];
}

function parseCustomerId(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) {
    throw new ValidationError(`--customer-id: "${value}" is not a positive integer.`);
  }
  return id;
}

async function planFor(project: LoadedProject, clients: ProjectClients, prune: boolean): Promise<Plan> {
  const remote = await fetchRemote(
    clients,
    managedSections(project),
    project.config.project?.forms_customer_id,
  );
  return buildPlan(project, remote, clients, { prune });
}

const collect = (value: string, previous: string[] = []) => [...previous, value];

export function registerProjectConfigCommands(config: Command, program: Command): void {
  config
    .command('pull')
    .description('Write paubox.toml (and template/form files) from your account')
    .option('-f, --file <path>', 'Project file', DEFAULT_FILE)
    .option(
      '--section <name>',
      `Pull only these sections, repeatable (${SECTIONS.join(', ')}). ` +
        'Default: every section on a first pull, the sections the file already manages after that',
      collect,
    )
    .option('--customer-id <id>', 'Forms customer id, if the API cannot infer it from your key')
    .option('--force', 'Overwrite paubox.toml even if it has edits that were never pushed')
    .action(async (cmdOpts: FileOption & { section?: string[]; customerId?: string; force?: boolean }) => {
      const opts = program.opts<OutputOptions>();
      const clients = await loadClients();
      const exists = fs.existsSync(cmdOpts.file);

      let previous: ProjectConfig | undefined;
      if (exists) {
        try {
          previous = parseProject(fs.readFileSync(cmdOpts.file, 'utf8'));
        } catch (err) {
          if (!cmdOpts.force) throw err;
        }
      }

      // Refuse to throw away work: an agent that edited the file and then
      // pulled would otherwise lose its edits without a word.
      if (exists && previous && !cmdOpts.force) {
        const plan = await planFor(loadProject(cmdOpts.file), clients, false);
        if (countsAsDrift(plan)) {
          throw new ValidationError(
            `${cmdOpts.file} has changes that are not on your account (${summarize(plan) || 'see errors'}).`,
            'Run `paubox config diff` to see them, `paubox config push` to apply them, ' +
              'or `paubox config pull --force` to discard them.',
          );
        }
      }

      const sections =
        parseSections(cmdOpts.section) ??
        (previous ? SECTIONS.filter((s) => previous?.[s] !== undefined) : [...SECTIONS]);
      const customerId = parseCustomerId(cmdOpts.customerId) ?? previous?.project?.forms_customer_id;

      const remote = await fetchRemote(clients, sections, customerId);
      const pulled = projectFromRemote(remote, previous);
      if (customerId !== undefined) {
        pulled.config.project = { ...pulled.config.project, forms_customer_id: customerId };
      }
      const written = writeProject(cmdOpts.file, pulled);

      if (opts.json) {
        printJson({ file: cmdOpts.file, written, sections, skipped: remote.skipped });
        return;
      }
      for (const { section, reason } of remote.skipped) printWarning(`Skipped [${section}]: ${reason}.`, opts);
      printSuccess(`Wrote ${cmdOpts.file} (${sections.filter((s) => !remote.skipped.some((k) => k.section === s)).join(', ') || 'no sections'}).`, opts);
      if (written.length > 1) printInfo(`  plus ${written.length - 1} template and form file(s) under paubox/`, opts);
    });

  config
    .command('diff')
    .description('Show what `paubox config push` would change on your account')
    .option('-f, --file <path>', 'Project file', DEFAULT_FILE)
    .option('--prune', 'Include deletions of resources missing from the file')
    .option('--exit-code', 'Exit 1 when the account differs from the file (for CI drift checks)')
    .action(async (cmdOpts: FileOption & { prune?: boolean; exitCode?: boolean }) => {
      const opts = program.opts<OutputOptions>();
      const project = loadProject(cmdOpts.file);
      const plan = await planFor(project, await loadClients(), cmdOpts.prune === true);

      if (opts.json) printJson(serializePlan(plan));
      else printPlan(plan, opts);

      if (cmdOpts.exitCode && countsAsDrift(plan)) process.exitCode = 1;
    });

  config
    .command('push')
    .description('Apply paubox.toml to your account')
    .option('-f, --file <path>', 'Project file', DEFAULT_FILE)
    .option('--prune', 'Also delete resources on the account that the file does not list')
    .option('--dry-run', 'Show the plan and stop (same as `paubox config diff`)')
    .option('-y, --yes', 'Apply without asking (required when not running in a terminal)')
    .action(async (cmdOpts: FileOption & { prune?: boolean; dryRun?: boolean; yes?: boolean }) => {
      const opts = program.opts<OutputOptions>();
      const project = loadProject(cmdOpts.file);
      const plan = await planFor(project, await loadClients(), cmdOpts.prune === true);

      if (!opts.json) printPlan(plan, opts);

      if (plan.errors.length > 0) {
        throw new ValidationError(
          plan.errors.length === 1 ? plan.errors[0] : `paubox.toml disagrees with your account in ${plan.errors.length} ways push cannot fix.`,
          'Fix paubox.toml, or run `paubox config pull --force` to start again from the account.',
          plan.errors,
        );
      }

      if (cmdOpts.dryRun || plan.changes.length === 0) {
        if (opts.json) printJson({ ...serializePlan(plan), applied: [] });
        return;
      }

      if (!cmdOpts.yes) {
        const interactive = process.stdin.isTTY === true && process.stdout.isTTY === true && !opts.json;
        if (!interactive) {
          throw new ValidationError(
            'Push needs confirmation; pass --yes to apply without a prompt.',
            'Run `paubox config diff` first to review the changes.',
          );
        }
        const destructive = plan.changes.filter((c) => c.destructive).length;
        const ok = await confirm({
          message:
            `Apply ${summarize(plan)}` +
            (destructive > 0 ? ` (${destructive} cannot be undone)` : '') +
            '?',
          default: destructive === 0,
        });
        if (!ok) {
          printInfo('Nothing applied.', opts);
          return;
        }
      }

      const applied: Record<string, unknown>[] = [];
      for (const [index, change] of plan.changes.entries()) {
        let result: ApplyResult | void;
        try {
          result = await change.apply();
        } catch (err) {
          // Say exactly where it stopped: the changes before this one are
          // live, and the next diff shows what is left.
          const where = `${change.action} ${change.section} ${oneLine(change.target)}`;
          if (opts.json) {
            printJson({ ...serializePlan(plan), applied, failed: { index, section: change.section, action: change.action, target: change.target } });
          } else {
            printWarning(
              `Stopped at ${where} (change ${index + 1} of ${plan.changes.length}); ` +
                `${applied.length} applied before it. Run \`paubox config diff\` to see what is left.`,
              opts,
            );
          }
          throw err;
        }
        applied.push({
          section: change.section,
          action: change.action,
          target: change.target,
          ...(result?.data ?? {}),
        });
        if (!opts.json) {
          printSuccess(`${change.action} ${change.section} ${oneLine(change.target)}`, opts);
          for (const note of result?.notes ?? []) printInfo(`  ${oneLine(note)}`, opts);
        }
      }

      if (opts.json) printJson({ ...serializePlan(plan), applied });
      else printSuccess(`Applied ${applied.length} change(s).`, opts);
    });
}
