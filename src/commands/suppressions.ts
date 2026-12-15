import type { Command } from 'commander';
import { ValidationError } from '../lib/errors';
import { cell, printJson, printList, printRecord, printSuccess } from '../lib/output';
import type { OutputOptions } from '../types';
import { compact, pageQuery, parseChoice, printDeleted, requireClient, withPaging } from './marketing';
import type { PageCmdOptions } from './marketing';

const ORIGINS = ['bounce', 'complaint', 'manual', 'unsubscribe'] as const;
const REASONS = ['hard_bounce', 'complaint', 'manual', 'unsubscribe'] as const;

export function registerSuppressionCommands(program: Command): void {
  const suppressions = program
    .command('suppressions')
    .description('Manage the addresses the Email API will not send to');

  withPaging(
    suppressions
      .command('list')
      .description('List suppressed addresses')
      .option('--origin <origin>', `Only this origin: ${ORIGINS.join(', ')}`)
      .option('--reason <reason>', `Only this reason: ${REASONS.join(', ')}`),
  ).action(async (cmdOpts: PageCmdOptions & { origin?: string; reason?: string }) => {
    const opts = program.opts<OutputOptions>();
    const query = {
      ...pageQuery(cmdOpts),
      origin: cmdOpts.origin !== undefined ? parseChoice(cmdOpts.origin, '--origin', ORIGINS) : undefined,
      reason: cmdOpts.reason !== undefined ? parseChoice(cmdOpts.reason, '--reason', REASONS) : undefined,
    };
    const client = await requireClient();
    printList(
      await client.listSuppressions(query),
      ['id', 'email', 'reason', 'origin', 'created_at'],
      opts,
      'No suppressions found.',
      query,
    );
  });

  suppressions
    .command('create')
    .description('Suppress an address')
    .requiredOption('--email <email>', 'Address to suppress')
    .option('--reason <reason>', `${REASONS.join(', ')} (default manual)`)
    .option('--source <source>', 'Free-text note on where the suppression came from')
    .action(async (cmdOpts: { email: string; reason?: string; source?: string }) => {
      const opts = program.opts<OutputOptions>();
      const body = compact({
        email: cmdOpts.email,
        reason: cmdOpts.reason !== undefined ? parseChoice(cmdOpts.reason, '--reason', REASONS) : undefined,
        source: cmdOpts.source,
      });
      const client = await requireClient();
      const result = await client.createSuppression(body);
      if (opts.json) printJson(result);
      else printSuccess(`Suppressed ${cell(result.email)} (${cell(result.reason)}): ${cell(result.id)}`, opts);
    });

  suppressions
    .command('get <suppression>')
    .description('Get a suppression by id or email')
    .action(async (suppression: string) => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      printRecord(await client.getSuppression(suppression), opts);
    });

  suppressions
    .command('delete <suppression>')
    .description('Remove a suppression by id or email, so the address can be sent to again')
    .action(async (suppression: string) => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      printDeleted(await client.deleteSuppression(suppression), 'Suppression', opts);
    });

  suppressions
    .command('batch-add <emails...>')
    .description('Suppress up to 100 addresses in one call (reason manual)')
    .action(async (emails: string[]) => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      const result = await client.addSuppressions(emails);
      if (opts.json) printJson(result);
      else printSuccess(`${result.data.length} address(es) suppressed.`, opts);
    });

  suppressions
    .command('batch-remove')
    .description('Remove up to 100 suppressions in one call, by email or by id')
    .option('--emails <emails...>', 'Addresses to remove')
    .option('--ids <ids...>', 'Suppression ids to remove')
    .action(async (cmdOpts: { emails?: string[]; ids?: string[] }) => {
      const opts = program.opts<OutputOptions>();
      if ((cmdOpts.emails === undefined) === (cmdOpts.ids === undefined)) {
        throw new ValidationError('Pass exactly one of --emails or --ids.');
      }
      const client = await requireClient();
      const result = await client.removeSuppressions(
        cmdOpts.emails !== undefined ? { emails: cmdOpts.emails } : { ids: cmdOpts.ids as string[] },
      );
      if (opts.json) printJson(result);
      else printSuccess(`${result.data.length} suppression(s) removed.`, opts);
    });
}
