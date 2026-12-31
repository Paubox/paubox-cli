export interface PauboxCredentials {
  apiKey: string;
  formsApiKey?: string;
}

export interface SendEmailOptions {
  to: string[];
  from: string;
  subject: string;
  text?: string;
  html?: string;
  attachments?: AttachmentOption[];
  /** Your own id for the recipient record (a CRM contact id). Opaque to Paubox; never PHI. */
  externalId?: string;
}

export interface SendRequestOptions {
  /** Sent as the `Idempotency-Key` header: a retry with the same key never sends twice. */
  idempotencyKey?: string;
}

export interface AttachmentOption {
  fileName: string;
  contentType: string;
  content: string;
}

export interface PauboxMessagePayload {
  data: {
    message: {
      recipients: string[];
      headers: {
        subject: string;
        from: string;
        'reply-to': string;
      };
      content: {
        'text/plain'?: string;
        'text/html'?: string;
      };
      attachments?: AttachmentOption[];
      externalId?: string;
    };
  };
}

export interface SendEmailResponse {
  sourceTrackingId: string;
  data: string;
}

export interface ScheduleEmailOptions extends SendEmailOptions {
  scheduledAt: string;
}

export interface ScheduleEmailResponse {
  sourceTrackingId: string;
  scheduledAt: string;
  state: string;
  data: string;
}

export interface ScheduledMessageResponse {
  sourceTrackingId: string;
  scheduledAt: string;
  state: string;
  data?: string;
  errors?: unknown;
}

export interface MessageDelivery {
  recipient: string;
  status: {
    deliveryStatus: string;
    deliveryTime: string;
    openedStatus: string;
    openedTime: string;
  };
}

export interface MessageStatusResponse {
  sourceTrackingId: string;
  /** Present when the message was sent with an external id. */
  externalId?: string;
  data: {
    message: {
      id: string;
      message_deliveries: MessageDelivery[];
    };
  };
}

export interface ConfigData {
  defaultFrom?: string;
  [key: string]: string | undefined;
}

export interface FormGetResponse {
  id: string | number;
  title: string;
  description: string;
  active: boolean;
  submission_count: number;
  signable: boolean;
  created_at: string;
  updated_at: string;
}

export interface FormSubmissionAttachment {
  fileName: string;
  contentType: string;
  content: string;
}

export interface FormSubmissionPayload {
  form_data: Record<string, string>;
  attachments?: FormSubmissionAttachment[];
}


export interface FormRecord {
  id: string;
  title: string;
  description: string | null;
  form_html: string | null;
  form_json: unknown;
  form_css: string | null;
  vanity_url: string | null;
  version: number;
  active: boolean;
  customer_id: number | null;
  old_form_id: string | null;
  created_at: string;
  updated_at: string;
  recipient: string | null;
  signable: boolean | null;
  signature_confirmation_label: string | null;
  submission_count: number | null;
  type: string | null;
  subscription_list_id: string | null;
  deleted: boolean | null;
  archived: boolean | null;
}

export interface ListFormsParams {
  customerId?: number;
  formId?: string;
  search?: string;
  archived?: boolean;
  active?: boolean;
  orderBy?: 'title' | 'updated_at' | 'submission_count' | 'created_at';
  order?: 'asc' | 'desc';
  page?: number;
  items?: number;
}

export interface PageInfo {
  count: number;
  pages: number;
  page: number;
  items: number;
}

export interface FormListResponse {
  results: FormRecord[];
  page_info: PageInfo;
}

export interface FormStatsResponse {
  active_form_count: number;
  total_submission_count: number;
  submissions_last_7_days: number;
  // Added in pb_rforms v1.22.0.
  submissions_previous_7_days?: number;
  starts_last_7_days?: number;
  completions_last_7_days?: number;
}

export interface FormDayCounts {
  day: string;
  start_count: number;
  completion_count: number;
  submission_count: number;
}

