import type { Command } from 'commander';
import {
  FEEDBACK_CATEGORIES,
  buildPayload,
  readLastError,
  sendFeedback,
} from '../lib/feedback';
import { ValidationError } from '../lib/errors';
import { printJson, printSuccess, printWarning } from '../lib/output';
import type { OutputOptions } from '../types';

interface FeedbackCommandOptions {
  category?: string;
  tool?: string;
  docUrl?: string;
  requestId?: string;
  errorCode?: string;
  agent?: string;
  lastError?: boolean;
  dryRun?: boolean;
}

export async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

export function registerFeedbackCommand(program: Command): void {
  program
    .command('feedback [message...]')
    .description('Report a Paubox bug, docs problem, setup blocker or missing feature to the Paubox team')
    .option('-c, --category <category>', `One of: ${FEEDBACK_CATEGORIES.join(', ')} (default: bug with --last-error, else other)`)
    .option('--tool <command>', 'The command the feedback is about, e.g. "forms submit"')
    .option('--doc-url <url>', 'The docs page the feedback is about')
    .option('--request-id <id>', 'The request ID printed with a failed command')
    .option('--error-code <code>', 'The error code or HTTP status from a failed command')
    .option('--agent <name>', 'Your agent or client, e.g. claude-code (detected automatically when possible)')
    .option('--last-error', 'Attach the command, error kind, status and request ID of the last failed command')
    .option('--dry-run', 'Print exactly what would be sent, without sending it')
    .addHelpText(
      'after',
      `
Never include PHI: no patient names, recipients, email addresses, message
content or identifiers. Emails, phone numbers, SSNs, dates, long numbers,
tokens and URL query strings are redacted before anything is sent, but names
and clinical details in prose are not. No API key is needed or sent.

The message comes from the arguments, or from stdin when none are given.

Examples:
  paubox feedback --last-error "Expected 202 for a scheduled send, got 500"
  paubox feedback -c docs --doc-url https://docs.paubox.com/forms/authentication \\
    "Page says Token token=, but the Forms API only accepts Bearer"
  paubox feedback -c feature "I need a way to verify DNS records from the CLI"
  paubox feedback --dry-run --last-error "Retry still fails"`,
    )
    .action(async (words: string[], cmdOpts: FeedbackCommandOptions) => {
      const opts = program.opts<OutputOptions>();

      let message = words.join(' ');
      if (!message.trim() && !process.stdin.isTTY) message = await readStdin();
      if (!message.trim()) {
        throw new ValidationError(
          'Feedback needs a message.',
          'Describe what you tried, what you expected and what happened: paubox feedback "…"',
        );
      }

      let lastError = null;
      if (cmdOpts.lastError) {
        lastError = readLastError();
        if (!lastError) printWarning('No failed command on record; sending without --last-error details.', opts);
      }

      const payload = buildPayload(
        message,
        {
          category: cmdOpts.category,
          tool: cmdOpts.tool,
          docUrl: cmdOpts.docUrl,
          requestId: cmdOpts.requestId,
          errorCode: cmdOpts.errorCode,
          agent: cmdOpts.agent,
        },
        lastError,
      );

      if (cmdOpts.dryRun) {
        // Always JSON: the point is to show the exact bytes that would leave.
        printJson({ dry_run: true, payload });
        return;
      }

      const feedbackId = await sendFeedback(payload);
      if (opts.json) {
        printJson({ feedback_id: feedbackId });
        return;
      }
      printSuccess(`Feedback sent to the Paubox team. Feedback ID: ${feedbackId}`, opts);
    });
}
