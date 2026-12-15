import * as fs from 'fs';
import * as path from 'path';
import { AuthError, NetworkError, ValidationError } from './errors';
import { HttpClient } from './http';
import type { FetchFn } from './http';
import type {
  AddedDomain,
  AttachmentOption,
  ContactImport,
  CreateMailboxOptions,
  DataResponse,
  DownloadedAttachment,
  DynamicTemplate,
  EmailTemplate,
  ListReceivedEmailsParams,
  MarketingBody,
  MarketingDeleted,
  MarketingExport,
  MarketingList,
  MarketingQuery,
  MarketingRecord,
  MarketingRef,
  MessageStatusResponse,
  PauboxCredentials,
  PauboxMessagePayload,
  ReceivedEmail,
  ReceivedEmailList,
  ReceivingDomain,
  ReceivingMailbox,
  ScheduleEmailOptions,
  ScheduleEmailResponse,
  ScheduledMessageResponse,
  SendEmailOptions,
  SendEmailResponse,
  SendRequestOptions,
  SendingDomain,
  Suppression,
  TemplateFolder,
} from '../types';

const MIME_TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  txt: 'text/plain',
  html: 'text/html',
  csv: 'text/csv',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  zip: 'application/zip',
};

const STALE_EMAIL_ID_HINT =
  'Received emails are identified by their Paubox email_id (a UUID); older mail-server ids no longer resolve. Run `paubox receiving emails list` to find it.';
const DOMAIN_NOT_FOUND_HINT =
  'Run `paubox domains list` to see the domains this API key can see.';
const DOMAIN_FULL_ACCESS_HINT =
  'Adding or removing a domain needs a full-access API key. Create one in the Paubox dashboard under ' +
  'Settings → API Keys (choose Full access), then store it with `paubox auth login`.';
const STALE_ATTACHMENT_ID_HINT =
  'Attachments are identified by their Paubox attachment id (a UUID); older blob ids no longer resolve. Run `paubox receiving emails get <emailId>` to list them.';

const CONTACT_NOT_FOUND_HINT =
  'Contacts are addressed by id or email. Run `paubox marketing contacts list` to find one.';
const SEGMENT_NOT_FOUND_HINT = 'Run `paubox marketing segments list` to see the segments on this account.';
const BROADCAST_NOT_FOUND_HINT = 'Run `paubox marketing broadcasts list` to see the broadcasts on this account.';
const AUTOMATION_NOT_FOUND_HINT = 'Run `paubox marketing automations list` to see the automations on this account.';
const EMAIL_TEMPLATE_NOT_FOUND_HINT = 'Templates are addressed by id or alias. Run `paubox templates list` to find one.';

interface MarketingRequest {
  query?: MarketingQuery;
  body?: MarketingBody | FormData;
  notFound?: string;
}

function marketingQuery(query: MarketingQuery | undefined): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value === undefined) continue;
    params.set(key, Array.isArray(value) ? value.join(',') : String(value));
  }
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

function seg(value: string): string {
  if (value === '' || value === '.' || value === '..') {
    throw new ValidationError(
      `"${value}" cannot be used as an id, email or name in a request path.`,
      'Pass the real id, email or name. Empty values, "." and ".." are rejected before any request is sent.',
    );
  }
  return encodeURIComponent(value);
}

function contentDispositionFilename(header: string | null): string | null {
  if (!header) return null;
  const match = /(?:^|;)\s*filename\s*=\s*(?:"([^"]*)"|([^;]*))/i.exec(header);
  const filename = (match?.[1] ?? match?.[2] ?? '').trim();
  return filename === '' ? null : filename;
}

function getMimeType(filePath: string): string {
  const ext = path.extname(filePath).slice(1).toLowerCase();
  return MIME_TYPES[ext] ?? 'application/octet-stream';
}

export function resolveAttachments(filePaths: string[]): AttachmentOption[] {
  const missing = filePaths.filter((filePath) => !fs.existsSync(filePath));
  if (missing.length > 0) {
    throw new ValidationError(
      missing.length === 1
        ? `Attachment not found: ${missing[0]}`
        : `${missing.length} attachments not found.`,
      'Check the paths passed to --attachment. Nothing was sent.',
      missing.map((filePath) => `--attachment: ${filePath} does not exist`),
    );
  }

  return filePaths.map((filePath) => {
    if (fs.statSync(filePath).isDirectory()) {
      throw new ValidationError(
        `Attachment is a directory: ${filePath}`,
        'Pass a file to --attachment, not a directory.',
      );
    }
    return {
      fileName: path.basename(filePath),
      contentType: getMimeType(filePath),
      content: fs.readFileSync(filePath).toString('base64'),
    };
  });
}

function buildPayload(options: SendEmailOptions): PauboxMessagePayload {
  const content: PauboxMessagePayload['data']['message']['content'] = {};
  if (options.text) content['text/plain'] = options.text;
  if (options.html) content['text/html'] = options.html;

  return {
    data: {
      message: {
        recipients: options.to,
        headers: {
          subject: options.subject,
          from: options.from,
          'reply-to': options.from,
        },
        content,
        ...(options.attachments?.length ? { attachments: options.attachments } : {}),
        ...(options.externalId ? { externalId: options.externalId } : {}),
      },
    },
  };
}

