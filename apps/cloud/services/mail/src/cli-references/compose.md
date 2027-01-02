# Mail compose and drafts

Read this reference when creating templates, editing shared drafts, handling attachments, or sending and scheduling mail. Start with [Mail CLI](index.md) for mailbox setup, permissions, search, and collaboration.

With assigned-only write access, reply, reply-all and forward drafts stay within
conversations currently assigned to you. You can edit, attach files, review
safety, send or schedule those drafts, and cancel your own pending sends while
the conversation remains visible. New messages, edit-as-new and resend drafts,
recipient suggestions, and compose configuration changes require mailbox-wide
access. Removing your assignment also stops queued sends before delivery.

## Mailbox signature logo

A mailbox admin uploads or removes the mailbox's one signature logo. Anyone
with mailbox-wide write access can read it:

```bash
cld --json mail compose logo get --mailbox <mailbox>
cld --json mail compose logo set --mailbox <mailbox> --file logo.png --width 200 --alt "Support team"
cld --json mail compose logo remove --mailbox <mailbox> --yes
```

PNG and JPEG only: at most 100 KiB (102400 bytes), 1200×400 pixels. Width is
1–600 px (default 200). Alt text defaults to the trimmed mailbox name and must
have 1–200 characters with no control characters. `set` reads a bounded file
and uploads base64; `remove` refuses without `--yes`. All three commands
return `{ logo: { contentType, pixelWidth, pixelHeight, displayWidth, altText,
byteLength, sha256, dataUrl, createdAt } | null }` with `--json` or `--jsonl`.

Place `{{ mailbox.logo }}` in a signature. HTML mail includes it as a `cid:`
image with an inline MIME part, never a remote image link. API, CLI, and
composer previews show the same bytes as a `data:` URL. Plain text uses its
alt text; snippets leave it empty. Without an uploaded logo the placeholder
stays empty and preview reports `missing_mailbox_logo`. Provider Drafts copies
have no signature or logo. Queued and scheduled sends keep their original logo
even after replacement or removal, including retries. Browser logo settings
come later.

## Compose templates and previews

Mail compose templates are either `signature` or `snippet` and either private to the current user or shared at mailbox scope. List, create, update, and archive them:

```bash
cld --json mail compose template list
cld --json mail compose template create \
  --kind snippet \
  --scope mailbox \
  --name "Meeting details" \
  --shortcut meeting \
  --body-file meeting.md
cld --json mail compose template update \
  <template-id> \
  --revision <revision> \
  --body-file meeting.md
cld mail compose template archive <template-id> --revision <revision> --yes
```

Template bodies use Markdown and Liquid. Presets are application behavior, not persisted template kinds.

| Variable | Value |
| --- | --- |
| `actor.display_name` | Name of the person who previews or sends the message, or inserts the snippet; a user-bound service account uses the name of its user, another service account its own name, other automations "Mailbox automation" |
| `actor.email` | Email address of the person in actor.display_name; empty when there is none |
| `sender.display_name` | Display name of the sender identity, or its address when it has no name |
| `sender.email` | From address of the sender identity |
| `sender.reply_to` | Reply-To address of the sender identity; empty when not set |
| `mailbox.logo` | The mailbox logo as an inline image in signatures; empty when the mailbox has no logo and in snippets |
| `mailbox.name` | Mailbox name |
| `mailbox.description` | Mailbox description; empty when not set |
| `message.subject` | Subject of the draft |
| `message.to` | List of To addresses |
| `message.cc` | List of Cc addresses |

For example, use this signature:

```liquid
Best regards
{{ actor.display_name }}
{{ mailbox.name }}
```

Mail fills in snippet values when you insert the snippet. Signatures keep their
Liquid variables until preview and send. To separate the addresses in
`message.to` and `message.cc`, use `join`: `{{ message.to | join: ", " }}`.

`--shortcut` is required when you create a template. It names the slash command,
for example `meeting` for `/meeting` on a snippet. Signatures are selected
separately and do not appear in slash suggestions. Use lowercase letters, digits,
and underscores,
start with a letter, and use at most 40 characters. An unknown variable fails
validation with an error that lists the available variables.
`cld mail compose template create --help` lists them too.

