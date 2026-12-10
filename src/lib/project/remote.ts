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
    // A full-access Email API key also reaches Forms, so fall back to it; a
    // plain Email API key gets 401, which fetchRemote turns into a skip.
    forms: webhookKey ? new FormsApiClient(undefined, webhookKey) : null,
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
const NO_FORMS_KEY = 'no API key is stored (run `paubox auth login` or `paubox auth set-forms-key`)';
const FORMS_DENIED =
  'the stored key cannot list forms; it needs the forms scope or full access ' +
  '(store one with `paubox auth set-forms-key`)';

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
      // The list also carries domains with receiving turned off; those aren't
      // receiving domains for this file's purposes.
      const domains = (await email.listReceivingDomains()).data.filter(
        (d) => (d.capabilities as { receiving?: boolean } | undefined)?.receiving !== false,
      );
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
        // The Forms API infers the customer from the key, but only a key with
        // the forms scope or full access may list forms. Skip that section
        // rather than fail the whole pull.
        const denied =
          err instanceof AuthError || (err instanceof ApiError && [401, 403].includes(err.statusCode ?? 0));
        if (!denied) throw err;
        state.skipped.push({ section: 'forms', reason: FORMS_DENIED });
      }
    }
  }

  return state;
}
