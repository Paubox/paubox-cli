import type { Command } from 'commander';
import { ValidationError } from '../lib/errors';
import { printList, printRecord, printSuccess, printJson, cell } from '../lib/output';
import type { MarketingBody, OutputOptions } from '../types';
import {
  compact,
  pageQuery,
  parseJson,
  parseJsonArray,
  parseJsonObject,
  printDeleted,
  printRef,
  requireChanges,
  requireClient,
  textOption,
  withPaging,
} from './marketing';
import type { PageCmdOptions } from './marketing';

interface TemplateWriteCmdOptions {
  name?: string;
  alias?: string;
  subject?: string;
  from?: string;
  replyTo?: string;
  html?: string;
  htmlFile?: string;
  text?: string;
  textFile?: string;
  previewText?: string;
  variables?: string;
  folderId?: string;
  editorJson?: string;
}

function templateBody(cmdOpts: TemplateWriteCmdOptions): MarketingBody {
  return compact({
    name: cmdOpts.name,
    alias: cmdOpts.alias,
    subject: cmdOpts.subject,
    from: cmdOpts.from,
    reply_to: cmdOpts.replyTo,
    html: textOption(cmdOpts.html, cmdOpts.htmlFile, 'html'),
    text: textOption(cmdOpts.text, cmdOpts.textFile, 'text'),
    preview_text: cmdOpts.previewText,
    variables: cmdOpts.variables !== undefined ? parseJsonArray(cmdOpts.variables, '--variables') : undefined,
    folder_id: cmdOpts.folderId,
    editor_json: cmdOpts.editorJson !== undefined ? parseJson(cmdOpts.editorJson, '--editor-json') : undefined,
  });
}

function withTemplateOptions(command: Command, create: boolean): Command {
  if (create) command.requiredOption('--name <name>', 'Template name');
  else command.option('--name <name>', 'Template name');
  return command
    .option('--alias <alias>', 'Alias you can use in place of the id')
    .option('--subject <subject>', 'Subject line')
    .option('--from <address>', 'Default sender')
    .option('--reply-to <address>', 'Default Reply-To')
    .option('--html <html>', create ? 'HTML body (this or --html-file is required)' : 'HTML body')
    .option('--html-file <path>', 'Read the HTML body from a file')
    .option('--text <text>', 'Plain-text body')
    .option('--text-file <path>', 'Read the plain-text body from a file')
    .option('--preview-text <text>', 'Preview text shown after the subject')
    .option('--variables <json>', 'Declared variables as a JSON array or @file.json')
    .option('--folder-id <id>', 'Template folder')
    .option('--editor-json <json>', 'Visual editor document as JSON or @file.json');
}

function registerFolderCommands(templates: Command, program: Command): void {
  const folders = templates.command('folders').description('Manage template folders');

  withPaging(folders.command('list').description('List template folders')).action(async (cmdOpts: PageCmdOptions) => {
    const opts = program.opts<OutputOptions>();
    const query = pageQuery(cmdOpts);
    const client = await requireClient();
    printList(await client.listTemplateFolders(query), ['id', 'name', 'created_at', 'updated_at'], opts, 'No template folders found.', query);
  });

  folders
    .command('create')
    .description('Create a template folder')
    .requiredOption('--name <name>', 'Folder name')
    .action(async (cmdOpts: { name: string }) => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      const result = await client.createTemplateFolder(cmdOpts.name);
      printRef(result, `Template folder ${cell(result.name)} created`, opts);
    });

  folders
    .command('get <id>')
    .description('Get a template folder')
    .action(async (id: string) => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      printRecord(await client.getTemplateFolder(id), opts);
    });

  folders
    .command('update <id>')
    .description('Rename a template folder')
    .requiredOption('--name <name>', 'Folder name')
    .action(async (id: string, cmdOpts: { name: string }) => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      const result = await client.updateTemplateFolder(id, cmdOpts.name);
      printRef(result, `Template folder ${cell(result.name)} updated`, opts);
    });

  folders
    .command('delete <id>')
    .description('Delete a template folder')
    .action(async (id: string) => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      printDeleted(await client.deleteTemplateFolder(id), 'Template folder', opts);
    });
}