Compose rendering needs the same editable draft context as the Mail composer.
`senderIdentityId` is required. Use a verified sender identity ID from
`cld mail identity list`. The other fields are optional: `to`, `cc`, and `bcc`
default to empty arrays; `subject` and `body` default to empty strings; `format`
defaults to `markdown` and also accepts `plain`. Recipient arrays hold objects
with `address` (a string) and an optional `name` (a string or null).
`priority` defaults to `normal` and also accepts `low` and `high`.
`requestDeliveryReceipt` and `requestReadReceipt` default to `false`.
Store the draft as JSON:

```json
{
  "senderIdentityId": "Ident1",
  "to": [{ "name": null, "address": "recipient@example.com" }],
  "cc": [],
  "bcc": [],
  "subject": "Example",
  "body": "Hello",
  "format": "markdown"
}
```

Render one snippet, query rendered slash-command suggestions, or preview final HTML and plaintext:

```bash
cld --json mail compose snippet render <template-id> --draft-file draft.json
cld --json mail compose suggestions meet --draft-file draft.json
cld --json mail compose preview --draft-file draft.json
```

`compose snippet render` accepts snippets only and refuses signatures. To preview a signature, set `signatureTemplateId` in the draft JSON; pass `null` for none.

Pass `--conversation <conversation-id>` when the compose context belongs to an existing conversation. `compose suggestions` accepts an empty query when its optional positional argument is omitted.

Markdown bodies may contain simple HTML. Email keeps `a`, `blockquote`, `br`, `code`, `div`, `em`, `h1`–`h3`, `li`, `ol`, `p`, `pre`, `span`, `strong`, `ul`, and the table elements, and links to `http:`, `https:`, `mailto:`, and `tel:` addresses. A `tel:` address must hold a phone number, such as `tel:+49-731-000000`. Markdown quotes and code blocks are kept, code blocks without their language label. Everything else is removed; text stays. Markdown images are removed too and reported as `img`. `compose preview`, `compose template create|update`, `draft create|update`, `reply`, and `forward` report what was removed in `formattingWarnings`:

```json
{
  "formattingWarnings": [
    { "code": "unsupported_element", "element": "small" },
    { "code": "unsupported_attribute", "element": "span", "attribute": "class" },
    { "code": "unsupported_link", "element": "a" }
  ]
}
```

`compose preview` and `compose style get` also report `ignored_mailbox_css` when email ignores parts of the stored mailbox design. Its optional `property` names the CSS property, such as `font-family`, or an at-rule, such as `@media`. Without `property`, Mail ignores the whole custom design and uses the built-in design. This happens when Mail cannot read the stored design or when the design would make this message too complex to render. Preview lists design warnings before body warnings. Messages still send.

The list holds at most 20 distinct entries. The write still succeeds; rewrite the body in plain Markdown or move styling to the mailbox CSS. Without `--json`, the CLI prints the same list on stderr.

Set or clear a personal default signature for an identity and manage the validated mailbox CSS:

```bash
cld --json mail compose signature list
cld --json mail compose signature default <identity-id> --scope private --template <template-id>
cld --json mail compose signature default <identity-id> --scope private
cld --json mail compose style get
cld --json mail compose style set --css-file mail.css
```

Mailbox CSS rules apply after the built-in design and win for the elements they select: `a { color: #262626; }` restyles every link, and `.mail-content { font-size: 16px; }` styles the whole message. Use `.mail-signature { color: #52525b; }` to style the signature. Selectors may use the elements that email keeps and the `.mail-content` and `.mail-signature` classes; other classes, IDs, pseudo-classes, at-rules, and `!important` are rejected, and so are values that load an image, such as `url()` or `image-set()`, backslash escapes, `&`, and quoted values that span lines or contain the other kind of quote.

Saving CSS with `compose style set` stays strict. Remove or replace rejected values before saving. A stored design that no longer passes the check keeps its safe parts when rendering, in `.mail-content` and `.mail-signature` rules alike.