const JSON_HEADERS = { 'Content-Type': 'application/json' };

const TEMPLATE_NOT_FOUND_HINT = 'Run `paubox config pull` to refresh the template IDs in paubox.toml.';
const TEMPLATE_INVALID_HINT =
  'Template names must be unique on the account, and the body must be non-empty Handlebars.';

/**
 * The templates endpoints take multipart, with the body as an uploaded `.hbs`
 * file rather than a text field. No Content-Type header: fetch sets the
 * multipart boundary itself.
 */
function templateForm(name: string | undefined, body: string | undefined): FormData {
  const form = new FormData();
  if (name !== undefined) form.append('data[name]', name);
  if (body !== undefined) {
    form.append('data[body]', new Blob([body], { type: 'text/x-handlebars-template' }), `${name ?? 'template'}.hbs`);
  }
  return form;
}

export class PauboxApiClient {
  private readonly baseUrl: string;
  private readonly http: HttpClient;

  constructor(private readonly credentials: PauboxCredentials, fetchFn?: FetchFn) {
    this.baseUrl = 'https://api.paubox.com/v1/email';
    this.http = new HttpClient({
      service: 'email',
      fetchFn,
      authHeaders: () => this.authHeaders(),
    });
  }

  /**
   * `auth set-forms-key` can store an empty `apiKey`, so an absent Email API key
   * is a normal state rather than a corrupt one — catch it here with the right
   * remedy instead of sending `Token token=` and reading back a bare 401.
   */
  private authHeaders(): Record<string, string> {
    if (!this.credentials.apiKey) {
      throw AuthError.missing('email');
    }
    return { Authorization: `Token token=${this.credentials.apiKey}` };
  }

  /**
   * With an idempotency key the send is safe to replay: the API derives the
   * message id from the key, so the HTTP layer may retry a timeout or a 503
   * and a repeat returns the first send's tracking id instead of sending again.
   */
  async sendEmail(
    options: SendEmailOptions,
    request: SendRequestOptions = {},
  ): Promise<SendEmailResponse> {
    const key = request.idempotencyKey;
    const headers = key ? { ...JSON_HEADERS, 'Idempotency-Key': key } : JSON_HEADERS;
    try {
      const response = await this.http.request(
        `${this.baseUrl}/messages`,
        { method: 'POST', headers, body: JSON.stringify(buildPayload(options)) },
        {
          operation: 'Send email',
          idempotent: key !== undefined,
          hints: key
            ? {
                422: 'This --idempotency-key was already used for a different message. Use a new key for a new message.',
              }
            : undefined,
        },
      );
      return response.json() as Promise<SendEmailResponse>;
    } catch (err) {
      // A run that gave up may still have sent. Re-running with the same key is
      // the safe way to find out, so say so instead of "check before retrying".
      if (key && err instanceof NetworkError) {
        const safe = new NetworkError(
          err.message,
          `Re-run with --idempotency-key ${key} to retry safely: Paubox will not send it twice.`,
          err.code,
        );
        safe.requestId = err.requestId;
        throw safe;
      }
      throw err;
    }
  }

  async getMessageStatus(sourceTrackingId: string): Promise<MessageStatusResponse> {
    const response = await this.http.request(
      `${this.baseUrl}/message_receipt?sourceTrackingId=${encodeURIComponent(sourceTrackingId)}`,
      {},
      {
        operation: 'Status check',
        hints: {
          404: 'No message with that tracking ID. Check the value returned by `paubox send`.',
        },
      },
    );
    return response.json() as Promise<MessageStatusResponse>;
  }

  async scheduleEmail(options: ScheduleEmailOptions): Promise<ScheduleEmailResponse> {
    const payload = buildPayload(options);
    const response = await this.http.request(
      `${this.baseUrl}/schedule`,
      {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify({ data: { ...payload.data, scheduled_at: options.scheduledAt } }),
      },
      { operation: 'Schedule email' },
    );
    return response.json() as Promise<ScheduleEmailResponse>;
  }

  async getScheduledMessage(sourceTrackingId: string): Promise<ScheduledMessageResponse> {
    const response = await this.http.request(
      `${this.baseUrl}/schedule/${seg(sourceTrackingId)}`,
      {},
      {
        operation: 'Get scheduled message',
        hints: { 404: 'No scheduled message with that tracking ID — it may have already been sent or cancelled.' },
      },
    );
    return response.json() as Promise<ScheduledMessageResponse>;
  }

  async rescheduleMessage(
    sourceTrackingId: string,
    scheduledAt: string,
  ): Promise<ScheduledMessageResponse> {
    const response = await this.http.request(
      `${this.baseUrl}/schedule/${seg(sourceTrackingId)}`,
      { method: 'PATCH', headers: JSON_HEADERS, body: JSON.stringify({ scheduled_at: scheduledAt }) },
      {
        operation: 'Reschedule message',
        hints: { 404: 'No scheduled message with that tracking ID — it may have already been sent or cancelled.' },
      },
    );
    return response.json() as Promise<ScheduledMessageResponse>;
  }

