# Mail

Use `cld mail` to configure Cloud mailboxes and operate mirrored provider mail through the same permission-checked APIs as the Mail app.

`cld mail cat <message-id>` prints the message text, including text derived from
HTML when the sender supplied no usable plain-text alternative. Reading also
repairs older complete messages with missing text from their stored source.
A failed body prints a retry command and exits with status 1; retry only that
message with `cld mail cat <message-id> --mailbox <mailbox> --retry`. A completed
message with no text prints `[No text body]`.
Administrators can repair unopened legacy messages for search and previews with
`cld mail repair hydration --mailbox <mailbox> --wait`. This scans stored sources
in bounded pages and preserves conversation state and attachments.

## Phishing protection

Read a message with its current explainable security assessment or report a suspicious incoming message:

```bash
cld mail cat <message-id> --mailbox <mailbox>
cld mail message report-phishing <message-id> --mailbox <mailbox> --yes
```

The report contains identifiers and security evidence, not a copied message body. Repeated reports update the same report.

Platform administrators can manage the same redacted report inbox and exact rules as **Administration > Mail > Security**:

```bash
cld mail admin security reports --status new
cld mail admin security report resolve <report-id> --status in_review --note "Checking with the sender"
cld mail admin security report resolve <report-id> --status confirmed

cld mail admin security rule list
cld mail admin security rule add suspicious.example --disposition deny --target sender_domain --note "Confirmed campaign"
cld mail admin security rule set <rule-id> --enabled off
cld mail admin security rule delete <rule-id> --yes

cld mail admin security identity list
cld mail admin security identity add "Squarespace" --domain squarespace.com --domain squarespace-mail.com
cld mail admin security identity delete <identity-id> --yes

cld mail admin security authentication show
cld mail admin security authentication set --server mx.example.org
```

Domain rules include subdomains. Trust rules support sender addresses and sender domains only. They suppress heuristic warnings only when a trusted receiving mail server also reports successful sender authentication. An explicit block always wins.

Start here for everyday mail, mailbox setup, search, and collaboration. Continue with:

- [Mail compose and drafts](compose.md) for templates, signatures, shared drafts, attachments, immediate or scheduled delivery, and durable send commands.
- Mail automations are managed on the mailbox **Code** page. Ask Gustav to rebuild exported rules as reviewed Code. Automatic replies have been removed.
- [Mail operations](operations.md) for provider credential lifecycle, folder discovery, repairs, operator actions, storage observability, the contact directory, and provider-backed message changes.

## Safety

