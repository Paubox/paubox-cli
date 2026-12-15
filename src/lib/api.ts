import * as fs from 'fs';
import * as path from 'path';
import { AuthError, NetworkError, ValidationError } from './errors';
import { HttpClient } from './http';
import type { FetchFn } from './http';
import type {
  AddedDomain,
  AttachmentOption,
  CreateMailboxOptions,
  DataResponse,
  DownloadedAttachment,
  DynamicTemplate,
  ListReceivedEmailsParams,
  MarketingBody,
  MarketingDeleted,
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
      `${this.baseUrl}/schedule/${encodeURIComponent(sourceTrackingId)}`,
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
      `${this.baseUrl}/schedule/${encodeURIComponent(sourceTrackingId)}`,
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
      `${this.baseUrl}/schedule/${encodeURIComponent(sourceTrackingId)}/cancel`,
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
      `${this.baseUrl}/domains/${encodeURIComponent(id)}`,
      {},
      { operation: 'Get domain', hints: { 404: DOMAIN_NOT_FOUND_HINT } },
    );
    return response.json() as Promise<DataResponse<SendingDomain>>;
  }

  async verifyDomain(id: string): Promise<DataResponse<SendingDomain>> {
    const response = await this.http.request(
      `${this.baseUrl}/domains/${encodeURIComponent(id)}/verify`,
      { method: 'POST' },
      { operation: 'Verify domain', hints: { 404: DOMAIN_NOT_FOUND_HINT } },
    );
    return response.json() as Promise<DataResponse<SendingDomain>>;
  }

  async deleteDomain(id: string): Promise<void> {
    await this.http.request(
      `${this.baseUrl}/domains/${encodeURIComponent(id)}`,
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
      `${this.baseUrl}/dynamic_templates/${encodeURIComponent(String(id))}`,
      { method: 'PATCH', body: templateForm(changes.name, changes.body) },
      { operation: 'Update template', hints: { 404: TEMPLATE_NOT_FOUND_HINT, 422: TEMPLATE_INVALID_HINT } },
    );
    return response.json() as Promise<DynamicTemplate>;
  }

  async deleteTemplate(id: number): Promise<void> {
    await this.http.request(
      `${this.baseUrl}/dynamic_templates/${encodeURIComponent(String(id))}`,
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
      `/receiving/domains/${encodeURIComponent(id)}`,
      undefined,
      'Get receiving domain',
      'Run `paubox receiving domains list` to see the domains on this account.',
    );
    return response.json() as Promise<DataResponse<ReceivingDomain>>;
  }

  async deleteReceivingDomain(id: string): Promise<void> {
    await this.receivingRequest(
      `/receiving/domains/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
      'Delete receiving domain',
      'Run `paubox receiving domains list` to see the domains on this account.',
    );
  }

  async listMailboxes(domainId: string): Promise<DataResponse<ReceivingMailbox[]>> {
    const response = await this.receivingRequest(
      `/receiving/domains/${encodeURIComponent(domainId)}/mailboxes`,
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
      `/receiving/domains/${encodeURIComponent(domainId)}/mailboxes`,
      { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(options) },
      'Create mailbox',
      'Run `paubox receiving domains list` to check the domain ID.',
    );
    return response.json() as Promise<DataResponse<ReceivingMailbox>>;
  }

  async getMailbox(domainId: string, mailboxId: string): Promise<DataResponse<ReceivingMailbox>> {
    const response = await this.receivingRequest(
      `/receiving/domains/${encodeURIComponent(domainId)}/mailboxes/${encodeURIComponent(mailboxId)}`,
      undefined,
      'Get mailbox',
      'Run `paubox receiving mailboxes list <domainId>` to see the mailboxes on this domain.',
    );
    return response.json() as Promise<DataResponse<ReceivingMailbox>>;
  }

  async deleteMailbox(domainId: string, mailboxId: string): Promise<void> {
    await this.receivingRequest(
      `/receiving/domains/${encodeURIComponent(domainId)}/mailboxes/${encodeURIComponent(mailboxId)}`,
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
      `/receiving/${encodeURIComponent(emailId)}`,
      undefined,
      'Get received email',
      STALE_EMAIL_ID_HINT,
    );
    return response.json() as Promise<DataResponse<ReceivedEmail>>;
  }

  async downloadAttachment(emailId: string, attachmentId: string): Promise<DownloadedAttachment> {
    const response = await this.receivingRequest(
      `/receiving/${encodeURIComponent(emailId)}/attachments/${encodeURIComponent(attachmentId)}`,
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

  listContacts(query?: MarketingQuery): Promise<MarketingList> {
    return this.marketing('GET', '/contacts', 'List contacts', { query });
  }

  createContact(body: MarketingBody): Promise<MarketingRef> {
    return this.marketing('POST', '/contacts', 'Create contact', { body });
  }

  getContact(contact: string): Promise<MarketingRecord> {
    return this.marketing('GET', `/contacts/${seg(contact)}`, 'Get contact', { notFound: CONTACT_NOT_FOUND_HINT });
  }

  updateContact(contact: string, body: MarketingBody): Promise<MarketingRef> {
    return this.marketing('PATCH', `/contacts/${seg(contact)}`, 'Update contact', {
      body,
      notFound: CONTACT_NOT_FOUND_HINT,
    });
  }

  deleteContact(contact: string): Promise<MarketingDeleted> {
    return this.marketing('DELETE', `/contacts/${seg(contact)}`, 'Delete contact', { notFound: CONTACT_NOT_FOUND_HINT });
  }

  restoreContact(contact: string): Promise<MarketingRef> {
    return this.marketing('POST', `/contacts/${seg(contact)}/restore`, 'Restore contact', {
      notFound: 'Run `paubox marketing contacts list --deleted` to see the contacts that can be restored.',
    });
  }

  listContactSegments(contact: string, query?: MarketingQuery): Promise<MarketingList> {
    return this.marketing('GET', `/contacts/${seg(contact)}/segments`, 'List contact segments', {
      query,
      notFound: CONTACT_NOT_FOUND_HINT,
    });
  }

  addContactToSegment(contact: string, segmentId: string): Promise<MarketingRecord> {
    return this.marketing('POST', `/contacts/${seg(contact)}/segments/${seg(segmentId)}`, 'Add contact to segment', {
      notFound: CONTACT_NOT_FOUND_HINT,
    });
  }

  removeContactFromSegment(contact: string, segmentId: string): Promise<MarketingRecord> {
    return this.marketing(
      'DELETE',
      `/contacts/${seg(contact)}/segments/${seg(segmentId)}`,
      'Remove contact from segment',
      { notFound: CONTACT_NOT_FOUND_HINT },
    );
  }

  listContactTopics(contact: string, query?: MarketingQuery): Promise<MarketingList> {
    return this.marketing('GET', `/contacts/${seg(contact)}/topics`, 'List contact topics', {
      query,
      notFound: CONTACT_NOT_FOUND_HINT,
    });
  }

  updateContactTopics(contact: string, topics: MarketingRecord[]): Promise<MarketingRef> {
    return this.marketing('PATCH', `/contacts/${seg(contact)}/topics`, 'Update contact topics', {
      body: { topics },
      notFound: CONTACT_NOT_FOUND_HINT,
    });
  }

  listContactActivity(contact: string, query?: MarketingQuery): Promise<MarketingList> {
    return this.marketing('GET', `/contacts/${seg(contact)}/activity`, 'List contact activity', {
      query,
      notFound: CONTACT_NOT_FOUND_HINT,
    });
  }

  getContactEngagement(contact: string): Promise<MarketingRecord> {
    return this.marketing('GET', `/contacts/${seg(contact)}/engagement`, 'Get contact engagement', {
      notFound: CONTACT_NOT_FOUND_HINT,
    });
  }

  listContactConsentHistory(contact: string, query?: MarketingQuery): Promise<MarketingList> {
    return this.marketing('GET', `/contacts/${seg(contact)}/consent-history`, 'List consent history', {
      query,
      notFound: CONTACT_NOT_FOUND_HINT,
    });
  }

  listContactProperties(query?: MarketingQuery): Promise<MarketingList> {
    return this.marketing('GET', '/contact-properties', 'List contact properties', { query });
  }

  createContactProperty(body: MarketingBody): Promise<MarketingRef> {
    return this.marketing('POST', '/contact-properties', 'Create contact property', { body });
  }

  getContactProperty(id: string): Promise<MarketingRecord> {
    return this.marketing('GET', `/contact-properties/${seg(id)}`, 'Get contact property');
  }

  updateContactProperty(id: string, body: MarketingBody): Promise<MarketingRef> {
    return this.marketing('PATCH', `/contact-properties/${seg(id)}`, 'Update contact property', { body });
  }

  deleteContactProperty(id: string): Promise<MarketingDeleted> {
    return this.marketing('DELETE', `/contact-properties/${seg(id)}`, 'Delete contact property');
  }

  listContactImports(query?: MarketingQuery): Promise<MarketingList> {
    return this.marketing('GET', '/contacts/imports', 'List contact imports', { query });
  }

  createContactImport(body: MarketingBody | FormData): Promise<MarketingRecord> {
    return this.marketing('POST', '/contacts/imports', 'Create contact import', { body });
  }

  getContactImport(id: string): Promise<MarketingRecord> {
    return this.marketing('GET', `/contacts/imports/${seg(id)}`, 'Get contact import');
  }

  previewContactImport(id: string): Promise<MarketingRecord> {
    return this.marketing('GET', `/contacts/imports/${seg(id)}/preview`, 'Preview contact import');
  }

  startContactImport(id: string, body: MarketingBody): Promise<MarketingRecord> {
    return this.marketing('POST', `/contacts/imports/${seg(id)}/start`, 'Start contact import', { body });
  }

  listSegments(query?: MarketingQuery): Promise<MarketingList> {
    return this.marketing('GET', '/segments', 'List segments', { query });
  }

  createSegment(body: MarketingBody): Promise<MarketingRef> {
    return this.marketing('POST', '/segments', 'Create segment', { body });
  }

  previewSegment(filter: unknown): Promise<MarketingRecord> {
    return this.marketing('POST', '/segments/preview', 'Preview segment', { body: { filter } });
  }

  getSegmentMetrics(query?: MarketingQuery): Promise<MarketingRecord> {
    return this.marketing('GET', '/segments/metrics', 'Get segment metrics', { query });
  }

  getSegment(id: string): Promise<MarketingRecord> {
    return this.marketing('GET', `/segments/${seg(id)}`, 'Get segment', { notFound: SEGMENT_NOT_FOUND_HINT });
  }

  updateSegment(id: string, body: MarketingBody): Promise<MarketingRef> {
    return this.marketing('PATCH', `/segments/${seg(id)}`, 'Update segment', { body, notFound: SEGMENT_NOT_FOUND_HINT });
  }

  deleteSegment(id: string): Promise<MarketingDeleted> {
    return this.marketing('DELETE', `/segments/${seg(id)}`, 'Delete segment', { notFound: SEGMENT_NOT_FOUND_HINT });
  }

  listSegmentContacts(id: string, query?: MarketingQuery): Promise<MarketingList> {
    return this.marketing('GET', `/segments/${seg(id)}/contacts`, 'List segment contacts', {
      query,
      notFound: SEGMENT_NOT_FOUND_HINT,
    });
  }

  linkSegmentForm(id: string, formId: string): Promise<MarketingRecord> {
    return this.marketing('POST', `/segments/${seg(id)}/forms`, 'Link form to segment', {
      body: { form_id: formId },
      notFound: SEGMENT_NOT_FOUND_HINT,
    });
  }

  unlinkSegmentForm(id: string, formId: string): Promise<MarketingRecord> {
    return this.marketing('DELETE', `/segments/${seg(id)}/forms/${seg(formId)}`, 'Unlink form from segment', {
      notFound: SEGMENT_NOT_FOUND_HINT,
    });
  }

  listTopics(query?: MarketingQuery): Promise<MarketingList> {
    return this.marketing('GET', '/topics', 'List topics', { query });
  }

  createTopic(body: MarketingBody): Promise<MarketingRef> {
    return this.marketing('POST', '/topics', 'Create topic', { body });
  }

  getTopic(id: string): Promise<MarketingRecord> {
    return this.marketing('GET', `/topics/${seg(id)}`, 'Get topic');
  }

  updateTopic(id: string, body: MarketingBody): Promise<MarketingRef> {
    return this.marketing('PATCH', `/topics/${seg(id)}`, 'Update topic', { body });
  }

  deleteTopic(id: string): Promise<MarketingDeleted> {
    return this.marketing('DELETE', `/topics/${seg(id)}`, 'Delete topic');
  }

  listEvents(query?: MarketingQuery): Promise<MarketingList> {
    return this.marketing('GET', '/events', 'List events', { query });
  }

  createEvent(body: MarketingBody): Promise<MarketingRef> {
    return this.marketing('POST', '/events', 'Create event', { body });
  }

  sendEvent(body: MarketingBody): Promise<MarketingRecord> {
    return this.marketing('POST', '/events/send', 'Send event', { body, notFound: CONTACT_NOT_FOUND_HINT });
  }

  getEvent(event: string): Promise<MarketingRecord> {
    return this.marketing('GET', `/events/${seg(event)}`, 'Get event');
  }

  updateEvent(event: string, schema: MarketingRecord | null): Promise<MarketingRef> {
    return this.marketing('PATCH', `/events/${seg(event)}`, 'Update event', { body: { schema } });
  }

  deleteEvent(event: string): Promise<MarketingDeleted> {
    return this.marketing('DELETE', `/events/${seg(event)}`, 'Delete event');
  }

  listBroadcasts(query?: MarketingQuery): Promise<MarketingList> {
    return this.marketing('GET', '/broadcasts', 'List broadcasts', { query });
  }

  createBroadcast(body: MarketingBody): Promise<MarketingRef> {
    return this.marketing('POST', '/broadcasts', 'Create broadcast', { body });
  }

  getBroadcastMetrics(query?: MarketingQuery): Promise<MarketingRecord> {
    return this.marketing('GET', '/broadcasts/metrics', 'Get broadcast metrics', { query });
  }

  getBroadcast(id: string): Promise<MarketingRecord> {
    return this.marketing('GET', `/broadcasts/${seg(id)}`, 'Get broadcast', { notFound: BROADCAST_NOT_FOUND_HINT });
  }

  updateBroadcast(id: string, body: MarketingBody): Promise<MarketingRef> {
    return this.marketing('PATCH', `/broadcasts/${seg(id)}`, 'Update broadcast', {
      body,
      notFound: BROADCAST_NOT_FOUND_HINT,
    });
  }

  deleteBroadcast(id: string): Promise<MarketingDeleted> {
    return this.marketing('DELETE', `/broadcasts/${seg(id)}`, 'Delete broadcast', { notFound: BROADCAST_NOT_FOUND_HINT });
  }

  duplicateBroadcast(id: string): Promise<MarketingRef> {
    return this.marketing('POST', `/broadcasts/${seg(id)}/duplicate`, 'Duplicate broadcast', {
      notFound: BROADCAST_NOT_FOUND_HINT,
    });
  }

  getBroadcastAudience(id: string): Promise<MarketingRecord> {
    return this.marketing('GET', `/broadcasts/${seg(id)}/audience`, 'Get broadcast audience', {
      notFound: BROADCAST_NOT_FOUND_HINT,
    });
  }

  previewBroadcast(id: string, body: MarketingBody): Promise<MarketingRecord> {
    return this.marketing('POST', `/broadcasts/${seg(id)}/preview`, 'Preview broadcast', {
      body,
      notFound: BROADCAST_NOT_FOUND_HINT,
    });
  }

  testBroadcast(id: string, body: MarketingBody): Promise<MarketingRecord> {
    return this.marketing('POST', `/broadcasts/${seg(id)}/test`, 'Send test broadcast', {
      body,
      notFound: BROADCAST_NOT_FOUND_HINT,
    });
  }

  sendBroadcast(id: string, body: MarketingBody): Promise<MarketingRef> {
    return this.marketing('POST', `/broadcasts/${seg(id)}/send`, 'Send broadcast', {
      body,
      notFound: BROADCAST_NOT_FOUND_HINT,
    });
  }

  cancelBroadcast(id: string): Promise<MarketingRef> {
    return this.marketing('POST', `/broadcasts/${seg(id)}/cancel`, 'Cancel broadcast', {
      notFound: BROADCAST_NOT_FOUND_HINT,
    });
  }

  listBroadcastRecipients(id: string, query?: MarketingQuery): Promise<MarketingList> {
    return this.marketing('GET', `/broadcasts/${seg(id)}/recipients`, 'List broadcast recipients', {
      query,
      notFound: BROADCAST_NOT_FOUND_HINT,
    });
  }

  listBroadcastClickedLinks(id: string, query?: MarketingQuery): Promise<MarketingList> {
    return this.marketing('GET', `/broadcasts/${seg(id)}/clicked-links`, 'List clicked links', {
      query,
      notFound: BROADCAST_NOT_FOUND_HINT,
    });
  }

  listAutomations(query?: MarketingQuery): Promise<MarketingList> {
    return this.marketing('GET', '/automations', 'List automations', { query });
  }

  createAutomation(body: MarketingBody): Promise<MarketingRef> {
    return this.marketing('POST', '/automations', 'Create automation', { body });
  }

  getAutomationMetrics(query?: MarketingQuery): Promise<MarketingRecord> {
    return this.marketing('GET', '/automations/metrics', 'Get automation metrics', { query });
  }

  getAutomation(id: string): Promise<MarketingRecord> {
    return this.marketing('GET', `/automations/${seg(id)}`, 'Get automation', { notFound: AUTOMATION_NOT_FOUND_HINT });
  }

  updateAutomation(id: string, body: MarketingBody): Promise<MarketingRef> {
    return this.marketing('PATCH', `/automations/${seg(id)}`, 'Update automation', {
      body,
      notFound: AUTOMATION_NOT_FOUND_HINT,
    });
  }

  deleteAutomation(id: string): Promise<MarketingDeleted> {
    return this.marketing('DELETE', `/automations/${seg(id)}`, 'Delete automation', {
      notFound: AUTOMATION_NOT_FOUND_HINT,
    });
  }

  duplicateAutomation(id: string): Promise<MarketingRef> {
    return this.marketing('POST', `/automations/${seg(id)}/duplicate`, 'Duplicate automation', {
      notFound: AUTOMATION_NOT_FOUND_HINT,
    });
  }

  stopAutomation(id: string, body: MarketingBody): Promise<MarketingRef> {
    return this.marketing('POST', `/automations/${seg(id)}/stop`, 'Stop automation', {
      body,
      notFound: AUTOMATION_NOT_FOUND_HINT,
    });
  }

  listAutomationRuns(id: string, query?: MarketingQuery): Promise<MarketingList> {
    return this.marketing('GET', `/automations/${seg(id)}/runs`, 'List automation runs', {
      query,
      notFound: AUTOMATION_NOT_FOUND_HINT,
    });
  }

  getAutomationRun(id: string, runId: string): Promise<MarketingRecord> {
    return this.marketing('GET', `/automations/${seg(id)}/runs/${seg(runId)}`, 'Get automation run', {
      notFound: `Run \`paubox marketing automations runs ${id}\` to see this automation's runs.`,
    });
  }

  listExports(query?: MarketingQuery): Promise<MarketingList> {
    return this.marketing('GET', '/exports', 'List exports', { query });
  }

  createExport(body: MarketingBody): Promise<MarketingRecord> {
    return this.marketing('POST', '/exports', 'Create export', { body });
  }

  getExport(id: string): Promise<MarketingRecord> {
    return this.marketing('GET', `/exports/${seg(id)}`, 'Get export');
  }

  listAuditLog(query?: MarketingQuery): Promise<MarketingList> {
    return this.marketing('GET', '/audit-log', 'List audit log', { query });
  }

  getMarketingSettings(): Promise<MarketingRecord> {
    return this.marketing('GET', '/settings', 'Get settings');
  }

  updateMarketingSettings(body: MarketingBody): Promise<MarketingRecord> {
    return this.marketing('PATCH', '/settings', 'Update settings', { body });
  }

  listEmailTemplates(query?: MarketingQuery): Promise<MarketingList> {
    return this.marketing('GET', '/templates', 'List templates', { query });
  }

  createEmailTemplate(body: MarketingBody): Promise<MarketingRef> {
    return this.marketing('POST', '/templates', 'Create template', { body });
  }

  getEmailTemplate(template: string): Promise<MarketingRecord> {
    return this.marketing('GET', `/templates/${seg(template)}`, 'Get template', { notFound: EMAIL_TEMPLATE_NOT_FOUND_HINT });
  }

  updateEmailTemplate(template: string, body: MarketingBody): Promise<MarketingRef> {
    return this.marketing('PATCH', `/templates/${seg(template)}`, 'Update template', {
      body,
      notFound: EMAIL_TEMPLATE_NOT_FOUND_HINT,
    });
  }

  deleteEmailTemplate(template: string): Promise<MarketingDeleted> {
    return this.marketing('DELETE', `/templates/${seg(template)}`, 'Delete template', {
      notFound: EMAIL_TEMPLATE_NOT_FOUND_HINT,
    });
  }

  publishEmailTemplate(template: string): Promise<MarketingRecord> {
    return this.marketing('POST', `/templates/${seg(template)}/publish`, 'Publish template', {
      notFound: EMAIL_TEMPLATE_NOT_FOUND_HINT,
    });
  }

  duplicateEmailTemplate(template: string): Promise<MarketingRef> {
    return this.marketing('POST', `/templates/${seg(template)}/duplicate`, 'Duplicate template', {
      notFound: EMAIL_TEMPLATE_NOT_FOUND_HINT,
    });
  }

  renderEmailTemplate(template: string, body: MarketingBody): Promise<MarketingRecord> {
    return this.marketing('POST', `/templates/${seg(template)}/render`, 'Render template', {
      body,
      notFound: EMAIL_TEMPLATE_NOT_FOUND_HINT,
    });
  }

  revertEmailTemplate(template: string, versionId: string): Promise<MarketingRecord> {
    return this.marketing('POST', `/templates/${seg(template)}/revert`, 'Revert template', {
      body: { version_id: versionId },
      notFound: EMAIL_TEMPLATE_NOT_FOUND_HINT,
    });
  }

  listEmailTemplateVersions(template: string, query?: MarketingQuery): Promise<MarketingList> {
    return this.marketing('GET', `/templates/${seg(template)}/versions`, 'List template versions', {
      query,
      notFound: EMAIL_TEMPLATE_NOT_FOUND_HINT,
    });
  }

  getEmailTemplateVersion(template: string, versionId: string): Promise<MarketingRecord> {
    return this.marketing('GET', `/templates/${seg(template)}/versions/${seg(versionId)}`, 'Get template version', {
      notFound: `Run \`paubox templates versions ${template}\` to see this template's versions.`,
    });
  }

  listTemplateFolders(query?: MarketingQuery): Promise<MarketingList> {
    return this.marketing('GET', '/template-folders', 'List template folders', { query });
  }

  createTemplateFolder(name: string): Promise<MarketingRef> {
    return this.marketing('POST', '/template-folders', 'Create template folder', { body: { name } });
  }

  getTemplateFolder(id: string): Promise<MarketingRecord> {
    return this.marketing('GET', `/template-folders/${seg(id)}`, 'Get template folder');
  }

  updateTemplateFolder(id: string, name: string): Promise<MarketingRef> {
    return this.marketing('PATCH', `/template-folders/${seg(id)}`, 'Update template folder', { body: { name } });
  }

  deleteTemplateFolder(id: string): Promise<MarketingDeleted> {
    return this.marketing('DELETE', `/template-folders/${seg(id)}`, 'Delete template folder');
  }

  listSuppressions(query?: MarketingQuery): Promise<MarketingList> {
    return this.marketing('GET', '/suppressions', 'List suppressions', { query });
  }

  createSuppression(body: MarketingBody): Promise<MarketingRecord> {
    return this.marketing('POST', '/suppressions', 'Add suppression', { body });
  }

  getSuppression(suppression: string): Promise<MarketingRecord> {
    return this.marketing('GET', `/suppressions/${seg(suppression)}`, 'Get suppression');
  }

  deleteSuppression(suppression: string): Promise<MarketingDeleted> {
    return this.marketing('DELETE', `/suppressions/${seg(suppression)}`, 'Remove suppression');
  }

  addSuppressions(emails: string[]): Promise<DataResponse<MarketingRecord[]>> {
    return this.marketing('POST', '/suppressions/batch/add', 'Add suppressions', { body: { emails } });
  }

  removeSuppressions(body: { emails: string[] } | { ids: string[] }): Promise<DataResponse<MarketingRecord[]>> {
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