  async cancelScheduledMessage(sourceTrackingId: string): Promise<ScheduledMessageResponse> {
    const response = await this.http.request(
      `${this.baseUrl}/schedule/${seg(sourceTrackingId)}/cancel`,
      { method: 'POST' },
      {
        operation: 'Cancel scheduled message',
        hints: { 404: 'No scheduled message with that tracking ID — it may have already been sent or cancelled.' },
      },
    );
    return response.json() as Promise<ScheduledMessageResponse>;
  }

  async listDomains(): Promise<DataResponse<SendingDomain[]>> {
    const response = await this.http.request(`${this.baseUrl}/domains`, {}, { operation: 'List domains' });
    return response.json() as Promise<DataResponse<SendingDomain[]>>;
  }

  async addDomain(name: string): Promise<AddedDomain> {
    const response = await this.http.request(
      `${this.baseUrl}/domains`,
      { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ name }) },
      { operation: 'Add domain', hints: { 403: DOMAIN_FULL_ACCESS_HINT } },
    );
    const body = (await response.json()) as DataResponse<SendingDomain>;
    return { created: response.status === 201, ...body };
  }

  async getDomain(id: string): Promise<DataResponse<SendingDomain>> {
    const response = await this.http.request(
      `${this.baseUrl}/domains/${seg(id)}`,
      {},
      { operation: 'Get domain', hints: { 404: DOMAIN_NOT_FOUND_HINT } },
    );
    return response.json() as Promise<DataResponse<SendingDomain>>;
  }

  async verifyDomain(id: string): Promise<DataResponse<SendingDomain>> {
    const response = await this.http.request(
      `${this.baseUrl}/domains/${seg(id)}/verify`,
      { method: 'POST' },
      { operation: 'Verify domain', hints: { 404: DOMAIN_NOT_FOUND_HINT } },
    );
    return response.json() as Promise<DataResponse<SendingDomain>>;
  }

  async deleteDomain(id: string): Promise<void> {
    await this.http.request(
      `${this.baseUrl}/domains/${seg(id)}`,
      { method: 'DELETE' },
      { operation: 'Delete domain', hints: { 403: DOMAIN_FULL_ACCESS_HINT, 404: DOMAIN_NOT_FOUND_HINT } },
    );
  }

  /**
   * Every template, unpaginated: without `page` or `items` the API returns the
   * whole set under `templates` rather than a page under `data`.
   */
  async listTemplates(): Promise<DynamicTemplate[]> {
    const response = await this.http.request(
      `${this.baseUrl}/dynamic_templates`,
      {},
      { operation: 'List templates' },
    );
    const body = (await response.json()) as { templates?: DynamicTemplate[]; data?: DynamicTemplate[] };
    return body.templates ?? body.data ?? [];
  }

  async createTemplate(name: string, body: string): Promise<DynamicTemplate> {
    const response = await this.http.request(
      `${this.baseUrl}/dynamic_templates`,
      { method: 'POST', body: templateForm(name, body) },
      { operation: 'Create template', hints: { 422: TEMPLATE_INVALID_HINT } },
    );
    return response.json() as Promise<DynamicTemplate>;
  }

  async updateTemplate(id: number, changes: { name?: string; body?: string }): Promise<DynamicTemplate> {
    const response = await this.http.request(
      `${this.baseUrl}/dynamic_templates/${seg(String(id))}`,
      { method: 'PATCH', body: templateForm(changes.name, changes.body) },
      { operation: 'Update template', hints: { 404: TEMPLATE_NOT_FOUND_HINT, 422: TEMPLATE_INVALID_HINT } },
    );
    return response.json() as Promise<DynamicTemplate>;
  }

  async deleteTemplate(id: number): Promise<void> {
    await this.http.request(
      `${this.baseUrl}/dynamic_templates/${seg(String(id))}`,
      { method: 'DELETE' },
      { operation: 'Delete template', hints: { 404: TEMPLATE_NOT_FOUND_HINT } },
    );
  }

  private receivingRequest(
    path: string,
    init: RequestInit | undefined,
    operation: string,
    notFoundSuggestion?: string,
  ): Promise<Response> {
    return this.http.request(`${this.baseUrl}${path}`, init ?? {}, {
      operation,
      ...(notFoundSuggestion ? { hints: { 404: notFoundSuggestion } } : {}),
    });
  }

  async listReceivingDomains(): Promise<DataResponse<ReceivingDomain[]>> {
    const response = await this.receivingRequest('/receiving/domains', undefined, 'List receiving domains');
    return response.json() as Promise<DataResponse<ReceivingDomain[]>>;
  }

  async createReceivingDomain(slug?: string): Promise<DataResponse<ReceivingDomain>> {
    const response = await this.receivingRequest(
      '/receiving/domains',
      {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify(slug !== undefined ? { slug } : {}),
      },
      'Create receiving domain',
    );
    return response.json() as Promise<DataResponse<ReceivingDomain>>;
  }

  async getReceivingDomain(id: string): Promise<DataResponse<ReceivingDomain>> {
    const response = await this.receivingRequest(
      `/receiving/domains/${seg(id)}`,
      undefined,
      'Get receiving domain',
      'Run `paubox receiving domains list` to see the domains on this account.',
    );
    return response.json() as Promise<DataResponse<ReceivingDomain>>;
  }

  async deleteReceivingDomain(id: string): Promise<void> {
    await this.receivingRequest(
      `/receiving/domains/${seg(id)}`,
      { method: 'DELETE' },
      'Delete receiving domain',
      'Run `paubox receiving domains list` to see the domains on this account.',
    );
  }

  async listMailboxes(domainId: string): Promise<DataResponse<ReceivingMailbox[]>> {
    const response = await this.receivingRequest(
      `/receiving/domains/${seg(domainId)}/mailboxes`,
      undefined,
      'List mailboxes',
      'Run `paubox receiving domains list` to check the domain ID.',
    );
    return response.json() as Promise<DataResponse<ReceivingMailbox[]>>;
  }

  async createMailbox(
    domainId: string,
    options: CreateMailboxOptions,
  ): Promise<DataResponse<ReceivingMailbox>> {
    const response = await this.receivingRequest(
      `/receiving/domains/${seg(domainId)}/mailboxes`,
      { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(options) },
      'Create mailbox',
      'Run `paubox receiving domains list` to check the domain ID.',
    );
    return response.json() as Promise<DataResponse<ReceivingMailbox>>;
  }

  async getMailbox(domainId: string, mailboxId: string): Promise<DataResponse<ReceivingMailbox>> {
    const response = await this.receivingRequest(
      `/receiving/domains/${seg(domainId)}/mailboxes/${seg(mailboxId)}`,
      undefined,
      'Get mailbox',
      'Run `paubox receiving mailboxes list <domainId>` to see the mailboxes on this domain.',
    );
    return response.json() as Promise<DataResponse<ReceivingMailbox>>;
  }

  async deleteMailbox(domainId: string, mailboxId: string): Promise<void> {
    await this.receivingRequest(
      `/receiving/domains/${seg(domainId)}/mailboxes/${seg(mailboxId)}`,
      { method: 'DELETE' },
      'Delete mailbox',
      'Run `paubox receiving mailboxes list <domainId>` to see the mailboxes on this domain.',
    );
  }

  async listReceivedEmails(params?: ListReceivedEmailsParams): Promise<ReceivedEmailList> {
    const query = new URLSearchParams();
    if (params?.limit !== undefined) query.set('limit', String(params.limit));
    if (params?.after !== undefined) query.set('after', params.after);
    if (params?.before !== undefined) query.set('before', params.before);
    const qs = query.toString();
    const response = await this.receivingRequest(
      `/receiving${qs ? `?${qs}` : ''}`,
      undefined,
      'List received emails',
    );
    return response.json() as Promise<ReceivedEmailList>;
  }

  async getReceivedEmail(emailId: string): Promise<DataResponse<ReceivedEmail>> {
    const response = await this.receivingRequest(
      `/receiving/${seg(emailId)}`,
      undefined,
      'Get received email',
      STALE_EMAIL_ID_HINT,
    );
    return response.json() as Promise<DataResponse<ReceivedEmail>>;
  }

  async downloadAttachment(emailId: string, attachmentId: string): Promise<DownloadedAttachment> {
    const response = await this.receivingRequest(
      `/receiving/${seg(emailId)}/attachments/${seg(attachmentId)}`,
      undefined,
      'Download attachment',
      STALE_ATTACHMENT_ID_HINT,
    );
    return {
      data: Buffer.from(await response.arrayBuffer()),
      filename: contentDispositionFilename(response.headers.get('content-disposition')),
      contentType: response.headers.get('content-type'),
    };
  }

  private async marketing<T>(
    method: string,
    path: string,
    operation: string,
    request: MarketingRequest = {},
  ): Promise<T> {
    const { body } = request;
    const init: RequestInit = { method };
    if (body instanceof FormData) {
      init.body = body;
    } else if (body !== undefined) {
      init.headers = JSON_HEADERS;
      init.body = JSON.stringify(body);
    }
    const response = await this.http.request(
      `${this.baseUrl}${path}${marketingQuery(request.query)}`,
      init,
      { operation, ...(request.notFound ? { hints: { 404: request.notFound } } : {}) },
    );
    return response.json() as Promise<T>;
  }

  async listContacts(query?: MarketingQuery): Promise<MarketingList> {
    return this.marketing('GET', '/contacts', 'List contacts', { query });
  }

  async createContact(body: MarketingBody): Promise<MarketingRef> {
    return this.marketing('POST', '/contacts', 'Create contact', { body });
  }

  async getContact(contact: string): Promise<MarketingRecord> {
    return this.marketing('GET', `/contacts/${seg(contact)}`, 'Get contact', { notFound: CONTACT_NOT_FOUND_HINT });
  }

  async updateContact(contact: string, body: MarketingBody): Promise<MarketingRef> {
    return this.marketing('PATCH', `/contacts/${seg(contact)}`, 'Update contact', {
      body,
      notFound: CONTACT_NOT_FOUND_HINT,
    });
  }

  async deleteContact(contact: string): Promise<MarketingDeleted> {
    return this.marketing('DELETE', `/contacts/${seg(contact)}`, 'Delete contact', { notFound: CONTACT_NOT_FOUND_HINT });
  }

  async restoreContact(contact: string): Promise<MarketingRef> {
    return this.marketing('POST', `/contacts/${seg(contact)}/restore`, 'Restore contact', {
      notFound: 'Run `paubox marketing contacts list --deleted` to see the contacts that can be restored.',
    });
  }

  async listContactSegments(contact: string, query?: MarketingQuery): Promise<MarketingList> {
    return this.marketing('GET', `/contacts/${seg(contact)}/segments`, 'List contact segments', {
      query,
      notFound: CONTACT_NOT_FOUND_HINT,
    });
  }

  async addContactToSegment(contact: string, segmentId: string): Promise<MarketingRecord> {
    return this.marketing('POST', `/contacts/${seg(contact)}/segments/${seg(segmentId)}`, 'Add contact to segment', {
      notFound: CONTACT_NOT_FOUND_HINT,
    });
  }

  async removeContactFromSegment(contact: string, segmentId: string): Promise<MarketingRecord> {
    return this.marketing(
      'DELETE',
      `/contacts/${seg(contact)}/segments/${seg(segmentId)}`,
      'Remove contact from segment',
      { notFound: CONTACT_NOT_FOUND_HINT },
    );
  }

  async listContactTopics(contact: string, query?: MarketingQuery): Promise<MarketingList> {
    return this.marketing('GET', `/contacts/${seg(contact)}/topics`, 'List contact topics', {
      query,
      notFound: CONTACT_NOT_FOUND_HINT,
    });
  }

  async updateContactTopics(contact: string, topics: MarketingRecord[]): Promise<MarketingRef> {
    return this.marketing('PATCH', `/contacts/${seg(contact)}/topics`, 'Update contact topics', {
      body: { topics },
      notFound: CONTACT_NOT_FOUND_HINT,
    });
  }

  async listContactActivity(contact: string, query?: MarketingQuery): Promise<MarketingList> {
    return this.marketing('GET', `/contacts/${seg(contact)}/activity`, 'List contact activity', {
      query,
      notFound: CONTACT_NOT_FOUND_HINT,
    });
  }

  async getContactEngagement(contact: string): Promise<MarketingRecord> {
    return this.marketing('GET', `/contacts/${seg(contact)}/engagement`, 'Get contact engagement', {
      notFound: CONTACT_NOT_FOUND_HINT,
    });
  }

  async listContactConsentHistory(contact: string, query?: MarketingQuery): Promise<MarketingList> {
    return this.marketing('GET', `/contacts/${seg(contact)}/consent-history`, 'List consent history', {
      query,
      notFound: CONTACT_NOT_FOUND_HINT,
    });
  }

  async listContactProperties(query?: MarketingQuery): Promise<MarketingList> {
    return this.marketing('GET', '/contact-properties', 'List contact properties', { query });
  }

  async createContactProperty(body: MarketingBody): Promise<MarketingRef> {
    return this.marketing('POST', '/contact-properties', 'Create contact property', { body });
  }

  async getContactProperty(id: string): Promise<MarketingRecord> {
    return this.marketing('GET', `/contact-properties/${seg(id)}`, 'Get contact property');
  }

  async updateContactProperty(id: string, body: MarketingBody): Promise<MarketingRef> {
    return this.marketing('PATCH', `/contact-properties/${seg(id)}`, 'Update contact property', { body });
  }

  async deleteContactProperty(id: string): Promise<MarketingDeleted> {
    return this.marketing('DELETE', `/contact-properties/${seg(id)}`, 'Delete contact property');
  }

  async listContactImports(query?: MarketingQuery): Promise<MarketingList<ContactImport>> {
    return this.marketing('GET', '/contacts/imports', 'List contact imports', { query });
  }

  async createContactImport(body: MarketingBody | FormData): Promise<ContactImport> {
    return this.marketing('POST', '/contacts/imports', 'Create contact import', { body });
  }

  async getContactImport(id: string): Promise<ContactImport> {
    return this.marketing('GET', `/contacts/imports/${seg(id)}`, 'Get contact import');
  }

  async previewContactImport(id: string): Promise<MarketingRecord> {
    return this.marketing('GET', `/contacts/imports/${seg(id)}/preview`, 'Preview contact import');
  }

  async startContactImport(id: string, body: MarketingBody): Promise<ContactImport> {
    return this.marketing('POST', `/contacts/imports/${seg(id)}/start`, 'Start contact import', { body });
  }

  async listSegments(query?: MarketingQuery): Promise<MarketingList> {
    return this.marketing('GET', '/segments', 'List segments', { query });
  }

  async createSegment(body: MarketingBody): Promise<MarketingRef> {
    return this.marketing('POST', '/segments', 'Create segment', { body });
  }

  async previewSegment(filter: unknown): Promise<MarketingRecord> {
    return this.marketing('POST', '/segments/preview', 'Preview segment', { body: { filter } });
  }

  async getSegmentMetrics(query?: MarketingQuery): Promise<MarketingRecord> {
    return this.marketing('GET', '/segments/metrics', 'Get segment metrics', { query });
  }

  async getSegment(id: string): Promise<MarketingRecord> {
    return this.marketing('GET', `/segments/${seg(id)}`, 'Get segment', { notFound: SEGMENT_NOT_FOUND_HINT });
  }

  async updateSegment(id: string, body: MarketingBody): Promise<MarketingRef> {
    return this.marketing('PATCH', `/segments/${seg(id)}`, 'Update segment', { body, notFound: SEGMENT_NOT_FOUND_HINT });
  }

  async deleteSegment(id: string): Promise<MarketingDeleted> {
    return this.marketing('DELETE', `/segments/${seg(id)}`, 'Delete segment', { notFound: SEGMENT_NOT_FOUND_HINT });
  }

  async listSegmentContacts(id: string, query?: MarketingQuery): Promise<MarketingList> {
    return this.marketing('GET', `/segments/${seg(id)}/contacts`, 'List segment contacts', {
      query,
      notFound: SEGMENT_NOT_FOUND_HINT,
    });
  }

  async linkSegmentForm(id: string, formId: string): Promise<MarketingRecord> {
    return this.marketing('POST', `/segments/${seg(id)}/forms`, 'Link form to segment', {
      body: { form_id: formId },
      notFound: SEGMENT_NOT_FOUND_HINT,
    });
  }

  async unlinkSegmentForm(id: string, formId: string): Promise<MarketingRecord> {
    return this.marketing('DELETE', `/segments/${seg(id)}/forms/${seg(formId)}`, 'Unlink form from segment', {
      notFound: SEGMENT_NOT_FOUND_HINT,
    });
  }

  async listTopics(query?: MarketingQuery): Promise<MarketingList> {
    return this.marketing('GET', '/topics', 'List topics', { query });
  }

  async createTopic(body: MarketingBody): Promise<MarketingRef> {
    return this.marketing('POST', '/topics', 'Create topic', { body });
  }

  async getTopic(id: string): Promise<MarketingRecord> {
    return this.marketing('GET', `/topics/${seg(id)}`, 'Get topic');
  }

  async updateTopic(id: string, body: MarketingBody): Promise<MarketingRef> {
    return this.marketing('PATCH', `/topics/${seg(id)}`, 'Update topic', { body });
  }

  async deleteTopic(id: string): Promise<MarketingDeleted> {
    return this.marketing('DELETE', `/topics/${seg(id)}`, 'Delete topic');
  }

  async listEvents(query?: MarketingQuery): Promise<MarketingList> {
    return this.marketing('GET', '/events', 'List events', { query });
  }

  async createEvent(body: MarketingBody): Promise<MarketingRef> {
    return this.marketing('POST', '/events', 'Create event', { body });
  }

  async sendEvent(body: MarketingBody): Promise<MarketingRecord> {
    return this.marketing('POST', '/events/send', 'Send event', { body, notFound: CONTACT_NOT_FOUND_HINT });
  }

  async getEvent(event: string): Promise<MarketingRecord> {
    return this.marketing('GET', `/events/${seg(event)}`, 'Get event');
  }

  async updateEvent(event: string, schema: MarketingRecord | null): Promise<MarketingRef> {
    return this.marketing('PATCH', `/events/${seg(event)}`, 'Update event', { body: { schema } });
  }

  async deleteEvent(event: string): Promise<MarketingDeleted> {
    return this.marketing('DELETE', `/events/${seg(event)}`, 'Delete event');
  }

  async listBroadcasts(query?: MarketingQuery): Promise<MarketingList> {
    return this.marketing('GET', '/broadcasts', 'List broadcasts', { query });
  }

  async createBroadcast(body: MarketingBody): Promise<MarketingRef> {
    return this.marketing('POST', '/broadcasts', 'Create broadcast', { body });
  }

  async getBroadcastMetrics(query?: MarketingQuery): Promise<MarketingRecord> {
    return this.marketing('GET', '/broadcasts/metrics', 'Get broadcast metrics', { query });
  }

  async getBroadcast(id: string): Promise<MarketingRecord> {
    return this.marketing('GET', `/broadcasts/${seg(id)}`, 'Get broadcast', { notFound: BROADCAST_NOT_FOUND_HINT });
  }

  async updateBroadcast(id: string, body: MarketingBody): Promise<MarketingRef> {
    return this.marketing('PATCH', `/broadcasts/${seg(id)}`, 'Update broadcast', {
      body,
      notFound: BROADCAST_NOT_FOUND_HINT,
    });
  }

  async deleteBroadcast(id: string): Promise<MarketingDeleted> {
    return this.marketing('DELETE', `/broadcasts/${seg(id)}`, 'Delete broadcast', { notFound: BROADCAST_NOT_FOUND_HINT });
  }

  async duplicateBroadcast(id: string): Promise<MarketingRef> {
    return this.marketing('POST', `/broadcasts/${seg(id)}/duplicate`, 'Duplicate broadcast', {
      notFound: BROADCAST_NOT_FOUND_HINT,
    });
  }

  async getBroadcastAudience(id: string): Promise<MarketingRecord> {
    return this.marketing('GET', `/broadcasts/${seg(id)}/audience`, 'Get broadcast audience', {
      notFound: BROADCAST_NOT_FOUND_HINT,
    });
  }

  async previewBroadcast(id: string, body: MarketingBody): Promise<MarketingRecord> {
    return this.marketing('POST', `/broadcasts/${seg(id)}/preview`, 'Preview broadcast', {
      body,
      notFound: BROADCAST_NOT_FOUND_HINT,
    });
  }

  async testBroadcast(id: string, body: MarketingBody): Promise<MarketingRecord> {
    return this.marketing('POST', `/broadcasts/${seg(id)}/test`, 'Send test broadcast', {
      body,
      notFound: BROADCAST_NOT_FOUND_HINT,
    });
  }

  async sendBroadcast(id: string, body: MarketingBody): Promise<MarketingRef> {
    return this.marketing('POST', `/broadcasts/${seg(id)}/send`, 'Send broadcast', {
      body,
      notFound: BROADCAST_NOT_FOUND_HINT,
    });
  }

  async cancelBroadcast(id: string): Promise<MarketingRef> {
    return this.marketing('POST', `/broadcasts/${seg(id)}/cancel`, 'Cancel broadcast', {
      notFound: BROADCAST_NOT_FOUND_HINT,
    });
  }

  async listBroadcastRecipients(id: string, type: string, query?: MarketingQuery): Promise<MarketingList> {
    return this.marketing('GET', `/broadcasts/${seg(id)}/recipients`, 'List broadcast recipients', {
      query: { ...query, type },
      notFound: BROADCAST_NOT_FOUND_HINT,
    });
  }

  async listBroadcastClickedLinks(id: string, query?: MarketingQuery): Promise<MarketingList> {
    return this.marketing('GET', `/broadcasts/${seg(id)}/clicked-links`, 'List clicked links', {
      query,
      notFound: BROADCAST_NOT_FOUND_HINT,
    });
  }

  async listAutomations(query?: MarketingQuery): Promise<MarketingList> {
    return this.marketing('GET', '/automations', 'List automations', { query });
  }

  async createAutomation(body: MarketingBody): Promise<MarketingRef> {
    return this.marketing('POST', '/automations', 'Create automation', { body });
  }

  async getAutomationMetrics(query?: MarketingQuery): Promise<MarketingRecord> {
    return this.marketing('GET', '/automations/metrics', 'Get automation metrics', { query });
  }

  async getAutomation(id: string): Promise<MarketingRecord> {
    return this.marketing('GET', `/automations/${seg(id)}`, 'Get automation', { notFound: AUTOMATION_NOT_FOUND_HINT });
  }

  async updateAutomation(id: string, body: MarketingBody): Promise<MarketingRef> {
    return this.marketing('PATCH', `/automations/${seg(id)}`, 'Update automation', {
      body,
      notFound: AUTOMATION_NOT_FOUND_HINT,
    });
  }

  async deleteAutomation(id: string): Promise<MarketingDeleted> {
    return this.marketing('DELETE', `/automations/${seg(id)}`, 'Delete automation', {
      notFound: AUTOMATION_NOT_FOUND_HINT,
    });
  }

  async duplicateAutomation(id: string): Promise<MarketingRef> {
    return this.marketing('POST', `/automations/${seg(id)}/duplicate`, 'Duplicate automation', {
      notFound: AUTOMATION_NOT_FOUND_HINT,
    });
  }

  async stopAutomation(id: string, body: MarketingBody): Promise<MarketingRef> {
    return this.marketing('POST', `/automations/${seg(id)}/stop`, 'Stop automation', {
      body,
      notFound: AUTOMATION_NOT_FOUND_HINT,
    });
  }

  async listAutomationRuns(id: string, query?: MarketingQuery): Promise<MarketingList> {
    return this.marketing('GET', `/automations/${seg(id)}/runs`, 'List automation runs', {
      query,
      notFound: AUTOMATION_NOT_FOUND_HINT,
    });
  }

  async getAutomationRun(id: string, runId: string): Promise<MarketingRecord> {
    return this.marketing('GET', `/automations/${seg(id)}/runs/${seg(runId)}`, 'Get automation run', {
      notFound: `Run \`paubox marketing automations runs ${id}\` to see this automation's runs.`,
    });
  }

  async listExports(query?: MarketingQuery): Promise<MarketingList<MarketingExport>> {
    return this.marketing('GET', '/exports', 'List exports', { query });
  }

  async createExport(body: MarketingBody): Promise<MarketingExport> {
    return this.marketing('POST', '/exports', 'Create export', { body });
  }

  async getExport(id: string): Promise<MarketingExport> {
    return this.marketing('GET', `/exports/${seg(id)}`, 'Get export');
  }

  async listAuditLog(query?: MarketingQuery): Promise<MarketingList> {
    return this.marketing('GET', '/audit-log', 'List audit log', { query });
  }

  async getMarketingSettings(): Promise<MarketingRecord> {
    return this.marketing('GET', '/settings', 'Get settings');
  }

  async updateMarketingSettings(body: MarketingBody): Promise<MarketingRecord> {
    return this.marketing('PATCH', '/settings', 'Update settings', { body });
  }

  async listEmailTemplates(query?: MarketingQuery): Promise<MarketingList<EmailTemplate>> {
    return this.marketing('GET', '/templates', 'List templates', { query });
  }

  async createEmailTemplate(body: MarketingBody): Promise<EmailTemplate> {
    return this.marketing('POST', '/templates', 'Create template', { body });
  }

  async getEmailTemplate(template: string): Promise<EmailTemplate> {
    return this.marketing('GET', `/templates/${seg(template)}`, 'Get template', { notFound: EMAIL_TEMPLATE_NOT_FOUND_HINT });
  }

  async updateEmailTemplate(template: string, body: MarketingBody): Promise<EmailTemplate> {
    return this.marketing('PATCH', `/templates/${seg(template)}`, 'Update template', {
      body,
      notFound: EMAIL_TEMPLATE_NOT_FOUND_HINT,
    });
  }

  async deleteEmailTemplate(template: string): Promise<MarketingDeleted> {
    return this.marketing('DELETE', `/templates/${seg(template)}`, 'Delete template', {
      notFound: EMAIL_TEMPLATE_NOT_FOUND_HINT,
    });
  }

  async publishEmailTemplate(template: string): Promise<EmailTemplate> {
    return this.marketing('POST', `/templates/${seg(template)}/publish`, 'Publish template', {
      notFound: EMAIL_TEMPLATE_NOT_FOUND_HINT,
    });
  }

  async duplicateEmailTemplate(template: string): Promise<EmailTemplate> {
    return this.marketing('POST', `/templates/${seg(template)}/duplicate`, 'Duplicate template', {
      notFound: EMAIL_TEMPLATE_NOT_FOUND_HINT,
    });
  }

  async renderEmailTemplate(template: string, body: MarketingBody): Promise<MarketingRecord> {
    return this.marketing('POST', `/templates/${seg(template)}/render`, 'Render template', {
      body,
      notFound: EMAIL_TEMPLATE_NOT_FOUND_HINT,
    });
  }

  async revertEmailTemplate(template: string, versionId: string): Promise<EmailTemplate> {
    return this.marketing('POST', `/templates/${seg(template)}/revert`, 'Revert template', {
      body: { version_id: versionId },
      notFound: EMAIL_TEMPLATE_NOT_FOUND_HINT,
    });
  }

  async listEmailTemplateVersions(template: string, query?: MarketingQuery): Promise<MarketingList> {
    return this.marketing('GET', `/templates/${seg(template)}/versions`, 'List template versions', {
      query,
      notFound: EMAIL_TEMPLATE_NOT_FOUND_HINT,
    });
  }

  async getEmailTemplateVersion(template: string, versionId: string): Promise<MarketingRecord> {
    return this.marketing('GET', `/templates/${seg(template)}/versions/${seg(versionId)}`, 'Get template version', {
      notFound: `Run \`paubox templates versions ${template}\` to see this template's versions.`,
    });
  }

  async listTemplateFolders(query?: MarketingQuery): Promise<MarketingList<TemplateFolder>> {
    return this.marketing('GET', '/template-folders', 'List template folders', { query });
  }

  async createTemplateFolder(name: string): Promise<TemplateFolder> {
    return this.marketing('POST', '/template-folders', 'Create template folder', { body: { name } });
  }

  async getTemplateFolder(id: string): Promise<TemplateFolder> {
    return this.marketing('GET', `/template-folders/${seg(id)}`, 'Get template folder');
  }

  async updateTemplateFolder(id: string, name: string): Promise<TemplateFolder> {
    return this.marketing('PATCH', `/template-folders/${seg(id)}`, 'Update template folder', { body: { name } });
  }

  async deleteTemplateFolder(id: string): Promise<MarketingDeleted> {
    return this.marketing('DELETE', `/template-folders/${seg(id)}`, 'Delete template folder');
  }

  async listSuppressions(query?: MarketingQuery): Promise<MarketingList<Suppression>> {
    return this.marketing('GET', '/suppressions', 'List suppressions', { query });
  }

  async createSuppression(body: MarketingBody): Promise<Suppression> {
    return this.marketing('POST', '/suppressions', 'Add suppression', { body });
  }

  async getSuppression(suppression: string): Promise<Suppression> {
    return this.marketing('GET', `/suppressions/${seg(suppression)}`, 'Get suppression');
  }

  async deleteSuppression(suppression: string): Promise<MarketingDeleted> {
    return this.marketing('DELETE', `/suppressions/${seg(suppression)}`, 'Remove suppression');
  }

  async addSuppressions(emails: string[]): Promise<DataResponse<Suppression[]>> {
    return this.marketing('POST', '/suppressions/batch/add', 'Add suppressions', { body: { emails } });
  }

  async removeSuppressions(body: { emails: string[] } | { ids: string[] }): Promise<DataResponse<Suppression[]>> {
    return this.marketing('POST', '/suppressions/batch/remove', 'Remove suppressions', { body });
  }

  /**
   * Probe whether the stored Email API key authenticates.
   *
   * GET /messages is not a routed method, so it 404s for any key, valid or not.
   * message_receipt does authenticate, so it is the only cheap 401 probe we
   * have. Deliberately bypasses HttpClient: a 404 here is the success case, and
   * a transport failure must read as "could not check" rather than "invalid".
   */
  async validateCredentials(): Promise<boolean> {
    try {
      const response = await this.http.request(
        `${this.baseUrl}/message_receipt?sourceTrackingId=credential-check`,
        {},
        { operation: 'Credential check' },
      );
      return response.status !== 401;
    } catch (err) {
      if (err instanceof AuthError) return false;
      // A 404 is the expected shape of a *successful* probe.
      const status = (err as { statusCode?: number }).statusCode;
      if (status === 404) return true;
      throw err;
    }
  }
}
