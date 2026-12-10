import { PauboxApiClient } from '../api';
import * as credentials from '../credentials';
import { ApiError, AuthError } from '../errors';
import { FormsApiClient } from '../forms-api';
import { WebhooksApiClient } from '../webhooks-api';
import type {
  DynamicTemplate,
  FormRecord,
  ReceivingDomain,
  ReceivingMailbox,
  SendingDomain,
  WebhookSubscription,
} from '../../types';
import type { Section } from './schema';

/** The clients a pull or push talks to; null where no key is stored for that service. */
export interface ProjectClients {
  email: PauboxApiClient | null;
  webhooks: WebhooksApiClient | null;
  forms: FormsApiClient | null;
}

export async function loadClients(): Promise<ProjectClients> {
  const creds = await credentials.loadCredentials();
  if (!creds?.apiKey && !creds?.formsApiKey) throw AuthError.missing('email');
  // Same preference as `paubox webhooks`: the scoped key first, then the Email
  // API key. Both reach pb_webhooks; scope decides which events each manages.
  const webhookKey = creds.formsApiKey || creds.apiKey || null;
  return {
    email: creds.apiKey ? new PauboxApiClient(creds) : null,
    webhooks: webhookKey ? new WebhooksApiClient(undefined, webhookKey) : null,
    forms: creds.formsApiKey ? new FormsApiClient(undefined, creds.formsApiKey) : null,
  };
}

export interface RemoteReceivingDomain {
  domain: ReceivingDomain;
  mailboxes: ReceivingMailbox[];
}

/** What the account holds now. A section is undefined when it was not read. */
export interface RemoteState {
  domains?: SendingDomain[];
  webhooks?: WebhookSubscription[];
  receiving?: RemoteReceivingDomain[];
  templates?: DynamicTemplate[];
  forms?: FormRecord[];
  /** Sections that could not be read, and why. Pull leaves them out of the file. */
  skipped: { section: Section; reason: string }[];
}

const PAGE_SIZE = 100;
const MAX_PAGES = 50;

async function allWebhooks(client: WebhooksApiClient): Promise<WebhookSubscription[]> {
  const out: WebhookSubscription[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const result = await client.listSubscriptions({ page, items: PAGE_SIZE });
    out.push(...result.data);
    if (result.data.length < PAGE_SIZE || out.length >= result.page_info.count) break;
  }
  return out;
}

async function allForms(client: FormsApiClient, customerId: number | undefined): Promise<FormRecord[]> {
  const out: FormRecord[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const result = await client.listForms({ customerId, archived: false, page, items: PAGE_SIZE });
    out.push(...result.results);
    if (page >= result.page_info.pages || result.results.length === 0) break;
  }
  // Fetch the full record only where the list left the definition out.
  return Promise.all(out.map((f) => (f.form_json == null ? client.getFormAdmin(f.id) : f)));
}

const NO_EMAIL_KEY = 'no Email API key is stored (run `paubox auth login`)';
const NO_FORMS_KEY = 'no Forms API key is stored (run `paubox auth set-forms-key`)';

export async function fetchRemote(
  clients: ProjectClients,
  sections: readonly Section[],
  formsCustomerId?: number,
): Promise<RemoteState> {
  const state: RemoteState = { skipped: [] };
  const want = new Set(sections);

  if (want.has('domains')) {
    if (clients.email) state.domains = (await clients.email.listDomains()).data;
    else state.skipped.push({ section: 'domains', reason: NO_EMAIL_KEY });
  }

  if (want.has('webhooks')) {
    if (clients.webhooks) state.webhooks = await allWebhooks(clients.webhooks);
    else state.skipped.push({ section: 'webhooks', reason: NO_EMAIL_KEY });
  }

  if (want.has('receiving')) {
    if (clients.email) {
      const email = clients.email;
      const domains = (await email.listReceivingDomains()).data;
      state.receiving = await Promise.all(
        domains.map(async (domain) => ({
          domain,
          mailboxes: (await email.listMailboxes(String(domain.id))).data,
        })),
      );
    } else {
      state.skipped.push({ section: 'receiving', reason: NO_EMAIL_KEY });
    }
  }

  if (want.has('templates')) {
    if (clients.email) state.templates = await clients.email.listTemplates();
    else state.skipped.push({ section: 'templates', reason: NO_EMAIL_KEY });
  }

  if (want.has('forms')) {
    if (!clients.forms) {
      state.skipped.push({ section: 'forms', reason: NO_FORMS_KEY });
    } else {
      try {
        state.forms = await allForms(clients.forms, formsCustomerId);
      } catch (err) {
        // Listing forms can need the customer id; without one, skip forms
        // rather than fail the whole pull over one section.
        if (!(err instanceof ApiError) || formsCustomerId !== undefined) throw err;
        state.skipped.push({
          section: 'forms',
          reason: `${err.message} (pass --customer-id, or set [project] forms_customer_id)`,
        });
      }
    }
  }

  return state;
}