export function registerTemplateCommands(program: Command): void {
  const templates = program
    .command('templates')
    .description('Manage Email API templates: drafts, versions, publishing and rendering');

  withPaging(
    templates
      .command('list')
      .description('List templates')
      .option('--folder-id <id>', 'Only templates in this folder'),
  ).action(async (cmdOpts: PageCmdOptions & { folderId?: string }) => {
    const opts = program.opts<OutputOptions>();
    const query = { ...pageQuery(cmdOpts), folder_id: cmdOpts.folderId };
    const client = await requireClient();
    printList(
      await client.listEmailTemplates(query),
      ['id', 'name', 'alias', 'status', 'current_version', 'updated_at'],
      opts,
      'No templates found.',
      query,
    );
  });

  withTemplateOptions(templates.command('create').description('Create a template'), true).action(
    async (cmdOpts: TemplateWriteCmdOptions) => {
      const opts = program.opts<OutputOptions>();
      const body = templateBody(cmdOpts);
      if (body.html === undefined) {
        throw new ValidationError('Pass --html or --html-file.');
      }
      const client = await requireClient();
      const result = await client.createEmailTemplate(body);
      printRef(result, `Template ${cell(result.name)} created (${cell(result.status)})`, opts);
    },
  );

  templates
    .command('get <template>')
    .description('Get a template by id or alias')
    .action(async (template: string) => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      printRecord(await client.getEmailTemplate(template), opts);
    });

  withTemplateOptions(
    templates.command('update <template>').description("Update a template's draft (only provided fields are sent)"),
    false,
  ).action(async (template: string, cmdOpts: TemplateWriteCmdOptions) => {
    const opts = program.opts<OutputOptions>();
    const body = requireChanges(templateBody(cmdOpts), 'the template options (see --help)');
    const client = await requireClient();
    const result = await client.updateEmailTemplate(template, body);
    printRef(result, `Template ${cell(result.name)} updated (${cell(result.status)})`, opts);
  });

  templates
    .command('delete <template>')
    .description('Delete a template')
    .action(async (template: string) => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      printDeleted(await client.deleteEmailTemplate(template), 'Template', opts);
    });

  templates
    .command('publish <template>')
    .description("Publish a template's draft")
    .action(async (template: string) => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      const result = await client.publishEmailTemplate(template);
      if (opts.json) printJson(result);
      else printSuccess(`Template ${cell(result.id)} published (version ${cell(result.current_version)}).`, opts);
    });

  templates
    .command('duplicate <template>')
    .description('Copy a template')
    .action(async (template: string) => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      const result = await client.duplicateEmailTemplate(template);
      printRef(result, `Template ${cell(result.name)} created`, opts);
    });

  templates
    .command('render <template>')
    .description('Render a template with variables')
    .option('--variables <json>', 'Variables as a JSON object or @file.json')
    .option('--draft', 'Render the draft instead of the published version')
    .action(async (template: string, cmdOpts: { variables?: string; draft?: boolean }) => {
      const opts = program.opts<OutputOptions>();
      const body = compact({
        variables: cmdOpts.variables !== undefined ? parseJsonObject(cmdOpts.variables, '--variables') : undefined,
        version: cmdOpts.draft ? 'draft' : undefined,
      });
      const client = await requireClient();
      printRecord(await client.renderEmailTemplate(template, body), opts);
    });

  templates
    .command('revert <template> <versionId>')
    .description("Replace a template's draft with an earlier version")
    .action(async (template: string, versionId: string) => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      const result = await client.revertEmailTemplate(template, versionId);
      if (opts.json) printJson(result);
      else printSuccess(`Template ${cell(result.id)} draft reverted to version ${versionId}.`, opts);
    });

  withPaging(templates.command('versions <template>').description("List a template's versions")).action(
    async (template: string, cmdOpts: PageCmdOptions) => {
      const opts = program.opts<OutputOptions>();
      const query = pageQuery(cmdOpts);
      const client = await requireClient();
      printList(
        await client.listEmailTemplateVersions(template, query),
        ['id', 'version', 'subject', 'published', 'created_at'],
        opts,
        'No versions found.',
        query,
      );
    },
  );

  templates
    .command('version <template> <versionId>')
    .description('Get one version of a template')
    .action(async (template: string, versionId: string) => {
      const opts = program.opts<OutputOptions>();
      const client = await requireClient();
      printRecord(await client.getEmailTemplateVersion(template, versionId), opts);
    });

  registerFolderCommands(templates, program);
}
