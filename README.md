# paubox-cli

Official CLI for the [Paubox](https://www.paubox.com) encrypted email API. Send HIPAA-compliant email, check delivery status, and manage your credentials from the terminal.

## Installation

### npm (all platforms)

```bash
npm install -g paubox-cli
```

### Homebrew (macOS)

```bash
brew tap paubox/paubox
brew install paubox-cli
```

### Windows

```powershell
winget install Paubox.CLI
```

Or via npm:

```powershell
npm install -g paubox-cli
```

> **Keytar (optional):** The CLI uses the Windows Credential Vault for secure credential storage via the `keytar` native module. If `keytar` fails to build during install, credentials fall back to a config file automatically — no action required. To enable native keychain support, install [Visual C++ Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/) before running `npm install -g paubox-cli`.

### Requirements

- Node.js ≥ 20.12.0
- On Linux: `libsecret-1-dev` is required for OS keychain support
  ```bash
  sudo apt-get install libsecret-1-dev
  ```
  Without it, credentials fall back to a local config file automatically (`~/.config/paubox/config.json` on Linux/macOS, `%APPDATA%\paubox\config.json` on Windows).

## Quick Start

```bash
# Sign in: asks whether to use your browser or paste an API key
paubox auth login

# Send an email
paubox send --to recipient@example.com --from you@yourdomain.com --subject "Hello" --text "Hi there!"

# Check delivery status
paubox status <trackingId>
```

## Commands

### `paubox auth`

Manage Paubox API credentials.

```bash
paubox auth login          # Ask how to sign in: with your browser, or by pasting an API key
paubox auth login --web    # Sign in with your browser
paubox auth login --key    # Paste an API key (read from standard input when there is no terminal)
paubox auth set-forms-key  # Prompt for a Forms API key (scoped key with the "forms" scope)
paubox auth logout         # Revoke a browser sign-in, then remove stored credentials
paubox auth status         # Show current authentication state
```

Credentials are stored in the OS keychain (macOS Keychain, Windows Credential Vault, Linux Secret Service) when available. If the keychain is unavailable, they fall back to a local config file (`~/.config/paubox/config.json` on Linux/macOS, `%APPDATA%\paubox\config.json` on Windows). A browser sign-in and a pasted key are stored in the same place.

#### Signing in

In a terminal, `paubox auth login` asks how you want to sign in:

- **Sign in with your browser.** The CLI opens next.paubox.com, where an account admin picks what the CLI may do (for example Email API and Forms) and approves. Paubox then creates a scoped API key for this computer, and the CLI stores it. The approval appears in the dashboard under **Settings → Authorized Apps**, where it can be revoked. If no browser opens, the CLI prints the sign-in URL to stderr; open it on the same computer. The approval must finish within 5 minutes.
- **Paste an API key.** Create a key in the dashboard under **Settings → API Keys** and paste it. The CLI checks it with the Email API before storing it.

`--web` and `--key` skip the question. Where there is no terminal to ask in (CI, a pipe, an agent), `paubox auth login` needs one of them and fails otherwise:

```bash
paubox auth login --web                          # An agent can run this; you approve in your browser
printf '%s' "$PAUBOX_KEY" | paubox auth login --key   # Reads the key from standard input
```

Browser sign-in listens on `127.0.0.1` for the approval, so it needs a browser on the same computer. Over SSH, paste a key instead.

#### Which key a command uses

1. `PAUBOX_API_KEY` and `PAUBOX_FORMS_API_KEY`, when set, outrank anything stored. Each is read on its own, so one can come from the environment while the other comes from the keychain.
2. Otherwise, the key stored by `paubox auth login` or `paubox auth set-forms-key`.

`paubox auth login` warns when `PAUBOX_API_KEY` is set, because the key it just stored won't be used until you unset it. In CI, set the environment variables and skip `auth login`. `paubox auth status` shows where each key came from.

#### Signing out

`paubox auth logout` revokes a browser sign-in at Paubox, so its key stops working everywhere and the approval leaves Settings → Authorized Apps. A pasted key is only removed from this computer: it keeps working until you delete it in the dashboard. If Paubox can't be reached, the CLI still removes the stored key and tells you to revoke the sign-in under Settings → Authorized Apps.

Signing in again works the same way: `paubox auth login` revokes the browser sign-in it replaces, so no approved key is left behind on Paubox with no copy on this computer.

#### Forms API key

The authenticated `paubox forms` subcommands (`list`, `stats`, `submissions`, `export-csv`, `export-pdf`, `archive`, `unarchive`, `copy`, `create`, `update`) require a **scoped API key with the `forms` scope**.

If you sign in with your browser and approve Forms, the CLI uses that key for these commands too, and you don't need a separate Forms key. Otherwise, store one with:

```bash
paubox auth set-forms-key
```

This works standalone — you do not need to run `paubox auth login` first. `paubox auth status` shows the (masked) Forms API key alongside your email API credentials. The key is not validated at save time; an invalid key or one missing the `forms` scope surfaces as a 401 error on first use.

---

### `paubox send`

Send a secure email.

```bash
paubox send \
  --to recipient@example.com \
  --from sender@yourdomain.com \
  --subject "Your subject" \
  --text "Plain text body" \
  --html "<p>HTML body</p>" \
  --attachment /path/to/file.pdf
```

| Flag | Required | Description |
|------|----------|-------------|
| `--to <email...>` | Yes | Recipient(s). Repeat for multiple: `--to a@b.com --to c@d.com` |
| `--from <email>` | No* | Sender address. Defaults to `defaultFrom` config value |
| `--subject <text>` | Yes | Email subject |
| `--text <body>` | No† | Plain text body |
| `--html <body>` | No† | HTML body |
| `--attachment <file...>` | No | File path(s) to attach |
| `--idempotency-key <key>` | No | Makes the send safe to retry: sending again with the same key returns the first send's tracking ID instead of a second email. Up to 255 printable ASCII characters, no spaces. Defaults to a new key per run |
| `--external-id <id>` | No | Your own ID for the recipient record (a CRM contact ID, say). Returned by `paubox status`. Up to 255 characters. Never put PHI in it |

† At least one of `--text` or `--html` is required.

On success, prints the source tracking ID:
```
✓ Email sent. Tracking ID: abc123-def456
```

With `--json`, the output also includes the `idempotencyKey` used (and `externalId` when given).

#### Retrying safely

Every send carries an idempotency key, so the CLI retries a timeout or a 502/503/504 on its own without sending twice.
For scripts, cron jobs and CI, pass a key derived from your own data so a re-run of the whole script is safe too:

```bash
paubox send --to "$EMAIL" --subject "Your results are ready" --text "..." \
  --idempotency-key "results-$RECORD_ID" --external-id "$RECORD_ID"
```

If a run gives up on a network error, re-run it with the same `--idempotency-key`. Paubox returns the original
tracking ID if the first attempt went through, and sends it if it didn't.

---

### `paubox status`

Check the delivery status of a sent email.

```bash
paubox status <trackingId>
```

Outputs a table of recipients with delivery status and timestamps:

```
recipient              status     delivered at              opened  opened at
---------------------  ---------  ------------------------  ------  ---------
to@example.com         delivered  2026-01-01T12:00:00Z      opened  2026-01-01T13:00:00Z
```

---

### `paubox domains`

Manage the domains you send email from: add one, get the DNS records to publish, verify it, and remove it. These are the same domains as Settings → Domains in the Paubox dashboard.

Adding and removing a domain need a **full-access** API key (Settings → API Keys → Add API Key → Full access, then `paubox auth login`). Listing, showing and verifying work with any Email API key, and a key limited to one domain only sees that domain.

```bash
paubox domains add mail.yourdomain.com   # prints the DKIM, SPF and DMARC records to publish
paubox domains verify <id>               # after publishing the records
paubox domains get <id>                  # the status of each record
paubox domains list
paubox domains delete <id>
```

`add` returns the domain with its records. Adding a domain that's already on the account returns it again, so it's safe to retry:

```
✓ Domain added: mail.yourdomain.com (1000560)

ID:      1000560
Name:    mail.yourdomain.com
Status:  not_started
...
DKIM: not_started
  TXT paubox._domainkey.mail.yourdomain.com
  v=DKIM1; k=rsa; p=MIIBIjANBgkq...

Publish the DKIM and SPF records at your DNS provider, then run `paubox domains verify 1000560`.
```

A domain is `not_started` until you run `verify`, then `pending` while Paubox looks for the records, then `verified`, or `failed` if they aren't found within 72 hours. `verify` returns straight away; Paubox checks within about a minute. `get` then shows each record's status, why a failing record failed (`record_not_found`, `value_mismatch`, `spf_missing_include`, `multiple_spf_records`), and what Paubox found in DNS. DMARC is recommended and never blocks verification.

`delete` removes the domain and Paubox stops signing its mail at once. Domains that other Paubox products also use can't be removed here.

---

### `paubox forms`

Work with Paubox forms. Two commands are public and require no authentication (`forms get`, `forms submit`). All other subcommands are authenticated and require a Forms API key — a scoped API key with the `forms` scope, stored via [`paubox auth set-forms-key`](#forms-api-key).

#### `forms get <formId>`

```bash
paubox forms get <formId>
paubox --json forms get <formId>
```

Prints the form's title, description, active status, submission count, and timestamps. With `--json`, returns the raw API response object.

#### `forms submit <formId>`

```bash
# Inline key=value pairs (repeatable)
paubox forms submit <formId> \
  --data "first_name=Jane" \
  --data "last_name=Doe" \
  --data "email=jane@example.com"

# Read form fields from a JSON file
paubox forms submit <formId> --data-file ./fields.json

# Mix file and inline overrides (--data wins on matching keys)
paubox forms submit <formId> \
  --data-file ./base.json \
  --data "field=override"

# Attach a file with the submission
paubox forms submit <formId> \
  --data "name=Jane" \
  --attach /path/to/signed-consent.pdf
```

| Flag | Description |
|------|-------------|
| `--data <key=value>` | Form field as a key=value pair. Repeatable. Values may contain `=`. |
| `--data-file <path>` | Path to a JSON file whose top-level string values are used as form_data. Merged with `--data`; `--data` takes precedence on matching keys. |
| `--attach <file>` | File to include as an attachment. Repeatable. Total request size must not exceed 250 MB. |

On success:
```
✓ Form submitted successfully.
```

With `--json`:
```json
{ "status": "ok", "formId": "<formId>" }
```

#### Authenticated subcommands

The following subcommands require a Forms API key (see [Forms API key](#forms-api-key)). All of them respect the global `--json` flag; with `--json`, list/stats/copy commands print the raw API response.

##### `forms list`

List forms for a customer.

```bash
paubox forms list --customer-id 42 --search intake --active true --order-by updated_at --order desc
```

| Flag | Required | Description |
|------|----------|-------------|
| `--customer-id <id>` | Yes | Customer ID to list forms for (integer) |
| `--page <n>` | No | Page number (default 1) |
| `--items <n>` | No | Items per page (default 50, max 100) |
| `--search <text>` | No | Search text (matches title/description) |
| `--form-id <id>` | No | Filter to a single form ID |
| `--active <true\|false>` | No | Filter by active state |
| `--archived <true\|false>` | No | Filter by archived state |
| `--order-by <col>` | No | Sort column: `title`, `updated_at`, `submission_count`, `created_at` |
| `--order <asc\|desc>` | No | Sort direction |

Human output is one line per form (`<id>  <title>  active=<bool> archived=<bool> submissions=<n>`) followed by `Page X of Y (N forms total)`.

##### `forms stats`

Show form statistics: active form count, total submissions, and submissions in the last 7 days.

```bash
paubox forms stats                     # defaults to the API key's customer
paubox forms stats --customer-id 42
```

##### `forms submissions <formId>`

List submissions for a form.

```bash
paubox forms submissions <formId> --page 1 --items 25 --order-by created_at --order desc
```

| Flag | Description |
|------|-------------|
| `--page <n>` | Page number (default 1) |
| `--items <n>` | Items per page (default 50, max 100) |
| `--order-by <col>` | Sort column: `created_at`, `submitter_email` |
| `--order <asc\|desc>` | Sort direction |
| `--submission-id <id>` | Filter to a single submission ID |

Human output is one line per submission (`<id>  <created_at>  <submitter_email>`) plus a totals line.

##### `forms export-csv <formId> [submissionId]`

Export a form's submissions (or a single submission) as CSV.

```bash
paubox forms export-csv <formId>                          # → form-<formId>-submissions.csv
paubox forms export-csv <formId> <submissionId>           # → submission-<submissionId>.csv
paubox forms export-csv <formId> --output ./export.csv    # custom path
```

##### `forms export-pdf <formId> <submissionId>`

Export a single submission as PDF.

```bash
paubox forms export-pdf <formId> <submissionId> --output ./submission.pdf
```

Defaults to `submission-<submissionId>.pdf` when `--output` is omitted.

##### `forms archive <formId>` / `forms unarchive <formId>`

Archive or unarchive a form.

```bash
paubox forms archive <formId>
paubox forms unarchive <formId>
```

##### `forms copy <formId>`

Copy an existing form under a new title. Prints the new form's ID and title.

```bash
paubox forms copy <formId> --title "Copy of intake form"
```

`--title` is required.

##### `forms create`

Create a new form from a JSON definition file. Prints the created form's ID.

```bash
paubox forms create \
  --title "Patient intake" \
  --customer-id 42 \
  --form-json-file ./form.json \
  --description "New patient intake form" \
  --recipient forms@yourdomain.com \
  --active
```

| Flag | Required | Description |
|------|----------|-------------|
| `--title <t>` | Yes | Form title |
| `--customer-id <id>` | Yes | Customer ID that owns the form (integer) |
| `--form-json-file <path>` | Yes | Path to a JSON file with the form definition |
| `--description <text>` | No | Form description |
| `--recipient <email>` | No | Recipient email address |
| `--active` | No | Mark the form active (default: inactive) |
| `--signable` | No | Mark the form signable |
| `--signature-confirmation-label <label>` | No | Signature confirmation label |
| `--subscription-list-id <id>` | No | Legacy subscription list ID (see below) |
| `--type <type>` | No | Form type |
| `--version <n>` | No | Form version (default 1) |
| `--form-html-file <path>` | No | Path to a file with the form HTML |
| `--form-css-file <path>` | No | Path to a file with the form CSS |

`--subscription-list-id` links the form to a legacy Paubox Marketing subscription list. Forms already linked this way keep working. To link a new form to a Marketing segment in the Paubox Email API, run `paubox marketing segments link-form <segmentId> <formId>` instead (it calls `POST https://api.paubox.com/v1/email/segments/{id}/forms` with `{ "form_id": "<form id>" }`).

##### `forms update <formId>`

Update a form. Only the fields you pass are sent (PATCH-style); at least one option is required.

```bash
paubox forms update <formId> --title "Renamed form" --active false
```

| Flag | Description |
|------|-------------|
| `--title <t>` | New title |
| `--description <text>` | New description |
| `--recipient <email>` | New recipient email address |
| `--active <true\|false>` | Set active state |
| `--vanity-url <url>` | New vanity URL |
| `--subscription-list-id <id>` | New legacy subscription list ID (see `forms create`) |
| `--form-json-file <path>` | Path to a JSON file with the new form definition |

### `paubox webhooks`

Subscribe a URL of yours to Paubox events, so Paubox posts to it when something happens instead of you polling.

Which events your key may subscribe to follows from its scopes. A Forms-scoped key manages `forms.submission.created`; an Email API key manages the four delivery events. Asking for an event your key is not scoped for returns a 403 naming it, and an unrecognised name returns a 422 — the catalog lives in the service, not in this CLI.

| Event | Fires when |
|-------|------------|
| `forms.submission.created` | A form submission is received |
| `api_mail_log_delivered` | An Email API message is delivered |
| `api_mail_log_opened` | A delivered message is opened |
| `api_mail_log_temporary_failure` | Delivery fails temporarily |
| `api_mail_log_permanent_failure` | Delivery fails permanently |
| `email.inbound.received` | Inbound mail is received |

The four Email API events keep their legacy `api_mail_log_` names so receivers written against the old Email API webhooks keep working. These are the names on the wire: `delivered` or `failed` on their own are rejected as unknown.

Deliveries are signed with a secret returned once, at creation. `--url` must be an `https` URL that resolves to a publicly routable address.

```bash
paubox webhooks create --url https://hooks.yourdomain.com/paubox \
  --events forms.submission.created

# Email API delivery events, with an Email API key
paubox webhooks create --url https://hooks.yourdomain.com/mail \
  --events api_mail_log_delivered api_mail_log_permanent_failure

paubox webhooks list
paubox webhooks get <subscriptionId>
paubox webhooks update <subscriptionId> --status disabled
paubox webhooks delete <subscriptionId>
```

`create` prints the signing secret:

```
✓ Subscribed https://hooks.yourdomain.com/paubox to forms.submission.created.
ID:         6f1c...
...
Signing secret: whsec_...
Store it now — it is not shown again.
```

Use `--json` on `create` if you need to capture the secret programmatically; there is no way to retrieve it afterward, and losing it means replacing the subscription.

| Command | Flag | Description |
|---------|------|-------------|
| `list` | `--page <n>` | Page number (default 1) |
| `list` | `--items <n>` | Items per page (default 50, max 200) |
| `create` | `--url <url>` | **Required.** Delivery target; must be an `https` URL |
| `create` | `--events <events...>` | **Required.** Events to subscribe to |
| `update` | `--url <url>` | New delivery target |
| `update` | `--events <events...>` | Replace the subscribed events |
| `update` | `--status <active\|disabled>` | Pause or resume deliveries |

Subscription IDs are UUIDs, as printed by `list`.

The command uses your stored Forms API key when there is one, falling back to the Email API key.

> **Moved in 2.0.0.** This was `paubox forms webhooks`, nested there because an API key could only manage Forms subscriptions. Since the Email API webhook cutover, one key type reaches every event it is scoped for, so the nesting implied a limit that no longer exists. `paubox forms webhooks` still works and prints a deprecation notice.

### `paubox marketing`

Contacts, segments, topics, events, broadcasts and automations for your marketing email, in the Paubox Email API. These commands call `https://api.paubox.com/v1/email` with the same Email API key as `paubox send` (`paubox auth login`); a key with the `email_api` or `marketing` scope works, and no other key is needed.

```bash
paubox marketing contacts create --email jane@example.com --first-name Jane --properties '{"plan":"pro"}'
paubox marketing contacts get jane@example.com
paubox marketing segments create --name "Pro plan" --filter @pro-filter.json
paubox marketing broadcasts create --segment-id <segmentId> --from "News <news@yourdomain.com>" \
  --subject "What is new in October" --html-file october.html
paubox marketing broadcasts audience <broadcastId>
paubox marketing broadcasts send <broadcastId> --scheduled-at "in 2 hours"
```

Conventions shared by every subcommand:

- **Ids** are UUIDs. Contacts can also be addressed by email, event definitions by name. An empty value, `.` or `..` is rejected before any request is sent (it would otherwise resolve to a different path, so `contacts remove-segment <contact> ..` would delete the contact), and every other value is percent-encoded, a space as `%20`.
- **Lists** print a table, newest first. They take `--limit <n>` (1-100, default 20), `--after <id>` (the next, older page) and `--before <id>` (the previous page). When there is more, the last line names the next page in the direction you are going: `More results: --after <id>` (the last id shown), or `More results: --before <id>` (the first id shown) when you paged with `--before`. With `--json` you get the API's `{"object":"list","has_more":...,"data":[...]}` as is.
- **Creates and updates** print the new id. With `--json` you get the API's response as is: `{"object","id"}` for most resources, but the full object for templates and template folders (create, update, duplicate), suppressions (create), exports (create) and contact imports (create and start). **Deletes** print `{"object","id","deleted":true}` under `--json`.
- **JSON-valued flags** (`--properties`, `--filter`, `--steps`, `--column-map` and others) take JSON inline, or `@path` to read it from a file.
- **Updates** send only the flags you pass, and refuse to run with none.
- **Errors** carry the API's error `name` (`not_found`, `conflict`, `validation_error`, ...) as `error.name` under `--json`. Auth failures on templates, template folders and suppressions use the older `{"errors":[{code,title,details}]}` format instead; then `error.name` is the `title`, with `details` and `code` alongside. See [Machine-readable errors](#machine-readable-errors).

#### Contacts

| Command | Flags | Description |
|---------|-------|-------------|
| `contacts list` | `--segment-id <id>`, `--search <text>`, `--deleted`, `--status <statuses...>`, paging | List contacts. `--status` takes `subscribed`, `unsubscribed`, `deleted`; `--deleted` lists the soft-deleted ones you can restore |
| `contacts create` | `--email <email>` (required), `--first-name`, `--last-name`, `--unsubscribed`, `--properties <json>`, `--segment <ids...>`, `--topic <id=opt_in\|opt_out...>` | Create a contact, optionally in static segments and with topic subscriptions |
| `contacts get <contact>` | | Get a contact by id or email |
| `contacts update <contact>` | `--first-name`, `--last-name`, `--unsubscribed <true\|false>`, `--properties <json>` | `--properties` merges: a key set to `null` is cleared, keys left out keep their value |
| `contacts delete <contact>` | | Soft delete: the contact leaves segments, sends and automations at once, and can be restored for 30 days |
| `contacts restore <contact>` | | Restore a soft-deleted contact |
| `contacts segments <contact>` | paging | The contact's segments |
| `contacts add-segment <contact> <segmentId>` | | Add the contact to a static segment |
| `contacts remove-segment <contact> <segmentId>` | | Remove the contact from a static segment |
| `contacts topics <contact>` | paging | The contact's topic subscriptions |
| `contacts set-topics <contact>` | `--topic <id=opt_in\|opt_out...>` (required) | Set topic subscriptions; each change is kept in the consent history |
| `contacts activity <contact>` | `--type <type>`, paging | The contact's activity |
| `contacts engagement <contact>` | | Delivered, opened and clicked counts and rates |
| `contacts consent-history <contact>` | paging | Every subscription change |

#### Contact properties

| Command | Flags | Description |
|---------|-------|-------------|
| `contact-properties list` | paging | List property definitions |
| `contact-properties create` | `--key` (required), `--type string\|number\|boolean\|date` (required), `--label`, `--fallback-value` | Define a property. The fallback fills `{{contact.<key>}}` when a contact has no value |
| `contact-properties get <id>` | | |
| `contact-properties update <id>` | `--label`, `--fallback-value` | |
| `contact-properties delete <id>` | | Refused (409) while a segment or automation uses it |

`--fallback-value` is read as JSON when it is a number, `true`, `false` or `null`, and as text otherwise; quote it (`'"123"'`) to send digits as text.

#### Contact imports

```bash
paubox marketing imports create --file contacts.csv --column-map '{"email":"Email","first_name":"First name"}'
paubox marketing imports get <importId>            # poll until completed, failed or stopped
```

`imports create` uploads a file of up to 200 MB in one call and starts it. For a larger file, `--presign` creates the import and prints a presigned upload URL and the `curl` command to upload it; then run `imports preview` and `imports start`.

| Command | Flags | Description |
|---------|-------|-------------|
| `imports list` | `--status <status>`, paging | List imports |
| `imports create` | `--file <path>` (required), `--column-map <json>`, `--on-conflict upsert\|skip`, `--segment <ids...>`, `--topic <id=sub...>`, `--trigger-automations`, `--presign` | Upload and start an import. Without `--column-map`, headers naming `email`, `first_name`, `last_name`, `unsubscribed` or an existing property key are matched |
| `imports get <id>` | | Status and `counts`; while awaiting upload, a fresh upload URL |
| `imports preview <id>` | | Headers, up to 10 sample rows and a suggested column map |
| `imports start <id>` | `--column-map <json>` (required), `--on-conflict`, `--segment`, `--topic`, `--trigger-automations` | Start an uploaded import |

#### Segments

Filters use the API's rule language: `{"type":"rule","field","operator","value"}` and `{"type":"and"|"or","rules":[...]}`. Preview one before saving it:

```bash
paubox marketing segments preview --filter '{"type":"rule","field":"contact.properties.plan","operator":"eq","value":"pro"}'
paubox marketing segments create --name "Pro plan" --filter @pro-filter.json
paubox marketing segments link-form <segmentId> <formId>
```

| Command | Flags | Description |
|---------|-------|-------------|
| `segments list` | `--type static\|dynamic`, paging | List segments |
| `segments create` | `--name` (required), `--filter <json>` | Dynamic with `--filter`, otherwise static |
| `segments preview` | `--filter <json>` (required) | Count and sample the contacts a filter matches |
| `segments metrics` | `--metrics <names...>`, `--dimensions <names...>`, `--segment-id <ids...>` | Contact counts (`all_contacts`, `subscribers`, `unsubscribers`), per segment with `--dimensions segment` |
| `segments get <id>` | | |
| `segments update <id>` | `--name`, `--filter <json>` | |
| `segments delete <id>` | | Refused (409) while another segment, a scheduled broadcast or an active automation uses it |
| `segments contacts <id>` | paging | The segment's contacts |
| `segments link-form <id> <formId>` | | Link a Paubox form, so its submitters join the segment. This replaces a form's legacy `--subscription-list-id` |
| `segments unlink-form <id> <formId>` | | |

#### Topics

| Command | Flags | Description |
|---------|-------|-------------|
| `topics list` | paging | List topics |
| `topics create` | `--name` (required), `--default-subscription opt_in\|opt_out` (required), `--description`, `--visibility public\|private` | The default subscription can't change later |
| `topics get <id>` | | |
| `topics update <id>` | `--name`, `--description`, `--visibility` | |
| `topics delete <id>` | | |

#### Events

```bash
paubox marketing events create --name plan_upgraded --schema '{"plan":"string","seats":"number"}'
paubox marketing events send --event plan_upgraded --email jane@example.com --payload '{"plan":"pro","seats":5}'
```

| Command | Flags | Description |
|---------|-------|-------------|
| `events list` | `--system <true\|false>`, `--search <text>`, paging | Your event definitions and the read-only system catalog |
| `events create` | `--name` (required), `--schema <json>` | Define an event with a typed payload schema |
| `events send` | `--event` (required), one of `--contact-id`, `--email`, `--segment-id`; `--payload <json>`, `--create-contact`, `--first-name`, `--last-name` | Send an event, starting matching automations. `--create-contact` (with `--email`) creates an unknown contact |
| `events get <event>` | | By id or name |
| `events update <event>` | `--schema <json>` (required; `null` removes it) | Replace the schema |
| `events delete <event>` | | |

#### Broadcasts

A broadcast is always created as a draft. Check its audience, then send it:

```bash
paubox marketing broadcasts create --segment-id <segmentId> --topic-id <topicId> \
  --from "News <news@yourdomain.com>" --subject "October update" --html-file october.html
paubox marketing broadcasts test <broadcastId> --to you@yourdomain.com
paubox marketing broadcasts audience <broadcastId>
paubox marketing broadcasts send <broadcastId> --scheduled-at "in 2 hours"
```

`send` fetches the audience, asks you to confirm the recipient count, and passes that count as `expected_recipients_count`, so Paubox refuses the send (409) if the audience has grown more than 5% since. Pass `--yes` to skip the prompt (required when not in a terminal, or with `--json`), and `--expected-recipients-count <n>` to supply the count you approved yourself. Sending needs a physical address in settings (`paubox marketing settings update --physical-address ...`).

| Command | Flags | Description |
|---------|-------|-------------|
| `broadcasts list` | `--status <status>`, paging | List broadcasts |
| `broadcasts create` | `--segment-id`, `--from`, `--subject` (all required), `--name`, `--topic-id`, `--reply-to <addresses...>`, `--preview-text`, `--html` / `--html-file`, `--text` / `--text-file`, `--template-id` | Create a draft. `--template-id` (an Email API template id or alias) replaces `--html`/`--text` |
| `broadcasts metrics` | `--start-date`, `--end-date`, `--timezone`, `--granularity hourly\|daily\|weekly\|monthly`, `--metrics <names...>`, `--dimensions <names...>`, `--broadcast-id <ids...>`, `--domain <domains...>` | Email metrics across broadcasts |
| `broadcasts get <id>` | | |
| `broadcasts update <id>` | same as `create`, all optional | Update a draft |
| `broadcasts delete <id>` | | Delete a draft |
| `broadcasts duplicate <id>` | | Copy into a new draft |
| `broadcasts audience <id>` | | Who would receive it now, and who is excluded |
| `broadcasts preview <id>` | `--contact-id`, `--test-values <json>` | Render it for a contact |
| `broadcasts test <id>` | `--to <addresses...>` (required, up to 5), `--test-values <json>` | Send a test |
| `broadcasts send <id>` | `--scheduled-at <time>`, `--expected-recipients-count <n>`, `-y, --yes` | Send now, or at an RFC 3339 time or `in <n> minutes\|hours\|days` |
| `broadcasts cancel <id>` | | A scheduled broadcast goes back to draft; a sending one stops |
| `broadcasts recipients <id>` | `--type <outcome>` (required), `--email`, `--bounce-type`, `--url`, paging | Recipients by outcome (`sent`, `delivered`, `delivery_delayed`, `opened`, `clicked`, `bounced`, `complained`, `unsubscribed`, `suppressed`, `failed`, `canceled`). `--email` shows only that exact address (ignoring case): the API matches any address containing the value, so the CLI follows every page of those matches and keeps the exact ones |
| `broadcasts clicked-links <id>` | paging | Links with total and unique clicks |

#### Automations

An automation is a graph of keyed steps joined by connections. It is always created disabled; enable it with `update --status enabled`.

```bash
paubox marketing automations create --name "Upgrade follow-up" --steps @steps.json --connections @connections.json
paubox marketing automations update <automationId> --status enabled
paubox marketing automations runs <automationId> --status running
```

| Command | Flags | Description |
|---------|-------|-------------|
| `automations list` | `--status enabled\|disabled\|draining`, paging | List automations |
| `automations create` | `--name` (required), `--steps <json>`, `--connections <json>` | Create a disabled automation |
| `automations metrics` | `--start-date`, `--end-date`, `--timezone`, `--granularity`, `--metrics`, `--dimensions`, `--automation-id <ids...>` | Email metrics across automations |
| `automations get <id>` | | |
| `automations update <id>` | `--name`, `--status enabled\|disabled`, `--steps`, `--connections` | The graph changes only while disabled. Disabling lets open runs finish |
| `automations delete <id>` | | |
| `automations duplicate <id>` | | Copy it (disabled) |
| `automations stop <id>` | `--cancel-runs` | Stop it; `--cancel-runs` cancels open runs now |
| `automations runs <id>` | `--status <statuses...>`, `--contact-id`, paging | List runs |
| `automations run <id> <runId>` | | A run with its step history |

#### Exports, audit log and settings

```bash
paubox marketing exports create --type contacts --segment-id <segmentId>
paubox marketing exports get <exportId>      # download_url once completed, valid 15 minutes
paubox marketing audit-log list --action broadcast.scheduled --start-date 2026-10-01
paubox marketing settings update --company-name "Example Clinic" --physical-address "1 Main St, Springfield, IL 62701"
```

| Command | Flags | Description |
|---------|-------|-------------|
| `exports list` | paging | List exports |
| `exports create` | `--type contacts\|broadcast_recipients\|broadcast_report\|broadcast_analytics` (required), `--layout standard\|classic`, `--segment-id`, `--search`, `--contact-status`, `--contact-ids <ids...>`, `--broadcast-id`, `--broadcast-ids <ids...>`, `--start-date`, `--end-date` | Request a CSV (a zip for a classic `broadcast_report`) |
| `exports get <id>` | | Status; a completed export has a fresh `download_url` on each read |
| `audit-log list` | `--actor-type user\|api_key\|system`, `--actor-id`, `--action`, `--resource-type`, `--resource-id`, `--resource-name`, `--start-date`, `--end-date`, paging | Who changed what |
| `settings get` | | Business address, sending defaults, unsubscribe page and auto-pause |
| `settings update` | `--company-name`, `--physical-address`, `--default-from`, `--default-reply-to`, `--unsubscribe-page <json>`, `--auto-pause <true\|false>`, `--bounce-rate <percent>`, `--complaint-rate <percent>` | Update only the fields given; prints the whole settings object |

The unsubscribe page logo upload and brands are in the API contract but not yet published at `https://api.paubox.com/v1/email`, so the CLI has no commands for them.

### `paubox templates`

Email API templates, with drafts, numbered versions, publishing and rendering. Broadcasts (`--template-id`) and automation `send_email` steps send these. They are addressed by id or alias. (`paubox.toml`'s `[[templates]]` section manages the older dynamic Handlebars templates, which are separate.) Paging, ids, errors and `--json` work as described for [`paubox marketing`](#paubox-marketing); create, update, duplicate, publish and revert return the full template (and folder create and update the full folder) under `--json`.

```bash
paubox templates create --name Welcome --alias welcome --subject "Welcome, {{contact.first_name}}" --html-file welcome.html
paubox templates render welcome --draft --variables '{"contact":{"first_name":"Jane"}}'
paubox templates publish welcome
paubox templates versions welcome
paubox templates revert welcome <versionId>
```

| Command | Flags | Description |
|---------|-------|-------------|
| `templates list` | `--folder-id <id>`, paging | List templates |
| `templates create` | `--name` (required), `--html` / `--html-file` (one required), `--alias`, `--subject`, `--from`, `--reply-to`, `--text` / `--text-file`, `--preview-text`, `--variables <json>`, `--folder-id`, `--editor-json <json>` | Create a template |
| `templates get <template>` | | |
| `templates update <template>` | same as `create`, all optional | Update the draft |
| `templates delete <template>` | | |
| `templates publish <template>` | | Publish the draft as a new version |
| `templates duplicate <template>` | | |
| `templates render <template>` | `--variables <json>`, `--draft` | Render the published version, or the draft |
| `templates revert <template> <versionId>` | | Replace the draft with an earlier version |
| `templates versions <template>` | paging | List versions |
| `templates version <template> <versionId>` | | Get one version |
| `templates folders list` | paging | List folders |
| `templates folders create` | `--name` (required) | |
| `templates folders get <id>` | | |
| `templates folders update <id>` | `--name` (required) | Rename a folder |
| `templates folders delete <id>` | | |

### `paubox suppressions`

The Email API's suppression list: addresses it will not send to, checked on every send, marketing or transactional. Paging, ids, errors and `--json` work as described for [`paubox marketing`](#paubox-marketing); `create` returns the full suppression.

```bash
paubox suppressions list --reason hard_bounce
paubox suppressions create --email someone@example.com
paubox suppressions batch-add a@example.com b@example.com
paubox suppressions delete someone@example.com
paubox suppressions batch-remove --emails a@example.com b@example.com
```

| Command | Flags | Description |
|---------|-------|-------------|
| `suppressions list` | `--origin bounce\|complaint\|manual\|unsubscribe`, `--reason hard_bounce\|complaint\|manual\|unsubscribe`, paging | List suppressions |
| `suppressions create` | `--email` (required), `--reason`, `--source` | Suppress one address (reason `manual` by default). Re-adding an address never lowers its reason |
| `suppressions get <suppression>` | | By id or email |
| `suppressions delete <suppression>` | | By id or email; the address can be sent to again |
| `suppressions batch-add <emails...>` | | Suppress up to 100 addresses (reason `manual`) in one call |
| `suppressions batch-remove` | `--emails <emails...>` or `--ids <ids...>` | Remove up to 100 in one call |

### `paubox config`

Manage CLI configuration stored in `~/.config/paubox/config.json` (Linux/macOS) or `%APPDATA%\paubox\config.json` (Windows).

```bash
paubox config set defaultFrom sender@yourdomain.com
paubox config get defaultFrom
paubox config list
paubox config reset
```

| Key | Description |
|-----|-------------|
| `defaultFrom` | Default sender address used when `--from` is omitted |

#### Your account as code: `paubox.toml`

`paubox config pull`, `diff` and `push` keep your account's setup in a file in your repository, next to your code, where you and your coding agents can review and edit it like anything else. Editing a file beats clicking through the dashboard for an agent, and every change goes through a reviewable diff.

```bash
paubox config pull            # write paubox.toml (+ paubox/templates/*.hbs, paubox/forms/*.json)
# ...edit paubox.toml...
paubox config diff            # preview what push would change
paubox config push            # apply it (asks first; --yes in scripts and agents)
```

`paubox.toml` covers:

| Section | What push can do |
|---------|------------------|
| `[[domains]]` | Add sending domains; ask Paubox to recheck DNS while a domain is unverified. `[[domains.dns]]` lists the records Paubox expects you to publish: push compares them and warns when Paubox's expectations change, but DNS lives at your provider, so push never edits it. Set `verify = false` to stop the recheck. |
| `[[webhooks]]` | Create subscriptions, change their URL, events and `enabled`. A new subscription's signing secret is printed once. |
| `[[receiving]]` | Domains with receiving turned on. Create receiving domains (`slug = "..."`) and mailboxes. |
| `[[templates]]` | Create, update and rename dynamic templates. Each `file` points at a `.hbs` body. Templates are matched by `id`, because an account can have several with the same name; leave `id` out for a new one. |
| `[[forms]]` | Create and update forms: title, description, recipient, `active`, vanity URL, legacy subscription list, and the definition in the `schema` JSON file. Creating a form needs `[project] forms_customer_id`. |

```toml
version = 1

[[webhooks]]
id = "0b6f0a43-..."                       # omit for a new subscription
url = "https://example.com/paubox"
events = ["api_mail_log_delivered", "forms.submission.created"]
enabled = true

[[templates]]
name = "appointment-reminder"
file = "paubox/templates/appointment-reminder.hbs"
```

How it decides what to change:

- **A section left out of the file is not managed.** Push never reads or touches it, so you can adopt one section at a time. `webhooks = []` means "manage webhooks, and there are none".
- **Nothing is deleted by default.** Resources on the account that a managed section does not list are reported as unmanaged and kept. `push --prune` deletes them (forms are archived, not deleted), and confirms before anything that can't be undone.
- **Push refuses to start if it would fail part-way for a reason it can see**: an id the account doesn't have, an unset `env()` variable, a new form with no customer id. If an API call still fails, push stops there and tells you which changes were applied; run `diff` to see what is left.
- **Pull won't discard unpushed edits.** If `paubox.toml` differs from the account, pull refuses unless you pass `--force`. A refresh pulls only the sections the file already manages (`--section` to change that), and keeps the paths you chose for template and form files.
- **Unknown keys are errors**, so a misspelt `evnets` fails loudly instead of doing nothing.

| Command | Options |
|---------|---------|
| `config pull` | `-f, --file <path>`, `--section <name>` (repeatable), `--customer-id <id>`, `--force` |
| `config diff` | `-f, --file <path>`, `--prune`, `--exit-code` (exit 1 on drift, for CI) |
| `config push` | `-f, --file <path>`, `--prune`, `--dry-run`, `-y, --yes` |

With `--json`, `diff` and `push` print the plan as `{changes, unmanaged, warnings, errors, skipped}`; push adds `applied` (with new ids and any signing secret). Sections the stored keys can't read are listed under `skipped`: domains, receiving and templates need the Email API key; forms need a key with the `forms` scope or full access (the Forms key if one is stored, otherwise the Email API key); webhooks use either.

`set`/`get`/`list`/`reset` above are unrelated local CLI settings; they never touch `paubox.toml`.

### `paubox feedback`

Report a Paubox bug, a docs problem, a setup blocker or a missing feature straight to the Paubox team. Built for agents as much as people: when a command fails with something that looks like ours to fix, the CLI prints a one-line nudge, and `--last-error` attaches that failure's command name, error kind, HTTP status and request ID so nobody has to retype them. No API key is needed or sent.

```bash
paubox feedback --last-error "Expected 202 for a scheduled send, got 500"
paubox feedback -c docs --doc-url https://docs.paubox.com/forms/authentication \
  "Page says Token token=, but the Forms API only accepts Bearer"
paubox feedback -c feature "I need a way to verify DNS records from the CLI"
paubox feedback --dry-run --last-error "Retry still fails"   # show exactly what would be sent
```

| Option | Description |
|--------|-------------|
| `-c, --category` | `docs`, `bug`, `tool`, `setup`, `feature` or `other` (default `bug` with `--last-error`, else `other`) |
| `--tool` | The command the feedback is about, e.g. `"forms submit"` |
| `--doc-url` | The docs page it is about; query strings are dropped |
| `--request-id`, `--error-code` | Identifiers from a failed command |
| `--agent` | Your agent or client; detected automatically for Claude Code, Cursor, Codex, Gemini CLI and Aider |
| `--last-error` | Attach identifiers of the last failed command |
| `--dry-run` | Print the payload as JSON and send nothing |

The message comes from the arguments, or from stdin when none are given. Prints a `pbfb-` feedback ID (`{"feedback_id": "..."}` under `--json`).

**Never include PHI.** Email addresses, phone numbers, SSNs, dates, long numbers, tokens and URL query strings are redacted before anything leaves your machine, and again on the server, but names and clinical details in prose cannot be caught by pattern. `--last-error` never includes the error message itself, since it can quote recipients. Feedback goes to the same endpoint as the Paubox MCP server's `submit_feedback` tool, `https://mcp.paubox.com/api/feedback`, which delivers it as a Paubox secure email to the team's `agent-feedback@paubox.com` inbox.

---

## Global Options

These flags work with any command:

| Flag | Description |
|------|-------------|
| `--json` | Output result as JSON (useful for scripting). Errors are written to stderr as JSON too. |
| `-q, --quiet` | Suppress non-essential output |
| `--timeout <seconds>` | Per-request timeout. Defaults to 30 seconds, plus upload time for large sends (budgeted at 256 KB/s, so a 250 MB send gets about 17 minutes). An explicit value, or `PAUBOX_TIMEOUT`, is used exactly. |
| `-v, --version` | Print version |
| `--help` | Show help |

### JSON output example

```bash
paubox --json send --to to@example.com --from from@example.com --subject Hi --text Hello
# {"sourceTrackingId":"abc123-def456"}
```

## Errors

### Exit codes

Every failure exits with a code naming its kind, so a script can branch on *why*
a command failed without parsing stderr.

| Code | Meaning | Typical cause |
|------|---------|---------------|
| `0` | Success | |
| `1` | Unexpected error | A bug in the CLI — please report it |
| `2` | Authentication | No key stored, key rejected, or key not scoped for the operation |
| `3` | Validation | The arguments were rejected locally; nothing was sent |
| `4` | API error | Paubox accepted the request and refused or failed it |
| `5` | Network | DNS, TLS, connection or timeout — the request never arrived |
| `6` | Configuration | This machine is not set up (no default sender, bad base URL override) |

```bash
paubox send --to bad@ --from me@example.com --subject Hi --text Hello
echo $?   # 3 — nothing was sent
```

### Machine-readable errors

Under `--json`, errors are written to **stderr** as JSON while stdout stays
clean for results:

```bash
paubox --json send --to bad@ --from me@example.com --subject Hi --text Hello
```

```json
{
  "error": {
    "type": "validation",
    "message": "Invalid message: --to: \"bad@\" is not a valid email address",
    "suggestion": "Fix the arguments listed above. Nothing was sent.",
    "problems": ["--to: \"bad@\" is not a valid email address"]
  }
}
```

When the API names its error, `name` carries it, so a script can branch on it rather than on the message. The marketing resources (contacts, contact properties, imports, segments, topics, events, broadcasts, automations, exports, audit log, settings) always answer with `{"statusCode","name","message"}` (`missing_api_key`, `invalid_api_key`, `forbidden`, `not_found`, `conflict`, `validation_error`, `internal_server_error`, `service_unavailable`), and so do templates, template folders and suppressions apart from auth failures:

```json
{
  "error": {
    "type": "api",
    "message": "Create segment failed (409 Conflict): a segment named Pro plan already exists",
    "status": 409,
    "request_id": "pbcli-9f1c2d3e-4b5a-6789-abcd-ef0123456789",
    "name": "conflict"
  }
}
```

A bad key on a marketing resource is a 403 `invalid_api_key`. On templates, template folders and suppressions, a bad key or an inactive account is a 401 in the Email API's older format, `{"errors":[{"code":401,"title":"Invalid Access Token","details":"Access token is missing or does not match endpoint username"}]}`. Then `name` is the `title`, and `details` and `code` are passed through:

```json
{
  "error": {
    "type": "auth",
    "message": "The Paubox API key was rejected: Access token is missing or does not match endpoint username",
    "status": 401,
    "request_id": "pbcli-9f1c2d3e-4b5a-6789-abcd-ef0123456789",
    "name": "Invalid Access Token",
    "details": "Access token is missing or does not match endpoint username",
    "code": 401,
    "suggestion": "Confirm the key with `paubox auth status`, then re-run `paubox auth login`. Note this endpoint needs an Email API key, not a scoped key from `auth set-forms-key`."
  }
}
```

### Request IDs

Every request carries an `X-Request-Id` of the form `pbcli-<uuid>`, and any
failure that reached Paubox prints it:

```
✗ Send email failed (422 Unprocessable Entity): Invalid Recipient: nope@ is not a valid address
  Hint: The API rejected the request as malformed. Fix the field named above and retry.
  Request ID: pbcli-9f1c2d3e-4b5a-6789-abcd-ef0123456789
```

Quote that ID in a support ticket — it identifies the request in Paubox's logs.

### `paubox doctor`

Checks the things that usually turn out to be wrong: runtime version, where
credentials are stored and whether each key is set, whether a base-URL override
is in effect, and whether each API is reachable from this machine.

```bash
paubox doctor
```

### Retries

Idempotent requests (GETs) are retried up to twice with backoff on `429`, `502`,
`503`, `504` and on transient connection failures, honouring `Retry-After` where
the API sends one. Sends are never replayed — a `POST` that may have been
accepted is reported rather than repeated.

## Environment Variables

| Variable | Description |
|----------|-------------|
| `PAUBOX_API_KEY` | Email API key. Takes precedence over anything stored, and needs no keychain — this is how to authenticate on a headless machine. |
| `PAUBOX_FORMS_API_KEY` | Scoped API key used by `paubox forms` and `paubox webhooks`. Same precedence. |
| `PAUBOX_SIGN_IN_URL` | Override the approval page `paubox auth login --web` opens. Defaults to `https://next.paubox.com/mcp/approval`. Must be an `http` or `https` URL. |
| `PAUBOX_IAM_URL` | Override the IAM base URL that browser sign-in and `paubox auth logout` call. Defaults to `https://apx.paubox.com/iam`. Must be an `http` or `https` URL. |
| `PAUBOX_FORMS_URL` | Override the Forms API base URL. Defaults to `https://apx.paubox.com/forms`. Must be an `http` or `https` URL. |
| `PAUBOX_WEBHOOKS_URL` | Override the webhooks API base URL used by `paubox webhooks`. Defaults to `https://api.paubox.com/v1/webhooks`. Must be an `http` or `https` URL. |
| `PAUBOX_TIMEOUT` | Per-request timeout in seconds. Defaults to `30`. `--timeout` takes precedence. |
| `PAUBOX_FEEDBACK_URL` | Override the endpoint `paubox feedback` posts to. Defaults to `https://mcp.paubox.com/api/feedback`. Must be `https` (plain `http` is allowed only for `localhost`). |
| `PAUBOX_DEBUG` | Set to `1` to log each request's method, URL, status, timing and request ID to stderr. Credentials are never logged. |

### Running without a keychain

By default the CLI stores credentials in the OS keychain, falling back to
`~/.config/paubox/config.json` when that is unavailable. On a machine with no
desktop session — a Linux container, CI, SSH, WSL — the keychain cannot be
reached and `keytar` reports:

```
Cannot autolaunch D-Bus without X11 $DISPLAY
```

The CLI falls back to the config file on its own when that happens, and
`paubox doctor` reports it as a warning rather than a failure. For an
environment with no writable config either, or where you would rather not
write a key to disk at all, set the keys directly:

```bash
export PAUBOX_API_KEY=your-email-api-key
export PAUBOX_FORMS_API_KEY=your-scoped-api-key

paubox send --to someone@example.com --subject Hi --text "..."
paubox webhooks list
```

Environment keys outrank stored ones and are read per key, so one can come from
the environment while the other stays in the keychain. `paubox auth status`
shows where each one came from.

These point the `paubox forms` commands at a non-production environment without
patching and rebuilding:

```bash
PAUBOX_FORMS_URL=https://api.staging.paubox.net/forms paubox forms list
PAUBOX_WEBHOOKS_URL=https://api.staging.paubox.net/v1/webhooks paubox webhooks list
PAUBOX_SIGN_IN_URL=https://next.stg.pauboxlab.com/mcp/approval PAUBOX_IAM_URL=https://api.stg.pauboxlab.com/iam paubox auth login --web
```

Your keys are sent to whatever host these resolve to, so only point them at
Paubox-operated environments.

## Versioning and stability

`paubox-cli` follows [Semantic Versioning 2.0.0](https://semver.org). Published versions are plain `MAJOR.MINOR.PATCH` numbers; the `v` in the `paubox-cli-v<version>` git tags is a naming convention, not part of the version.

Versions `0.1.0` through `0.4.0` were initial development releases and carried no stability guarantee. Starting with `1.0.0`, the following is the public API, and a backward-incompatible change to any of it requires a major release:

| Covered | Notes |
|---------|-------|
| Command and subcommand names | `paubox send`, `paubox forms list`, and every other command documented above |
| Documented flags | Long and short forms, argument arity, and defaults, as listed in this README |
| `--json` output | Field names and types. New fields may appear in a minor release; existing fields are not renamed, retyped, or removed outside a major release |
| Exit status | `0` on success, non-zero on failure |
| Environment variables | The names and meanings of the variables documented above |
| `engines.node` floor | Raising the minimum Node.js version is a breaking change |

Everything else may change in any release, including a patch:

- **Human-readable output.** The wording, colour, ordering, and layout of non-`--json` text on stdout and stderr, including error messages and the suggestion lines printed after a failure. Scripts should read `--json` and branch on zero versus non-zero exit status rather than matching on text or on a specific non-zero code.
- **The library entry point.** `package.json` declares `main` and `types`, which makes `createProgram()` and `run()` importable as a byproduct of how the CLI is packaged. They are internal and unsupported — depend on the `paubox` executable, not on the module.
- **Internal modules.** Everything under `src/lib/` (API clients, credential storage, config store, output helpers) and the TypeScript types it exports, including `PauboxCredentials`.
- **On-disk layout.** The credential and config file format at `~/.config/paubox/config.json`, its Windows equivalent, and the OS keychain entries are implementation details. Read them through `paubox auth status` and `paubox config`.
- **Pre-releases.** Anything published under a dist-tag other than `latest`.

---

## Homebrew Tap Setup

After publishing to npm, create the Homebrew tap in a separate repository named `homebrew-paubox`:

```
homebrew-paubox/
└── Formula/
    └── paubox-cli.rb
```

```ruby
class PauboxCli < Formula
  desc "Official CLI for the Paubox encrypted email API"
  homepage "https://github.com/Paubox/paubox-cli"
  url "https://registry.npmjs.org/paubox-cli/-/paubox-cli-0.1.0.tgz"
  sha256 "<sha256 of the npm tarball>"
  license "Apache-2.0"

  depends_on "node"

  def install
    system "npm", "install", *std_npm_args
    bin.install_symlink libexec/"bin/paubox"
  end

  test do
    assert_match "paubox", shell_output("#{bin}/paubox --version")
  end
end
```

To get the SHA256: `curl -s https://registry.npmjs.org/paubox-cli/0.1.0 | jq -r .dist.shasum`

---

## Development

```bash
git clone https://github.com/Paubox/paubox-cli.git
cd paubox-cli
npm install
npm test          # Run tests
npm run lint      # Lint
npm run build     # Compile TypeScript
npm run dev -- auth status  # Run without building
```

### Project structure

```
src/
  commands/       auth, send, status, config, forms, forms-admin, marketing, templates, suppressions, feedback command handlers
  lib/            api client, forms API client, credential storage, config store, output helpers
  index.ts        Library entry — exports createProgram() and run()
  cli.ts          Runtime entry — invokes run() (used by bin/ and `npm run dev`)
bin/
  paubox.js       Shebang wrapper (ships in npm package)
test/             Jest unit tests mirroring src/ structure
```

## Releasing

Releases are fully automated through [Release Please](https://github.com/googleapis/release-please) and [npm Trusted Publishers](https://docs.npmjs.com/trusted-publishers). No local commands, no tokens, no manual tagging.

### Flow

1. Land changes on `master` using [Conventional Commits](https://www.conventionalcommits.org/):
   - `fix: ...` → patch bump (e.g. 1.0.0 → 1.0.1)
   - `feat: ...` → minor bump (e.g. 1.0.0 → 1.1.0)
   - `feat!: ...` or `BREAKING CHANGE:` in the body → major bump (e.g. 1.0.0 → 2.0.0)
   - `chore: ...`, `docs: ...`, `refactor: ...`, `test: ...` → no version bump
2. The **release-please** workflow opens (or updates) a PR titled `chore(master): release <next-version>` with a generated `CHANGELOG.md` entry and the version bump in `package.json` and `.release-please-manifest.json`.
3. When that PR is merged, the same workflow creates the `paubox-cli-v<version>` git tag + GitHub Release, then immediately runs a dependent `publish` job that validates the build and publishes to npm with [provenance](https://docs.npmjs.com/generating-provenance-statements) via OIDC.

Release-please and the publish job live in the same workflow file (`release-please.yml`) on purpose: a separate workflow listening for tag pushes would never fire, because tags created by `GITHUB_TOKEN` deliberately don't trigger downstream workflows. Chaining the jobs via `needs:` keeps the entire release in one run, no PAT required.

If the publish job ever fails for a transient reason (registry hiccup, OIDC rotation, etc.), recover by re-running just the failed job from the Actions UI — the `release-please` job already created the tag and Release, so re-running the `publish` job picks them up unchanged.

### Setup requirements (one-time)

- Repository setting: **Settings → Actions → General → Workflow permissions → Allow GitHub Actions to create and approve pull requests** (so release-please can open the release PR).
- npm package setting: a trusted publisher must be configured at `npmjs.com/package/paubox-cli/access`, pointing at this repo and `release-please.yml`.

## License

Apache 2.0 — see [LICENSE](LICENSE)
## 💬 Community & support

Questions, ideas, or want to share what you built? Join the **[Paubox Community](https://github.com/Paubox/community/discussions)** — the single home for discussions across every Paubox SDK and API.

🔐 Found a security issue? Email **devops@paubox.com** — please don't post it publicly.
