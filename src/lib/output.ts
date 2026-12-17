import chalk from 'chalk';
import type { OutputOptions } from '../types';
import { FEEDBACK_HINT } from './feedback';

/**
 * Flatten text that came from outside Paubox (email headers, DNS records)
 * before it reaches the terminal, so control characters can't move the cursor
 * or reorder what the user reads.
 */
export function oneLine(value: string | null | undefined): string {
  return (value ?? '').replace(/\p{Cc}/gu, ' ').replace(/\p{Bidi_Control}/gu, '');
}

export function printSuccess(message: string, opts?: OutputOptions): void {
  if (opts?.quiet) return;
  if (opts?.json) return;
  process.stdout.write(chalk.green('✓ ') + message + '\n');
}

export function printInfo(message: string, opts?: OutputOptions): void {
  if (opts?.quiet) return;
  if (opts?.json) return;
  process.stdout.write(message + '\n');
}

export function printJson(data: unknown): void {
  process.stdout.write(JSON.stringify(data, null, 2) + '\n');
}

/**
 * Goes to stderr so it never contaminates piped output, and is shown even
 * under --json for the same reason: a script consuming stdout keeps parsing,
 * while a human watching the terminal still sees the notice. --quiet silences
 * it, as it does everything else.
 */
export function printWarning(message: string, opts?: OutputOptions): void {
  if (opts?.quiet) return;
  process.stderr.write(chalk.yellow('! ') + message + '\n');
}

/** For what the user must act on to finish a command, so --quiet never hides it. Goes to stderr. */
export function printNotice(message: string): void {
  process.stderr.write(message + '\n');
}

export interface ErrorDetails {
  suggestion?: string;
  /** One line per failed field, listed under the headline. */
  problems?: string[];
  /**
   * Printed so a user filing a ticket can hand support the one string that
   * finds the request in the Paubox-side logs.
   */
  requestId?: string;
}

export function printError(message: string, details: ErrorDetails = {}): void {
  process.stderr.write(chalk.red('✗ ') + message + '\n');
  // A single problem is already the headline; only list them when there are several.
  const problems = details.problems ?? [];
  if (problems.length > 1) {
    for (const problem of problems) {
      process.stderr.write(chalk.red('  • ') + problem + '\n');
    }
  }
  if (details.suggestion) {
    process.stderr.write(chalk.dim('  Hint: ') + details.suggestion + '\n');
  }
  if (details.requestId) {
    process.stderr.write(chalk.dim(`  Request ID: ${details.requestId}`) + '\n');
  }
}

/** One dim line after a failure that is plausibly ours to fix. stderr, like the error. */
export function printFeedbackHint(): void {
  process.stderr.write(chalk.dim(`  ${FEEDBACK_HINT}`) + '\n');
}

/**
 * Errors go to stderr even under --json, so a script reading stdout for results
 * keeps parsing cleanly while still being able to capture a structured failure.
 */
export function printErrorJson(payload: unknown): void {
  process.stderr.write(JSON.stringify(payload, null, 2) + '\n');
}

export function printTable(rows: Record<string, string>[]): void {
  if (rows.length === 0) return;
  const keys = Object.keys(rows[0]);
  const widths = keys.map((k) =>
    Math.max(k.length, ...rows.map((r) => (r[k] ?? '').length)),
  );
  const header = keys.map((k, i) => k.padEnd(widths[i])).join('  ');
  const divider = widths.map((w) => '-'.repeat(w)).join('  ');
  process.stdout.write(chalk.bold(header) + '\n');
  process.stdout.write(chalk.dim(divider) + '\n');
  for (const row of rows) {
    process.stdout.write(keys.map((k, i) => (row[k] ?? '').padEnd(widths[i])).join('  ') + '\n');
  }
}

export function cell(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'object') return oneLine(JSON.stringify(value));
  return oneLine(String(value));
}

export function printRecord(record: Record<string, unknown>, opts: OutputOptions): void {
  if (opts.json) {
    printJson(record);
    return;
  }
  const keys = Object.keys(record).filter((key) => key !== 'object');
  const width = Math.max(0, ...keys.map((key) => key.length)) + 1;
  for (const key of keys) {
    printInfo(`${`${key}:`.padEnd(width)} ${cell(record[key])}`, opts);
  }
}

export function printList(
  result: { data: Record<string, unknown>[]; has_more?: boolean },
  columns: string[],
  opts: OutputOptions,
  emptyMessage: string,
  query: Record<string, unknown> = {},
): void {
  if (opts.json) {
    printJson(result);
    return;
  }
  if (result.data.length === 0) {
    printInfo(emptyMessage, opts);
    return;
  }
  printTable(result.data.map((row) => Object.fromEntries(columns.map((column) => [column, cell(row[column])]))));
  const backwards = query.before !== undefined;
  const edge = backwards ? result.data[0] : result.data[result.data.length - 1];
  if (result.has_more && typeof edge.id === 'string') {
    printInfo(`More results: ${backwards ? '--before' : '--after'} ${oneLine(edge.id)}`, opts);
  }
}
