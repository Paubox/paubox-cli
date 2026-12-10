import chalk from 'chalk';
import { oneLine, printInfo, printWarning } from '../output';
import type { OutputOptions } from '../../types';
import type { Action, Plan } from './plan';

const SYMBOL: Record<Action, string> = {
  create: chalk.green('+ create'),
  update: chalk.yellow('~ update'),
  verify: chalk.cyan('? verify'),
  delete: chalk.red('- delete'),
};

/** Changes that alter the account. `verify` only asks Paubox to recheck DNS. */
export function countsAsDrift(plan: Plan): boolean {
  return plan.errors.length > 0 || plan.changes.some((c) => c.action !== 'verify');
}

export function printPlan(plan: Plan, opts: OutputOptions): void {
  for (const { section, reason } of plan.skipped) {
    printWarning(`Skipped [${section}]: ${reason}.`, opts);
  }

  if (plan.changes.length === 0) {
    printInfo('No changes: the account matches paubox.toml.', opts);
  } else {
    let section = '';
    for (const change of plan.changes) {
      if (change.section !== section) {
        section = change.section;
        printInfo(chalk.bold(section), opts);
      }
      printInfo(`  ${SYMBOL[change.action]}  ${oneLine(change.target)}`, opts);
      for (const detail of change.details) printInfo(chalk.dim(`      ${oneLine(detail)}`), opts);
    }
  }

  if (plan.unmanaged.length > 0) {
    printInfo('', opts);
    printInfo('On the account but not in paubox.toml (kept; `push --prune` removes them):', opts);
    for (const { section, target } of plan.unmanaged) printInfo(`  ${section}  ${oneLine(target)}`, opts);
  }

  for (const warning of plan.warnings) printWarning(oneLine(warning), opts);

  if (plan.errors.length > 0) {
    printInfo('', opts);
    printInfo(chalk.red('Push cannot run until these are fixed:'), opts);
    for (const error of plan.errors) printInfo(chalk.red(`  • ${oneLine(error)}`), opts);
  }
}

export function summarize(plan: Plan): string {
  const count = (a: Action) => plan.changes.filter((c) => c.action === a).length;
  const parts = [
    [count('create'), 'to create'],
    [count('update'), 'to update'],
    [count('verify'), 'to verify'],
    [count('delete'), 'to delete'],
  ]
    .filter(([n]) => (n as number) > 0)
    .map(([n, label]) => `${n} ${label}`);
  return parts.join(', ');
}
