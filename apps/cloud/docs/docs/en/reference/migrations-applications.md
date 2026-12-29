---
title: Application migrations
navTitle: Application migrations
section: Reference
order: 1251
description: Apply the application migrations required by the deployed release.
tags: [deprecations, migrations, compatibility]
updated: 2026-12-29
---

# Application migrations

Continue from [Deprecations and migrations](/en/docs/reference/deprecations-and-migrations).

## The new Grids replaces the old Grids

Grids at `/app/grids` is the new Grids for everyone, and the
`grids.v2_preview` setting is removed. The old Grids is switched off without
a data migration: old bases, forms, documents, published apps and workflows
are not carried over, so export them before upgrading. Old addresses show one
"no longer available" page, the old API answers 404 with the code
`grids_v1_removed`, and `cld grids` keeps only `records`. The preview's
names lose their `v2`: its API moves from `/api/grids/v2` to `/api/grids`,
`grids.v2_base` becomes `grids.base`, and its capabilities, events and the
`grids.v2_base_bytes` setting drop the prefix too. Code made with the Grids
preview must be linked to its base again. See
[the operator note](/en/docs/operations/grids-cutover).

## Mail interface pilot removed

Mail uses UI v2 for everyone. The `mail.ui_v2_pilot` setting is removed;
Mail removes the retired stored override during startup without operator action. See
[Mail interface v2](/en/docs/operations/mail-ui-v2-pilot).

## In-app Help removed

In-app Help, its APIs and its Assistant tools are removed. Application authors must remove `help` from `defineApp()` and `app.start()`, remove Help imports and readers, and rebuild. Core setup now removes the unused `help.corpora` and `help.documents` tables and their empty schema after the one-release retention period. Old central Help links redirect to the application; app-local Help links return 404; see [the upgrade note](/en/docs/operations/in-app-help-removal).

## Pulse opens a base instead of its base list

`/app/pulse` no longer lists bases. It opens the base used last, else the
readable base that changed most recently. Only before the first base does it
show a page of its own, with **New base**.

- Old `/app/pulse?q=` links open a base the same way. The sidebar lists the
  first 50 bases; to find another one by name, use `GET /api/pulse/bases?q=`.
- A base in deletion stays in its administrators' sidebar under **Being
  deleted**. Its page shows the deletion's state and **Retry**.
- Scripts that read all bases keep using `GET /api/pulse/bases`.

## The Pulse base list returns one page

`GET /api/pulse/bases` returns at most 100 bases per request, newest change
first. Before, it returned every base the caller could read.

- To read further, page with `limit` (1 to 100, default 100) and `offset`. A
  page shorter than `limit` is the last one.
- To find a base by name or description, pass `q`.
- A `limit` above 100 answers `400`.

`cld pulse list` pages through all bases for you. A command that takes a base
by name searches for it with `q`.

## The Pulse source list returns one page

`GET /api/pulse/bases/:baseId/sources` returns at most 500 sources per
request, newest first. Before, it returned every source of the base.

- To read further, page with `limit` (1 to 500, default 500) and `offset`. A
  page shorter than `limit` is the last one.
- The order is stable while sources change state, so paging misses none and
  repeats none. A source added or removed between two pages shifts the next
  page by one; dedupe by `id`.
- To find sources by name, pass `q`.
- A `limit` above 500 answers `400`.

## The Venue list returns one page

`GET /api/venue/venues` returns at most 100 venues per request, newest first.
Before, it returned every venue the caller could read, ordered by name.

- To read further, page with `limit` (1 to 100, default 100) and `offset`. A
  page shorter than `limit` is the last one.
- The order is stable while venues are renamed or edited, so paging misses
  none and repeats none. A venue added or removed between two pages shifts
  the next page by one, so deduplicate by `id`.
- To find a venue by name or slug, pass `q`.
- A `limit` above 100 answers `400`.

The response keeps its shape, `{ "venues": [...] }`. `cld venue list` pages
through all venues for you. A command that takes a venue by name or slug
searches for it with `q`.

## Mail rules and automatic replies are retired

Guided incoming automations, YAML workflows, their timers, backfills and try
commands, and rule Undo/Redo are removed. `cld mail automation export` remains
available for frozen definitions; other `mail automation` and all `mail workflow`
commands are removed. Rule logs and run snapshots remain read-only. Ordinary
Mail commands, sends, drafts, contacts, tags, summaries, reference numbers and
provider sync remain supported, as do Grids and `@k2b/cloud/workflows`.

Export before upgrading, stop old workers, and drain or reconcile their provider
effects before deploying the cut. The new schema marker rejects older Mail
images. Automatic replies (out-of-office, office-hours and reference
acknowledgements) have no replacement. Ask Gustav to rebuild supported rules as
mailbox Code, then review, preview and activate it explicitly. See the
[Mail cutover guide](/en/docs/operations/mail-automation-upgrade).

## Spaces and Contacts Actions name their container

Move `spaceId` out of Spaces creation and calendar-import inputs into
`target: { type: "spaces.space", id: spaceId }`. All resource Actions require
that Space target, including changes to existing items and templates.

Contacts Actions require `target: { type: "contacts.book", id: bookId }`.
Remove `bookId` from `contact.create` input. For `contact.move`, pass the
source book as the target and the destination as
`refs: { targetBookId: { type: "contacts.book", id: destinationBookId } }`.
The contact-directory create contract uses the same book target.