Mailbox administrators assign the mailbox default with `cld mail identity add --default-signature <template-id>` or `cld mail identity configure <identity-id> --default-signature <template-id>`. Clear it with `--clear-default-signature`. A personal default takes precedence.

The signature stays outside the editable body. Preview and delivery show it after the body, with Liquid values filled in for the current context. When the body ends with a quoted reply under an attribution line such as `… Ada wrote:`, or contains a forwarded message, the signature goes before that history. Changing identity configuration later never rewrites an edited draft.

## Create and update shared drafts

Create or replace a revision-checked shared draft:

```bash
cld --json mail draft create \
  --identity <identity-id> \
  --to recipient@example.com \
  --subject "Draft subject" \
  --body-file body.md \
  --format markdown

cld --json mail draft update <draft-id> \
  --revision <current-revision> \
  --identity <identity-id> \
  --to recipient@example.com \
  --subject "Updated subject" \
  --body-file body.md \
  --format markdown
```

`draft create|update`, `reply`, and `forward` accept `--signature <template-id>`
or `--no-signature`. Use only one of these flags. Without either flag, creation
uses the sender's default signature, with a personal default taking precedence
over the mailbox default; update keeps the current choice. Keep signatures out
of `--body` and `--body-file`.

Use `--format plain` when the message must remain plaintext. Plain messages do not use the Markdown HTML rendering path.

List all active drafts, inspect one, or list only drafts attached to a conversation:

```bash
cld --json mail draft list
cld --json mail draft get <draft-id>
cld --json mail conversation drafts <conversation-id> --limit 20
```

Treat `draft get` as the authoritative state before a terminal edit. Another Mail tab or collaborator may have scheduled, sent, discarded, or revised the draft since the previous read. Draft writes remain revision-fenced and reject a draft that is no longer editable; fetch the current state instead of retrying stale content. The Mail browser UI receives realtime lifecycle updates, while the CLI deliberately re-reads durable state per command.

A conversation has one open reply draft. Repeating `reply` (including `--all`)
or `draft create` without content returns that draft unchanged, even if another
mode was requested. `forward` supplies recipients and quoted source text, so it
conflicts with an occupied box; use `draft intent` to forward the existing draft. Supplying a body, subject, recipients or attachments returns
`DRAFT_REPLY_BOX_OCCUPIED` (409) if the box is occupied; the message names its ID,
and the CLI exits non-zero. Read that draft and update it explicitly. Repeating
the original idempotency key retains its retry contract. An occupied-box error
names the existing draft and the concrete revision from the 409: for an open
draft of the requested mode it gives `draft update <id> --revision <n>`, for
another mode `draft intent <id> --intent <mode> --revision <n>`; a scheduled or
sending draft gets neither. Capability errors name `mail.draft.patch` or
`mail.draft.intent` the same way. For a reply or forward, start from the conversation. Both commands use its latest message unless `--message` names another one, and the mailbox's verified default identity unless `--identity` names another one:

```bash
cld --json mail reply <conversation-id> --body-file body.md
cld --json mail reply <conversation-id> --all --message <message-id> --body-file body.md
cld --json mail forward <conversation-id> --to colleague@example.com --body "FYI"
```

`reply` takes the recipients from the source message and sets `Re:` on its subject. `forward` sets `Fwd:`, appends the original message below your text, and copies its attachments unless you pass `--no-attachments`. Both create a draft and print its ID; nothing is sent until you run `send`.

Switch the mode explicitly at the current revision:

```bash
cld --json mail draft intent <draft-id> --intent reply_all --revision <current-revision>
cld --json mail draft intent <draft-id> --intent forward --revision <current-revision>
cld --json mail draft acknowledge-consolidation <draft-id>
```