export interface FormAnalyticsResponse {
  /** UTC days, both included. */
  from: string;
  to: string;
  /** Every day in the range, oldest first. */
  days: FormDayCounts[];
}

export interface CreateFormBody {
  title: string;
  customer_id: number;
  form_json: unknown;
  version: number;
  description?: string;
  form_html?: string;
  form_css?: string;
  recipient?: string;
  signable?: boolean;
  signature_confirmation_label?: string;
  subscription_list_id?: string;
  type?: string;
  active?: boolean;
  submission_count?: number;
}

export interface UpdateFormBody {
  title?: string;
  description?: string;
  form_json?: unknown;
  vanity_url?: string;
  recipient?: string;
  active?: boolean;
  subscription_list_id?: string;
}

export interface SubmissionRecord {
  id: string;
  form_id: string;
  form_data: string;
  storage_type: string | null;
  storage_url: string | null;
  submitter_email: string | null;
  recipients: string | null;
  attachment_name: string | null;
  attachment_url: string | null;
  attachment_type: string | null;
  created_at: string;
}

export interface ListSubmissionsParams {
  page?: number;
  items?: number;
  orderBy?: 'created_at' | 'submitter_email';
  order?: 'asc' | 'desc';
  submissionId?: string;
}

export interface SubmissionListResponse {
  data: SubmissionRecord[];
  total: number;
  page: number;
  items: number;
}

export interface OutputOptions {
  json?: boolean;
  quiet?: boolean;
}

export interface DataResponse<T> {
  data: T;
}

export type DomainStatus = 'not_started' | 'pending' | 'verified' | 'failed';

export interface DomainDnsRecord {
  purpose: string;
  type: string;
  name: string;
  value: string;
  ttl: string;
  required: boolean;
  status: DomainStatus;
  failure_reason: string | null;
  observed: string[];
}

export interface SendingDomain {
  id: number;
  name: string;
  status: DomainStatus;
  failure_reason: string | null;
  created_at: string;
  dns_records: DomainDnsRecord[];
}

export interface AddedDomain extends DataResponse<SendingDomain> {
  created: boolean;
}

export interface ReceivingDomain {
  id: number;
  domain: string;
  [key: string]: unknown;
}

export interface ReceivingMailbox {
  id: number;
  name: string;
  [key: string]: unknown;
}

export interface ReceivedEmailAddress {
  name: string | null;
  address: string | null;
}

export interface ReceivedEmailAttachment {
  id: string;
  filename: string | null;
  content_type: string | null;
  size: number | null;
  content_id: string | null;
  download_url: string;
}

export interface ReceivedEmailSummary {
  email_id: string;
  from: ReceivedEmailAddress[];
  to: ReceivedEmailAddress[];
  subject: string | null;
  received_at: string | null;
  has_attachment: boolean | null;
  spam: boolean;
  size: number | null;
  domain: string;
}

export interface ReceivedEmailList {
  object: 'list';
  data: ReceivedEmailSummary[];
  has_more: boolean;
}

export interface ReceivedEmail {
  email_id: string;
  from: ReceivedEmailAddress[];
  to: ReceivedEmailAddress[];
  cc: ReceivedEmailAddress[];
  subject: string | null;
  date: string | null;
  received_at: string | null;
  message_id: string[] | null;
  in_reply_to: string[] | null;
  references: string[] | null;
  spam: boolean;
  spam_score: number | null;
  text_body: string | null;
  html_body: string | null;
  attachments: ReceivedEmailAttachment[];
  size: number | null;
  authentication: { spf: string; dkim: string; dmarc: string };
  domain: string;
  headers: { name: string; value: string }[] | null;
}

export interface DownloadedAttachment {
  data: Buffer;
  filename: string | null;
  contentType: string | null;
}

export interface ListReceivedEmailsParams {
  limit?: number;
  after?: string;
  before?: string;
}

export interface CreateMailboxOptions {
  name: string;
  quota_bytes?: number;
}