Flat chat and MCP calls use `space` or `book` alongside domain fields;
`targetBookId` remains a flat destination argument for moves. Upgrade Mail
with the providers. See [capability targets](/en/docs/operations/capability-targets)
for rollout constraints and retained person-call behavior.

## Grids and Files capabilities name their container

Move capability container IDs from domain input to `target` and refresh cached
catalogs and schema hashes. Grids uses a base or table; Files uses a storage-root
entry. See [Grids and Files targets](/en/docs/operations/grids-files-capability-targets)
for the affected operations, flat tool fields, and deployment order.

## Mail capabilities name their mailbox

The coordinated Code migration intentionally changes Mail's mailbox-scoped
capability contract. For every Action and the mailbox-scoped Queries listed in
[Mail capability targets](/en/docs/platform/mail-capabilities#choose-the-query-shape),
move `input.mailboxId` to `target: { type: "mail.mailbox", id: mailboxId }`.
Keep the other domain fields in `input`. Refresh the live catalog and schema
hashes before reviewing or invoking these operations. Their local IDs stay the
same; deploy the platform, Mail, and capability callers together.

Chat and MCP tools remain flat, with `mailbox` naming the target. Canonical
readers, discovery and cross-mailbox Queries keep their inputs.
`draft.send.check` also keeps `{ mailboxId, draftId, expectedRevision }` for
outcome recovery. Mail's REST API, `cld mail`, mailbox selection, and compose
and send flows keep their behavior; no stored Mail data needs conversion.

## Notebooks page discussion moved to the discussion commands

`cld notebooks comments` now means comments on a passage of the text, with
replies and suggestions. The page discussion of a note moved to
`cld notebooks discussion` with unchanged flags and JSON output:

| Before | Now |
| --- | --- |
| `comments list <note>` | `discussion list <note>` |
| `comments add <note> --content …` | `discussion add <note> --content …` |
| `comments update <note> <id>` | `discussion update <note> <id>` |
| `comments delete <note> <id>` | `discussion delete <note> <id>` |

`comments add` without `--quote` fails and names `discussion add`. Scripts
that post page discussion entries must switch to `discussion`. Capability IDs
are unchanged: `notebooks.annotation.*` are the comments on the text, and
`notebooks.comment.*` is the page discussion.

## Only Cloud administrators stop keeping Mail conversations

Stopping a Mail conversation keep now requires a current Cloud administrator:
a person with the platform `admin` role, signed in or using their own personal
API key or OAuth token. People who manage the mailbox, the person who kept the
conversation, agents, standalone and resource-bound service accounts, and
workflows or automations running under a mandate get `403 FORBIDDEN` on every
path: the reader, `DELETE /api/mail/mailboxes/{mailboxId}/conversations/{conversationId}/keep`,
the `conversation.keep.release` capability, and `cld mail unkeep`. A Cloud
administrator needs no grant on the mailbox; on the command line, pass the
mailbox's public ID: `cld mail unkeep <conversation> --mailbox <mailbox-id> --yes`.
Keeping a conversation is unchanged. The release accepts an optional `reason` (at most 500 characters),
which the activity and the audit log record; refused attempts are audited too.
Cancelling a scheduled message no longer removes a kept conversation: the
conversation stays kept with Cloud's copy of the unsent message, which the
export marks with its delivery state.

**Admin → Mail → Kept** lists the kept conversations of every mailbox and lets
Cloud administrators read them, download them as JSON, and stop keeping them.
This is the only place where Cloud administrators read mailbox content without
a grant; every opening and download writes the audit events
`mail.conversation.keep.view` and `mail.conversation.keep.export`. The export
format is `cloud.mail.kept-conversations/v1` (`KeptConversationExportSchema`).
It carries headers, text, sanitized HTML, and attachment metadata, never
attachment bytes or raw MIME.

Operators: no migration or configuration is needed. Tell the people who
managed keeps before that only Cloud administrators can lift them now. Scripts
or workflows that called `cld mail unkeep` or the release capability with a
mailbox manager's credentials must move to a Cloud administrator.

## Weather city search uses Core geo

The standalone `geoService`, `geo`, `services.geo`, and their legacy
`GeoPlace`/`GeoService` server exports are removed. Applications use
`geoClient` from `@k2b/cloud/server` with current request credentials, or call
Core's address capabilities directly. `weather.city.search` is replaced by
Core `address.autocomplete` with `type: "city"` and `countryCode: "DE"`.
Autocomplete takes at least three characters and returns at most five
suggestions. Choose a suggestion and pass its coordinates to Weather for a forecast.

The [operations replacement table](/en/docs/operations/runtime-configuration#replace-the-legacy-weather-geo-configuration)
lists each removed API and setting. Operators configure the secret `geo.api_key`
and credit budgets in Core.
`weather.geo_url`, `GEO_ALLOWED_TARGETS`, and the development `geo` container
are removed. Existing saved locations and their coordinates remain valid.
Remove the old URL and allowlist from deployment configuration; stored legacy
setting rows are ignored. Core must be upgraded and configured before Weather
city searches can succeed. Upgrade Weather’s schema before its new code; the
additive `weather_locations.provenance` column retains the selected place’s
source. Coordinate-only locations keep an empty provenance value.

`GET /api/weather/geo/search` and `/api/weather/forecast/by-city` now require
sign-in and charge Core's geo budget. Coordinate-based forecasts stay public.
The public display labels the forecast with its weather station, avoiding a
paid anonymous reverse-geocode lookup. Server callers of
`weatherService.forecast.getByCityName` and `weatherService.location.city.list`
must pass `caller` credentials. The old `weatherService.location.city.get`
reverse lookup is removed; use `geoClient.reverse` in an authenticated request.

## Mail send requires a content fingerprint

`mail.draft.send` now requires `expectedContentHash`. This is a breaking input
change. Update HTTP, MCP, CLI and automation clients together with Mail.
Read `draft.send.review` under the same actor and copy its returned
`contentHash` into `expectedContentHash`, alongside the current draft revision
and any required safety approval. Browser, Mail CLI and built-in workflows
perform this preparation themselves. Built-in workflows resume already-issued
send commands, including commands created before this upgrade, under their
current execution authority and original inputs. Resuming an existing command
does not render or approve a new message.

The hash binds the effective text and HTML, sender, recipients, attachments and
generated MIME parts. It grants neither permission nor consent. Mail renders
once more in the final transaction and compares that exact snapshot before
writing its outbox. A change returns `SEND_CONTENT_CHANGED` (HTTP 409), rolls
back the command and outbox, and queues no message.

Open the draft, check it again, read a fresh fingerprint and explicitly approve
a new send attempt with a new idempotency key. There is no automatic retry or
new approval. If a signature uses the current time and keeps changing, edit it
before retrying. For an unknown network outcome, use the existing outcome check
and retry identity instead of treating it as this confirmed conflict.

## Mail safety review adds a missing-subject warning

Mail adds `missing_subject` to the warning ID enum returned by
`draft.send.review` and accepted by `draft.send.safetyApproval.warningIds`.
The approval array's `maxItems` increases from 6 to 7, as does the shared
complete message review's warning limit. Empty and whitespace-only
subjects trigger the warning, including replies and forwards whose subject was
cleared. `Re:` and `Fwd:` alone remain nonempty subjects.

This is a coordinated pre-1.0 contract change under the existing operation IDs.
Consumers that validate the output enum as a closed set must update their
schema before using the new Mail release. Refresh generated or frozen
manifests for these two operations. Pending calls bound to their previous
schema hashes must be prepared again.

For user-authored drafts, callers of `draft.send` must support confirming
`missing_subject` when sending without a subject. Use the existing safety
approval flow:

1. Read `draft.send.review` as the sending actor for the current draft revision
   and sender identity. Display its warnings for explicit acceptance.
2. Copy `contentHash` into `expectedContentHash`. After acceptance, pass
   `safetyApproval` with the review's `revision`, `fingerprint`, and all returned
   warning IDs in `warningIds`, including `missing_subject`.
3. If the draft or its review changes, read and present a fresh review before
   approving again. A stale fingerprint, revision, or incomplete warning set
   is rejected.

The browser composer and Mail CLI already copy all returned warning IDs. The
CLI asks callers to pass `--approve-safety` to accept the current warnings.
Mail-generated automatic replies and workflow drafts retain their existing
advisory treatment; this change adds no interactive approval to automations.
No database migration or per-warning setting is required.

## The Help panel reader moved to @k2b/cloud/ssr

Historical change. In-app Help has since been removed; see [the removal note](/en/docs/operations/in-app-help-removal).

## Contacts indexes missing email addresses and phone numbers

No operator action is required. Contacts builds indexes in the background and
counts email addresses and phone numbers for existing contacts in batches of
up to 500. Allow extra database I/O and disk space during the upgrade.
Contacts skips locked rows and retries unfinished work every minute. A restart
resumes the work. Filters check the original records until the counts are ready.

Database triggers keep the counts current, including writes from older replicas.
Changing an address or phone list adds work to the transaction. Updating the
counts alone leaves contact timestamps unchanged and sends no contact events.

## Contacts requires finished short IDs

Contacts creates `short_id` as a required column on books, contacts, tags, and
notes. It no longer assigns missing short IDs at startup, so startup no longer
does work that grows with data.

Every Cloud release from v0.7.0 through v0.45.0 finished the short IDs on its
first Contacts start. An installation that started Contacts on any of these
releases needs no action. The minimum direct upgrade source for Contacts is an
installation whose Contacts has started on Cloud v0.7.0 or later.

A database that never finished its short IDs, such as one upgraded straight
from the June 23, 2026 production baseline, is no longer a supported direct
upgrade source. Contacts refuses to start, points to this section, and leaves
the database unchanged. Start Contacts once on Cloud v0.45.0 until
`/_cloud/ready` answers ready, then upgrade to the current release.

## Help articles have kinds, next steps, key caps, and details

Historical change. In-app Help has since been removed; see [the removal note](/en/docs/operations/in-app-help-removal).

## Mail reference number commands moved

`reference` is reserved as the first argument of every `cld` module: it prints
the module's skill references. Mail's reference number commands therefore
moved from `cld mail reference …` to `cld mail reference-number config show`,
`config set`, `list`, `ensure`, and `find`, with unchanged flags and output.
`defineCliCommands()` now refuses a module that declares a top-level
`reference` command.

## Mail drafts keep the signature outside the body

Mail drafts now store a signature choice separately from the editable body.
Preview and delivery place it after the text; when the text sits above a quoted
reply or a forwarded message, the signature goes before that history. The
composer offers **Signature** in its action bar, including **No signature**;
switching the sender selects that sender's default. Draft copies in the
provider's Drafts folder contain only the body, without the signature.

Drafts and draft seeds no longer return `initialSignatureSource`. Use
`signatureTemplateId` instead: a signature template ID, or `null` for none.
On create, omitting it uses the sender's default; on update or patch, omitting
it keeps the current choice. Keep signatures out of the body. Compose
suggestions return snippets only, and render-snippet refuses signatures.

Existing drafts move recognized signatures out of the body when opened or
saved. Drafts that have not yet been saved again still send correctly. No
configuration change is needed; Mail adds one nullable column on its next
start. See
[Mail draft signatures](/en/docs/operations/deployment-requirements#mail-draft-signatures)
for the rollout.

## Studio source writes save one file per call

`code_write` no longer accepts a `files` array. Use
`code_write({id, expectedRevision, path, content, entry?})` for each source file,
one call at a time, passing the returned revision as the next `expectedRevision`.
A stale revision still returns `CONFLICT` without saving. Results add `lines`
beside `length` for every file; check that the line count matches what you
wrote.

Move `fromFile` imports to
`code_import({id, expectedRevision, files: [{path, fromFile}], entry?})`.
Imports remain atomic and require one fresh review for the batch. Ordinary
source writes require no approval. Stored source and recorded chat arguments
are unchanged. Operators must update Core and Assistant together; see
[Update Studio source writes](/en/docs/operations/studio-retirement).

## Mail conversations have several assignees

A Mail conversation can have up to 20 assignees, and a mailbox grant can cover
only the conversations assigned to a person. The single assignee fields are
gone without an alias; see
[Assign conversations and limit access to them](/en/apps/mail/guide#assign-conversations-and-limit-access-to-them).

| Before | Now |
| --- | --- |
| `assigneeUserId` on list items, search hits, and focus items | `assigneeUserIds`, an array in assignment order |
| `assigneeUserId` on `PATCH /api/mail/mailboxes/{mailboxId}/conversations/{conversationId}/collaboration` | `assigneeUserIds`, which replaces the whole set; `[]` clears it |
| `assigneeUserId` on `POST /api/mail/mailboxes/{mailboxId}/conversations/assign` | `assigneeUserIds` with `mode`: `add`, `remove`, or `replace`; `replace` with `[]` clears it |
| `assignee` in collaboration data and in the `conversation.read` capability | `assignees`, an array of users |
| `assignee` in the results of the `conversation.assign`, `conversation.snooze`, and `conversation.status.update` capabilities | `assignees`, an array of users |
| `assigneeUserId` in the `conversation.assign` and `conversation.assign.batch` capabilities | `assigneeUserIds` with `mode` |
| `expectedRevision` in the `conversation.assign` capability | Removed; `add` and `remove` change only the people they name |
| `assignee` in the `conversation.assign.batch` result | `assignees`, the users named in the request |
| Workflow data field `inputs.conversation.assigneeUserId` | `inputs.conversation.assigneeUserIds` |
| `cld mail assign --to` replaced the assignee | `--to` adds people; add `--replace` to replace them, use `--remove` to remove some |
| `cld mail conversation update --assignee` took one user | `--assignee` is repeatable or comma-separated and replaces all assignees; `--unassign` removes them all |

Update a third-party application or script that reads or sends the old fields
before it talks to the new Mail version. A request with `assigneeUserId` or,
in `conversation.assign`, `expectedRevision` fails validation, and a missing
`mode` fails too. These capabilities change under their existing IDs rather
than new ones, so update their callers together with Mail and refresh cached
capability schemas. Mailbox responses and the `mailbox.list` and
`mailbox.browse` capabilities gain `accessScope`, and access entries carry
`scope: "assigned"` for grants that cover only assigned conversations. Such a
grant allows replies in the assigned conversations but no new mail, so pick a
mailbox with `accessScope: "mailbox"` before you create new mail.

A saved workflow that refers to `inputs.conversation.assigneeUserId` keeps its
bound version, but the field no longer exists in its runs: a step that reads it
fails with an unavailable reference, and `exists` on it is false. Saving or
validating the workflow again reports a diagnostic for the unknown field. Replace it with `inputs.conversation.assigneeUserIds`,
for example `${{ inputs.conversation.assigneeUserIds.0 }}` for the first
assignee. The workflow action `assignConversation` keeps its `user` input and
accepts an eligible person or service account by exact name or UUID. It assigns
only when nobody is assigned; `null` leaves existing assignees in place.

Platform administrators without a mailbox grant no longer count as mailbox
users in Mail's background checks either: reminders and other conversation
notifications, workflow notices, viewing presence, saved views shared with
them, the person who authorized an incoming automation, and whether an
assignee can still work on a conversation all need a grant, as opening the
mailbox always did. An incoming automation that such an administrator
authorized pauses its Spaces authorization on its next run; give them a
mailbox grant with Write access and have them authorize it again. On upgrade,
Mail copies each existing assignment once; see
[Upgrade Mail to several assignees](/en/docs/operations/deployment-requirements#upgrade-mail-to-several-assignees).

## Applications can search their sent mail and read related apps' mail

This change is additive; existing calls behave as before. `mail.list` gains
the filters `q` (a case-insensitive substring of a recipient or the subject),
`recipient` (one exact address), `until`, and `apps`, and every `MailRecord`
now carries `appId`. Without `apps`, an application still reads only its own
mail. An application that declares the new platform permission `mail:read`
can read the mail of the applications an administrator chooses, through
`mail.readableApps()` and `filter.apps`, without their message text.
Applications that only declare `mail:read` can also call `mail.list`.

Operators decide in **Administration → Outgoing mail → Apps** or with
`cld admin outgoing-mail apps set-log-access`; nothing is shared until then.
On upgrade, Core adds a grant table and builds two search indexes on the send
log in the background, without delaying its start or new mail. Until they are
built, a search on a large log can stop after five seconds with `bad_input`. See
[Read other apps' mail](/en/docs/platform/outgoing-mail#read-other-apps-mail) and
[Let an app read other apps' mail](/en/docs/operations/outgoing-mail#let-an-app-read-other-apps-mail).

## Applications send mail through outgoing mail

Application authors replace app-owned SMTP settings and transports with `mail`
from `@k2b/cloud/services` and declare `platformPermissions: ["mail:send"]`.
Operators can reuse the application's former SMTP account as a sender profile
and assign it to that application before removing its old deployment secret.
Follow the [application migration guide](/en/docs/platform/outgoing-mail#move-from-an-application-owned-smtp-account)
and [operator migration steps](/en/docs/operations/outgoing-mail#move-an-applications-smtp-account).

## Notebooks levels keep title order until arranged by hand

Writers can now arrange the notes of a level in Notebooks; the sidebar, Book,
export, and `cld notebooks ls` and `tree` follow that order. A level whose notes
all have `position` 0 reads by title, and arranging one note numbers the whole
level from 1. See [Notebooks](/en/apps/notebooks/guide#use-notebooks).

The first start of this release sets every existing `position` to 0 once and
records that in `notebooks.data_migrations`. Earlier releases stored the
creation order there, which only the notebook export used; exports of existing
notebooks now list notes by title until someone arranges a level. Export
compares titles in one fixed English collation, so every export of a notebook
lists it in the same order, whoever downloads it. Templates no longer store
their note order.

In the Notebooks API (`/api/notebooks/{id}/notes`, `PATCH …/notes/{noteId}`,
`POST …/notes/{noteId}/move`) and the `note.create` and `note.move`
capabilities, `position` is now the 0-based place among the siblings and
renumbers that level; a value past the end appends. A move that only changes
`parentId` no longer needs `position`: the note joins the end of an arranged
level or the title order. `move` and `note.move` also accept `before` or
`after`, and `move` accepts `position: "first" | "last"`; `note.move` keeps its
integer `position`. `POST /api/notebooks/{id}/note-order/reset`
with `{ "parentId": … }` sets a level back to title order. `cld notebooks mv`
no longer sends the old position with every move.

While replicas of the previous release still run, notes they create take the
old creation-order position. That arranges an alphabetical level in creation
order, and in a level arranged by hand such a note can share its number with
another note, so the two read by title. Sort the level alphabetically from the
folder menu, or move any of its notes up or down, which numbers the level again.

Notebooks CLI plugins and browser tabs from before the upgrade still send a
note's old position with every move, so moving a note to another folder puts it
at that place, usually first, and arranges that folder by hand. Update the
plugin with `cld plugins update notebooks` and reload open Notebooks tabs; sort
an affected folder alphabetically from its menu.

## Studio apps are plain HTML

This breaking Assistant change replaces the `ui` tree with HTML apps. An app's
interface is now `index.html`, optional `style.css` and `app.js`, and further
JavaScript modules, running in a locked frame with the same `cloud` library as
scripts. For later releases, see [Studio retirement](/en/docs/operations/studio-retirement).
Existing app source is not migrated: an app without `index.html` has no interface until it is
rebuilt, for example with **Edit**, and its published actions keep working.

| Previous | Replacement |
| --- | --- |
| `ui.*` controls, layouts, Chart Explorer, `ui.modal.*` | HTML elements styled by the base stylesheet; `<dialog>` for questions; `cloud.chart` for charts |
| `ui.filePicker` | `<input type="file">` |
| A GUI entry that default-exports a function | `index.html`; `code_create` starts with one |
| `code_interact` | removed; the name is ignored in `clientToolIds`; scripts are tested with `code_run`, HTML apps with `code_check` |
| `code_inspect` with `nodeId`, `offset`, `limit` | `code_inspect({runId, waitMs?})` |
| `code_present({runId, title})` | `code_present({title, files})` for a one-off app, `code_present({id})` for a saved app |
| `code_run({id})` on an app with a GUI | `code_open` or `code_present`; `code_run` refuses an `index.html` entry |
| Runner route `GET /api/assistant/runner/:id/compiled` | `GET /api/assistant/runner/:id/app` returns published files and the viewer context |
| Public links to apps | switched off for now; see [Studio retirement](/en/docs/operations/studio-retirement) |

Chat presentations saved as UI-tree snapshots cannot be shown anymore. The
Assistant startup migration clears them once and stores new presentations as
app files or a reference to a saved app; the `chat_presentation_inputs` table is
removed. Operators deploy the app frame prelude and base stylesheet with the
Assistant image; see [Build and deploy](/en/docs/operations/build-and-deploy).
`cloud.chart` returns the `@k2b/ui` chart markup (`.k2b-chart` with
`.k2b-chart__svg`) instead of `.cloud-chart`, and `cloud.pdf.render` styles PDFs
with the same base stylesheet as apps.

## Studio script and action library

This breaking Assistant runtime change replaces top-level helpers with one
frozen `cloud` global. Existing app source is not automatically migrated.
Update scripts and actions before deploying the new runtime. Operators should
ship the eager worker, content-hashed lazy chunks, and chunk manifest together.
Assistant’s normal startup migration adds personal KV storage; existing database
tables gain nullable audit columns on first access, without backfill.

| Previous API | Replacement |
| --- | --- |
| ai.generateText / classify / classifyMany / extractData | cloud.ai.text / classify (multiple) / extract |
| money | cloud.money; format/parse default to viewer locale |
| datev / sepa / camt / einvoice | cloud.finance.*; await every method |
| ids.ulid() | crypto.randomUUID() |
| http.fetch / secret | cloud.http.fetch / cloud.http.secret; every request requires approval |
| capabilities.run / streams | cloud.capabilities.run / streams |
| database.connect().table(name) | flat cloud.db.list/get/insert/update/delete; schema uses code_database tools |
| kv.shared | cloud.kv |
| kv.local | removed; use server-side cloud.kv.user for personal JSON |
| files.shared | cloud.files |
| files.local / store / opfs | removed; no personal file store or browser-local runtime storage |
| files.list/read for run inputs | script context files with path/size/type/file() |
| files.open/openMultiple/openFolder/path | removed; HTML apps use `<input type="file">` |
| files.save(data,name) | cloud.download(name,data) |
| sheet.fromCsv / openExcel / openOds | cloud.sheet.parseCsv / read (detected from bytes) |
| sheet.toCsv | await cloud.sheet.toCsv before downloading |
| pdf.open / facturX | cloud.pdf.read / render({facturX}) |
| work.* | script context signal/progress |
| ui.* | removed; see [Studio apps are plain HTML](/en/docs/reference/deprecations-and-migrations#studio-apps-are-plain-html) |

Lists return at most 1,000 rows and raise `limit` when paging is needed. The
server sets created_by/updated_by and enforces each table’s everyone/own/managers
write rule. Personal KV is isolated per app and viewer across devices; anonymous
public-share visitors cannot use it or write database rows. Cloud calls fail with
CloudError and one of the documented stable codes. Secret-bearing HTTP responses
redact raw, prefixed, base64/base64url, JSON-escaped (including escaped slashes and ASCII Unicode escapes), and URL-encoded secret forms before reaching code.

## Applications can offer files to other applications

Capability manifests can now declare an optional `fileProvider`; see
[File providers](/en/docs/platform/file-providers). A manifest without it keeps
its earlier shape and hash, so nothing changes for applications that do not
offer files.

Files declares itself as a provider, and apps add files from it through the
shared file chooser, starting with attachments in Mail. Update Core before
Files: a Core of cloud-v0.29.0 or earlier drops Files from its catalog once
Files declares `fileProvider`. Catalog readers of cloud-v0.29.0 or earlier
fail on the whole catalog page that carries the Files entry until they are
updated once: third-party applications on an earlier `@k2b/cloud`, whose global
search and `listCapabilityCatalog()` read the catalog, and a `capabilities`
plugin of a `cld` profile that was not updated
(`cld plugins update capabilities`). Built-in applications of the same release
are already tolerant.

Before one of your own applications declares `fileProvider`, update Core,
your other applications on `@k2b/cloud`, and the `capabilities` plugin of each
`cld` profile to this release, as described in
[Capability readers ignore fields from newer releases](/en/docs/reference/deprecations-and-migrations#capability-readers-ignore-fields-from-newer-releases).
Readers of earlier releases cannot read a manifest that carries `fileProvider`:
Core drops the application, and the other readers fail on the whole catalog
page. See [Roll out a provider](/en/docs/platform/file-providers#roll-out-a-provider).

## Files references survive rename and move

On roots where Filegate 7 reports stable file IDs (`index: true` and
`managed: true`), Files now hands out `filesv2.entry` refs of the form
`n:<baseId>:<fileId>`. Spaces links, Grids resource fields, Assistant App data,
copied references, and `cld filesv2` file IDs created from now on keep naming
the same file or folder after a rename or move. Roots without stable IDs,
typically FreeIPA storage that users also write over NFS or SSH, keep path
refs. Nothing needs to be migrated:

- Refs stored earlier keep their path meaning and keep resolving. Files does
  not rewrite them, so the same file can have an older path ref and a newer
  stable ref.
- Check **Stable file IDs** for each root in `/admin/filesv2`. If it is off
  where you expect it, check that the root has `index: true` and
  `managed: true` and that Filegate is 7.0 or later.
- A backup restore onto new inodes or another device, or turning `managed`
  off, makes the stable refs of that root `not_found`. Back up as described in
  [Files supports Filegate 7](#files-supports-filegate-7).
- Update the Files CLI plugin of each profile with
  `cld plugins update filesv2`. An older plugin reads `n:…` as an area named
  `n` and rejects it.

If you roll Files back to an earlier release, nothing is rewritten. Refs
stored before this update keep working, and so do path refs handed out after
it. An earlier Files cannot read stable `n:…` refs: wherever one is stored, in
a Spaces link, a Grids resource field, Assistant App data, a copied reference,
or a `cld filesv2` file ID, it answers `not_found` until Files runs this
release or a later one again.

See [Refer to files and folders](/en/apps/filesv2/automation#refer-to-files-and-folders).

## Files supports Filegate 7

Files now requires Filegate 7.1.0. Follow the
[Filegate upgrade procedure](/en/docs/operations/deployment-requirements#upgrade-filegate-to-710)
for the one-time index rebuild and startup checks. Keep the root volumes and
`state_dir` in place.

When upgrading from Filegate 6.1, stop the old Files application before changing
the daemon, then start the updated Files application after Filegate 7.1.0 is
ready. Filegate 7 publishes file IDs only on roots with stable IDs, and earlier
Files releases compare the IDs they recorded under Filegate 6.1. On roots with `index: true` and `managed: false`,
those releases cannot finish these operations if they were still open when
the daemon changed:

- moving files and folders into the trash and restoring them from it;
- archiving, restoring, and deleting directories.

Repeating a completed trash restore also fails. These releases report
`source_changed` or `operation_unresolved` indefinitely. The current release
compares IDs only when both sides have one and otherwise compares modification
time and size, so these operations complete on their next retry or trash
listing.

Filegate 7 reports stable file IDs (`stableIds`) only for roots with both
`index: true` and `managed: true`. Such a root needs Filegate as its only
writer and readable and writable `user.*` extended attributes on the real
mount. Files uses these IDs for stable file references; see
[Files references survive rename and move](/en/docs/reference/deprecations-and-migrations#files-references-survive-rename-and-move).
An ID stays valid only while the file
keeps its device and inode, so back up each root with its `.filegate`
directory, ownership, ACLs, and extended attributes together with the complete
`state_dir`, with Filegate stopped. Restoring copies onto new inodes or another
device assigns new IDs and loses the saved versions. See
[Check root capabilities and transfers](/en/apps/filesv2/automation#check-root-capabilities-and-transfers).

## Mail folders choose where their mail appears

A Mail folder's sidebar switch became a display with three values:
`everywhere`, `folder_only`, and `hidden`. A conversation whose mail lies only
in `folder_only` or `hidden` folders leaves All mail, the work views except
Assigned to me and Send problems, their counts, the cross-mailbox overview, and
the agent tools that list them; search and saved views still find it. See
[Mail](/en/apps/mail/guide#choose-where-a-folder-s-mail-appears).

Folders that were hidden from the sidebar keep their mail out of those views
from now on, including folders older versions hid on discovery because they
were not subscribed. Set such a folder to `everywhere` if its mail should appear
there again. Newly discovered folders now always start as `everywhere`, also
when the account does not subscribe to them, so new shared folders and an
unsubscribed INBOX keep their mail in the views.

Gmail's All Mail, Important, and Starred never decide where mail appears, so
hiding them changes nothing. Mail recognizes Important and Starred at its next
folder discovery, which runs for every connected mailbox within 15 minutes of
the first start. Until then a hidden Important or Starred folder keeps
conversations that lie only there and in All Mail out of the views.

The first Mail start after this update adds `mail.folders.display`, filled from
`mail.folders.show_in_sidebar` (a shown folder becomes `everywhere`, a hidden
one `hidden`), and `mail.folders.provider_collection`. `show_in_sidebar` stays
and Mail keeps it current, so replicas can be replaced one by one and an older
image runs on the database without SQL. An older image shows `folder_only`
folders like `everywhere` ones and keeps every conversation in the views; its
own sidebar changes reach the newer version only through `show_in_sidebar`, not
the display. A later release drops `show_in_sidebar`.

`showInSidebar: false` in the `create_folder` command and
`cld mail folder create --hide-in-sidebar` now create a `hidden` folder.

| Old | New |
| --- | --- |
| `PATCH .../folders/{folderId}` with `{"showInSidebar": false}` | `{"display": "hidden"}` (or `everywhere`, `folder_only`) |
| `showInSidebar` in folder lists | `display`, `effectiveDisplay`, `displayInheritedFromFolderId`, `displayNeutral` |
| `cld mail folder hide <folder-id>` | `cld mail folder display set hidden <folder-id>` |
| `cld mail folder show <folder-id>` | `cld mail folder display set everywhere <folder-id>` |

Agents set the display with the `folder.display.set` action; `folder.list`
returns it.

## Grids change-feed cursors need one rescan

`cld grids records changes` and its HTTP route used to resume after the start
time of a write transaction. A long write that started earlier but committed
later, such as an import, could be skipped. The feed now resumes after the
writing transaction and returns a change only once every earlier write has
ended. Cursors saved before the upgrade answer `409` once: perform a full
Record scan and continue with the new cursor, as for an expired cursor. See
[Grids](/en/apps/grids).

## The legacy Files app is removed

Files (legacy), the `files` application with the `cloud-app-files` image and
the `/app/files`, `/api/files`, and `/admin/files` routes, is no longer part of
Cloud. Releases no longer publish its image, and the supplied Compose files no
longer define an `app-files` service. [Files](/en/apps/filesv2) (`filesv2`)
replaces it.

There is no automatic migration. Files never read the legacy application's
settings or storage, and nothing moves on upgrade. An installation that still
runs `app-files` must move its users to Files before it upgrades:

1. Set up Files with Filegate 7.1.0 as described in
   [Deployment requirements](/en/docs/operations/deployment-requirements), and
   map the home and group directories the legacy app served to Files storage.
2. Verify that users see and can open their files in `/app/filesv2`.
3. Remove the `app-files` service from the deployment. Do not keep an older
   `cloud-app-files` image running next to the new release.

Links to `/app/files` and legacy file references in chats or notes no longer
resolve.

The legacy application owned no database schema; it read the shared identity
tables. Upgrading deletes nothing. These records remain until an administrator
removes them after verifying Files:

- the `files.*` settings, including the encrypted `files.filegate_token`: in
  `/admin/settings` on the **General** tab, review **Legacy settings** and
  choose **Clean up**. The cleanup removes every stored key that no running
  application registers, not only `files.*`, so first check that the list holds
  nothing you still need.
- the offline `files` registration: in **Administration → Apps** (`/admin/apps`), open
  Files (legacy) and choose **Remove from list …**.

Once Files serves every directory you still need, stop the Filegate v2 daemon
and remove its configuration and token. Keep its storage: the home and group
directories in its `ALLOWED_BASE_PATHS` are the directories that Files roots
now point at. Remove a directory or volume only when no Files root references
it, and only after a backup.

## Venue exception notes are public and link addresses are checked

The Venue public page and `GET /api/venue/public/{id}/status` list the closed
days and special openings of the next 30 days as `upcomingExceptions`, each
with its note. This includes notes written before the change, which visitors
did not see until now. After upgrading, admins should review the notes of
upcoming exceptions and rewrite any that were meant only for staff.

Links sections accept only `https:`, `http:`, `mailto:`, and `tel:` addresses
and paths on the same Cloud that start with a single `/`. Creating or updating
a section with any other address answers 400. A stored link with such an
address, for example `www.example.org`, no longer appears on the public page;
the workspace preview says how many links visitors miss, and the section
saves again once the address is fixed. No data migration is required. See
[Venues](/en/apps/venue).

## Grids starts with a fresh schema

Grids creates its current schema at startup. There is no in-place migration
from older Grids schemas. Before switching an existing installation, the
operator must stop Grids and explicitly reset its schema and Grids-owned
shared workflow and access data. This discards the existing Grids content;
keep any required backups or exports separately. Delete only Grids-owned rows
in shared Core tables, never the shared schemas or another application's data.
Start Core before Grids. Subsequent Grids starts preserve the current data.

### Reset an existing Grids installation

This procedure permanently discards Grids content, workflow runs, generated
documents, and resource-bound credentials. It is not an upgrade that preserves
data. Confirm the target database and NATS namespace, obtain approval for this
scope, and keep a restorable backup before starting. A schema-only reset is
incomplete: old kernel runs would still appear in Grids health reports.

Stop every Grids replica and worker, and prevent new Grids invocations during
the maintenance window. Inventory foreign keys and cross-application references
before deleting anything. If another application references a Grids resource or
service account, stop and resolve that dependency; do not let `CASCADE` remove it.

Perform the database cleanup in one transaction, in this order:

1. Capture access IDs from `grids.base_access` and `grids.custom_app_access`,
   Grids resource-bound service accounts and their grants, and kernel workflow
   and event IDs where `app_id = 'grids'`. Retain this inventory until verified.
2. Check that captured grants and service accounts are not used by another
   application. Preserve shared grants and ordinary user accounts.
3. Delete `workflows.event_delivery` rows referencing the captured workflow
   **or** event IDs. Delete rows from `workflows.workflow`, `workflows.event`,
   and `workflows.dependency_signal` only where `app_id = 'grids'`. Their
   kernel child rows are removed through foreign keys.
4. Delete `capabilities.idempotency_claims` and `capabilities.executions` only
   where `app_id = 'grids'`, so old results cannot be replayed.
5. Run `DROP SCHEMA grids CASCADE` only after the dependency checks above.
6. Delete captured, exclusively Grids-owned `auth.access` rows. Remove mandates
   only where `owner_app_id = 'grids'`, then the captured resource-bound service
   accounts and their credentials. Do not delete delegated user accounts.
7. Commit. On an unexpected dependency or error, roll back and investigate.

PostgreSQL and NATS cleanup are separate operations. Keep Grids stopped until
both finish. Inventory streams by their Sync metadata, not a guessed name
prefix. Delete only streams with the verified `sync.namespace`,
`sync.owner=grids`, and these resource IDs, including their associated
key-value and dead-letter streams:

- `grids:workflow-record-events`
- `grids:evidence-export`
- `grids:controlled-destruction`
- `grids:workflows`
- `grids:external-record-operation-retention`
- `grids:records`
- `grids:metadata`
- `grids:workflow-runtime`
- `grids:workflow-runs`

Do not delete shared volumes, other namespaces, or other applications' streams.
If transport cleanup fails, leave Grids stopped and resume from the inventory;
do not start new workers against old queued work.

Start the updated Core before the updated Grids. Check gateway registration,
an authenticated Grids page, empty Base/Record/Document lists, and the health
view for leftover Grids runs. Confirm a second Grids start preserves the schema
and any newly created data. Old Grids links in other applications remain but
point to removed resources; do not delete their chats or audit history.

## Conversation files use one namespace

The alpha `/input` versus `/files` path policy was removed. Uploads and
assistant-created artifacts now share the absolute conversation namespace, and
the durable `origin` field owns overwrite policy. Turn payloads reference every
attachment, including images; inline base64 image parts and the CLI
`--workspace` upload switch were removed without a compatibility shim.

Deprecated APIs remain for source compatibility.

Do not use them in new code. Migrate one boundary at a time and keep behavior
covered by tests.

## Help moves to Postgres

Historical change. In-app Help has since been removed; see [the removal note](/en/docs/operations/in-app-help-removal).

## Outgoing mail sender profiles

The `mail.noreply.*` setting definitions and `/api/admin/core/settings/test-email`
route are replaced by outgoing mail profiles and the per-profile test route.
Core imports configured legacy SMTP settings automatically.
See [Outgoing mail operations](/en/docs/operations/outgoing-mail) for the upgrade
and rollback rules.