- Run `cld mail help` and confirm that the Mail module is available before changing a mailbox.
- Use `--json` when a later command needs an id, revision, token, or cursor.
- Resource objects in JSON/JSONL output carry `permalink`, an absolute Cloud link to share with the person; never build Cloud URLs yourself. It is the same Cloud ID that **Copy conversation Cloud ID** and **Copy message Cloud ID** copy in Mail, and other Cloud apps accept it as a reference to that conversation or message. `cld mail show` prints it as `Cloud ID`.
- Pass provider credentials with `--secret-stdin` or `--secret-file`. Credentials are write-only and are never returned by the API.
- Read a message and its folder ids before changing provider state, moving, copying, or deleting it.
- Public Mail resource ids are case-sensitive, exactly six ASCII letters or digits, and must be passed through unchanged. This applies to mailboxes, folders, conversations, messages, attachments, drafts and draft attachments, sender identities, tags, comments, reminders, scheduled deliveries, saved views, and compose templates. Legacy UUID resource ids are rejected. Mailboxes also accept their exact name, folders their path, and tags their exact name; see [Address mailboxes and folders](#address-mailboxes-and-folders).
- Treat technical command, provider, workflow, operation, cursor, and token ids as opaque. Do not derive or shorten them.
- `sync`, `rediscover`, `repair`, sends, and provider mutations create durable commands. A successful request proves that work was accepted, not that every remote effect has finished. Use the corresponding wait or status command.
- Do not delete remote messages, revoke credentials, revoke access, cancel another user's work, or delete mailbox resources without an explicit request.

Commands use the mailbox selected by `cld mail use` unless `--mailbox` or a mailbox argument is provided. Prefer an explicit mailbox in unattended scripts.

## Address mailboxes and folders

- A **mailbox** is its ID or its exact name: `Mail01`, `"Support"`.
- A **folder** is `<mailbox>:<path>`, such as `"Support:Projekte / 2025 / Archiv"`. The path uses `/` between folders, spaces around `/` are optional, and letter case is ignored. When no path matches, a single name also matches a folder's last name or its role, so `"Support:Sent Mail"` and `"Support:sent"` find Gmail's `[Gmail] / Sent Mail`. `folders` shows each folder's path and ID. A folder ID, or a path without the mailbox part, refers to the mailbox from `--mailbox` or `cld mail use`.
- **Conversations, messages, and drafts** are their IDs. They belong to the mailbox from `--mailbox` or `cld mail use`.
- **Tags** are their ID or exact name.

Nothing is guessed. When a name or path matches several mailboxes, folders, or tags, the command fails with status `409` and lists every candidate as `path (id)`; retry with one of the IDs:

```bash
cld --json mail ls Support:Archiv
# {"error":{"message":"\"Archiv\" matches several folders: Archiv (Fa9x2Q), archiv (Kp3m8R). Use one of these paths or IDs.","status":409,"exitCode":1}}
cld --json mail ls Support:Fa9x2Q
```

## Choose your mailbox view

```bash
cld mail view get Support
cld mail view set Support --large auto --phone compact
cld mail view set Support --large columns
cld mail view set Support --large split --phone detailed
```

Choices belong to the current person and mailbox. `read` on the mailbox, also for assigned conversations only, is enough; `set` also needs a sign-in that may write. Large screens accept `auto` (columns until reading, then list + reader), `columns`, or `split`. Phones accept `compact` or `detailed`. An omitted flag keeps that device class unchanged; `set` requires at least one flag. With no stored choice, the defaults are `auto` and `compact`. JSON output is `{ "large": "auto", "phone": "compact" }`.

The API exposes the same preference through `GET` and `PATCH /api/mail/mailboxes/:mailboxId/view`. A small refresh read, `GET /api/mail/mailboxes/:mailboxId/done-today`, returns `{ "doneToday": 0, "doneByAutomation": 0 }` for the caller's visible conversations. The Core time zone defines today, with Europe/Berlin as fallback. Each conversation counts once; its latest transition to done today determines the automation attribution. Reopening does not remove it from today's count.

## Read mail

List your mailboxes, then the conversations of a mailbox or one folder:

```bash
cld --json mail ls
cld --json mail ls Support --view mine
cld --json mail ls "Support:Projekte / 2025" --status needs_action --limit 20
```

Without a folder, `ls` lists the mailbox's conversations across folders. `--view` takes `needs_action`, `mine`, `unassigned`, `waiting`, `done`, `snoozed`, `recently_active`, or `kept`; `--status` takes `needs_action`, `waiting`, or `done`. The follow-up views leave out conversations that are only in Trash or Junk, `unassigned` includes conversations with no eligible assignee, including when every stored assignee has lost access or expired, and `kept` lists the kept conversations from every folder. `mine` lists the conversations that need action before those waiting for a reply, each group newest first; its cursor continues in the group where the page ended. Each item carries `kept`. The JSON result is `{ "items": [...], "nextCursor": ... }`; pass `--cursor` for the next page.

Show one conversation with its summary, status, assignees, tags, and latest messages, then print one message:

```bash
cld --json mail show <conversation-id>
cld mail cat <message-id>
```

`show` returns up to the 50 most recent messages; `messagesTruncated: true` means earlier ones exist, and `conversation messages` pages through the full history. `cat --json` returns the complete message, including headers, attachments, and its security assessment.

## Triage conversations

Every triage command takes up to 50 conversation IDs:

```bash
cld --json mail assign <conversation-id> <second-conversation-id> --to maria
cld mail assign <conversation-id> --to maria,me
cld mail assign <conversation-id> --to maria --replace
cld mail assign <conversation-id> --remove maria
cld mail assign <conversation-id> --to none
cld --json mail done <conversation-id> <second-conversation-id>
cld mail reopen <conversation-id>
cld --json mail archive <conversation-id> <second-conversation-id>
cld --json mail mv <conversation-id> --to "Support:Projekte / 2025"
cld --json mail read <conversation-id>
cld --json mail unread <conversation-id>
cld --json mail flag <conversation-id>
cld --json mail unflag <conversation-id>
cld --json mail rm <conversation-id> --yes
cld --json mail tag add <conversation-id> <second-conversation-id> --tag Priority
cld --json mail tag rm <conversation-id> --tag Priority
```

- `assign --to` adds comma-separated user IDs, exact usernames from `conversation users`, or `me`. Add `--replace` to replace the complete set; `--remove` removes named users, and `--to none` clears all assignees. A conversation holds at most 20 assignees. The request needs no revision. Each newly added user gets one notification listing only the conversations they were added to; self-assignment, removals, and unchanged assignments send none. Eligibility or limit failures leave the entire batch unchanged.
- `done` and `reopen` need no revision and take up to 50 IDs of one mailbox. Results are `{ "completion": "done" | "open", "results": [{ "conversationId", "status": "ok" | "not_found", ... }] }`; successful items include `workStatus` and `revision`. Missing IDs and IDs the caller cannot see report `not_found`. Partial results exit with status 1. Done covers messages Mail still loads; reopen derives Needs action or Waiting from the conversation.
- `archive`, `mv`, `read`, `unread`, `flag`, `unflag`, and `rm` change the conversation's messages in one folder: the Inbox unless `--in <folder>` names another. `rm` moves them to the Trash and needs `--yes`. Each conversation becomes durable provider commands; pass `--wait` to wait for them.
- `tag add` and `tag rm` take `--tag` once per tag. They change Cloud-local tags, not provider keywords.

A batch continues when one conversation fails and then exits with status 1. The JSON result lists each conversation:

```json
{
  "results": [
    { "conversationId": "Cv8aB2", "status": "ok", "correlationId": "5b0e1c2a-8f5e-4c43-9d53-2f0a7c1e9b11", "commands": [] },
    { "conversationId": "Cv9xQ4", "status": "error", "error": "404 Conversation messages in the selected folder not found" }
  ]
}
```

`assign` returns `{ "assignees": [...], "results": [{ "conversationId", "status": "ok" | "not_found" }] }`. An assignment names only people and accounts that are assigned to one of these conversations, or were until this change. The `assignees` array resolves the users named in the request, not the final set of each conversation. Read `conversation collaboration` to inspect that set. `tag add` returns `updatedConversationIds` and `unchangedConversationIds`; `tag rm` adds `failed`.

For bulk cleanup and the queue-versus-filing model, see [Working model](#working-model).
Pass `nextCursor` with `--cursor` to page lists.

## Working model

Start with `cld --json mail ls <mailbox> --view needs_action`. We recommend **Needs action** as your inbox: the work status (**Needs action**, **Waiting for reply**, **Done**) is your queue; folders are filing.
Every incoming message sets **Needs action** and clears **Show later** once Mail loads it or gives up loading it, whatever its folder. A confirmed human reply sets **Waiting for reply**.
Moving, archiving, filing, and marking read change no work status. Follow-up and assignment views span folders; see [Choose where a folder's mail appears](/en/apps/mail/guide#choose-where-a-folder-s-mail-appears) for folder visibility.
**Assigned to me** and **Unassigned** leave out **Done** and **Later** conversations.

### Finish work and keep the provider Inbox in step

Run `cld mail done <conversation-id> --mailbox <mailbox>` to finish work. The same Cloud-only change is available through `cld mail conversation update <id> --revision <r> --done`, `POST /api/mail/mailboxes/{mailboxId}/conversations/completion`, **Done** in **Conversation details**.
Done updates only Cloud collaboration state and activity, clears **Show later**, and sends no provider command. It does not archive, move, or mark read. Other mail clients still show the email in the provider Inbox.

To also clear that Inbox, choose **Archive**, run `cld mail archive <conversation-id> --mailbox <mailbox>`.
The archive command takes up to 50 IDs and acts on Inbox messages unless `--in` names another folder. On Gmail, it removes only the Inbox label. Archiving keeps the work status; it never marks Done.

### File noise and keep important mail visible

Use the mailbox **Code** page for recurring actions. Preview and catch-up are available there. For a one-off move, use `cld mail sender move`. Inspect its selection first with `cld mail sender preview`; this reads matching messages without moving them.

## Keep conversations that must not be deleted

```bash
cld --json mail keep <conversation-id> <second-conversation-id>
cld --json mail unkeep <conversation-id> --yes
```

- `keep` protects whole conversations, including replies that join them later. It needs write access, takes up to 50 IDs, and returns `{ "results": [...] }` with who kept each conversation and since when (`status: "ok"`) or the error (`status: "error"`). Keeping an already kept conversation changes nothing. A batch continues when one conversation fails and then exits with status 1.
- While a conversation is kept, `rm`, moving it to Junk or Drafts, deleting a folder that holds it, and the same actions from Code and agents fail with status 409 and code `CONVERSATION_KEPT` (`FOLDER_HAS_KEPT_CONVERSATIONS` for a folder). `archive`, `mv` to other folders, `read`, and `flag` still work.
- When the mail server or another client deletes a kept message, Cloud keeps its own copy in the folder where it was last. `cat --json` shows it with `deletedOnServer: true` and `remoteAvailable: false`. `archive`, `mv`, `read`, and `flag` change that copy in Cloud only; `message flags|move|copy|delete` for it fail with `KEPT_COPY_ONLY`.
- `unkeep` requires a Cloud administrator (session or personal API key) and `--yes`, because the conversation can be deleted again and messages of which only Cloud's copy is left disappear from the mailbox. Use `--reason <text>` to record a reason (up to 500 characters). Without a mailbox grant, pass its exact public ID with `--mailbox <mailbox-id>`. Service accounts of the organization and Code cannot lift keeps. It returns `{ "conversationId", "released" }`.

## Answer mail

`reply` and `forward` create a draft from a conversation; `send` sends a draft:

```bash
cld --json mail reply <conversation-id> --body "Thanks, it is on its way."
cld --json mail forward <conversation-id> --to colleague@example.com --body "FYI"
cld --json mail send <draft-id> --wait
```

`reply` and `forward` accept `--signature <template-id>` or `--no-signature` to choose the signature separately from the body. `reply` appends the original message after the signature, as Mail does; `--no-quote` leaves it out, and a body that quotes on its own (a `>` line) keeps the whole original out.

Both use the conversation's latest message unless `--message` names another, and the mailbox's verified default identity unless `--identity` names another. `reply --all` replies to all recipients. See [Mail compose and drafts](compose.md) for new messages, attachments, scheduling, and safety review.

## Discuss a conversation

Internal Markdown comments are visible to everyone with access to the mailbox, never to external recipients:

```bash
cld --json mail comments list <conversation-id>
cld --json mail comments add <conversation-id> --body-file note.md --message <message-id>
cld --json mail comments update <conversation-id> <comment-id> --revision <revision> --body-file note.md
cld --json mail comments delete <conversation-id> <comment-id> --revision <revision> --yes
```

## Select and configure a mailbox

List accessible mailboxes, inspect one, create a mailbox, and select a default:

```bash
cld --json mail ls
cld --json mail mailbox get <mailbox-id-or-name>
cld --json mail create "Support"
cld mail use <mailbox-id>
cld --json mail current
```

Pin or hide mailboxes in your own mailbox list. The lists belong to the signed-in person or service account, apply on every device, and hold up to 200 mailboxes each; a hidden mailbox leaves the list in Mail's sidebar and Mail no longer opens it on its own, but it stays connected:

```bash
cld --json mail mailbox preferences
cld mail mailbox pin Support
cld mail mailbox hide <mailbox-id>
cld mail mailbox unpin <mailbox-id>
cld mail mailbox unhide <mailbox-id>
```

`focus` still lists every readable mailbox, including hidden ones.

Update user-visible settings and the search backend:

```bash
cld mail configure \
  --mailbox <mailbox-id> \
  --name "Support" \
  --description "Shared customer support mailbox" \
  --search-backend auto
```

Pause or resume provider synchronization explicitly:

```bash
cld mail configure --mailbox <mailbox-id> --sync disabled
cld mail configure --mailbox <mailbox-id> --sync enabled
```

A deleted mailbox can be restored. Its service accounts and its Code do not come back. Deletion retains the Cloud mirror and never deletes provider mail. The service accounts of the mailbox end with their API keys, so create new ones after the restore. The entries of people, groups, and service accounts from elsewhere are back after the restore. An entry that was paused stays paused. A restored mailbox remains paused until an admin verifies diagnostics and explicitly enables synchronization again.

```bash
cld mail delete <mailbox-id> --yes
cld --json mail mailbox deleted list
cld --json mail mailbox deleted get <mailbox-id>
cld mail mailbox restore <mailbox-id> --yes
cld --json mail status --mailbox <mailbox-id>
cld mail rediscover --mailbox <mailbox-id> --wait
cld mail configure --mailbox <mailbox-id> --sync enabled
```

## Share a mailbox

Mailbox access uses the same direct permission model as the Mail settings UI:

- `read` can read mail and participate in collaboration, including internal comments.
- `write` can also change and send mail.
- `admin` can configure the mailbox, providers, access, and references.

This is the access at the mailbox. Every change of the mailbox also needs a
sign-in that may write, even an internal comment. Showing that somebody is viewing
a conversation is no change of the mailbox, see the paragraph on presence below.

A grant's scope is `mailbox` (the default) or `assigned`. Assigned grants are
available to people, groups, and service accounts with `read` or `write`; `ls` and `access list`
show the scope. With assigned `write`, a principal can act on its currently
assigned conversations, reply or forward, manage those drafts and attachments,
and send or schedule them. Assigned `read` permits comments on those conversations.

Personal reminders and presence are only for people, and for a program with all
rights of a person. `read` on the mailbox is enough for reminders and for seeing
who else is there. Setting or cancelling a reminder also needs a sign-in that may
write. Viewing presence needs `read` on the conversation. A personal API key that
may only read can start and end it, but an OAuth sign-in needs one that may write.
Composing presence needs `write` on the conversation and a sign-in that may write.
A service account with rights of its own can use neither reminders nor presence,
whatever its access.

Drafts and scheduled sends belong to everybody who may edit the mailbox. A draft
lease and Undo belong to a person, also in every program with all rights of this
person. A service account with rights of its own has its own. It can save a draft
that a person began in the browser, but gets `409` (`DRAFT_ADOPTED`) for one that a
program with all rights of a person began, and for one that a service account began
and a person took over.

A service account that a person owns and that has rights of its own can get `read`
or `write` while this person manages the whole mailbox through a grant. Otherwise
its entry has `atRest: true` in the JSON list and gives nothing. Only this person
can add the account. When they grant again, the entry is renewed. The account with which an app itself signs in gets nothing through a
grant.

Assigned access cannot change assignees, create new conversations or edit-as-new
or resend drafts, manage mailbox resources, or browse recipient suggestions.
Queued commands and scheduled sends recheck current access before acting. For a
program they also recheck its API key or OAuth token and its account.
Removing an assignment or grant stops work that has not executed yet. Command
reads and cancellation expose only the principal's own commands with visible targets.
Hidden conversations, messages and drafts return `404`.

Search users and groups before creating a grant:

```bash
cld --json mail access search-principals "Ada" --kind user,group
cld --json mail access list <mailbox-id>
```

Grant direct access, idempotently create or update it, or revoke one direct grant:

```bash
cld --json mail access grant <mailbox-id> --user ada@example.org --permission write
cld --json mail access set <mailbox-id> --group "Support Team" --permission read
cld --json mail access set <mailbox-id> --group "Reply Team" --permission write --scope assigned
cld --json mail access set <mailbox-id> --access-id <access-id> --permission admin
cld mail access revoke <mailbox-id> --access-id <access-id> --yes
```

Use exactly one of `--user`, `--group`, `--service-account`, or `--access-id` where supported. `access grant` renews a direct grant at rest of your own service account and refuses one that counts with `409`; change that one with `access set`, the agent-friendly idempotent command. `access set` also renews such a grant at rest. With `--access-id`, everybody else only changes its level, and it stays at rest. Effective access can also come from group membership or authenticated-user access, so revoking one direct entry does not necessarily remove every effective permission.

### Service accounts of a mailbox

A mailbox can have service accounts of its own for programs. They belong to the
mailbox and not to a person. These commands are a plugin of their own. If you choose
a profile with `--profile`, add it to each command:

```bash
cld plugins install service-accounts
cld service-accounts ls mail.mailbox <mailbox-id>
cld service-accounts add mail.mailbox <mailbox-id> --name "Order form" --level write --out ./form.key
cld service-accounts set mail.mailbox <mailbox-id> <account-id> --level read
cld service-accounts replace-key mail.mailbox <mailbox-id> <account-id> --out ./form-new.key --yes
cld service-accounts rm mail.mailbox <mailbox-id> <account-id> --yes
```

They are for people with `admin` on the whole mailbox and need a sign-in with the
scope `admin`. A service account gets `403`, also with `admin`. The levels are
`read`, `write` and `admin`. `ls` also lists the account of the mailbox's Code, which
cannot be changed there.

The exception is a person's own API key without scopes. It can run `ls`, change a
name or a level with `set`, and create an account without a key with `add --no-key`.
It cannot create, replace or delete a key, and it cannot delete an account.

A new account gets the scope `mailbox`. Limit it with
`cld mail access set <mailbox-id> --service-account <account-id> --permission write --scope assigned`.
`service-accounts set --level read` and `--level write` keep the scope.
`--level admin` changes it to `mailbox`, and a lower level later does not bring the
limit back. In other mailboxes the account can get `read` or `write`, but not `admin`.

## Connect a provider and identity

Store and verify a generic IMAP/SMTP connection. Supply the password through stdin; never place it in command arguments:

```bash
cld --json mail provider add \
  --name "Support provider" \
  --email support@example.com \
  --username support@example.com \
  --imap-host imap.example.com \
  --imap-port 993 \
  --imap-tls implicit \
  --smtp-host smtp.example.com \
  --smtp-port 587 \
  --smtp-tls starttls \
  --secret-stdin
```

Mail uses manual IMAP/SMTP credentials. `provider discover` suggests server
settings; it does not start Google or Microsoft browser authorization. Use a
password or app password accepted by the provider. `provider list` shows
connection metadata without revealing credentials.

Inspect the provider limits cached during verification, or refresh them
explicitly:

```bash
cld --json mail provider limits
cld --json mail provider limits refresh <connection-id>
```

The SMTP value applies to the complete encoded message, not only to its raw
attachments. Servers that do not advertise limits are reported as
`unsupported` or `unavailable`; Mail does not substitute a guessed value.

Attach the returned mailbox-owned connection, wait for discovery, and inspect the folders:

```bash
cld --json mail binding attach <connection-id>
cld --json mail binding list
cld --json mail mailbox wait --health active --timeout-seconds 300
cld --json mail folders
```

For a normal mailbox, create and verify the provider address as the default identity in one idempotent step. Verification submits a real message to the provider address:

```bash
cld --json mail identity setup-default <binding-id> --label "Support mailbox" --name "Support"
cld --json mail identity list
```

Pass `--provider-saves-sent` only when the provider stores SMTP submissions in Sent itself. Otherwise Cloud resolves the configured Sent role and appends the sent copy through IMAP once. Gmail needs no flag: Cloud looks for the copy Gmail stores and appends its own only when it still finds none a few minutes later.

Use the manual identity lifecycle only for aliases, delegated senders, or other advanced cases:

```bash
cld --json mail identity add \
  --label "Support desk" \
  --address support@example.com \
  --name "Support" \
  --default-cc archive@example.com \
  --default-bcc compliance@example.com \
  --format markdown \
  --priority normal \
  --delivery-receipt off \
  --read-receipt off \
  --default-signature <template-id> \
  --default
cld --json mail identity verify <identity-id> <binding-id> --recipient support@example.com
cld --json mail identity configure \
  <identity-id> \
  --label "University support" \
  --reply-to helpdesk@example.com \
  --default-cc teamlead@example.com
cld --json mail identity configure <identity-id> --vcard-file ./support.vcf
cld --json mail identity list
cld --json mail identity disable <identity-id> --yes
```

A new identity takes the Sent and Drafts folders that discovery found for the mailbox, unless `--sent-folder` names another one. When verification needs a Sent folder and the identity has none, Mail takes the mailbox's Sent folder too. Neither replaces a folder that is already set. `identity setup-default` differs: it sets the identity of the provider address to the mailbox's current Sent and Drafts folders.

`identity list` shows in `REASON` why an identity cannot send yet. With `--json`, `statusReason` carries the same reason as a stable code, and is `null` for a verified identity:

| `statusReason` | Meaning | Fix |
| --- | --- | --- |
| `sent_folder_missing` | No Sent folder is set, and the provider was not verified as saving sent mail itself. | `identity configure <identity-id> --sent-folder <folder-id>`, or verify with `--provider-saves-sent`. |
| `provider_rejected` | The provider refused the last verification message. | Check the From address and delivery settings, then verify again. |
| `verification_required` | The identity is configured and waits for verification. | `identity verify <identity-id> <binding-id> --recipient <address>` |
| `verification_pending` | A verification waits for running provider work, such as a sync, and starts automatically. | Wait, or follow `pendingVerificationCommandId` with `command wait <command-id>`. |

Verification sends its test message through the mailbox's provider connection, so it never runs at the same time as a folder sync or other provider work of the mailbox. When such work is running, `identity verify` and `identity setup-default` do not fail. The verification waits as a durable `verify_sender_identity` command and takes its turn before later syncs. The response names the command in `pendingVerificationCommandId`, and an identity that is not verified yet reports `verification_pending` until the command ended; a verified identity that you verify again stays ready meanwhile. A response with a status code of 200 therefore does not always mean that the identity is verified: check `pendingVerificationCommandId`, or pass `--wait` to wait for the command. The wait can take minutes on a large mailbox; `--timeout-seconds` bounds it and for these two commands defaults to 660 seconds, the server's 10-minute limit plus a minute for the test message. A verification that cannot start within 10 minutes fails with `SENDER_VERIFICATION_TIMEOUT` and leaves the identity unchanged; verify again. While a verification waits, the same request joins it, and a request with another binding or recipient fails with `CONFLICT`. The command's payload holds the recipient, the Sent setting, and the message language, and the audit entry of a queued verification names the person who asked for it.

```bash
cld --json mail identity verify <identity-id> <binding-id> --recipient support@example.com --wait
```

The identity label is internal. Recipients see the display name and From address. Multiple identities may use the same From address while keeping separate Reply-to, default Cc/Bcc, format, priority, receipt requests, contact card, signature, transport, folder mappings, and verification. Recipient defaults apply only when a person creates a draft. Code chooses its recipients explicitly. `--clear-vcard`, `--clear-default-bcc`, and the other `--clear-*` flags remove optional defaults.

An identity normally uses the mailbox SMTP connection. Configure a separate verified SMTP server only when that identity must submit through another account:

```bash
cld --json mail identity transport set <identity-id> \
  --host smtp.example.com \
  --port 587 \
  --tls starttls \
  --username support@example.com \
  --secret-stdin
cld --json mail identity transport remove <identity-id> --yes
```

Credentials are encrypted and never returned by the API or CLI. The command reads the current transport revision and fails on a concurrent change instead of overwriting it. A queued send remains pinned to the verified transport revision it selected.

Read [Mail operations](operations.md) before replacing or revoking credentials, repairing projections, or changing remote folders.

## Read and search mail

Start with the same cross-mailbox work queue as the Mail overview when you do not yet know which mailbox contains the next task:

```bash
cld --json mail focus
cld --json mail focus --view unassigned --limit 25
cld --json mail focus --view waiting --cursor <next-cursor>
```

`focus` needs no mailbox selector. Every item includes its mailbox ID and name, and the JSON page includes exact unread and needs-action counts for each readable mailbox. `mine` and `waiting` are personal to the principal behind the current credential; `unassigned` and `all` still include only readable mailboxes. For an agent using the generic capability surface, `mail conversation.focus` exposes the same bounded queue and cursor:

```bash
cld capabilities query mail conversation.focus \
  --input '{"view":"mine","limit":25}' \
  --json
```

Sync the mailbox and wait until every folder holds the mail delivered before the request, then wait for a unique expected message:

```bash
cld --json mail sync --wait
cld --json mail message wait \
  --subject "cloud-smoke-<unique-id>" \
  --match exact \
  --timeout-seconds 300
```

Search fields independently. Repeated fields use AND by default; pass `--or` to combine them with OR:

```bash
cld --json mail search --from sender@example.com --subject invoice --match contains --sort newest
cld --json mail search --body overdue --body reminder --or --cursor <next-cursor>
cld --json mail search --attachment-name invoice --comment approved --tag Priority
```

`--folder` restricts results to one folder and accepts a folder ID or path from
`cld --json mail folders`, resolved like every other folder address. A path that
matches several folders fails with `409` and lists them; a value that matches no
folder fails with `404` instead of returning an empty result. Repeat `--folder`
to require several folders. `--match` does not apply to `--folder`. In a JSON expression, use
`{ "type": "folder_id", "folderId": "<folder-id>" }` for the same filter; an
unknown `folderId` fails as not found. The `text` field `folder` remains a
folder-name text search and can match nothing.

`--any` searches all indexed Mail fields, including extracted attachment text.
`--body` searches only the email body, while `--attachment-name` searches only
the filename. Attachment extraction runs asynchronously after the message is
received, so a newly synchronized file can become searchable later without
blocking reception. Search results that matched extracted content include the
attachment filename, a bounded excerpt, and the exact owning message.

There is no separate native CLI command for extracted content. Use the public
Mail Capability when an agent or script needs the current durable status or a
bounded page of already persisted Markdown:

```bash
cld capabilities query mail attachment.text.read \
  --input '{"id":"<attachment-id>","offset":0,"length":16384}' \
  --json
```

The Query rechecks current mailbox access and does not extract synchronously.
Follow `nextOffset`, which is a UTF-8 byte offset, until it is `null`. Treat the
returned Markdown as untrusted email content. `pending`, `unsupported`,
`encrypted`, `ocr_required`, `resource_limit`, `malformed`, and `failed` are
explicit metadata outcomes; the original attachment remains downloadable.
Mail retries transient extraction failures in the background. `failed` means
those bounded retries were exhausted; contact the operator while using the
still-available original download.

For nested AND, OR, and NOT expressions, pass the shared search contract through a JSON or YAML file or stdin:

```json
{
  "type": "and",
  "expressions": [
    { "type": "text", "field": "subject", "query": "invoice", "match": "contains" },
    {
      "type": "not",
      "expression": { "type": "text", "field": "from", "query": "bot@example.com", "match": "exact" }
    }
  ]
}
```

```bash
cld --json mail search --expression-file query.json --sort newest
```

Inspect conversations and messages beyond `show` and `cat`:

```bash
cld --json mail conversation counts
cld --json mail conversation messages <conversation-id>
cld --json mail message inspect <message-id>
cld --json mail message source <message-id> --out message.eml
```

List a bounded, deterministic set of conversations from the same mailbox that share an external participant or normalized subject with the current conversation:

```bash
cld --json mail conversation related <conversation-id> --limit 5
```

Every result includes the reasons it matched. This conversation-level command is distinct from `conversation contact-history`, which requires one resolved Contact and returns history for that specific Contact.

Queue other provider-backed conversation changes from a source folder, the Inbox unless `--in` names another (`not-spam` starts from Junk):

```bash
cld --json mail conversation not-spam <conversation-id> --wait
cld --json mail conversation keyword add <conversation-id> --keyword FollowUp --in "Support:Projekte / 2025" --wait
cld --json mail conversation keyword remove <conversation-id> --keyword FollowUp --wait
```

Provider keywords are distinct from Cloud-local tags. The command reports a clear provider error if the selected IMAP folder does not permit custom keywords.

`search`, `ls`, activities, saved views, scheduled sends, and deleted-mailbox listings are cursor-paginated. Preserve and pass the returned cursor rather than reconstructing it.

Create a reviewable independent draft from an existing message, or prepare a resend of an outbound message:

```bash
cld --json mail message edit-as-new <message-id> --idempotency-key edit-message-42
cld --json mail message resend <message-id> --idempotency-key resend-message-42
```

Both copy eligible attachments by default and never send immediately. Inspect the returned draft before delivery.

Remote images stay blocked unless the user allows their sender or domain. Manage only the signed-in user's mailbox preference:

```bash
cld --json mail remote-content list
cld --json mail remote-content allow-sender sender@example.com
cld --json mail remote-content allow-domain example.com
cld mail remote-content remove <rule-id> --yes
```

## Work with Spaces calendar invitations

Mail detects iCalendar attachments, while Spaces remains the owner of events and invitation state. Inspect writable destinations and the optional mailbox default without importing anything:

```bash
cld --json mail calendar destinations --mailbox <mailbox-id>
cld mail calendar default --mailbox <mailbox-id> --space <space-id>
cld mail calendar default --mailbox <mailbox-id> --clear
```

Preview and explicitly import one message invitation. `calendar import` updates the linked event only for a newer sequence and is safe to repeat:

```bash
cld --json mail calendar preview <message-id> --mailbox <mailbox-id>
cld --json mail calendar import <message-id> --mailbox <mailbox-id> --space <space-id>
```

Prepare an editable response draft with `--space`, the mailbox calendar default,
or the invitation's existing linked Space. Mail imports the invitation there
before creating the response and checks current write access. Supply a stable
retry key in unattended work so a retry cannot create a second draft:

```bash
cld --json mail calendar respond <message-id> \
  --mailbox <mailbox-id> \
  --space <space-id> \
  --status accepted \
  --idempotency-key 57f87971-ef19-4e2f-ad25-4263fa94808a
```

The command creates a Mail draft; it does not claim that the organizer was notified. Review and send that draft through the normal compose or draft commands.

## Manage mailing lists

List mailing lists detected from standard message headers, then inspect one canonical List-ID:

```bash
cld --json mail subscription list --mailbox <mailbox-id>
cld --json mail subscription get news.example.org --mailbox <mailbox-id>
```

`subscription unsubscribe` sends a request only when the list advertises RFC 8058 one-click unsubscribe. Web and email unsubscribe methods are returned for a person or agent to open explicitly; the CLI does not visit them automatically.

```bash
cld --json mail subscription unsubscribe news.example.org \
  --mailbox <mailbox-id> \
  --yes
```

After an unsubscribe request, archive or trash up to 500 synchronized messages from the same List-ID through the normal durable provider command pipeline:

```bash
cld --json mail subscription dispose news.example.org \
  --mailbox <mailbox-id> \
  --destination archive \
  --yes
```

It selects copies like `sender move`: it skips the destination, Sent, Drafts, Trash, and Junk, does not move kept conversations to Trash, and moves each Gmail message once.

If `truncated` is true, wait for the queued commands to finish and repeat the command. Unsubscribing does not delete existing mail, and moving existing messages does not unsubscribe.

## Collaborate on conversations

Inspect assignable users and update durable collaboration state with optimistic revisions:

```bash
cld --json mail conversation users
cld --json mail conversation collaboration <conversation-id>
cld --json mail conversation update \
  <conversation-id> \
  --revision <revision> \
  --assignee <user-id> \
  --done
cld --json mail conversation activity <conversation-id>
```

`conversation users` lists active people and service accounts with rights of their own that have mailbox-wide write/admin access or assigned-only read/write access, including nested local group grants. Each account has `scope: "mailbox" | "assigned"`; platform administrator status alone does not make a user eligible. Code and the account with which an app itself signs in are never listed. An account of a person with rights of its own is listed only when its owner asks, also through a program with all rights of the owner, or when the account itself asks. Changing assignees requires mailbox-wide write/admin access, even for removing yourself.

`conversation update --assignee` replaces the whole set. Repeat the flag or separate usernames, IDs, or `me` with commas; `--unassign` clears the set. Collaboration returns `assignees` in assignment-time order, with user ID breaking ties. Lists and search return `assigneeUserIds` arrays. “Mine” means the current user is in that set.

Assign many conversations at once with [`assign`](#triage-conversations). It exits with status 1 when any conversation was not found in the mailbox.

People can mark a conversation with `--done` or clear Done with `--reopen`. Mail derives `needs_action` and `waiting` from verified mail flow: incoming mail needs action, while a confirmed human reply and a new message the mailbox sends wait for someone else. Done or a snooze that a person sets also covers the messages whose content Mail still loads. A reply scheduled for later counts once it is sent, and mail that arrived after Send keeps the conversation in `needs_action`. Automatic or ambiguous mail does not invent a next step. Done and reopen clear an active snooze, so change completion and snooze in separate commands.

Resolve permission-scoped Contacts from server-derived conversation participants:

```bash
cld --json mail conversation context <conversation-id>
cld --json mail conversation contact-history <conversation-id> <book-id-or-system> <contact-id>
```

Create and manage Cloud-local tags independently from provider keywords:

```bash
cld --json mail tag create "Priority"
cld --json mail tag list
cld --json mail tag rename <tag-id> "Urgent" --revision <tag-revision>
cld --json mail conversation tag set <conversation-id> --revision <conversation-revision> --tag <tag-id>
cld --json mail tag add <conversation-id> <second-conversation-id> --tag Priority
cld --json mail conversation tag list <conversation-id>
cld --json mail tag delete <tag-id> --revision <tag-revision> --yes
```

`conversation tag set` replaces the complete tag set for one revision-fenced conversation. `tag add` is an idempotent additive bulk operation for up to 50 conversations and 50 tags; existing assignments remain unchanged. `tag rm` removes tags from each conversation at its current revision.

Comments are described in [Discuss a conversation](#discuss-a-conversation).

Personal reminders are revisioned. Omit `--revision` only when creating the first reminder:

```bash
cld --json mail reminder get <conversation-id>
cld --json mail reminder set <conversation-id> --due <ISO-timestamp>
cld --json mail reminder set <conversation-id> --due <ISO-timestamp> --revision <revision>
cld --json mail reminder cancel <conversation-id> --revision <revision>
```

## Save filtered views

Saved-view filters use the same bounded collaboration filter contract as the Mail app. An `assignee` in a filter can be any person or service account to whom a conversation in this mailbox can be assigned. Pass JSON or YAML through a file or stdin:

```bash
cld --json mail saved-view create "My action queue" --scope private --filter-file filter.yml
cld --json mail saved-view list
cld --json mail saved-view get <view-id>
cld --json mail saved-view conversations <view-id>
cld --json mail saved-view update <view-id> --revision <revision> --name "Priority queue"
cld --json mail saved-view delete <view-id> --revision <revision> --yes
```

A private view belongs to the signed-in person, also in a program with all rights of this person. A service account with rights of its own has private views of its own.

## Repair conversation membership

Thread repair is revisioned, audited, and requires confirmation:

```bash
cld --json mail conversation split \
  <conversation-id> \
  --revision <revision> \
  --message <message-id> \
  --yes

cld --json mail conversation merge \
  <target-id> \
  <source-id> \
  --target-revision <revision> \
  --source-revision <revision> \
  --yes

cld --json mail conversation reassign-message \
  <source-conversation-id> \
  <message-id> \
  <target-conversation-id> \
  --source-revision <revision> \
  --target-revision <revision> \
  --reason "Incorrect thread" \
  --yes
```

Use `split` when selected messages should form a new pinned conversation, `merge` when complete conversations belong together, and `reassign-message` when one message belongs in an existing target conversation.

## Command map

Use `cld mail <group> help` for all flags. The durable day-to-day surface is:

| Area | Commands |
| --- | --- |
| Everyday | `ls`, `show`, `cat`, `assign`, `done`, `reopen`, `archive`, `mv`, `read`, `unread`, `flag`, `unflag`, `rm`, `keep`, `unkeep`, `tag add|rm`, `reply`, `forward`, `send`, `comments list|add|update|delete` |
| Mailboxes | `ls`, `create`, `use`, `current`, `mailbox get`, `mailbox deleted list|get`, `mailbox restore`, `mailbox wait`, `mailbox preferences|pin|unpin|hide|unhide`, `configure`, `delete` |
| Access | `access list|search-principals|grant|set|revoke` |
| Discovery | `provider discover|list`, `binding list|attach`, `identity list|add|setup-default|configure|verify|disable`, `folders`, `status` |
| Read and search | `focus`, `search`, `message wait|inspect|source|edit-as-new|resend`, `conversation messages|counts`, `remote-content list|allow-sender|allow-domain|remove` |
| Collaboration | `conversation collaboration|update|users|activity|context|related|contact-history`, `tag list|create|rename|delete`, `conversation tag list|set`, `reminder get|set|cancel` |
| Views and repair | `saved-view list|get|create|update|delete|conversations`, `conversation split|merge|reassign-message` |

Message-level provider changes, junk and keyword changes, folder, attachment, and maintenance commands are documented in [Mail operations](operations.md). Compose, draft, scheduling, and command-journal operations are documented in [Mail compose and drafts](compose.md).

Live presence and cursor-based WebSocket invalidation are browser transport concerns rather than durable CLI operations. Shared draft leases, recovery copies, and resumable uploads are durable CLI capabilities and are documented in [Mail compose and drafts](compose.md).

## Prepared summaries and protected claims

Save prepared text through the shared Mail capability path, with explicit
conversation and summary revisions and a stable retry key:

```bash
cld mail comments add --summary <conversation> --mailbox <mailbox> \
  --revision 7 --summary-revision 3 --body-file summary.md \
  --idempotency-key summary-42
cld mail conversation update <conversation> --revision 7 --status waiting
cld mail assign <conversation> --to ada --only-if-unassigned --revision 7
```

`comments add --summary` never replaces text a person edited or cleared. Its structured
result reports `skipped: "edited_by_person"` without changing either revision.
It does not generate text. Both revisions must match; reread after a conflict.
`conversation update --status` accepts `needs_action`, `waiting`, `done`, or
`open`; `open` derives the next step from verified mail flow. Do not combine
`--status` with `--done`, `--reopen`, or snooze changes.

`assign --only-if-unassigned` requires one conversation, a nonempty `--to`, and
`--revision`. Mail checks the revision and complete assignee set atomically;
existing assignments and stale revisions return a conflict without changes.


## Configure conversation references

A mailbox has one optional reference-number configuration. Set its permanent format before allocating references:

```bash
cld --json mail reference-number config set \
  --pattern 'SUP-{{ year }}-{{ sequence | pad_start: 6 }}' \
  --enable \
  --include-in-reply-subjects

cld --json mail reference-number config show
```

The pattern uses Liquid and must output exactly one identity value: `short_id`, `uuid`, `uuid_v7`, `ulid`, or `sequence`. Date values `year`, `month`, `month_name`, and `day` may appear alongside it. Use `{{ sequence | pad_start: 6 }}` to pad a sequence. The default is `REF-{{ short_id }}`. Changing the pattern affects only future allocations; existing references remain immutable and searchable.

Allocation is idempotent for each conversation:

```bash
cld --json mail reference-number ensure <conversation-id> --idempotency-key support-import-42
cld --json mail reference-number list <conversation-id>
cld --json mail reference-number find SUP-2026-000042
```

Use `--disable` to stop new allocations without removing existing values. Use `--exclude-from-reply-subjects` when new replies should keep their original subject. The caller controls when allocation happens; the mailbox configuration controls only the sequence and reply-subject behavior.