`draft intent` re-derives To/Cc and copied source attachments. Body text,
personal uploads and manually added Bcc remain; the sender's default Bcc is
added. Mail strips repeated reply/forward prefixes, including case and known
language variants such as RE:, AW: and WG:, from both subjects before comparing
their cores. If the cores match, it replaces the prefix with Re: or Fwd:.
A subject with a different core stays unchanged. Creation preserves an explicit
API subject, and `--include-source-attachments` also works for Reply and Reply
all. Leaving Forward removes the source copies added for that mode. Files
explicitly copied into Reply or Reply all remain as personal attachments;
Forward deduplicates them by source message and content hash.
A stale revision or a scheduled/sending draft returns a conflict. Shared editors synchronize a new document generation after a mode change.
`consolidatedCount` reports how many other drafts the F6 upgrade erased. Clear
it only after displaying the notice. Only a person with write access can
acknowledge an open draft. Content-free autonomous suggestion requests can report
`creationOutcome: suggestion_skipped`; supplied content conflicts instead.

`draft create` covers new messages and every draft field:

```bash
cld --json mail draft create \
  --identity <identity-id> \
  --to recipient@example.com \
  --subject "Message subject" \
  --body-file body.md
```

`draft update` replaces the editable content at `--revision`. After a successful
update, use the returned revision for further edits; `send` reads it automatically.
Recipient display names are optional, including when updating a reply.

Discarding a draft is explicit and revision-fenced:

```bash
cld mail draft discard <draft-id> --revision <current-revision> --yes
```

## Coordinate editors and recover conflicts

Draft leases are advisory coordination records exposed to both the Mail UI and CLI. Inspect or acquire a lease before a long interactive edit:

```bash
cld --json mail draft lease get <draft-id>
cld --json mail draft lease acquire <draft-id>
```

A person and the programs with all rights of this person share one lease, so a program goes on with a draft that the person has open, and the other way round. `own` in the result says whether the lease is yours, and `holder` names who took it. A service account with rights of its own holds its own lease.

The acquire result includes a write-only lease token. Keep it out of logs. Extend and release only the lease represented by that token:

```bash
cld --json mail draft lease heartbeat <draft-id> --token <lease-token>
cld --json mail draft lease release <draft-id> --token <lease-token>
```

Use `--takeover` only after the current editor is known to be stale or the user explicitly chooses to replace the lease. A lease does not replace draft revision checks; every write still uses the expected current revision.

When concurrent edits produce a recovery copy, inspect it and restore it against the current draft revision:

```bash
cld --json mail draft recovery list <draft-id>
cld --json mail draft recovery restore \
  <draft-id> \
  <recovery-id> \
  --revision <current-revision>
```

Restoring creates a new current draft revision. It does not silently overwrite a concurrently changed revision.

## Manage draft attachments

Stream a local file into the draft at its current revision. Every completed attachment change increments the draft revision:

```bash
cld --json mail draft attachment add \
  <draft-id> \
  ./invoice.pdf \
  --revision <current-revision>
```

The command uses the resumable attachment protocol. If an upload is interrupted, list its durable upload record and resume with the returned upload id:

```bash
cld --json mail draft attachment upload list <draft-id>
cld --json mail draft attachment add \
  <draft-id> \
  ./invoice.pdf \
  --revision <current-revision> \
  --upload <upload-id>
```

Cancel an abandoned upload only with explicit confirmation:

```bash
cld mail draft attachment upload cancel <draft-id> <upload-id> --yes
```

Sending refuses a draft while one of its uploads is unfinished. The web composer also lists such an upload as not finished and lets the person cancel it there.

Download or remove a completed draft attachment:

```bash
cld --json mail draft attachment download <draft-id> <attachment-id> --out invoice.pdf
cld --json mail draft attachment remove \
  <draft-id> \
  <attachment-id> \
  --revision <current-revision>
```

## Send a draft

`send` sends an existing draft at its current revision. Create the draft with `reply`, `forward`, or `draft create`, add files with `draft attachment add`, then send it and wait for the durable command to succeed:

```bash
cld --json mail draft create \
  --identity <identity-id> \
  --to recipient@example.com \
  --subject "Message subject" \
  --body-file body.md \
  --format markdown \
  --priority high \
  --delivery-receipt on \
  --read-receipt off
cld --json mail draft attachment add <draft-id> ./invoice.pdf --revision <current-revision>
cld --json mail send <draft-id> \
  --undo 0 \
  --idempotency-key support-message-42 \
  --wait \
  --timeout-seconds 180
```

Use a stable `--idempotency-key` whenever automation may retry the same send. Reusing a key with different content fails instead of sending a different message under the same operation. The same send from the browser and from two programs with all rights of a person goes out once, also at the same moment. A key counts for the whole mailbox, so choose one that no other editor uses, for example a random one: if another editor already used it, the send fails with `IDEMPOTENCY_CONFLICT` (409) and nothing goes out.

If `send` returns `DRAFT_DOCUMENT_UNAVAILABLE` (503), Mail could not prepare the
shared draft and queued no message. Editing can remain locked for up to a minute
while the interrupted attempt expires. Read the current draft with `draft get`
and review it before sending again. Preparation may have saved already accepted
edits, so use the returned revision rather than assuming the old one still applies.
Pruning saved draft history does not change its content revision or invalidate the saved content.
Known draft errors retain their codes and status. In particular, `DOCUMENT_FROZEN`
(409) means another preparation still holds the temporary lock; review the draft
again after that attempt finishes or its lock expires within a minute.

`send` runs the same safety review as the Mail composer. When it reports warnings, read them and pass `--approve-safety` to approve exactly those warnings.

Priority and receipt flags are frozen into the draft and outbox snapshot. Delivery receipts require DSN support from the selected SMTP transport. Read receipts are only requests; recipients may ignore them. Received reports appear in conversation activity and should be treated as reported outcomes, not proof of human attention.

Replies and forwards created with `reply` and `forward` carry their source message, so Mail adds the correct `In-Reply-To` and `References` headers.

The default Undo Send window is 10 seconds. Set `--undo 0` for immediate submission. To exercise Undo Send, queue with an undo window and cancel the returned command before submission starts:

```bash
cld --json mail send <draft-id> --undo 60
cld --json mail command cancel <command-id>
```

## Schedule and cancel delivery

Schedule a send with an ISO timestamp that includes its UTC offset:

```bash
cld --json mail send <draft-id> --schedule 2026-10-01T08:00:00+02:00 --undo 0
```

The **Outbox** view and this command list sends waiting for delivery, including
immediate sends in the waiting queue after their undo window and sends scheduled
for later. Sends stay out while Undo or its dispatch grace is still running.
The list and total include only sends you may read. Text output prints the total,
for example `290 waiting`; `--json` keeps the page object with `items`, `nextCursor`, and `total`. The requested delivery time
is present even when the send command has `scheduledAt: null`.

Inspect waiting sends independently from the command journal:

```bash
cld --json mail scheduled list --limit 50
```

Canceling restores the message as a draft by default. Use `--discard` only when the user explicitly wants to delete that draft:

```bash
cld --json mail scheduled cancel <scheduled-send-id> --yes
cld --json mail scheduled cancel <scheduled-send-id> --discard --yes
```

Before a send of a program runs, Mail checks the API key or OAuth token that ordered it, its account, and the access to the mailbox. If one of them is gone or the token has expired, the send fails and the message goes back to the drafts with its attachments. `lastError` in `cld --json mail command get <command-id>` says what to do: sign in again, ask an administrator, or ask somebody who manages the mailbox for access. Then send the draft again. If an earlier attempt may already have delivered the message, Mail looks in Sent first: a message that is there counts as sent, and while Mail cannot look, the command is `ambiguous` and the draft does not come back. If that stays so, it ends as `needs_attention`; with mailbox admin access, `cld --json mail operator run reconcile --command <command-id> --wait` checks again.

Once processing begins, the item leaves the waiting list and can no longer be cancelled there. Successful delivery becomes normal sent mail.

## When content changes before sending