// A subscription on the webhooks service: which URL Paubox notifies, and for
// which events.
export interface WebhookSubscription {
  id: string;
  target_url: string;
  status: string;
  events: string[];
  created_at: string;
  updated_at: string;
}

export interface CreatedWebhookSubscription extends WebhookSubscription {
  signing_secret: string;
}

export interface WebhookSubscriptionResponse {
  data: WebhookSubscription;
}

export interface CreatedWebhookSubscriptionResponse {
  data: CreatedWebhookSubscription;
  message?: string;
}

export interface WebhookSubscriptionListResponse {
  data: WebhookSubscription[];
  page_info: { count: number; items: number };
}

export interface ListWebhookSubscriptionsParams {
  page?: number;
  items?: number;
}

export interface CreateWebhookSubscriptionBody {
  target_url: string;
  events: string[];
}

export interface UpdateWebhookSubscriptionBody {
  target_url?: string;
  status?: 'active' | 'disabled';
  events?: string[];
}

/** A Handlebars template stored on the Email API and sent by name. */
export interface DynamicTemplate {
  id: number;
  api_customer_id?: number;
  name: string;
  body: string;
  metadata?: unknown;
  created_at?: string;
  updated_at?: string;
}

export type MarketingRecord = Record<string, unknown>;

export interface MarketingList<T = MarketingRecord> {
  object: 'list';
  has_more: boolean;
  data: T[];
}

export interface MarketingRef {
  object: string;
  id: string;
  [key: string]: unknown;
}

export interface MarketingDeleted extends MarketingRef {
  deleted: true;
}

export type MarketingBody = Record<string, unknown>;

export type MarketingQuery = Record<string, string | number | boolean | string[] | undefined>;

export interface PageParams {
  limit?: number;
  after?: string;
  before?: string;
}

export interface EmailTemplate {
  object: 'template';
  id: string;
  name: string;
  alias: string | null;
  status: 'draft' | 'published';
  folder_id?: string | null;
  current_version: number | null;
  current_version_id: string | null;
  has_unpublished_changes: boolean;
  has_unpublished_versions: boolean;
  published_at: string | null;
  created_at: string;
  updated_at: string;
  subject?: string | null;
  from?: string | null;
  reply_to?: string | null;
  html?: string;
  text?: string | null;
  preview_text?: string | null;
  editor_json?: unknown;
  variables?: MarketingRecord[];
  [key: string]: unknown;
}

export interface TemplateFolder {
  object: string;
  id: string;
  name: string;
  created_at: string;
  updated_at: string;
  [key: string]: unknown;
}

export interface Suppression {
  object: string;
  id: string;
  email: string;
  origin: string;
  reason: string;
  source: string;
  source_id: string | null;
  created_at: string;
  updated_at: string;
  [key: string]: unknown;
}

export interface MarketingExport {
  object: 'export';
  id: string;
  type: 'contacts' | 'broadcast_recipients' | 'broadcast_report' | 'broadcast_analytics';
  layout: 'standard' | 'classic';
  status: 'queued' | 'in_progress' | 'completed' | 'failed' | 'expired';
  rows?: number | null;
  download_url?: string | null;
  expires_at?: string | null;
  failure_reason?: string | null;
  created_at: string;
  completed_at?: string | null;
  [key: string]: unknown;
}

export interface ContactImport {
  object: 'contact_import';
  id: string;
  status: 'awaiting_upload' | 'uploaded' | 'queued' | 'in_progress' | 'completed' | 'failed' | 'stopped';
  file_name: string | null;
  on_conflict: 'upsert' | 'skip';
  column_map: MarketingRecord | null;
  segments: MarketingRecord[];
  topics: MarketingRecord[];
  trigger_automations: boolean;
  counts: MarketingRecord;
  failed_rows_url: string | null;
  failure_reason: string | null;
  upload: { url: string; method: 'PUT'; headers: Record<string, string>; expires_at: string } | null;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
  [key: string]: unknown;
}
