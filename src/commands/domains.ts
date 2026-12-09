import type { Command } from 'commander';
import { PauboxApiClient } from '../lib/api';
import * as credentials from '../lib/credentials';
import { AuthError } from '../lib/errors';
import { oneLine, printInfo, printJson, printSuccess, printTable } from '../lib/output';
import type { OutputOptions, SendingDomain } from '../types';

async function requireClient(): Promise<PauboxApiClient> {
  const creds = await credentials.loadCredentials();
  if (!creds?.apiKey) throw AuthError.missing('email');
  return new PauboxApiClient(creds);
}

function statusText(status: string, failureReason: string | null): string {
  return failureReason ? `${oneLine(status)} (${oneLine(failureReason)})` : oneLine(status);
}

function printDomain(domain: SendingDomain, opts: OutputOptions): void {
  printInfo(`ID:      ${domain.id}`, opts);
  printInfo(`Name:    ${oneLine(domain.name)}`, opts);
  printInfo(`Status:  ${statusText(domain.status, domain.failure_reason)}`, opts);
  printInfo(`Created: ${oneLine(domain.created_at)}`, opts);

  for (const record of domain.dns_records) {
    const label = `${oneLine(record.purpose).toUpperCase()}${record.required ? '' : ' (recommended)'}`;
    printInfo('', opts);
    printInfo(`${label}: ${statusText(record.status, record.failure_reason)}`, opts);
    printInfo(`  ${oneLine(record.type)} ${oneLine(record.name)}`, opts);
    printInfo(`  ${oneLine(record.value)}`, opts);
    if (record.observed.length > 0) {
      printInfo(`  Found in DNS: ${record.observed.map(oneLine).join(' | ')}`, opts);
    }
  }
}

export function registerDomainCommands(program: Command): void {
  const domains = program
    .command('domains')
    .description('Manage the domains you send email from');

  domains
    .command('list')
    .description('List sending domains')
    .action(async () => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      const result = await client.listDomains();

      if (opts.json) {
        printJson(result);
        return;
      }

      if (result.data.length === 0) {
        printInfo('No sending domains found. Add one with `paubox domains add <name>`.', opts);
        return;
      }

      printTable(
        result.data.map((d) => ({
          id: String(d.id),
          name: oneLine(d.name),
          status: statusText(d.status, d.failure_reason),
        })),
      );
    });

  domains
    .command('add <name>')
    .description('Add a sending domain and show the DNS records to publish (needs a full-access API key)')
    .action(async (name: string) => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      const result = await client.addDomain(name);

      if (opts.json) {
        printJson(result);
        return;
      }

      const domain = result.data;
      printSuccess(
        result.created
          ? `Domain added: ${oneLine(domain.name)} (${domain.id})`
          : `${oneLine(domain.name)} is already on this account (${domain.id})`,
        opts,
      );
      printInfo('', opts);
      printDomain(domain, opts);
      printInfo('', opts);
      printInfo(
        `Publish the DKIM and SPF records at your DNS provider, then run \`paubox domains verify ${domain.id}\`.`,
        opts,
      );
    });

  domains
    .command('get <id>')
    .description('Show a sending domain and the status of each DNS record')
    .action(async (id: string) => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      const result = await client.getDomain(id);

      if (opts.json) {
        printJson(result);
      } else {
        printDomain(result.data, opts);
      }
    });

  domains
    .command('verify <id>')
    .description('Ask Paubox to check the DNS records of a sending domain')
    .action(async (id: string) => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      const result = await client.verifyDomain(id);

      if (opts.json) {
        printJson(result);
        return;
      }

      printSuccess(`Verification started for ${oneLine(result.data.name)}.`, opts);
      printInfo(
        `Paubox checks the records within about a minute. Run \`paubox domains get ${result.data.id}\` to see the result.`,
        opts,
      );
    });

  domains
    .command('delete <id>')
    .description('Remove a sending domain; Paubox stops signing its mail at once (needs a full-access API key)')
    .action(async (id: string) => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      await client.deleteDomain(id);

      if (opts.json) {
        printJson({ status: 'ok', id });
      } else {
        printSuccess(`Domain ${id} deleted.`, opts);
      }
    });
}