`mail send` prepares a fingerprint of the effective content before submitting
its command. `SEND_CONTENT_CHANGED` means Mail queued no message. Read the
draft and check it again, then explicitly start a new send attempt. Do not
reuse that attempt's idempotency key or retry automatically. An unknown network
outcome is different: inspect the existing command before starting a new one.

Capability clients must first call `draft.send.review` as the sending actor,
then pass its `contentHash` as required `expectedContentHash` to `draft.send`,
with the same draft revision and any required safety approval.

## Inspect durable send commands

Inspect, wait for, or cancel command-journal entries:

```bash
cld --json mail command list
cld --json mail command get <command-id>
cld --json mail command wait <command-id> --timeout-seconds 180
cld --json mail command cancel <command-id>
```

Cancellation succeeds only while the command is still cancelable. Ambiguous provider outcomes become `needs_attention` rather than being blindly repeated.

## Quarantined drafts (mailbox administrators)

After every Mail instance has been upgraded, inspect a blocked draft without
opening its incomplete shared document:

```sh
cld --json mail draft recovery inspect <draft-id> --mailbox <mailbox-id>
cld --json mail draft recovery repair <draft-id> --mailbox <mailbox-id> \
  --revision 4 --generation 1 \
  --request-id 2d374fed-1c32-48ea-a910-f65505db6f8a --yes
```

Use the revision and generation from `inspect`. Reuse the same request UUID on
retry. Mail does not resolve queued, executing or ambiguous sends automatically: resolve
them first to avoid duplicate mail.

The result has `outcome`, `draft` and `reviewRequired`. `original_repaired`
requires a retained original seed, the complete topic prefix and a strict replay that includes
the quarantined state. Reopen that draft before sending. Otherwise,
`recovery_copy` creates a linked compose draft with active attachments; the
original stays quarantined and keeps its reply slot. Review all recipients,
text and attachments against any device copies before sending. The copy can
contain only the last durable projection when document dependencies are
incomplete; it does not guarantee that every edit was recovered. Current
coverage values alone never unlock an old quarantined original.
The detached copy turns off automatic source-message quoting; consult the source
message during review. Keep the original and any device copies until review
finishes. Retained source bytes and the retry receipt are removed when either
the original or the recovery copy is retired or deleted. Preserve unaccepted device input
before repairing an original: its new generation cannot automatically merge it.

## Command map

| Area | Commands |
| --- | --- |
| Templates | `compose template list|create|update|archive`, `compose snippet render`, `compose suggestions`, `compose preview` |
| Signatures and CSS | `compose signature list|default`, `compose style get|set` |
| Drafts | `draft list|get|create|update|intent|acknowledge-consolidation|discard`, `conversation drafts` |
| Coordination | `draft lease get|acquire|heartbeat|release`, `draft recovery list|restore|inspect|repair` |
| Draft attachments | `draft attachment add|remove|download`, `draft attachment upload list|cancel` |
| Delivery | `send`, `scheduled list|cancel`, `command list|get|wait|cancel` |

A reply quotes the message it answers by default, as in Mail itself:
`mail reply` and `draft create --intent reply|reply_all --source-message <id>`
append the readable source message after the signature, unless the body quotes
on its own with a Markdown `>` line or an HTML blockquote. An original without
text, or one you cannot read, adds nothing. Pass `--no-quote` to leave it out.
Other drafts omit it; pass `--quote` to `draft create` to append it.
`draft update` replaces all content: pass `--quote` again to keep the original,
because an update without it removes the quote. The automatic quote uses the CLI
locale and the local time zone; pass `--quote --quote-time-zone <zone>` to date
it elsewhere. `--quote` captures the CLI locale
and local IANA time zone; use `--quote-time-zone Europe/Berlin` to override the
zone. The editable body stays unchanged. Draft JSON uses
`quoteSource: { "locale": "de", "timeZone": "Europe/Berlin" }` (or `null` to
disable). Valid BCP-47 locale tags resolve to shipped `de` or `en` (fallback);
invalid locale tags and time zones are rejected. The stored context is reused
for preview, safety review and send; `compose preview --source-message <id>` selects
the source for a preview. Send review covers the resulting message.
