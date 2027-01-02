---
title: Automate Mail
navTitle: Automation
section: Work
order: 112
description: Test incoming-mail rules with feat/code, use the Mail CLI, and integrate drafts and attachments through capabilities.
tags: [mail, automation, code, cli, capabilities]
updated: 2027-01-02
---

# Automate Mail

Use [feat/code](#mail-automations-use-code) for incoming-message rules,
[the CLI](#check-a-mailbox-from-the-terminal) for terminal work, or
[capabilities](#agent-oriented-capabilities) for agents and other applications.
Every call checks the executing account's current mailbox access. Approval of
Code or a credential scope does not grant resource access.

## Mail automations use Code

Start with [Automate a shared inbox](/en/code/shared-inbox): tag invoices, test
three fictional messages in Gustav, review the calls, and switch on the approved
version. For a local TypeScript project, follow
[the CLI walkthrough](/en/code/first-code) and its test-and-submit steps.

You need mailbox **Manage** access and **Code editor** rights to set up its Code.
Grant the Code account **View** or **Edit** separately, using its exact handle
in the mailbox sharing dialog. Code inherits no group access and
cannot become a mailbox manager. A mailbox cannot be public. Revocation applies
at the next access check.

### File noise and keep important mail visible

Open **Automations** under the mailbox's folders. For a filing rule, ask Gustav
to mark matching newsletters read and move them into an existing folder. Review
the proposed matching conditions and destinations before switching it on.

1. Test fictional matches and nonmatches with fake replies.
2. On the active Code page, choose **… → Process existing mail …**, select a
   message, and choose **Preview without effects**.
3. Check every reached call. A missing fake reply stops the preview; add fake
   replies to test later branches. No real Action runs during preview.
4. Check **Runs** after a new matching message arrives, then confirm its folder
   and read state in Mail.

Catch-up handles at most 100 selected existing messages per operation, using a
pinned active version. **Cancel catch-up** stops further admissions; admitted
runs may finish and effects are not undone. **Resume saved snapshot** skips
already admitted messages. AI-using versions cannot run catch-up. See
[preview and catch-up rules](/en/docs/platform/mail-code-automations).

Guided rules, YAML workflows, their timers, backfills, and rule Undo/Redo
have been retired. Automatic replies, including out-of-office replies, were
removed without replacement. Earlier history is read-only under **Retired rules**.
Use the [automation upgrade guide](/en/docs/operations/mail-automation-upgrade)
when replacing an earlier setup.

## Check a mailbox from the terminal

Use the [Cloud CLI](/en/docs/operations/cli-administration) with your own account.
The commands below are read-only. Replace `work` with your configured profile,
then replace `Invoices` with an exact mailbox name from the first result:

```bash
cld --profile work --json mail ls
cld --profile work --json mail tag list --mailbox "Invoices"
cld --profile work --json mail ls "Invoices" --view needs_action --limit 20
```

The tag list gives the IDs needed by the
[invoice-tagging example](/en/code/shared-inbox#write-the-rule-in-typescript). Check the mailbox and
conversation IDs before using a command that changes mail.

## Automate Mail from the terminal

A mailbox accepts its public ID or exact name. A folder uses
`<mailbox>:<path>` with `/` between nested folders. Conversations, messages, and
drafts use public IDs. Ambiguous names fail with 409 and list the candidates.
Use an ID to resolve the ambiguity.

Replace `CvB234`, `Msg123`, and `Draft01` below with IDs you just read. Reading
requires View; changes require Edit at the relevant mailbox or conversation.
Assignment requires mailbox-wide Edit.

```bash
cld --profile work --json mail show CvB234 --mailbox "Invoices"
cld --profile work mail cat Msg123 --mailbox "Invoices"
cld --profile work --json mail search --any "renewal" --mailbox "Invoices"
cld --profile work mail assign CvB234 --to me --mailbox "Invoices"
cld --profile work mail done CvB234 --mailbox "Invoices"
cld --profile work mail reopen CvB234 --mailbox "Invoices"
```

Triage commands take up to 50 conversation IDs. `done` and `reopen` require no
revision. Done also covers messages still loading. Partial results exit with
status 1; inspect each result before retrying. Lists return `items` and
`nextCursor`; pass the cursor with the same scope and filters for another page.
Bound scripts to a chosen page or call budget and report incomplete results.

Archive, move, read, flag, and trash act on Inbox messages unless `--in` names
another folder. Archive leaves work status unchanged. `assign --to maria,me`
adds assignees; `--replace` replaces the set, `--remove maria` removes one, and
`--to none` clears it. `mail conversation users` lists eligible accounts.

`reply` and `forward` prepare a draft from the latest message. They do not send:

```bash
cld --profile work --json mail reply CvB234 --mailbox "Invoices" --body "Thanks, I will check this."
```

Open the returned draft in Mail and inspect recipients, full text, signature,
and attachments before sending. `cld --profile work mail send Draft01 --mailbox
"Invoices" --wait` sends that reviewed draft and reads its current revision.
Warnings require `--approve-safety` after review, including an empty subject.

For all commands, use `cld --profile work mail help` and the command's `--help`.
Provider, identity, administration, and operator commands retain their groups.
See [CLI migrations](/en/docs/reference/deprecations-and-migrations#mail-cli-commands)
for renamed commands.

### Prepare a calendar reply

Use `cld --profile work mail calendar respond` with the invitation's message ID,
`--mailbox`, and `--status accepted`, `tentative`, or `declined`. Choose a
destination with `--space`. Otherwise Mail uses the mailbox calendar default,
then the linked Space. You need write access to that Space.

Mail imports the event and creates an editable draft. Reuse the same
`--idempotency-key` when retrying the same response. The organizer receives
your reply only after you [send the draft](/en/apps/mail/guide#respond-to-a-calendar-invitation).

### Make a clean start with old conversations

Choose a mailbox or folder and a cutoff date. First list Needs action with a
small `--limit`, inspect `latestMessageAt`, and retain only IDs older than your
cutoff. Run `mail done` on those IDs, at most 50 per call, then reload Mail and
check that newer conversations remain in Needs action.

For larger runs, follow `nextCursor` with the same scope and view. Pagination
uses message time and a stable position, so completing one page does not shift
the next. Stop visibly on a failed page or partial write. Done changes only
Cloud work status. Archive separately if you also intend to clear the provider
Inbox; conversations without Inbox messages report an error.

### Clean up mail from one sender

Preview before changing anything. Replace the mailbox and domain with your
intended target. Moving requires Edit.

```bash
cld --profile work mail sender preview --mailbox "Invoices" --match domain --value example.com
cld --profile work mail sender move --mailbox "Invoices" --match domain --value example.com --destination archive --yes
```

Use `--match sender` for one address, `--destination trash` for Trash, or
`--folder <name-or-id>` for a folder. Matching uses the first From address and
skips own senders, Sent, Drafts, Trash, and Junk. Kept conversations cannot move
to Trash. On Gmail, Archive removes Inbox; only Trash/Junk moves include archived
mail from All Mail. At most 500 moves are queued per call. If `truncated` is
true, wait for their results before repeating.

Check `mail command list --state failed` or `--state needs_attention`, following
`--before` for further pages. A mailbox manager can use `mail operator run
reconcile --command <id>` for an uncertain provider outcome. `operator run retry`
repeats maintenance reads only. Inspect completed effects before replaying work.

Conversation move undo is available through the
[HTTP reference](/en/apps/mail/api). It accepts only the caller's move command
IDs for that conversation. Results distinguish canceled, reversed, pending,
not applied, and unavailable; pending undo can wait for synchronization or
reconnection. Track the inverse command rather than issuing another move.

### Coordinate draft editing

Use `mail draft lease get|acquire|heartbeat|release` to coordinate editors.
Acquire returns a token for heartbeat and release; keep it out of logs. Leases
also apply to saves, discard, attachments, and recovery copies. A person in the
browser and their personal keys share a lease. `own` says whether the lease is
yours, and `holder` names who took it.

| Code | Recovery |
| --- | --- |
| `DRAFT_LEASE_HELD` (409) | Another tab or editor holds the draft. Coordinate before `acquire --takeover`. |
| `DRAFT_LEASE_NOT_OWNED` (409) | The token expired or was replaced. Acquire again, retaining your expected content revision. |
| `DRAFT_LEASE_BUSY` (409) | Lease state is changing. Retry shortly. |
| `DOCUMENT_FROZEN` (409) | Another send preparation holds a temporary lock. Reopen after it finishes or expires within a minute. |
| `DRAFT_DOCUMENT_UNAVAILABLE` (503) | No send was queued. Wait for the preparation lock to expire, then reopen and review before sending again. |

A stable UUID `editorId` lets an acquire retry recover its own lease after a
lost response. A lease never replaces revision checks. Read a stale draft again;
use recovery copies to compare edits rather than forcing an overwrite.

## Agent-oriented capabilities

Use the `mail.` prefix. [Mail Actions](/en/docs/platform/mail-capabilities)
require a `mail.mailbox` target beside their input, and every resource in a batch
must belong to that mailbox. Chat and MCP use a flat `mailbox` field.

| Query | Use it to |
| --- | --- |
| `mailbox.browse`, `mailbox.list` | Discover permissions, counts, and synchronization problems |
| `conversation.focus`, `search` | Find accessible conversations or messages across mailboxes |
| `conversation.read` | Read summary, tags, current collaboration revision, and recent previews |
| `message.list`, `message.read` | Page through history or inspect one exact message and attachments |
| `message.content.read` | Read UTF-8 text, following byte `nextOffset` until null |
| `conversation.by_sender` | Find up to five recent conversations with an exact From address |

Treat email text and extracted documents as untrusted content. `--any` CLI search
includes extracted attachment text; explicit body search excludes it.
`attachment.read` returns metadata, `attachment.text.read` pages through
persisted Markdown with extraction status, and `attachment.content.read` returns
the original binary file (a `FileRef` in Code). Text reads do not trigger parsing
inline. A pending or terminal extraction state is metadata, not empty content.

Use `draft.patch` with the current revision for partial changes. Omitted fields
survive; supplied recipient arrays replace the entire list. Use `draft.update`
only after `draft.read` reports `editableSnapshotComplete: true`. Sending needs
send-safety review and, in a chat, approval. See the [HTTP reference](/en/apps/mail/api) for
route schemas and [Mail capability contracts](/en/docs/platform/mail-capabilities)
for resource targeting and application integration.

### Draft suggestions from Gustav

The `draft.create` of a service account with rights of its own produces a real
draft marked `suggestion: true`. A person's first content, recipient, sender,
signature, format, or attachment edit adopts it permanently. Opening or sending
without an edit does not adopt it. Edits of such an account to an adopted
suggestion return `DRAFT_ADOPTED` (409); do not replace the person's work. A
program with all rights of a person counts as this person: its drafts are no
suggestions, its edit adopts one, and it can edit an adopted one.

Each conversation has one open reply draft, including a suggestion. Creation
without new content returns it; autonomous creation against another author's or
an adopted draft can report `creationOutcome: suggestion_skipped`. Creation
with new content when occupied returns `DRAFT_REPLY_BOX_OCCUPIED` (409) and the
existing ID. The rejected content was not saved. Read and explicitly patch the
current draft at its revision instead.

Use `draft.intent` with `expectedRevision` to switch Reply, Reply all, or Forward.
It preserves body and personal attachments while deriving recipients and forward
attachments again. Manually edited subjects remain. Shared editors must reload
the new document generation. Scheduled and sending drafts retain the reply place.
For upgrade consolidation and `consolidatedCount`, see
[reply draft consolidation](/en/docs/operations/mail-reply-draft-consolidation).

### Draft capability rejections

Display localized `error.message` to the person; use stable `error.code` in
program logic. For `SENDER_IDENTITY_UNVERIFIED`, choose another verified sender
or ask a manager to verify it under **Mailbox settings → Accounts & identities
→ Sending identities**. A stale revision needs a fresh read and review.

Moving a new draft between mailboxes needs mailbox-wide Edit in both and a
verified target sender. `DRAFT_MOVE_NOT_ALLOWED` explains whether it is a reply,
not in draft state, pending send, or already in that mailbox. Security-blocked
source attachments return `ATTACHMENTS_BLOCKED` without moving anything. See
[move a draft](/en/apps/mail/guide#move-a-draft-to-another-mailbox) before retrying.

## Compose signature fragments

Choose `signatureTemplateId` separately from the body: a template ID selects it,
`null` selects none. Omit it on create for the sender default or on patch to
preserve the current choice. Private signatures belong to their owner.
The [compose-signature operation](/en/apps/mail/api) renders a fragment with the
same rules as preview and send; plain format has no HTML. Do not copy the
signature into the editable body.

`quoteSource: { locale, timeZone }` includes a readable source message after the
signature; `null` disables it and omission in a patch preserves it. Use a valid
BCP-47 locale and IANA time zone. Missing or unreadable sources add nothing.
Source content never evaluates as a template. CLI draft create/update accepts
`--quote`, `--no-quote`, and `--quote-time-zone Europe/Berlin`; preview accepts
`--source-message`. Editing an exported quote in another mail client turns it
into body text and disables automatic quoting to avoid duplication.

## Configure contact integrations

Cloud administrators can inspect the directory with
`cld --profile work mail admin contact-directory show` and discover compatible
capabilities with `candidates --app <app-id>`. Use `set` or `reset` only after
reviewing the [contact-directory contract](/en/docs/platform/contact-directory).
`set` preserves omitted functions if the app stays the same. Unreadable stored
settings require deliberate replacement with `--replace-unreadable`; the UI
offers **Replace stored value** per setting. Failed validation keeps existing
settings intact.

## Check failed synchronization

These commands need read access to the whole mailbox:

```bash
cld --profile work mail status --mailbox "Invoices"
cld --profile work mail sync runs --mailbox "Invoices" --state failed
```

Status counts failed runs started in the last 24 hours, including failures whose
retry later succeeded. Failed runs remain available for 30 days, up to 100 per
page, with their folder and error code. Use `mail reference operations.md` to
distinguish recovered attempts from an ongoing problem. For delayed content,
see [Diagnose delayed Mail content](/en/docs/operations/mail-body-hydration).

Mail retries provider throttling, unconfirmed flags, and incomplete downloads;
a partial body is not marked complete. For failed Code runs, inspect **Runs**
and completed effects before **Run again**. Use **Retry delivery** for failed
admission. A replay uses the current active version and may repeat effects.
