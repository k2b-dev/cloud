---
title: Deprecations and migrations
navTitle: Deprecations
section: Reference
order: 1250
description: Find removed or superseded APIs and the supported migration path.
tags: [deprecations, migrations, compatibility]
updated: 2026-12-09
---

# Deprecations and migrations

## Account source writes require READ COMMITTED

Core now refuses a write of an account source's directory fields, groups, or
memberships inside a `REPEATABLE READ` or `SERIALIZABLE` transaction. Operator
note: keep `default_transaction_isolation` of Cloud's database and roles at
`read committed`, the PostgreSQL default, or directory synchronization stops
with this error. See [Account sources](/en/docs/platform/account-sources).

## FreeIPA directory groups and hostgroups use separate CLI commands

`cld freeipa groups …` now manages directory groups, their members and managers
once the application owns the account source. Existing hostgroup commands move
to `cld freeipa hostgroups …`; update scripts that used `groups` for hosts.
Their arguments and HTTP routes stay the same. See
[Manage directory groups](/en/docs/operations/freeipa#manage-directory-groups-through-the-freeipa-application).

## Hosts becomes the FreeIPA application

Operator note: the Hosts application (`ipa-hosts`) is now the FreeIPA
application (`freeipa`). Deploy the service `app-freeipa` with the image
`cloud-app-freeipa` instead of `app-ipa-hosts`; the generated Compose files
already do. Core removes what it kept for `ipa-hosts` once (audit event
`app.removed`) and drops the old host mirror; the first sync of the new
application rebuilds it from FreeIPA. Pages under `/admin/ipa-hosts` redirect to
`/admin/freeipa`, and `cld ipa-hosts` becomes `cld freeipa`. Rail entries,
dashboard widgets and dashboard shortcuts of `ipa-hosts` move to `freeipa`.
The FreeIPA connection settings stay where they are.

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

## Code downloads come from the checker, not the route's name

The UI v2 Code page lists a route as a download only when the checker proved
that it answers with `c.file(…)`, and otherwise only with an error status
(`download: true` in the version's route manifest). It no longer guesses from a file name in the path,
so a JSON route such as `/data.json` stays a data route. Versions checked
before this release carry no such fact: their file routes show under **Forms
and API** without a download button until the Code's next version is checked.
The route itself keeps working. Nothing needs migrating. See
[Show Code as a project on UI v2](/en/docs/platform/code-page#show-code-as-a-project-on-ui-v2).

## Storage connection tests require bucket listing

Operator note: the connection test now also requires `s3:ListBucket`; before
upgrading, grant it alongside the object Put/Get/Delete rights described in
[Object store operations](/en/docs/operations/object-store).

## Code page tabs: Versions and Secrets move into Files and Rights

The UI v2 Code page (`CodeProject`) shows the tabs Overview, Runs, Routes,
Files and Rights, and applications may add their own after them. The older
addresses stay valid: `?tab=versions` opens Files with the versions and
`?tab=secrets` opens Rights with the secrets, so saved links, notifications and
bookmarks keep working. `CodePageTab` keeps both values. The v1 `CodePage`
keeps its tabs and opens `?tab=routes` and `?tab=rights` as its overview and
secrets. On UI v2, **Review approval** and the note of a version that waits for
an administrator now open Rights, where the approval stands, instead of the
versions. Nothing needs migrating. See
[Show Code as a project on UI v2](/en/docs/platform/code-page#show-code-as-a-project-on-ui-v2).

## Assistant storage distinguishes person and account owners

The platform-owned conversation store retains the existing person columns
and adds separate service-account FKs and replay keys. Existing person owners,
ownerless history and creation receipts keep their identities. This storage
change alone does not enable agent-owned HTTP chats or change confirmations.

Keep the added columns and keys on a rollback. Do not translate an account
owner into a person's UUID or drop account-owned history. See
[Store ownership](/en/docs/ai/chat-runtime-and-streaming#store-ownership).

## Mail interface pilot removed

Mail uses UI v2 for everyone. The `mail.ui_v2_pilot` setting is removed;
Mail removes the retired stored override during startup without operator action. See
[Mail interface v2](/en/docs/operations/mail-ui-v2-pilot).

## In-app Help removed

In-app Help, its APIs and its Assistant tools are removed. Application authors must remove `help` from `defineApp()` and `app.start()`, remove Help imports and readers, and rebuild. Core setup now removes the unused `help.corpora` and `help.documents` tables and their empty schema after the one-release retention period. Old central Help links redirect to the application; app-local Help links return 404; see [the upgrade note](/en/docs/operations/in-app-help-removal).

## Code's RSQL connection becomes installation-wide

`core.code.rsql_url`, `core.code.rsql_api_token` and
`core.code.rsql_allowed_targets` move to `rsql.url`, `rsql.api_token` and
`rsql.allowed_targets`. Core migrates the stored connection automatically;
database contents, placement and Code limits stay unchanged. Application
authors use `connectRsql()` from `@k2b/cloud/services/rsql` rather than creating
an app-owned connection. See [the upgrade note](/en/docs/operations/runtime-configuration#shared-application-databases).

Studio entries below describe older releases. Studio apps, their APIs and app data
are now retired without transfer; follow [Studio retirement](/en/docs/operations/studio-retirement).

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

## The log list keeps its filters in new address parameters

Operator note: the log list at `/admin/observability/logs` filters by time
range, several levels, several sources, request ID and text, and groups by
minute or source. Its address holds that state:
`time=last-15m`, `level=warn,error`, `source=mail,gateway`, `request=7f3a9c`,
`q=timeout` and `group=minute`. A custom range is
`time=2026-11-24T08:00Z..2026-11-24T09:30Z` (UTC, at most 31 days).

Old addresses keep working: the page redirects `window=6h`, `search=…`,
`level=all` and repeated `source=` parameters to the new form. No migration is
needed.

`GET /api/logging` takes the same parameters beside `page` and `per_page`,
still accepts `search` and `since_hours`, and answers with `levels`, the
matching entries per level. It refuses an unknown parameter or value with
`400` instead of ignoring it. `GET /api/logging/sources` takes `since_hours`.

## The UI returns to the look of 0.83

Operator note: Cloud's UI returns to the look of 0.83. The behavior, backend
and data changes of 0.84 stay, so no migration, configuration or data step is
needed. People see the app shell, tables, fields, sections, dialogs, menus,
sheets and toasts as in 0.83; drag and drop keeps its 0.84 behavior, with the
dimmed card, the target line and the drop overlay.

`@k2b/ui` removes the components and options that only the flat build had:

- the components `Area`, `FactGroup`, `FieldGrid`, `FileName` with
  `splitFileName`, `FloatingPill`, `RowGroup`, `StatusRow` and `TaskRow`, with
  their prop types;
- the types `DropdownSubmenu`, `PanelDialogError` and `PlaceholderTone`;
- the entry `@k2b/ui/layout-check`;
- the options `primary` and `list` of a `DataTable` column,
  `collapsibleGroups` and `defaultCollapsedGroups` of `DataTable`, `submenu`
  of a `Dropdown` item, `error` of `PanelDialog`, `tone` of `Placeholder`,
  `iconColor` of `Section`, `current` of a `ProgressPath` step, and `href` of
  a `Breadcrumbs` item;
- the value `"reading"` of `AppWorkspace.Main`'s `width`;
- the tone `yours` of `NoticeCard` and `StatusBadge`.

`Breadcrumbs` needs its `onSelect` again, because its items no longer carry
links.

An application that adopted these in `@k2b/ui` 0.64 uses the building blocks
of 0.63 again: `Section` and `DetailPanel` for grouped facts and fields,
`DataTable` columns without list roles, `Dropdown` items without submenus, and
a `NoticeRow` or `NoticeCard` for a dialog's error. `ChatDecisionField` and the drag-and-drop API (`DropOverlay`,
`dropOverlayPages`, `dragStatus`, `SortableMove` and `useSortableMoveMenu`)
stay.

## Pulse dashboards and the overview are removed

Pulse no longer has dashboards or an overview. These are gone:

- the dashboards and the overview in the Pulse app, including dashboard JSON
  definitions and pinning saved queries to the overview;
- the `dashboards` and `overview` API routes under `/api/pulse/bases/:baseId`;
- the capabilities `pulse.dashboard.list`, `pulse.dashboard.read`,
  `pulse.dashboard.save`, `pulse.dashboard.publish`,
  `pulse.dashboard.unpublish` and `pulse.dashboard.delete`, and the
  `pulse.dashboard` resource type;
- `pinned` in saved-query input and output, and `cld pulse queries save
  --pin`/`--unpin`;
- `cld pulse dashboards`.

Public dashboard links stay reachable but answer `410` with a page saying the
link is no longer valid. The page names no dashboard.

Where things are now:

- A base opens on **Sources**, which shows what needs attention.
- Numbers and charts for other people are Code pages that read the base, such
  as `pulse.base(id).sql.run(...)`. Cloud shows such a page only to people who
  may read the base ([Show Pulse data on a page](/en/apps/pulse#show-pulse-data-on-a-page)).
- The SQL console and saved queries stay; old links to
  `/app/pulse/:baseId/dashboards` open the base.

The old data stays in Postgres, unused: the tables `pulse.dashboards`,
`pulse.dashboard_operations`, `pulse.dashboard_runs` and
`pulse.overview_state`, and the column `pulse.saved_queries.pinned`. A later
release removes them after a review; this page will announce it. To keep a
dashboard definition as a file, export it **before upgrading** with
`cld pulse dashboards get <dashboard-id> --json` on the old version.

## Code pages check what they read

A Code route now delivers its answer only to a visitor who may read every
resource the route read: the target and refs of each succeeded Query and each
resource read through its type reader. Other visitors get **No access**
(`403 code_page_access_denied`). Before, every signed-in member saw what the
owner's account could read.

- A page that should show the owner's data to everyone who opens it declares
  `{ audience: "owner-data" }` on the route. The change needs a new version and
  its approval; the administrators see the option in the review.
- A public route that calls any app Query needs `audience: "owner-data"`. So
  does a public route that uses the Code's own database, because the database
  outlives versions and may hold app data copied earlier: existing public pages
  that read their database answer **No access** until a new version declares
  `{ public: true, audience: "owner-data" }`. Pulse keeps its data off public
  routes entirely (`code.publicRoutes: false`).
- A Query that failed counts like one that succeeded, because its error text
  can carry data.
- Pulse reads have a target form, recommended for Code:
  `pulse.base(id).sql.run(...)`, `.source.list`, `.alert.list`, `.alert.read`,
  `.savedQuery.list` and `.schema.read`. The app-wide forms with `baseId` keep
  working everywhere, also in Code; Cloud checks the base they name for each
  visitor like a target. They are planned for removal from Code in a later
  release, which this page will announce.
- `sql.run` and `base.sql.run` return a cursor for the next page; use `ORDER BY`
  so pages stay stable.

See [Who may see what a page read](/en/docs/platform/code-sdk#who-may-see-what-a-page-read).

## One compact approval frame

`ApprovalFrame` from `@k2b/cloud/approvals/ui` now renders the same compact
summary for Capability Actions, Code versions and administrator reviews.
Replace `outcome` and `factLines` with the current `sentence` and `reason.text`;
put complete proposals in `details.content` and additional facts in `meta`.
Pass `details.content` as a function so it mounts when **See everything** opens.
Existing `confirm`, `decline`, `back` and `remember` callbacks keep their meaning;
draft editing and remembering are available in the details dialog.
Use `secondary` for a direct second decision and `detailsPlacement="quiet"`
for a proposal link in the quiet line. Capability rejection stays direct;
admin rejection/change opens its decision dialog without a proposal step.
`status` supplies metadata, not a second visible state label.
See [Cloud approvals](/en/ui/cloud/approvals) for the current props and flow.
Stored approvals, authorization and decision endpoints are unchanged.
Focused `@k2b/cloud/approvals/frame`, `/list` and `/navigation` entries keep
proposal rendering out of summary-only views; the combined `/ui` entry remains.
Optional `details.load` prepares deferred UI before the dialog opens, with a
visible error and retry through **See everything** if loading fails.

## One chat-writing capability

`ai.chat.send` replaces `ai.chat.run`, `ai.chat.deliver` and the published
`ai.chat.message` (since `cloud-v0.10.0`). This is part of the breaking Code
release (#3010). Replace `{ prompt }` with `{ text, context? }`, refresh the
generated SDK, and read accepted-message state with
`ai.chat.read({ id: chatId, message: sent.id })` instead of `ai.chat.run.read`.
Every send may start Gustav; delivery without a model response is removed.
Review shows the destination and full text. See the
[send contract](/en/docs/platform/capabilities#write-to-a-gustav-chat) and
[operator cutover](/en/docs/operations/code-runtime#upgrade-chat-writing-to-send).

## Capability views replace table presentations and review previews

A capability now shows people a [view](/en/docs/platform/capability-views): the
same declarative blocks as Code pages. This is a major cut; there is no
compatibility path for writers.

**App authors:**

- Replace `CapabilityResult.presentation` (`kind: "table"`) with
  `view: { version: 1, blocks: [{ kind: "Table", rows: { from: rowsPath }, columns }] }`.
  A column names a `path` relative to each row; `rowLinksPath` becomes a
  `rowHref` path or a `Link` block. `CapabilityTablePresentationSchema` is gone.
- Replace the review fields `preview` and `content` with `review.view`. Use the
  table in [Approvals](/en/docs/platform/capability-views#approvals): a message
  or page becomes a `Draft`, an event, task, file, or field change becomes a
  `Detail` (with `before` for old values), a rule becomes `Text` and `Detail`.
  Draft field names must be top-level keys of the Action's input.
- Remove `receipt.preview`; a receipt keeps its sentence and slots.
- Serve images through your app's own route; a view never loads a picture from
  another server.
- `Approvals` no longer accepts `layout="band"`; a list with `link` shows the
  same card as every other place. `ActionQuestion` is removed; Cloud draws every
  approval with `ApprovalCard`.
- `Chat.Decision` in `@k2b/ui` requires `kind` and `source`, takes `details`
  instead of `preview`, and no longer accepts `confirm.variant`.
- `Chat.Preview` and `Chat.Mark` were removed from `@k2b/ui`; use review `view`
  blocks for Cloud approval details, or your own JSX in `details.content` elsewhere.

**Operators:** open approvals and stored conversations stay valid. Cloud converts
stored reviews with `preview` or `content` and stored table presentations into
blocks when it reads them; their digests do not change, and converted drafts are
not editable. Upgrade every application that returns reviews together with Core:
an older app that still sends `preview` or `content` gets an invalid-response
error after the upgrade.

Until Cloud 0.86, Core still accepts `presentation` in an ordinary Query or
Action result from an app built on an older `@k2b/cloud`. When Core shows the
result itself (Assistant, choices, MCP) and the result has no `view`, Core
replaces the table with the same table view it shows for stored results, titled
with the capability's title. Otherwise Core drops it and returns the result
without it: for callers that read results with their own SDK, when the result
already has a `view`, when the table does not fit a result view, and when Core
cannot read the app's registration. Stream completions still reject it. Core logs one warning
per app and capability in each Core process: `Capability result uses the
deprecated presentation field`, with `appId`, `kind`, `capabilityId`,
`outcome` (`mapped` or `dropped`), and `removedIn`. The warning never contains
result data. Use it to find the apps to upgrade. From 0.86 on, such a result is
an invalid response again.

## Code SDK declarations are simpler

Resubmit Code sources after updating these preview SDK contracts:

- Mail text readers use `mail.message.content.read` for inline message text
  and `mail.attachment.text.read` for inline extracted Markdown. These replace
  `mail.message.read-content` and `mail.attachment.read-content`, respectively,
  without aliases. `mail.attachment.content.read` continues to return the
  original attachment as a `FileRef`.
- Put schedule timing and metadata in one object:
  `app.schedule({ cron: "0 8 * * 1", name: "weekly" }, handler)`.
  Omitted `timeZone` inherits the instance's `app.timezone` setting.
  Schedule handlers receive `{ runId, scheduledAt, input }`.
- Use `core.ai.chat(id).run(...)` and target methods without repeating the
  target type prefix. For example, `owner.member.list(...)` replaces
  `owner.mailbox.member.list(...)` for mailbox Code.
- Read `CodeError.code` and `status`; codes use lowercase snake_case and
  403 remains distinct from 404. Action keys share one principal/capability
  scope across runs for 24 hours, including chat delivery and turns.
- Use `Button` and `cld code submit`. `Action`, `cld code push`, and the
  unfinished `app.nav`, `app.webhook` and `app.fetch` members are removed.
- Use `c.user.id`, `username`, `groupIds`, `groupNames`, `kind` and `name`.
  `groups` and `provider` are removed. Every signed-in person can reach
  non-public routes of personal Code too. Check visitor access in each
  handler; public routes always receive `c.user === null`.

See the [Code SDK](/en/docs/platform/code-sdk) for explicit access checks
and the [runtime notes](/en/docs/operations/code-runtime#schedule-and-result-delivery-compatibility)
for the schedule and route behavior.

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

## Mail replies from capabilities and the CLI quote the original message

`mail.draft.create`, `cld mail reply`, and `cld mail draft create` now quote the
message a reply or reply all answers after the signature, as Mail's composer
does. Before, they quoted only on request. An explicit choice still wins:
`quoteSource: null` or `--no-quote` leaves the original out. A body that quotes
on its own (a Markdown `>` line or an HTML blockquote outside code blocks)
keeps the whole original out. An original without text, or one the person
cannot read, adds nothing. Capabilities date the quote in the installation's
time zone (`app.timezone`, UTC without one), the CLI in the local time zone.
The REST API keeps its default of no quote.

If an integration pastes the original into the body in another form, such as
an `-----Original Message-----` block, pass `quoteSource: null` or
`--no-quote`, or the history goes along twice. A retried create with an
idempotency key from before this change, or with another locale, now carries a
quote and answers with an idempotency conflict; use a new key. Very long
originals can fail at send with `tooLarge`, as they already do in the composer.

## A stopped chat keeps its queue waiting

After a person stops a response, the chat no longer starts queued messages
automatically. This includes messages from automations and other chats. Send now
starts only the selected entry; a new message from the person resumes the normal
queue. Archiving retires waiting entries and their attached files.

Follow [Roll out chat queue holds](/en/docs/operations/build-and-deploy#roll-out-chat-queue-holds)
when updating workers. Existing queue entries remain intact; a Stop made before
this upgrade does not retroactively hold a chat.

## Conflict errors take the whole sentence

`err.conflict(message)` from `@k2b/cloud/server` (and `@k2b/stdlib` 0.33.0,
which it passes through) now uses its argument as the whole message and adds
nothing. Before, it added ` already exists`, which turned sentences such as
`Task changed; read it and retry` into `Task changed; read it and retry already
exists`.

Applications that passed only a subject write the sentence out with the same
meaning: `err.conflict("API key")` becomes `err.conflict("API key already
exists")`, and a revision conflict reads, for example, `Template changed;
reload it and retry`. Calls that already pass a sentence need no change. For
operators nothing changes beyond the wording of some 409 messages. Built-in
applications are updated; check third-party applications when they move to
this Cloud version.

## Saved signed bar rows render again

Bar charts saved with `layout: "rows"` and negative values under Cloud 0.69
render again. Cloud 0.70 had incorrectly rejected them. Upgrade and
reopen the saved chart; no data migration or JSON edits are required.

Signed rows retain source order and draw around zero. Ordered categories,
reference lines, per-bar colors, explicit value visibility and axis settings
also keep the original row drawing. Plain unordered nonnegative rows keep
their ranked presentation. Ranking options (`share`, `limit`, `tone`) require
nonnegative data; the schema rejects them on signed rows with a clear message.

## Geo uses a global budget

`geo.person_daily_credits` and the admin budget field `personDailyCredits`
have been removed. Stored daily values are ignored. Use
`geo.monthly_budget_credits` for the installation-wide credit budget and
`geo.plan` (or `geo.custom_rps` for Custom) for the shared request rate.
The retained capability result field `person.exhausted` is always `false`.

App servers may call `geoClient.autocomplete(input)` without an app key or
session through the private Core origin. Existing caller arguments remain
supported. See [Geo rollout](/en/docs/operations/runtime-configuration#anonymous-internal-geo-autocomplete).

## AI providers use their OpenAI-compatible endpoints

Cloud now uses Nessi 1.1, which has one chat adapter for OpenAI-compatible
endpoints. Every provider type keeps its name, stored connection and context
window. An address stored for a native API reaches the same service's
OpenAI-compatible API: Anthropic and Ollama addresses get `/v1`, and a Gemini
address ending in `/v1beta` or `/v1beta/models` uses `/v1beta/openai`. Review
these differences:

- **Anthropic** runs through Anthropic's OpenAI SDK compatibility at
  `https://api.anthropic.com/v1`. It returns no thinking text, ignores the
  thinking level, and supports structured output only as a strict JSON schema.
  Anthropic describes this layer as meant for testing and comparison. Budget
  reservations no longer assume an output limit of 8,192 tokens.
- **Gemini** receives the thinking level as `reasoning_effort` instead of
  `thinkingConfig`; structured tasks send `none`. Thought signatures of tool
  calls are kept and sent back, as Gemini 3 requires.
- **Ollama** is reached under `/v1` of its stored address. A profile's
  `contextWindow` is no longer sent as `num_ctx`; set the context length in
  Ollama itself, for example with `OLLAMA_CONTEXT_LENGTH` or the model's
  Modelfile.
- `top_p` from the OpenAI-compatible API is passed on as `top_p` for every
  provider type.
- A response cut off at the output limit runs none of its tool calls. The
  malformed-call limit now counts responses in a row, and a message the person
  sends during the turn starts it again.
- Read-only capability Queries of one response run at the same time, at most
  four at once.

See [Models and providers](/en/docs/ai/models-and-providers#set-the-thinking-level)
and [Failed turns](/en/docs/ai/chat-runtime-and-streaming#failed-turns).

## Authenticated grants apply only to people

**Breaking:** “All signed-in people” (`authenticated`) now includes people
and guests, with their delegated credentials, and excludes agents and other
service accounts. Public grants keep their behavior. Give affected machines
a direct or group grant before upgrading. Third-party apps using an older
`@k2b/cloud` keep the previous behavior until their dependency is updated and
they are redeployed. Run the read-only
[pre-switch inventory](/en/docs/operations/app-access-upgrade#all-signed-in-people)
and review app-owned copies of the predicate before switching.

## New agent API keys act as their account

For standalone and agent keys, `POST /api/admin/identity/service-accounts/<id>/api-keys`
with `access: "full"` and no `scopes` now stores `read`, `write`, and `admin`.
Explicit scopes are deprecated for new keys but remain accepted unchanged.
Existing keys, including empty-scope keys, keep their limits. No migration
widens issued keys. New OAuth clients from `cld admin agents create` also
include `admin`; existing clients are unchanged. Scopes do not grant roles or
resource permissions. See [Agents](/en/docs/identity/service-accounts)
for issuance and the `cld admin agents keys` commands.

## Gustav release: major release operator note

Code replaces Studio, Mail rules, automatic replies and scheduled Assistant
routines. The upgrade is a one-way, coordinated cut; follow
[Upgrade to Code](/en/docs/operations/upgrade-to-code) step by step.
Studio, Mail rule and routine retirement ship together with Gustav's rebuild
from exported definitions.

- **Before the upgrade:** on the old release, run
  `cld mail automation export --all --json` and
  `cld assistant tasks export --all --json` with an explicit administrator
  profile, validate both files, and back up the database. Nothing in Studio
  moves into Code: back up Studio data and the external RSQL databases now
  (one app's database: `cld assistant code database-export <app> --out
  <file>`), or lose them.
- **Gone without replacement:** Studio apps with their revisions, sharing,
  storage, files and RSQL databases; out-of-office, office-hours and
  reference automatic replies.
- **Rebuilt as Code by Gustav, then reviewed and switched on:** Mail rules
  become mailbox Code; routines become personal Code. No old definition,
  grant or enabled flag becomes active Code by itself.
- **Unchanged:** Grids workflows and apps, the public workflow engine
  `@k2b/cloud/workflows`, health webhooks, ordinary Mail and chat code runs.
- **Upgrade order:** freeze, export, stop and drain the old release
  (reconcile accepted or unknown Mail sends there), stop every old Core,
  Assistant and Mail replica, upgrade all applications, the Code runner and
  the CLI plugins together, and start Mail before Assistant. Never run old
  and new versions side by side.
- **The upgrade stops** while old Mail commands or sends are unresolved, when
  a pending chat HTTP request cannot be read (keep `APP_SECRET`), or when the
  Studio RSQL cleanup cannot reach RSQL. Fix the cause and start again.
- **History stays readable:** retired Mail rule logs and runs, routine
  messages and the routine archive, and Studio execution evidence. Nothing
  old runs again; old images refuse the new schema.
- **Rollback:** switch replacement Code off first, then restore the
  pre-upgrade backups, including external RSQL backups.

[Removed in the Gustav release](/en/docs/reference/code-release-removals)
lists every removed route, command, capability, setting and export with its
replacement.

## Capability targets: major release operator note

Before upgrading, back up the database and inventory third-party capability
providers and callers. Upgrade their `@k2b/cloud` dependency and declare
`target` on every resource Action. Remove the primary resource ID from `input`,
put additional destinations in `refs`, and retain child IDs with containment
checks. `code: false` marks effects that reach another application; it does
not replace a local target. Shared foreign-provider contracts keep their
published shapes. See [App capabilities](/en/docs/platform/capabilities#name-the-resource-an-operation-acts-on).

Stop all old Core, Assistant and Mail replicas and workers. Deploy converted
providers and callers in the same upgrade window. Start Core, then Mail, then
Assistant using the staged [upgrade commands](/en/docs/operations/upgrade-to-code#4-upgrade).
Core and Mail run their migrations before their workers. Refresh cached catalogs, schema hashes and
generated clients. Do not run mixed old and new writers. A rollback requires
the matching pre-upgrade database backup and previous application images.

After startup, verify a target-bound Action and re-request aborted interactive
approvals. Old routines and Mail rules stay retired. Rebuild only the needed
definitions as reviewed Code, following [Upgrade to Code](/en/docs/operations/upgrade-to-code).
The following sections describe retained application-specific input changes.

## Existing Assistant routines and approvals adopt capability targets

The previous routine migration is superseded by [Routines became Code](/en/docs/operations/routines-to-code). Pending interactive approvals still adopt capability targets; proposals whose authority cannot be preserved require a new request.

## Incoming Mail automations become mailbox Code

The earlier Mail target migration is superseded by Mail rule retirement.
Export the old definitions before upgrading; the old editor and executable
rules are removed. Gustav drafts mailbox Code from the export. Managers grant
its service account direct access to the intended destinations before activation.
Follow [Replace Mail rules with mailbox Code](/en/docs/operations/mail-automation-upgrade).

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

## Core Code Actions name the Code resource

For `code.run`, `code.secret.set`, `code.secret.delete`, `code.version.submit`,
`code.version.approve`, `code.version.reject`, `code.pause` and `code.resume`, move `input.codeId` to
`target: { type: "core.code", id: codeId }`. Chat and MCP use the flat field
`code`. Version binding results and exported domain service schemas still
contain `codeId`; omit it from capability decision input. Installation-wide
`code.policy.update` keeps group selectors in its policy document.

## Service-account kind checks have separate purposes

Replace `isStandaloneServiceAccountKind` with
`serviceAccountUsesOwnGrants` for resource-grant resolution. For credential
eligibility, use `serviceAccountMayHoldCredentials` and retain the credential
type's binding checks. The `code` kind uses its own grants but cannot hold
credentials. Keep administrator-managed account lists and normal directory,
group, and sharing eligibility limited to their existing account kinds. See
[Service accounts](/en/docs/identity/service-accounts#code-accounts).

## Application deployment moves to key files

This release replaces ordinary apps' shared infrastructure environment block
with an app key file and Core address. Core and Gateway retain infrastructure
values. Existing environment mode remains supported during the parallel
release; environment overrides also remain supported afterward.

Follow [Upgrade applications to app keys](/en/docs/operations/app-key-upgrade)
for settings checks, resumable enrollment, expected-app and replica checks,
file permissions and the three rollback boundaries. Use the Compose template
from that release. Do not remove legacy workload or OAuth credentials until
the verification steps pass. Removing those authentication paths is a later
breaking release, separate from this configuration migration.

## App keys authenticate background work and OAuth

Applications with `CLOUD_APP_KEY` or `CLOUD_APP_KEY_FILE` now sign each request
to Core. The same key authenticates background capability calls and, with the
operator-owned `oauth:issue` grant, OAuth issuance. Keys enrolled before this
release for the built-in `oauth` app get the grant once through the migration;
every new key needs `--grant oauth:issue` explicitly, and third-party app keys can
hold it too. Keep
`CLOUD_CORE_INTERNAL_ORIGIN` pointing at Core.
Mandates, current grants, and domain idempotency still apply.

`CLOUD_APP_CREDENTIAL` and `CLOUD_OAUTH_BROKER_SECRET` are deprecated. During
this release, apps without an app key can still use automatically delivered or
explicit workload credentials, and OAuth can still use its broker secret. A
configured app key takes precedence; rejection never falls back to a bearer.
Their removal belongs to the following release as a separate breaking change.
The former Compose input `CLOUD_MAIL_APP_CREDENTIAL` is already unused; remove
it and revoke the corresponding old credential after verifying background work.

`CLOUD_OAUTH_JWKS_ORIGIN` is also deprecated. Remove it to load OAuth public
keys directly from Core through `CLOUD_CORE_INTERNAL_ORIGIN`. An explicit old
origin remains honored during this release. The public OAuth JWKS endpoint
and token issuer stay unchanged.

Enroll keys, roll out Core before its callers, verify a background action and
OAuth readiness and token issuance, then remove legacy secret injection and
revoke obsolete workload credentials. Keep the legacy configuration until
these checks pass. A rollback during this release can restore the old env
configuration; legacy credentials must still be active. See
[App keys](/en/docs/operations/app-keys) and
[runtime configuration](/en/docs/operations/runtime-configuration).

## Apps, app credentials and Gateway › Apps are one Apps page

**Administration → Apps** now lists every app the registry, Core or an
[App status](/en/docs/platform/app-status) provider knows, with its state and
the one hint that needs attention. Search and **Problems** narrow the list. An
app opens beside the list with state, traffic, access, keys and events; a linked
value opens its view in the same place, with a back step to the app. The
address keeps the selection and the list's search and filter, for example
`/admin/apps?app=mail&view=keys&filter=problems`.

| Before | Now |
| --- | --- |
| `/admin/apps?app=<id>` | unchanged; opens the app |
| `/admin/app-credentials` | opens `/admin/apps` with a hint; tokens are under the app's **Keys → Tokens for host operation** |
| `/admin/observability/gateway` (Apps table) | opens `/admin/apps` with a hint |
| **Remove offline app** in the Gateway Apps table | **Remove from list …** in the app's detail under **More**, only for an app that is not running |
| `/admin/observability/gateway/routes` | unchanged; app IDs link to the app |

Operators: no migration is needed beyond Core's own. `cld admin app-credentials …`,
`cld admin apps keys …` and `DELETE /api/gateway/apps/<id>` keep working.
Update bookmarks in your own runbooks.

## NATS diagnostics access moves to settings

The four Gateway Ops `NATS_ADMIN_*` inputs are deprecated. During this release,
startup imports missing settings from them, storing credentials, seeds, and CA
PEM as **contents**, never paths. Stored rows take precedence. Unreadable files
produce a warning with the variable and path; correct the mount and restart,
or configure diagnostics in **Administration → Observability → NATS → Diagnostics access**.

Verify cluster diagnostics with a refresh before removing the old inputs and
mounts. Later changes apply to the next diagnostics connection. The secret
System access value stays encrypted and hidden in administration responses.
See [NATS diagnostics access](/en/docs/operations/nats-operations#give-gateway-ops-access-to-diagnostics)
for setting keys and the migration steps.

## App workload credentials are delivered automatically

Core now issues and rotates a credential for every registered app instance.
Remove `CLOUD_MAIL_APP_CREDENTIAL` from Compose environment files and secret
injection. Update Core and app images together so both support automatic
delivery. Keep `CLOUD_CORE_INTERNAL_ORIGIN` pointing at Core's private listener.
After the upgrade, check the credential state under **Administration → App
credentials** and verify the app's background work. Then revoke the old manually
created Mail credential there.
Removing its old Compose input does not itself revoke that credential.

For apps without an app key, the deprecated `CLOUD_APP_CREDENTIAL` remains an
explicit host-run override and takes precedence over automatic delivery. Existing admin UI, API and CLI creation and revocation
paths remain available. See [runtime configuration](/en/docs/operations/runtime-configuration)
for credential lifetimes, recovery after revocation, and the shared-infrastructure trust limit.

## Storage import

Import `storage` from `@k2b/cloud`. The former `@k2b/cloud/services` export
remains available for this release and is deprecated. Its behavior and saved
storage configuration are unchanged. See [Object store](/en/docs/platform/object-store).

## Network and AI environment values become administrator settings

This release imports nine network and AI values at startup, without replacing
stored rows. `GOTENBERG_URL` is bootstrap-only; `CLOUD_IDENTITY_JWKS_ORIGIN`
is replaced by `CLOUD_CORE_INTERNAL_ORIGIN`, and `GATEWAY_INSTANCE_ID` defaults
to a random per-process ID. Run `cld admin settings status --env` before
removing legacy variables. Follow the [operator migration steps](/en/docs/operations/deprecations-and-migrations).

## Personal Linux groups in exports

Accounts group and entity exports and OAuth/OIDC group claims exclude personal
Linux groups. Remove `--include-personal` from CLI commands; `include_personal`
no longer opts into the API export. Use ordinary team groups in integrations
and inspect primary GIDs through user Linux identity diagnostics. See the
[operator upgrade note](/en/docs/operations/linux-identities#upgrade-group-exports-and-integrations)
for consumer checks and retained Files directories.

## Sign-in and security are one administration area with new addresses

**Administration → Sign-in & security** collects Sign-in, Registration,
Security, Linux identities, FreeIPA, and Account operations. The old addresses
open the e-mail templates and do not redirect:

| Before | Now |
| --- | --- |
| `/admin/settings?tab=user` | `/admin/signin` |
| `/admin/settings?tab=registration` | `/admin/signin/registration` |
| `/admin/settings?tab=security` | `/admin/signin/security` |
| `/admin/settings?tab=linux` | `/admin/signin/linux` |
| `/admin/settings?tab=freeipa` | `/admin/signin/freeipa` |
| `/admin/settings?tab=account-operations` | `/admin/signin/operations` |

`/admin/sync` without the Accounts app now leads to `/admin/signin/freeipa`.
Operators: no migration is needed. Update bookmarks and links in your own
runbooks.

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

## Base settings are one administration area with new addresses

**Administration → Base settings** collects General, Legal, PDF rendering,
Places & maps, and CLI. The old addresses return `404` or another settings tab
and do not redirect:

| Before | Now |
| --- | --- |
| `/admin/settings?tab=general` | `/admin/base` |
| `/admin/settings?tab=legal` | `/admin/base/legal` |
| `/admin/settings?tab=pdf-rendering` | `/admin/base/pdf` |
| `/admin/settings?tab=cli` | `/admin/base/cli` |
| `/admin/places-and-maps`, `/admin/settings?tab=places` | `/admin/base/places` |

The sections save with the button in the column head. A value someone else
changed in the meantime shows at its field with **Take their value** and
**Save my value**. `GET /api/admin/core/settings/entries?group=<group>` returns
the current values and versions of one settings group for administrators.

Operators: no migration is needed. Update bookmarks and links in your own
runbooks.

## Observability infrastructure and settings are two records

**Administration → Observability** now shows Postgres, Valkey and NATS as one
**Infrastructure** record, and alerts, the health check and retention as one
**Settings** record. The pages run on UI v2 inside the administration sidebar,
where the area's sections stand one level in under Observability. The
infrastructure overview shows each backend in its own section; a backend that
answers slowly loads in its section without holding the others back. The old
addresses redirect with their query:

| Before | Now |
| --- | --- |
| `/admin/observability/postgres` | `/admin/observability/infrastructure/postgres` |
| `/admin/observability/valkey` | `/admin/observability/infrastructure/valkey` |
| `/admin/observability/nats` | `/admin/observability/infrastructure/nats` |
| `/admin/observability/nats/access` | `/admin/observability/infrastructure/nats-access` |
| `/admin/observability/alerts` | `/admin/observability/settings` |
| `/admin/observability/health-check` | `/admin/observability/settings/general` |
| `/admin/observability/retention` | `/admin/observability/settings/general` |
| `/admin/observability/settings/health-check` | `/admin/observability/settings/general` |
| `/admin/observability/settings/retention` | `/admin/observability/settings/general` |

List filters live in the address in the v2 form (`q=` for the search,
`sort=<field>.<direction>`); old filter parameters lead to the same list. An
alert opens beside the list at `/admin/observability/settings?webhook=<id>`,
and `?webhook=new` opens the form for a new one. The health check and the
retention of operational data share one form with one Save in the record's
second area, `/admin/observability/settings/general`. In the sidebar the record
is called **Alerts and retention**.

Operators: no migration is needed. Update bookmarks and links in your own
runbooks.

## Observability is one administration area with new addresses

**Administration → Observability** is now one area: the sidebar shows one
entry, and the area lists its sections in a first column. Gateway apps and
routes, NATS and Sync, alerts, the health check and retention are sections of
it. Several addresses changed; the old ones return `404` and do not redirect:

| Before | Now |
| --- | --- |
| `/admin/gateway`, `/admin/gateway/apps` | `/admin/observability/gateway` |
| `/admin/gateway/routes` | `/admin/observability/gateway/routes` |
| `/admin/observability/redis` | `/admin/observability/valkey` |
| `/admin/observability/notifications` | `/admin/observability/deliveries` |
| `/admin/observability/sync` | `/admin/observability/nats/sync` |
| `/admin/observability/data` | `/admin/observability/postgres` |

The health check schedule and the retention of logs and request data moved out
of dialogs into **Health check** (`/admin/observability/health-check`) and
**Retention** (`/admin/observability/retention`). A log entry opens beside the
list at `/admin/observability/logs?entry=<id>`.

Operators: no migration is needed. Update bookmarks and links in your own
runbooks. Applications can contribute links to the area with
`adminNav[].section: "observability"`; see
[Add administration pages](/en/docs/build/define-app#add-administration-pages).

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

## Application mail content grants

`mail.content(id, context)` adds audited plain-text and attachment-name reads.
Existing grants stay at metadata, and `mail.list` still omits foreign bodies.
Upgrade Core's additive schema before application libraries and admin clients.
Older clients replace selected sources with metadata access; a Core code
rollback alone does not revoke stored content grants. See the
[upgrade and rollback sequence](/en/docs/operations/outgoing-mail#upgrade-and-rollback)
for the required order and explicit downgrade.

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

## Pulse requires ClickHouse and starts empty

Pulse now needs an operator-provided ClickHouse data store. Measurements go to
one database per base; Postgres keeps control data. This update **deletes all
existing Pulse data without confirmation**: bases, members and access entries,
sources, source tokens, measurements, dashboards, and saved queries. There is
no migration of that data. Other Cloud apps keep their data.

The query DSL, dashboard DSL, explorer, signal catalog, resource browsing, and
public dashboards are removed. SQL questions and new dashboards follow in the
next releases. In a base, a notice replaces the removed views: **Dashboards and
questions are coming back**, with **Go to sources**. Sources, ingest, and
scrapes are available now.

Before updating:

1. Export or copy any configuration, dashboard definitions, or saved queries
   you want to keep while the old version still runs. **There is no export
   path for old measurements.** Back up the old Postgres database and keys if
   you need to recover the old installation; that backup is not an import into
   the new Pulse.
2. Provide a dedicated, single-node ClickHouse 26.9 or newer instance with its
   own volume. Prepare the setup script and service credentials as described
   in [Provide ClickHouse for Pulse](/en/docs/operations/deployment-requirements#provide-clickhouse-for-pulse).
   Connect it under **Administration → Pulse → Data store** on the updated
   Pulse before resuming collection. An older Pulse without this setup page
   cannot save the new connection in advance.
3. Stop all old Pulse replicas before starting the new version. The startup
   reset is automatic; replacing the image with an older one does not restore
   deleted data. Recreate bases, members, sources, and tokens after setup, and
   update each producer with its new credential.

`PULSE_SCRAPE_ALLOWED_TARGETS` is removed. Cloud administrators allow internal
scrape targets **per base** under **Administration → Pulse → Internal targets**
(**Verwaltung → Pulse → Interne Ziele** in German), or with
`cld pulse admin targets`. Transfer the intended exceptions to each recreated
base; the old environment variable has no effect.

The following CLI groups and commands are removed, without a current query replacement:

- `cld pulse query` (including saved-query operations) and `cld pulse dashboards`
  (including publishing and public links).
- `cld pulse resources`, `cld pulse inventory`, `cld pulse fields`, and
  `cld pulse capabilities`.
- The top-level data commands `cld pulse overview`, `cld pulse metrics`,
  `cld pulse states`, `cld pulse events`, and `cld pulse series`. There is no
  `cld pulse signals` command to replace them.

The removed capability IDs are `pulse.resource.search`, `pulse.resource.read`,
`pulse.metric.search`, `pulse.field.search`, `pulse.query.compile`,
`pulse.query.execute`, `pulse.saved_query.read`, and
`pulse.saved_query.execute`. Use `pulse.sql.run` for measurement queries.
`pulse.saved_query.list` now returns saved SQL instead of the former DSL result.
Base/source discovery remains available. Agent writes use `base.create`,
`base.clear_data`, `base.delete`, and source-scoped `ingest.write`; see
[Pulse](/en/apps/pulse#let-an-agent-create-and-write-telemetry) for permissions
and approval requirements.
Update scripts, scheduled tasks, and agents that call the removed operations.

Refresh the Pulse CLI plugin for each profile with `cld plugins update pulse`.
Token creation now requires `cld pulse source-tokens create --output-file <path>`:
it creates a new file with mode `0600` and prints no token in any output mode.
Moving a metrics endpoint to another origin removes its bearer token unless a
replacement is supplied. Collectors can use an `Idempotency-Key` from the first
attempt for safe batch retries; see [Pulse](/en/apps/pulse#send-a-batch-with-http-ingest).
## Unknown principals and audiences have no English display name

`resolveDisplayNames()` no longer invents English names. A deleted or unknown
person, group, or service account and the `authenticated` and `public`
audiences now come back without `displayName`, and the return type marks
`displayName` as optional. Before, these entries read “Unknown User”,
“All users (incl. guests)”, or “Public” in every language.

Render principals with `principalLabel(entry, locale)` from
`@k2b/cloud/access/ui` or `@k2b/cloud/shared`. It localizes audiences and
missing principals and never falls back to an ID. Code that reads
`entry.displayName` directly must handle the missing value; `PermissionEditor`
and `PrincipalPicker` already do. See
[Resource authorization](/en/docs/identity/authorization#show-names-instead-of-ids).

## The Help panel reader moved to @k2b/cloud/ssr

Historical change. In-app Help has since been removed; see [the removal note](/en/docs/operations/in-app-help-removal).

## Confirm new personal access in a browser

Creating personal API keys and passkeys now requires a browser sign-in from
the last ten minutes. OAuth access tokens, API keys, background mandates, and
Cloud app sessions receive `403 BROWSER_SIGN_IN_REQUIRED` for those writes.
An older browser sign-in receives `403 REAUTHENTICATE`.

Automation that created personal API keys using an OAuth token or another API
key must stop doing so. Create the key in **Security & devices → API keys**
(`/me/security`) after signing in again in the browser, then provide it to the
integration through its credential store. Resource and standalone
service-account keys keep their existing rules.

The browser flow of `cld login` now always shows consent. New OAuth refresh families
require recent browser confirmation; terminal Cloud Login approvals must match
the exact grant. Existing refresh rotation stays unchanged. A **New access**
notice tells the person about each new browser-confirmed OAuth sign-in.

Deploy updated Core and OAuth together so their confirmation checks and schema
agree: start Core first, then OAuth. OAuth adds the columns Core reads, so new
OAuth sign-ins fail until updated OAuth has started. See
[OAuth clients and flows](/en/docs/identity/oauth#confirm-new-access).

## OAuth sign-ins end once on upgrade

Every existing OAuth sign-in of a person ends once with this upgrade. Run
`cld login` again and reconnect MCP clients and other applications.
Client-credentials tokens are unaffected.

Update applications built on `@k2b/cloud` to the released package so they enforce
the live account-epoch check. Start updated Core and OAuth together: OAuth
sign-ins and refreshes fail until both run the new release. During a rolling
update, older application versions still accept access tokens of signed-out
accounts until those tokens expire, at most one hour after issuance.

After the upgrade, signing an account out everywhere also ends its OAuth
sign-ins and rejects their access tokens at the next request. See
[OAuth clients and flows](/en/docs/identity/oauth#validate-access-tokens).

## Action policies and per-call reviews replace approval and catalog sentences

Action `approval`, `CapabilityActionReview`, and `presentation.sentences`
are deprecated and will be removed with the next major release. This release
accepts both contracts. Follow the [application migration guide](/en/docs/platform/capabilities#migrate-an-application),
and upgrade Core and the applications that call Actions before an app returns
the new review or receipt shapes.

The new review shape is `CapabilityActionCallReview` with
`CapabilityActionCallReviewSchema`. `CapabilityActionReview` and
`CapabilityActionReviewSchema` keep the old shape in this release; the next
major release gives that name to the new shape. Because a review can now have
either shape, `data` in `CapabilityActionReviewResult` and in review client
results is `CapabilityActionReviewData`. Code that reads it narrows with
`"sentence" in data` or parses it with the schema of the shape it expects.

## Cloud administrators see only granted contact books in Contacts

Cloud administrators and their user-delegated keys now need a grant to read or
change a contact book inside Contacts. This affects the Contacts app, API, app
tools and capabilities (including Mail recipient suggestions), `cld contacts`,
and live updates that previously let administrators read books without a grant.

Requests for a book without access return HTTP 403, `forbidden`, or `not_found`,
depending on the operation. Lists and suggestions show only granted books.

**Administration → Contacts** still lists every book, shows its summary, and
opens its permission dialog. The administration endpoint
`/api/contacts/admin/books/:bookId/access` keeps the same behavior.

To keep using a book in the app, open **Administration → Contacts**, open the
access dialog of the book from its row, and grant yourself access. API clients
can grant access with `POST /api/contacts/admin/books/:bookId/access`. Then use
the Contacts app with that grant.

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

## Package plugins ship as verified bundles

Package plugins now use the same verified manifest, bundled module, references,
and content-addressed store as plugins served by a Cloud application.
`cld <module> reference [file]` works for both sources. Package modules appear
with profile `*` in the generated agent skill table.

Packages with the old `cld.apiVersion` and `cld.entry` format are refused.
Existing `plugins/<id>/` directories are listed as `incompatible` and never
loaded. There is no compatibility path.

Authors re-pack from their package directory and republish the output:

```sh
bun run node_modules/@k2b/cloud/scripts/cli-pack.ts src/cli.ts --references references --out dist/plugin
npm publish dist/plugin
```

The references directory needs `index.md`. The pack script writes
`cld.manifest` in the output's `package.json`.

Users install the new package with `cld plugins install <source>`. To remove an
old installation, run `cld plugins remove <id>`. See
[Application CLI modules](/en/docs/platform/cli-modules).

## Mail reference number commands moved

`reference` is reserved as the first argument of every `cld` module: it prints
the module's skill references. Mail's reference number commands therefore
moved from `cld mail reference …` to `cld mail reference-number config show`,
`config set`, `list`, `ensure`, and `find`, with unchanged flags and output.
`defineCliCommands()` now refuses a module that declares a top-level
`reference` command.

## @k2b/ui Calendar month reads range

The `Calendar` month view now reads `range`. With `range`, the month scrolls
through the weeks of that range, names the month in the middle, and calls
`onLoadEarlier` and `onLoadLater` near its ends. Before, only the day and week
views with `dayHours` read `range`, and the month always paged. A host that
passes `range` in every view gets the scrolling month after the upgrade. To
keep the paged month, pass `range` only in the day and week views, for example
`range={view === "day" || view === "week" ? range : undefined}`. See
[Calendar](/en/ui/content/calendar).

## Spaces scrolling calendars load days in blocks

The Spaces day and week views load days a week at a time. Month now scrolls
through continuous week rows and loads eight weeks at a time. The internal
`GET /api/spaces/workspace/view` endpoint accepts `from`, `to`, and
`includeTray` for `cv=day`, `cv=week`, and `cv=month`, for at most 366 days.
Every calendar snapshot carries `range`, the days it loaded from midnight
to midnight. Queries for these views include entries until 06:00 after the
last day, so timed views can keep the night with the day before. The year
view ignores `from` and `to`; an old timeline link opens the scrolling month
of its day. No setting, data migration, or operator action is required.
See [Spaces](/en/apps/spaces).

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

## The dashboard becomes one board of widgets in three sizes

The dashboard no longer has the focus, overview, and side zones, widget
widths, arrow ordering, the name color, or the per-device cookie that left
empty widgets out. Each person has one board: an ordered list of widgets, each
in a small, medium, or large size, edited on the board itself and saved without
a reload. A gallery lists the widgets the person may use, with live previews.

The widget declaration is extended, not replaced. `defineApp({ widgets })`
accepts `title`, `description`, `sizes`, `defaultSize`, `suggest`, and
`requiresRoles`, and `presentation.translations.<locale>.widgets` translates
titles and descriptions. A handler reads the requested size with
`getWidgetRequest(c)` from `@k2b/cloud/server`. A widget without `sizes` keeps
working as a `large` widget. `presentation.defaultZone` and
`presentation.defaultSpan` are deprecated; declare `sizes` and `defaultSize`
instead, and keep an existing `presentation` while saved boards are converted.
`defineApp()` now rejects a widget ID that contains `@` and a `suggest` that is
not a boolean. The widget stream accepts `widget=<appId>/<widgetId>@<size>`,
and `streamWidgets()` takes `sizes`.

Saved dashboard settings are converted once, on each person's next visit, into
the board they saw: the saved order, the zones and widths they chose, and
otherwise their apps' recommendations. A widget in the side column becomes
small, a wide one large, and any other medium; a widget that does not offer
that size yet shows in its default size until it does. A widget switched off is
not on the board. People who never changed a widget follow the new default
board. Shortcuts stay; the name color is dropped. The
`dashboard.user_settings` table gets a `board` column; the old columns stay
and are emptied as each person's settings are converted. Deploy Core and the
Dashboard together; see
[Upgrade the dashboard to one board](/en/docs/operations/deployment-requirements#upgrade-the-dashboard-to-one-board)
and [Dashboard widgets](/en/docs/platform/dashboard-widgets#board-and-gallery).

## Actions can word their own approvals and receipts

This change is additive; existing declarations behave as before. A capability
presentation catalog may now declare `sentences` per Action, `approval`,
`done`, `rejected`, and `notRun`, with placeholders for input and result fields,
and translate them under `translations.<locale>.actions.<id>.sentences`.
`app.start()` validates them against the Action's schemas. The Assistant's
approval card now shows what will happen as its title, with the app name in
the line below; receipts, step rows, and code approvals use the app's
sentences, and an Action without them reads as its title with up to two
labelled input fields. The approval text of `cld assistant actions` starts
with the app and its sentence, followed by the live review message it showed
before. "Done" receipts now read "Done: …" like the other states. The model
may add an optional `approvalReason` to an Action call that waits for
approval; Cloud shows it as a labelled reason and removes it before the app
sees the call. `getCapabilityActionWording()` in
`@k2b/cloud/capabilities/server` gives an app the same wording for its own
approval cards. A Cloud release that does not know sentences ignores them and
keeps the generic wording. Mail, Spaces, and Files word their main Actions. No
setting, data, or migration is involved. See
[Word Actions for people](/en/docs/platform/capabilities#word-actions-for-people).

## Apps ship their own Assistant Skills

Built-in Skills such as `cloud-grids`, `cloud-mail`, and `skill-creator` no
longer come from templates inside Core. Each app now ships its Skills as
Markdown files and declares them with `defineApp({ skills })`; third-party apps
can do the same. See [Ship Assistant Skills](/en/docs/platform/assistant-skills).

Skill templates are removed: `seedCloudAiSkills`, `aiSkills.seedOnce`,
`aiSkills.admin.applyTemplate`, the `AiSkillTemplate` type, the
`templateId`, `templateVersion`, `currentTemplateVersion`, and `templateStatus`
fields, `GET /api/ai/skills/templates/:name`,
`GET /api/admin/core/ai-skills/templates`,
`POST /api/admin/core/ai-skills/:skillId/template`, and
`cld admin ai skills templates` and `associate`. Use the new `source` field and
the reset, restore, and adopt actions instead. The `cld admin ai skills reset`
command no longer takes a template; it resets to the app version you name with
`--app-version`, shown by `cld admin ai skills list`.

On upgrade, Core links every installed built-in Skill to its app. Skill IDs,
access, personal **Enabled** settings, and administrator changes stay; a deleted
built-in Skill stays deleted. `skill-creator` now belongs to Assistant. An
unchanged Skill updates when its app starts; a changed one shows
**App update available**. A copy that was never linked to a template shows as
**Name in use** until an administrator selects **Use existing Skill**. App
Skills are now offered only to people who may open the app, by the same rule as
app access: guests no longer see the Skills of apps closed to them, such as Weather,
and only administrators see those of an app reached only through the admin
area. Until an app runs the new release, its Skills are not offered. The
upgrade is one-way for Core: after the new Core has started, never start an
older one against the database; restore the database backup to go back. See
[Assistant Skills after the upgrade](/en/docs/operations/build-and-deploy#assistant-skills-after-the-upgrade).

## Mail conversations have several assignees

A Mail conversation can have up to 20 assignees, and a mailbox grant can cover
only the conversations assigned to a person. The single assignee fields are
gone without an alias; see
[Assign conversations and limit access to them](/en/apps/mail#assign-conversations-and-limit-access-to-them).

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

## Dashboard widgets stream in one by one

The dashboard no longer waits for widgets before it sends the page. It renders
a fixed space for each widget and loads all of them in the browser from the
new streamed `GET /api/widgets/v1`, where each widget has its own 8-second
budget instead of 500 ms and Core runs at most eight at a time. One stream ends
after 30 seconds, when its signed invocations expire, so on a dashboard with
many slow widgets the last ones can report a timeout. A widget that fails or
times out shows **Try again** in its own space. The single-widget
`GET /api/widgets/v1/<appId>/<widgetId>` keeps its responses and uses the same
8-second budget. Widget handlers and their responses are unchanged; each widget
now has the fixed height of a `@k2b/ui` frame, and content taller than that
scrolls inside it. The `@k2b/ui` `compact` widget frame grows from 12rem to
14rem, and fixed frames scroll instead of cutting off taller content. No
setting or migration is involved. See [Dashboard widgets](/en/docs/platform/dashboard-widgets#loading-timeouts-and-failures).

## Help requires sign-in

Historical change. In-app Help has since been removed; see [the removal note](/en/docs/operations/in-app-help-removal).

## Spaces removes the calendar timeline

The Spaces calendar no longer has a **Timeline** view. A saved link with
`cv=timeline` opens the month view of its day instead of failing. The row of
overdue tasks and the reader's undated tasks moves below the **Day** view.
The internal `GET /api/spaces/workspace/view` endpoint no longer reads `from`,
`to`, and `includeTray`, and a calendar snapshot no longer carries `range`;
only the timeline used them. A day view snapshot carries `tray`. No setting,
data, or migration is involved. See [Spaces](/en/apps/spaces).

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

## Assistant notices when an offer fits

At the start of a followed turn, Cloud now checks the message and the latest
messages of the chat for three offer cases: a second format correction in a
row, a tone correction of a mail draft, and a reference to earlier work such
as "like last week". When one fits, the turn gets one short instruction to
offer a Skill or to remember the preference once at the end, so models that
skip the general Suggestions rules still make the offer. The tone case no
longer requires a Skill to have shaped the result. A question such as "What
can you do for me?" adds a bounded summary of the user's other chats and of
the Cloud items used in them; it holds only Assistant data, not which apps
have data for the user. Suggestion limits, organization instructions, and a
user's request for no suggestions still take precedence, and the instruction
repeats them. No setting changes; scheduled task runs are unaffected. See
[Turn recurring work into a Skill](/en/docs/ai/files-projects-and-personalization#turn-recurring-work-into-a-skill).

## Security fix: the gateway keeps requests on the application's host

This release contains a security fix in the gateway. Update promptly.

Before this release, a request whose path started with two slashes could make
the gateway forward it, with its cookies and other headers, to a host other
than the matched application. The gateway now always sends a request to the
host and port of the application's `baseUrl`, for HTTP and WebSocket, and
passes a leading run of slashes on as one slash. Other paths, including inner
double slashes and percent-encoded characters, reach the application
unchanged.

Whether an installation was exposed depends on what sits in front of the
gateway. `compose.prod.yml` runs behind the operator's external Traefik and
does not pin its version:

- **Traefik v2.11.24 or a later v2.11 release, or v3.3.6 or later,** with the
  default `sanitizePath: true` collapses duplicate slashes before the gateway
  sees the request. An installation behind it was not exposed this way.
- **An older Traefik, including v3.0 to v3.3.5, an entrypoint with
  `sanitizePath: false`, another reverse proxy that passes the path unchanged,
  or a gateway port that clients reach directly** forwarded such requests.
  Update, then check the reverse proxy's access logs for request paths that
  start with `//`. If such requests came from untrusted sources, treat the
  sessions of the users who sent them as exposed and revoke them; see
  [Emergency signing-key revocation](/en/docs/operations/identity-key-operations#emergency-signing-key-revocation)
  for invalidating every session at once.

The same release also hardens related path handling:

- Sign-in redirects and the configured home path no longer accept a target
  whose dot segments resolve to `//host`.
- Command paths and `returnTo` destinations, including the Mail composer's
  return address, no longer accept a path whose dot segments resolve to
  `//host`.
- Proxy authentication returns to the protected host's root when
  `X-Forwarded-Uri` would resolve to another host or does not parse, and
  ignores an `X-Forwarded-Host` value that is not a plain host.
- The Jobs **Run now** action in Gateway operations and the Grids last-visited
  base stay within Cloud for the same kind of path.

No configuration change is needed.

## A failing island shows a notice instead of freezing

Cloud now uses `@k2b/ssr` 0.15 and `@k2b/stdlib` 0.28. Each island mounts
inside its own error boundary, and `defineApp` gives it Cloud's localized
notice with **Try again**. See
[When an island fails](/en/docs/frontend/islands-and-hydration#when-an-island-fails).
Remove root `ErrorBoundary` wrappers that an island only had for protection.
Dialogs and floating windows from `@k2b/ui` get their own boundary and notice.
A dialog whose content throws while it opens no longer closes and rejects its
promise; it shows the notice and resolves `undefined` once closed.

Query and mutation state now describes only the load or the write. A component
that throws while it renders a query's or mutation's data no longer sets
`error()` or calls `onError`. `onSuccess` runs after `data()` and `loading()`
are updated, and `mutate()` and `retry()` reject with an error thrown by
`onSuccess`. Code that relied on `onError` for such errors moves that handling
to `try`/`catch` around `await mutate()`. See
[Browser clients and mutations](/en/docs/frontend/browser-clients-and-mutations#run-a-mutation).

A `Link` from `@k2b/ssr/nav` without `onNavigate` is now a plain link with a
full page load; `replace` and `scroll` apply only together with `onNavigate`.
The `@k2b/ui` navigation components already pass `onNavigate` when they enhance
navigation.

## AI provider behavior with Nessi 0.17

Review AI model output limits and budgets when upgrading:

- Anthropic defaults to 8,192 output tokens, including thinking, unless the
  profile or call sets an explicit limit. Budget reservations use that default.
- Gemini output usage includes thinking tokens, so reported reference costs
  and budget consumption can exceed visible-answer token counts.
- Failed and aborted turns retain already-reported usage. Each provider request
  is charged once, and its loop aggregate includes that usage for display.
- Provider-stopped answers, including refusals and content filters, end as
  failed turns. Their tool calls never run or resume, and the chat offers
  **Continue**.
- Structured tasks and compaction keep their previous reasoning requests; only
  OpenRouter now receives that `low` level in its `reasoning` object instead of
  a top-level `reasoning_effort`.
- An Ollama profile with `contextWindow` now sends it as `num_ctx`, so Ollama
  allocates that window instead of its memory-dependent default. Check that the
  server has memory for it, or clear the field.

See [Models and providers](/en/docs/ai/models-and-providers#set-the-thinking-level),
[Failed turns](/en/docs/ai/chat-runtime-and-streaming#failed-turns), and
[Usage and feedback](/en/docs/ai/usage-and-feedback#read-the-report).

## Applications send mail through outgoing mail

Application authors replace app-owned SMTP settings and transports with `mail`
from `@k2b/cloud/services` and declare `platformPermissions: ["mail:send"]`.
Operators can reuse the application's former SMTP account as a sender profile
and assign it to that application before removing its old deployment secret.
Follow the [application migration guide](/en/docs/platform/outgoing-mail#move-from-an-application-owned-smtp-account)
and [operator migration steps](/en/docs/operations/outgoing-mail#move-an-applications-smtp-account).

## Assistant keeps calculate loaded and offers after corrections

`calculate` is no longer a deferred built-in: a turn that offers it can call
it without `load_tools`, and only then does the platform prompt add a rule that
requires it for every amount, sum, or other number the model derives itself.
Numbers that a tool, file, or code result returns are stated as returned. A
fixed conversation tool scope that excludes `calculate`, or a model without
tool support, gets neither. The prompt also shows dates and times in the
runtime time zone, sends references to earlier work outside the current chat
to `core.ai.chats.search`, and lists the Skill and preference offer cases
under Suggestions instead of the Skill catalog.

The built-in `cloud-assistant` Skill template moves to version 3 with a
description that names such references, and `assistant-code-mode` moves to
version 62 with a description that points plain arithmetic to `calculate`. An
unmodified copy that is already linked to its template updates at the next
start; a customized one shows **Update available** under **Admin > AI >
Skills**. An older copy without a template link stays unchanged until an
administrator selects **Link to template**, as described in
[Update and override app Skills](/en/docs/ai/files-projects-and-personalization#update-and-override-app-skills).
No setting changes. See
[Turn recurring work into a Skill](/en/docs/ai/files-projects-and-personalization#turn-recurring-work-into-a-skill).

## Notebooks levels keep title order until arranged by hand

Writers can now arrange the notes of a level in Notebooks; the sidebar, Book,
export, and `cld notebooks ls` and `tree` follow that order. A level whose notes
all have `position` 0 reads by title, and arranging one note numbers the whole
level from 1. See [Notebooks](/en/apps/notebooks#use-notebooks).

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

## Assistant may end a reply with one offer

The platform prompt now tells the model what the chat keeps visible and allows
one concrete offer at the end of a reply, such as drafting an answer or saving
recurring work as a Skill. It replaces the earlier rule against repeated offers.
Scheduled task runs do not get these sections. Organization instructions that
ask for no suggestions, or for a different closing, take precedence; review
existing organization instructions that mention offers or follow-up questions.
The model also keeps intermediate files below the chat folder `/temp/`. See
[Files, Projects, Skills, and personalization](/en/docs/ai/files-projects-and-personalization#what-the-model-knows-about-the-chat).

## Failed Assistant turns say why and how to go on

A failed Assistant turn now stays visible in the chat with a notice that says
why it failed and what comes next, and offers **Continue** when a new turn can
finish the work. The server records the reason as a stable code in
`meta.turnError` on the turn's last message; see
[Failed turns](/en/docs/ai/chat-runtime-and-streaming#failed-turns).

`AiTurn.error`, `AiConversation.runError`, and the `error` of `turn_finished`
no longer carry the provider's own message or other internal text, but the
worded reason, for example "The model service did not answer. The results so
far are kept. Send a new message to continue." Code that matched those texts
reads `meta.turnError.code` instead. Operators find the raw cause in the error
log entry `AI turn failed` under `ai:executor`. A failed turn no longer streams
a temporary "⚠️" text block. The chat controller's `error()` no longer repeats
a failure the turn's notice shows. `AiConversation.runTurnId` names the latest
turn, which `runStatus` and `runError` describe.

Applications that host the chat timeline add
`AiChatActions.onContinueTurn(message)` and send `message` through their
normal send path to offer **Continue**; without it, the notice shows the
reason only. See [Failed turns](/en/docs/ai/chat-interface#failed-turns).

Turns that failed before the upgrade keep "Worked 4 min · interrupted" and
show no notice. A chat whose earlier turn left a call without a result, such
as a stop while an approval waited, no longer fails its next turn at providers
that reject such a history. No setting changes. Core and Assistant can update
in either order; Assistant shows **Continue** once both run this release.

## Studio apps are plain HTML

This breaking Assistant change replaces the `ui` tree with HTML apps. An app's
interface is now `index.html`, optional `style.css` and `app.js`, and further
JavaScript modules, running in a locked frame with the same `cloud` library as
scripts. See [Assistant](/en/apps/assistant#build-apps-as-html). Existing app
source is not migrated: an app without `index.html` has no interface until it is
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
| Public links to apps | switched off for now; see [Assistant](/en/apps/assistant#standalone-apps-and-public-links) |

Chat presentations saved as UI-tree snapshots cannot be shown anymore. The
Assistant startup migration clears them once and stores new presentations as
app files or a reference to a saved app; the `chat_presentation_inputs` table is
removed. Operators deploy the app frame prelude and base stylesheet with the
Assistant image; see [Build and deploy](/en/docs/operations/build-and-deploy).
`cloud.chart` returns the `@k2b/ui` chart markup (`.k2b-chart` with
`.k2b-chart__svg`) instead of `.cloud-chart`, and `cloud.pdf.render` styles PDFs
with the same base stylesheet as apps.

## Assistant offers Skills for recurring work

In chats a person follows, Assistant now recognizes recurring work and may
offer once to save the approach as a personal Skill; the Skill draft keeps
procedure and format and leaves out chat content, names, amounts, and resource
IDs other than a Studio App the Skill calls. The offer appears only while
`skill-creator` is enabled for the user. The built-in `skill-creator` template
moves to version 3. An unmodified installation updates at the next start. A
customized copy keeps its content and shows **Update available** under
**Admin > AI > Skills** until an administrator resets it. No setting changes.
Scheduled chat routines are now retired. See
[Turn recurring work into a Skill](/en/docs/ai/files-projects-and-personalization#turn-recurring-work-into-a-skill).

## Assistant offers code tools in every turn and says why a tool is missing

Assistant turns with the default tool source offer server-run chat code tools
to browser, detached CLI and API clients. Scheduled chat routines are retired;
see [Routines became Code](/en/docs/operations/routines-to-code). `code_secret`
and local client tools require a client that declares and handles them.

The `load_tools` result changed. `loaded` and `alreadyLoaded` hold
`{name, call}` objects instead of names, and `missing` is replaced by
`unavailable`, a list of `{name, reason}` with the reasons `unknown`,
`not_offered_in_turn`, `not_allowed`, and `app_offline`. Code that reads
`load_tools` tool blocks from the conversation API reads the new fields; the
chat still shows results stored in the old shape. `load_tools` also accepts the
provider name of an app operation, and a call to a loaded app operation by its
capability ID now runs instead of failing as an unknown tool. See
[Tools and approvals](/en/docs/ai/tools-and-approvals).

No setting changes.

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
| ui.* | removed; see [Studio apps are plain HTML](#studio-apps-are-plain-html) |

Lists return at most 1,000 rows and raise `limit` when paging is needed. The
server sets created_by/updated_by and enforces each table’s everyone/own/managers
write rule. Personal KV is isolated per app and viewer across devices; anonymous
public-share visitors cannot use it or write database rows. Cloud calls fail with
CloudError and one of the documented stable codes. Secret-bearing HTTP responses
redact raw, prefixed, base64/base64url, JSON-escaped (including escaped slashes and ASCII Unicode escapes), and URL-encoded secret forms before reaching code.

## Assistant turns end loops and long runs with an answer

A chat turn, including scheduled and background ones, now stops using tools
and answers in three cases where it used to go on until it failed:

- In the last tenth of the run time limit (`ai.turn_timeout_minutes`, default
  30), so with the default after 27 minutes. A turn that used to fail with
  "Run time limit reached" now usually completes with what it has done and
  what is still open.
- When the same tool call fails twice with the same input, or after six tool
  searches in a row without a completed step, the model first gets a hint;
  when either pattern appears again, the turn answers without tools. A
  steering message gives the turn its tools back.

No setting changes. Operators who want turns to keep their full run time for
tools raise `ai.turn_timeout_minutes`. See
[Loops within a turn](/en/docs/ai/chat-runtime-and-streaming#loops-within-a-turn).

## Code tool failures are tool errors, and App action inputs are objects

Assistant's server-run code tools now report a call that does not complete as a
tool error, and the chat shows that step as failed. The code host returns such a
call as `CodeToolFailure` (`{failed: true, error, guidance?}`, exported from
`@k2b/cloud/ai/browser`). The earlier `{error}` results and the `kind: "input"`,
`kind: "host"`, and `retryable` fields are gone. A run whose code fails still
returns its snapshot with `status: "error"`. `cld assistant code run` and
`cld assistant code action` fail as before when a started call does not
complete; the error they report is now the `CodeToolFailure` object.

`code_action` takes its `input` as a JSON object and defaults to `{}`. JSON
text, numbers, arrays, and `null` are rejected, and a value that does not match
the action's schema returns `ACTION_INPUT_INVALID` naming each rejected field.
Publication rejects an action whose `inputSchema` does not have
`"type": "object"`; saved revisions keep compiling.

Studio Apps published earlier can still list an action with a scalar or array
`inputSchema`. That action can no longer be called: its author must change the
schema to an object, read the value from that object in the handler, and
publish again. To list the current publications whose action input is not an
object schema, run:

```sql
SELECT artifact.short_id, artifact.published_title, action->>'name' AS action
FROM assistant.artifacts artifact
JOIN assistant.artifact_revisions revision
  ON revision.artifact_id = artifact.id AND revision.revision = artifact.published_revision
CROSS JOIN LATERAL jsonb_array_elements(revision.source->'files') AS file
CROSS JOIN LATERAL jsonb_array_elements((file->>'content')::jsonb->'actions') AS action
WHERE file->>'path' = 'app.actions.json'
  AND action->'inputSchema'->>'type' IS DISTINCT FROM 'object';
```

An action without a `type` in its input schema stays callable with an object,
but its App cannot be published again until the schema says `"type": "object"`.

Update Core and Assistant together. While their versions differ, and when a
turn resumes a call that an earlier release completed, a failed call can still
reach the agent as a successful result, as in earlier releases.

## Assistant turns fold finished work into one line

The chat shows each Assistant turn in four places: one work line, the delivered
results, the newest text, and receipts for actions and decisions. See
[Chat interface](/en/docs/ai/chat-interface#four-places-per-turn).

`AiChatActions.renderCodePresentation` now receives an accessor instead of a
value. Cloud calls it once per `code_present` call, as soon as the call starts,
so the host can reserve its frame and keep a running session when the turn
ends. Replace `renderCodePresentation: (result) => <View result={result} />`
with `renderCodePresentation: (result) => <View result={result()} />`, and
treat `undefined` as "still running".

The server records two facts it did not record before:

- A turn that ends without a loop end of its own, such as a stop while an
  approval waits or a turn the sweep finalizes, stores `aborted` after a stop,
  or `error` when it failed or its wait expired, as the loop end of its last
  assistant message. Turns that ended this way before the upgrade show as
  finished.
- The stored result of a call the user approved carries the decision, so the
  approval stays visible as a receipt; a call that never returned keeps the
  decision on the message that holds it. Approvals decided before the upgrade
  show as ordinary steps, except Cloud actions, which always get a receipt.
- The time a secret prompt in Studio waits for its answer now counts as
  waiting instead of work, as approvals and survey answers do.

The live turn snapshot carries `actionWaitMs` and `waitingSince`, so a client
that reconnects shows the same work time. Both fields are optional: Core and
Assistant can update in either order, and open Assistant tabs show the new view
after a reload.

## Conversation streams announce provider retries

The conversation stream now sends a `provider_retry` event while a model call
waits to be retried after a transient provider failure; see
[Transient provider failures](/en/docs/ai/chat-runtime-and-streaming#transient-provider-failures).
Only `turn_finished` ends a turn. A client must ignore event types it does not
know, as the chat controller of earlier `@k2b/cloud` releases already does.

The `assistant` CLI plugin of earlier releases reads any event it does not know
as the end of the turn. At the first retry, `cld assistant` and
`cld assistant turns watch` stop following the turn and exit with status 0,
while the turn keeps running on the server; `--json` and `--jsonl` report a
finished turn without status and with empty text. A profile keeps its plugin
version until you update it, and `cld update` replaces only the `cld` binary.
Update the plugin of each profile:

```sh
cld plugins update assistant   # the current profile
cld plugins update --all       # every profile
```

## Assistant learns from private chats by default

Learning personalization from private chats is now on for everyone who has not
chosen. Earlier releases kept it off until a person turned it on. A person's
own choice always wins: Cloud stores a choice only when they save the **Learn
personalization from private chats** switch in **Assistant settings >
Personalization** or run `cld assistant personalization configure --learning`,
and they can turn learning off at any time. Saving **Use personalization** alone
no longer records a learning choice. Learning needs AI and a usable background
model, reads only private chats, and stays within the monthly budget described
in
[Personalization](/en/docs/ai/files-projects-and-personalization#use-personalization-for-durable-user-context).

Learning now considers only private-chat turns that finish while it is on.
When Core first starts this release, it marks every earlier turn and workflow
receipt of people who had not turned learning on as already considered, so the
new default never processes chats from before the upgrade. Later, chats that
finish while a person has learning off are never learned from either, also not
after they turn it on.

Earlier releases stored "off" for every person who ran an Assistant turn, so a
stored "off" can be an explicit choice or just the old default. Cloud cannot
tell them apart and keeps all of them off. Only people without a stored choice,
in practice those who have not used Assistant yet, follow the new default. To
see how many people keep an "off" from an earlier release, run:

```sql
SELECT count(*) FROM ai.user_prefs WHERE memory_learning_enabled = FALSE AND memory_learning_chosen_at IS NULL;
```

### Switch earlier "off" values to the default

Learning is private-data processing, so tell people before it starts, for
example in your release announcement: it is on unless they turn it off, it
saves facts, preferences, and repeated workflows only from their own private
chats that finish from now on, and they can review or delete every entry under
**Saved personalization**. If you then decide that the "off" values from
earlier releases should follow the new default, run:

```sql
UPDATE ai.user_prefs SET memory_learning_enabled = NULL
WHERE memory_learning_enabled = FALSE
  AND memory_learning_chosen_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM ai.memory_learning_runs run WHERE run.user_id = ai.user_prefs.user_id);
```

The statement never changes a choice saved since the upgrade, so you can run
it at any time. It also leaves out people for whom learning has already run at
least once: they had learning on, so their "off" is certainly their own choice.
Run history proves nothing about anyone else. An "off" from an earlier release
can still be deliberate, for example when someone turned learning on and off
again before it ever ran, and the statement switches those people on as well.
Learning then starts with chats that finish after the statement; their earlier
chats stay unprocessed.

There is no installation-wide setting for the default; learning stops only
while AI is disabled or no background model is available.

### Upgrade and roll back

Update Core and Assistant together and keep the mixed state short. A Core
replica of an earlier release shows learning as off for people without a
stored choice, although updated replicas already learn for them, and the chats
it finishes for people with learning off are not marked, so those chats can
still be learned from if learning is turned on for them later. An Assistant of
an earlier release saves both personalization switches together, so saving
**Use personalization** there also stores the learning switch as a choice.

Earlier releases treat a missing choice as off, but their settings dialog
sends the missing choice back, so saving only **Use personalization** fails for
those people. Before you roll back, store the earlier default for them and restore the
earlier column definition:

```sql
UPDATE ai.user_prefs SET memory_learning_enabled = FALSE WHERE memory_learning_enabled IS NULL;
ALTER TABLE ai.user_prefs
  ALTER COLUMN memory_learning_enabled SET DEFAULT FALSE,
  ALTER COLUMN memory_learning_enabled SET NOT NULL;
```

After a later upgrade, these people count as an "off" from an earlier release
again, and so does every "off" saved while the earlier release ran. Chats that
the earlier release finished can be learned from once learning is on for their
owner.

## Resources keep at least one manager

Grids Bases, Pulse Bases, Venues, and contact books now refuse a grant change
that would leave them without a manager. They answer `409` with code
`LAST_MANAGER`; Venue used to answer a removal of its last admin with `400`,
and Contacts answered both a removal and a lowering of the last admin with
`400`. API keys bound to the resource and user-delegated accounts do not count
as managers. Grids also refuses a **None** grant for the same person, group, or
account as the last manager.
The administration routes follow the same rule; an administrator recovers a
resource by granting a new manager first. Pulse, Venue, and Contacts now also
check under the same lock that the person who makes the change still manages
the resource.

Spaces, mailboxes, notebooks, Assistant projects and skills, and Studio
artifacts keep their own older checks for now. They also refuse to
remove the last admin, but they count every `admin` entry, including API keys
bound to the resource, and answer with their own status and message, not
`LAST_MANAGER`.

`PermissionEditor` locks the row of the only manager in every application,
including third-party applications on this release. Add the server check with
`ensureManagerRemains()` as described in
[Keep at least one manager](/en/docs/identity/authorization#keep-at-least-one-manager).
The editor counts only the entries it shows. If your editor hides every
service-account entry, as the API-key guide used to recommend, hide only the
resource-bound ones; otherwise a person who manages next to an agent is locked.
The access settings of contact books, Spaces, notebooks, and Venues now show
every grant except the resource's own API keys, which stay in the API key list.

Grids access lists now name people by their display name and show their photo.
The `displayName` of a person's entry in the Grids API and CLI is their
display name instead of their login name; match principals by ID, not by name.

## Info blocks follow one grammar

Markdown info blocks (`:::note`, `:::info`, `:::success`, `:::warning`, and
`:::danger`) follow one grammar in `MarkdownView`, the shared
`markdown.render()` helpers, Help, Notebooks, and PDF exports. Stored content
that relied on the older rules of one renderer can look different:

| Before | Now |
| --- | --- |
| The shared renderer drew a block inside a list item | Blocks work at the top level only; inside a list, a quote, or another block the text stays as written |
| A line that starts with `:::`, such as `:::trailing`, closed a block in the shared renderer | Only a line that holds just `:::` closes a block |
| The shared renderer read only bold, emphasis, and inline code in the body | The body is ordinary Markdown, including lists, links, and code |
| A block right after a paragraph line stayed paragraph text in the shared renderer | It starts a block, as in Notebooks |
| Notebooks showed `:::warning Before deleting` and `:::Warning` as plain text | Both render: the title is the visible heading, and the type takes any letter case |

Move a block out of a list, or end it with a bare `:::` line, to keep it
rendering. See [Markdown content](/en/ui/content/markdown#info-blocks) for the
exact rules.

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
[Capability readers ignore fields from newer releases](#capability-readers-ignore-fields-from-newer-releases).
Readers of earlier releases cannot read a manifest that carries `fileProvider`:
Core drops the application, and the other readers fail on the whole catalog
page. See [Roll out a provider](/en/docs/platform/file-providers#roll-out-a-provider).

## Capability readers ignore fields from newer releases

Capability manifests and catalog pages are now read tolerantly: a reader
ignores top-level fields that a newer Cloud release added and leaves out only
the entries it cannot read completely. Readers of earlier releases fail on a
whole catalog page, or skip the application, as soon as its manifest carries
one new field. See
[Read manifests from other Cloud releases](/en/docs/platform/capabilities#read-manifests-from-other-cloud-releases).

- Update `@k2b/cloud` once in your own applications. Their global search
  reads the catalog for Commands, as do `listCapabilityCatalog()`,
  `getCapabilityCatalogApp()`, and `CapabilityCatalogSchema`. Later manifest
  fields then no longer break them.
- Update the `capabilities` CLI plugin of each `cld` profile with
  `cld plugins update capabilities`.
- `app.start()` now rejects a capability declaration field its release does
  not define, at every level, instead of ignoring it: in the declaration, a
  Type, Query, Action, or Command, Universal Search, a search tag, or a stream.
  Remove such a field or update `@k2b/cloud` to the release that defines it.
- `CapabilityManifestSchema` is now a Zod pipe instead of an object schema. It
  no longer has `.shape`, `.extend()`, `.pick()`, or `.strict()`, and
  `z.input<typeof CapabilityManifestSchema>` is `unknown`. Parse with it and
  use the `CapabilityManifest` type for the result.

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

See [Refer to files and folders](/en/apps/filesv2#refer-to-files-and-folders).

## Assistant live updates use the shared live layer

Core now serves AI live updates on the shared live layer, at the same path
`/api/ai/live`, with one channel, `user`. Database triggers on the AI tables
write them to the platform outbox in the transaction of each change; who
receives a Project change is still decided when it is written. The visible
conversation streams over SSE in the browser too, from
`/api/ai/conversations/:id/stream`, as in the CLI. A returning tab replays the
updates it missed instead of reloading every Assistant view. See
[AI live updates](/en/docs/ai/chat-runtime-and-streaming#ai-live-updates).

The previous AI live protocol, its table, and its dispatcher are removed.
Code that used these exports stops type-checking:

| Removed | Use instead |
| --- | --- |
| `aiLiveRoutes`, `AiLiveRoutes`, and `AiLiveRoutesConfig` from `@k2b/cloud/ai/live` | Nothing: Core mounts the AI live socket |
| `latestAiInvalidationCursor(userId)` from `@k2b/cloud/ai/live` | `aiLive.cursor()` from `@k2b/cloud/ai/live` |
| `AI_LIVE_WS_TYPE`, `AiLiveClientMessage`, `AiLiveClientMessageSchema`, `AiLiveServerMessage`, `AiLiveServerMessageSchema`, `AiLiveCursorSchema`, `AiLiveRevocationCode`, `AiLiveErrorCode`, `AiTurnErrorCode`, `AiStreamEventSchema`, `aiTurnEventMessage`, and `parseAiLiveServerMessage` from `@k2b/cloud/ai/live-events` and `@k2b/cloud/ai` | `liveConnection()` from `@k2b/cloud/browser/live` speaks the socket protocol; parse the data with `AiInvalidationSchema` |
| `createAiLiveConnection`, `AiLiveConnection`, and `CreateAiLiveConnectionOptions` from `@k2b/cloud/ai/solid` | `createAiChatController()` with its default SSE stream, plus `liveConnection("/api/ai/live").subscribe("user", {}, …)` |
| `createPgOutbox()` options `onDelivered` and `maxAttempts`, and its unordered mode without `orderBy` and `sequence`, from `@k2b/cloud/services/outbox` | `orderBy` and `sequence` are required; a published row is deleted, and a failing row is retried until it is published |

`AI_INVALIDATION_DOMAINS`, `AiInvalidationSchema`, `createAiChatController()`,
`AiConversationStreamTransport`, `parseAiSse()`, and the conversation SSE
route stay. The data of an AI live update is the `AiInvalidation` it was
before.

### Update Core first

1. Replace every Core replica with this release, and make sure no Core replica
   of an earlier release starts again afterwards. Core's migration replaces
   `ai.enqueue_live_for_user()`; an earlier Core that starts again restores
   its own version, and its updates then reach no current Assistant tab.
2. Then update Assistant and Gateway Ops.

Assistant tabs that are open during the update lose their live socket once
and show "Live access changed or expired." until they are reloaded. Turns keep
running on the server; a frontend tool or approval that waits for such a tab
waits until it is reloaded. A tab of the new Assistant that reaches an earlier
Core reloads once and then shows that live updates stopped.

Gateway health reports an error on Core while `ai.enqueue_live_for_user()`
does not write to `events.outbox`: "AI live updates are not published: an
older Core restored ai.enqueue_live_for_user". Stop every older Core replica,
then restart one current Core replica; its migration restores the function.
Gateway Ops of this release also reports this error while Core's migration
has not run yet.

Proxies in front of Cloud must not buffer `text/event-stream` responses,
because browsers now stream conversations over SSE.

### Roll back

Roll back Core, Assistant, and Gateway Ops together, as the whole release.
Gateway Ops of this release would report the function that the earlier Core
restores as the error above and ask you to stop that Core. The earlier Core
restores its table and function when it starts. AI live updates that this
release wrote but had not published yet stay in `events.outbox`; they are
hints only, and you can delete them:

```sql
DELETE FROM events.outbox WHERE kind = 'live' AND app_id = 'core';
```

### Removed in a later release

Nothing writes `ai.live_invalidation_outbox` or the topic
`cloud-ai-invalidations` anymore. Until a later release removes both, an
earlier Core that still runs during the update finds an empty table instead of
an error, and the topic keeps its 128 MiB reservation; see
[Deployment requirements](/en/docs/operations/deployment-requirements).

## Notices have one calm look

`NoticeCard` from `@k2b/ui` has one appearance: a light tint of its tone, no
icon, and neutral text. Its API and appearance stay unchanged. Markdown
callouts now show a type icon and a title in the tone colour. Code that used
the removed API stops type-checking; update it as follows.

| Old | Current |
| --- | --- |
| `NoticeCard` without `tone`, shown as a warning | Set `tone="warning"` where a warning is meant; without `tone` a notice is now `neutral` |
| `NoticeCard` `icon` | Removed. Name the state in `title` instead |
| `NOTICE_CARD_ICONS` | Removed |
| `NOTICE_CARD_CLASSES.inner` and `.icon` | Removed. Put the title and body directly in the root |
| `markdown.render()` and `markdown.renderSync()` option `{ notices }` | Removed. Every Markdown callout shows a type icon and tone |

Markdown callouts show a decorative type icon and a tint, with the icon and
title in the tone colour. Body text stays neutral.
An explicit `:::warning Before deleting` title stays the visible heading. An
untitled callout names its type for screen readers only; sighted readers see
the icon and tint. Add a title where the type matters. See [Notices](/en/ui/feedback/blocks) and
[Use callouts](/en/ui/feedback/blocks).

## Grids writes live updates through the platform outbox

Grids writes its live updates through the platform outbox that Core's
migration creates, in the transaction that makes a change, so a committed
change can no longer miss open pages. Update Core before Grids: Grids does not
start until `events.outbox` exists. See
[Live updates](/en/docs/automation/live-updates).

Grids pages share one socket on `/api/grids/live` with three channels:
`records` follows the records of one table, `metadata` the structure and
access of one Base, and `runs` the runs of one workflow. The socket reads the
topic `cloud:live:grids` and checks, when it delivers an update, that the
reader may read the Base, by the same rules as the Grids API. A changed grant
and a deleted Base check the readers of the Base's tables, structure, and runs
at once. The socket accepts every credential the Grids API accepts, so pages
in the device app receive live updates too. A returning tab receives what it
missed instead of checking the Base structure again; the check every 30
seconds is gone.

`grids.enqueue_record_event()` keeps its signature. Besides the record event
that feeds record-event workflows and the change feed (`/changes`), it now
writes the live update of the table, and of every Combined table that shows a
changed field. The change feed, record-event triggers, and their workflow queue
are unchanged. A run update is written right after the workflow runtime has
stored the transition; one above 32 KiB makes open run details read the run
again.

A workflow action in a published Grids app no longer holds its status request
open until the run changes. The page asks for the status again after half a
second, then less often, at most every two seconds, as it already did when
live updates were unavailable.

The first Grids start after the update replaces
`grids.enqueue_record_event()`. Replicas of the previous version that still
run during a rolling update then write the live updates of record changes as
well, and the new replicas publish them; structure and run updates of an old
replica reach only tabs connected to it. A replica of the previous version
that starts during the rollout puts the previous function back, so new tabs
miss record updates until a new replica starts again. For one release,
`/api/grids/ws` closes the socket of a tab opened before the update with
`reload_required`; the tab shows that live updates stopped and offers a
reload.

Nothing writes the previous topics `grids:records`, `grids:metadata`, and
`grids:workflow-runs` anymore. Their streams keep their reservations of 1 GiB,
128 MiB, and 512 MiB until the next release removes them together with
`/api/grids/ws`; see
[Deployment requirements](/en/docs/operations/deployment-requirements).

If you roll Grids back, its start restores the previous function and live
updates work as before. Updates the new version wrote but did not publish yet
wait in `events.outbox` until Grids is updated again.

## Mail writes live updates through the platform outbox

This section describes the historical outbox transition. Its rolling-upgrade
and rollback behavior applies only before the later `principal_assignees`
schema boundary. For a current Mail upgrade, follow the
[Mail assignment cutover](/en/docs/operations/mail-assignee-cutover): stop
every old Mail process before migration. An older image refuses startup
afterward; recovery requires a fix-forward or coordinated restoration of the
pre-upgrade backup, not a binary-only rollback.

Mail writes its live updates through the platform outbox that Core's migration
creates, from the trigger on its activity log, so they are part of the
transaction that records a change. Update Core before Mail: Mail does not start
until `events.outbox` exists. See
[Live updates](/en/docs/automation/live-updates).

Mail pages follow a mailbox on `/api/mail/live` with the channel `mailbox`,
which reads the topic `cloud:live:mail` and checks the reader's access when it
delivers an update. The mailbox view, the composer, and the mailing list dialog
of a page share one socket instead of opening one each, and a returning tab
receives what it missed instead of loading the view again. The socket accepts
every credential the Mail API accepts, so pages in the device app receive live
updates too.

During that historical outbox transition, the first Mail start replaces `mail.enqueue_live_invalidation()`
and drops `mail.live_invalidation_outbox`. The function keeps its signature, so
replicas of the previous version that still run during a rolling update write
their changes to the platform outbox as well, and the new replicas publish them.
A tab connected to a previous replica receives no updates until that replica
stops; for one release, `/api/mail/ws` then closes its socket with
`login_required`. A mailbox view reloads once. A compose page opened on its own
before the update receives no live updates until it is reloaded; its draft
lease still protects the draft. Previous replicas log
`Outbox reconcile failed` until they stop, because their table is gone.

Nothing writes the previous topic, `mail:invalidations`, anymore. Its events
expire after 24 hours, but its stream keeps its 1 GiB reservation until the
next release removes it together with `/api/mail/ws`; see
[Deployment requirements](/en/docs/operations/deployment-requirements).

Before the assignment cutover, rolling back that outbox release leaves its pages without live
updates until Mail is updated again, because the database keeps the new
function. Reloading a page shows the current state. The updates written
meanwhile wait in `events.outbox` and are published by the next Mail start.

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
[Files references survive rename and move](#files-references-survive-rename-and-move).
An ID stays valid only while the file
keeps its device and inode, so back up each root with its `.filegate`
directory, ownership, ACLs, and extended attributes together with the complete
`state_dir`, with Filegate stopped. Restoring copies onto new inodes or another
device assigns new IDs. Follow Filegate's backup and recovery guide.

## Spaces writes live updates through the platform outbox

Spaces writes its live updates in the transaction that makes the change,
through the platform outbox that Core's migration creates, so a change can no
longer commit without reaching open pages. Update Core before Spaces: Spaces
does not start until `events.outbox` exists. See
[Live updates](/en/docs/automation/live-updates).

Spaces pages follow a Space on `/api/spaces/live` with the channel `space`,
which reads the topic `cloud:live:spaces` and checks the reader's access when
it delivers an update. For one release, `/api/spaces/ws` answers tabs that were
open during the upgrade with a request to load the page again; such a tab
reloads once. While replicas of both versions run, a change handled by an older
replica reaches a new tab only after its next reload, and a tab whose page and
socket come from replicas of different versions can reload and then show "Live
updates are unavailable right now" until the rollout finishes; reloading the
page after the rollout restores live updates. Nothing writes the
previous topic, `cloud:spaces:events:items`, anymore. Its events expire after
24 hours, but its stream keeps its 1 GiB reservation until the next release
removes it together with `/api/spaces/ws`; see
[Deployment requirements](/en/docs/operations/deployment-requirements).

## Mail folders choose where their mail appears

A Mail folder's sidebar switch became a display with three values:
`everywhere`, `folder_only`, and `hidden`. A conversation whose mail lies only
in `folder_only` or `hidden` folders leaves All mail, the work views except
Assigned to me and Send problems, their counts, the cross-mailbox overview, and
the agent tools that list them; search and saved views still find it. See
[Mail](/en/apps/mail#choose-where-a-folders-mail-appears).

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

## Contacts writes live updates through the platform outbox

Contacts writes its live updates in the transaction that makes the change,
through the platform outbox that Core's migration creates. Update Core before
Contacts: Contacts does not start until `events.outbox` exists. See
[Live updates](/en/docs/automation/live-updates).

The Contacts socket reads the topic `cloud:live:contacts`. With one Contacts
replica, tabs that are open during the upgrade reload once. While replicas of
both versions run, a change handled by an older replica reaches a new tab only
after its next reload, and a tab whose page and socket come from replicas of
different versions can reload and then show "Live updates stopped" until the
rollout finishes; reloading the page after the rollout restores live updates.
Nothing writes the previous topic, `cloud:contacts:events:changes`, anymore.
Its events expire after 24 hours, but its stream keeps its 1 GiB reservation
until a later release removes it; see
[Deployment requirements](/en/docs/operations/deployment-requirements).

A moved contact now arrives as a deletion in its source book and a creation in
its target book, so a reader of one book does not learn the other. Another tab
that shows the moved contact closes its details instead of following it.

## Live updates are served by routes(); subscribe() is removed

`defineLive()` from `@k2b/cloud/events` returns `routes(channels)`, the
application's live socket, instead of the interim `subscribe()`. Declare a
channel for each kind of subscription, mount `routes(channels)` at
`/api/<application ID>/live`, and subscribe from the browser with
`liveConnection()` from `@k2b/cloud/browser/live`. Remove the socket that
read `subscribe()`. See [Live updates](/en/docs/automation/live-updates) and
[Realtime UI](/en/docs/frontend/realtime-ui).

Contacts moved to `/api/contacts/live` with the channels `book` and `all`. For
one release, `/api/contacts/ws` answers tabs that were open during the upgrade
with a request to load the page again; such a tab reloads once. The next
release removes it.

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

## Venue objects no longer carry a calendar token

Venue objects in API responses, such as `GET /api/venue/venues`, and the
`cld venue` output no longer include `icalToken`. The venue-wide token had no
route since calendar links became personal, but every reader of a venue
received it. A person's calendar link comes from `GET /api/venue/calendar/my`.
On startup, Venue drops the unused `venue.venues.ical_token` column, and an
older Venue image fails to start without it. To roll Venue back to an older
image, first restore the column; no backup restore is needed:

```sql
ALTER TABLE venue.venues ADD COLUMN IF NOT EXISTS ical_token TEXT UNIQUE NOT NULL DEFAULT encode(gen_random_bytes(24), 'hex');
```

Every venue gets a new token that no route accepts, and the next upgrade drops
the column again. See [Venues](/en/apps/venue).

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

## Service accounts gain standalone and agent kinds

`ServiceAccount.kind` is now `user_delegated`, `resource_bound`, `standalone`,
or `agent`. Application code that treated every userless service account as
resource-bound must check `kind === "resource_bound"` before reading `appId`,
`resourceType`, or `resourceId`; a standalone account authenticates like a
user with its own grants. OAuth clients may bind a standalone account for the
client-credentials grant, and its access tokens carry `service_account_kind:
"standalone"` or `"agent"`. No migration is required: the `auth.service_accounts`
check constraints widen in place, and existing delegated and resource-bound
accounts, keys, and clients are unchanged. Operators provision agents with
`cld admin agents` and revoke them by disabling the account. See
[Agents](/en/docs/identity/service-accounts).

## The cloud-cli skill comes from cld

`cld update` no longer downloads `cloud-cli-skill.tar.gz`; the core skill is
embedded in `cld`, and `cld` writes it together with the installed modules'
references to every target in `skills.targets`. `cld update --skills-dir <dir>`
now adds a target instead of choosing one for a single run, and
`--claude-symlink` adds `~/.claude/skills` as a target that receives a copy
instead of a symlink; an existing symlink there is replaced by the copy. The
installer's `--skills-dir`, `--no-skills`, and `--claude-symlink` keep their
meaning and register the targets through `cld skills add`. The release still
publishes `cloud-cli-skill.tar.gz` for `cld` versions before this change. See
[Application CLI modules](/en/docs/platform/cli-modules#write-the-skill-for-agents).

A config from `cld` 0.17 or earlier has no `skills` entry, because only the
first `cld login` asked for targets. Updating such an installation to 0.19
therefore wrote no skill, and `cld skills list` reports no target. `cld update`
and `cld skills sync` now ask once when the config has no `skills` entry;
`--yes` takes `~/.agents/skills`, and without a terminal they write nothing and
print the `cld skills add` command. To restore the skill, run
`cld skills add ~/.agents/skills` once, or `cld update --yes` once `cld` runs a
release with this change. A target list emptied with `cld skills remove` stays
empty.

## First-party CLI modules are served plugins

`cld` no longer bundles the application modules (`account`, `admin`, `apps`,
`capabilities`, `accounts`, `api-docs`, `assistant`, `contacts`, `faq`,
`filesv2`, `grids`, `ipa-hosts`, `mail`, `notebooks`, `oauth`, `pulse`,
`spaces`, `tools`, `venue`). Each Cloud serves them as plugins, and a profile
installs the versions of its Cloud: accept the offer after `cld login`, or run
`cld plugins install --all`. A Cloud released before its applications served
plugins offers none; upgrade the Cloud or keep the previous `cld` for it.
Scripts that ran `cld <module> …` on a fresh machine must install the module
first. `tools` needs a Cloud to install from as well. The `cloud-cli` skill
ships no application references any more; `cld <module> reference [file]`
prints them from the installed plugin. See
[Application CLI modules](/en/docs/platform/cli-modules#install-a-plugin).

## CLI plugin installation

`cld plugins install <name>` now installs the plugin that the current
profile's Cloud serves. An npm package needs the `npm:` prefix, for example
`cld plugins install npm:@example/inventory-cli@1.4.0`; a bare package name no
longer reaches the npm registry. Local paths and `.tgz` archives are unchanged.
`cld plugins list --json` returns one row per plugin with `profile`, `name`,
`app`, `installed`, `available`, `status`, and `source` instead of the package
plugin fields `id` and `package`. See
[Application CLI modules](/en/docs/platform/cli-modules#install-a-plugin).

## Grids CLI commands

The `cld grids` commands for bases, tables, and records use the shared `cld`
verbs. The old names are removed without aliases; scripts must switch to the
new names. Arguments, flags, and `--json` output are unchanged, and every base,
table, or record argument now also accepts an address such as
`<base>:<table>/<record id>`. See
[Grids](/en/apps/grids).

| Old command | New command |
| --- | --- |
| `list`, `bases list` | `bases ls` |
| `bases get`, `tables get`, `records get` | `bases show`, `tables show`, `records show` |
| `bases create`, `tables create`, `records create` | `bases add`, `tables add`, `records add` |
| `bases update`, `tables update`, `records update` | `bases set`, `tables set`, `records set` |
| `bases delete`, `tables delete`, `records delete` | `bases rm`, `tables rm`, `records rm` |
| `tables list`, `records list` | `tables ls`, `records ls` |

## Mail CLI commands

The everyday `cld mail` commands use the shared verbs and addresses. The old
names are removed without aliases; scripts must switch to the new names. A
mailbox is its ID or exact name, a folder is `<mailbox>:<path>` such as
`"Support:Projekte / 2025"`, and an ambiguous name or path fails with `409`
and lists its candidates. Triage commands take up to 50 conversation IDs as
arguments and act on the Inbox unless `--in <folder>` names another source
folder. Administration, provider, identity, automation, workflow, operator,
repair, and storage commands keep their names. See
[Mail](/en/apps/mail#automate-mail-from-the-terminal).

| Old command | New command |
| --- | --- |
| `list` | `ls` |
| `conversation list [--folder <id>]` | `ls <mailbox>[:<folder path>]` |
| `conversation get` | `show <conversation>` |
| `message get` | `cat <message>` |
| `conversation assign --conversation <id>... --to <user>` | `assign <conversation>... --to <user>` |
| `conversation archive --source <folder-id>` | `archive <conversation>... [--in <folder>]` |
| `conversation move <conversation> <folder-id> --source <folder-id>` | `mv <conversation>... --to <folder> [--in <folder>]` |
| `conversation trash --source <folder-id>` | `rm <conversation>... --yes [--in <folder>]` |
| `conversation read`, `unread` | `read`, `unread <conversation>...` |
| `conversation star`, `unstar` | `flag`, `unflag <conversation>...` |
| `conversation tag add --conversation <id> --tag <id>` | `tag add <conversation>... --tag <tag>` |
| none | `tag rm <conversation>... --tag <tag>` |
| `conversation junk`, `not-spam --source <folder-id>` | `conversation junk`, `not-spam <conversation>... [--in <folder>]` |
| `conversation keyword add <conversation> <keyword> --source <folder-id>` | `conversation keyword add <conversation>... --keyword <keyword> [--in <folder>]` |
| `comment list`, `add`, `edit`, `delete` | `comments list`, `add`, `update`, `delete` |
| `send --identity --to --subject --body [--attach]` | `draft create ...`, `draft attachment add ...`, then `send <draft>` |
| `search --folder <name>` | `search --folder <path>`; a path matching several folders fails instead of searching all of them |

`send` now sends an existing draft instead of composing one. The new
`reply <conversation>` and `forward <conversation> --to <address>` create reply
and forward drafts from the latest message; `draft create --intent` still
works.

The Mail API adds `GET /api/mail/resolve?mailbox=<ref>[&folder=<ref>]`, which
resolves a mailbox ID or name and a folder ID or path, and answers `404` or
`409` with the candidates. No stored data changes.

## Files CLI commands

`cld filesv2` was rebuilt around shell-like verbs and file addresses. The old
command names are removed without aliases; scripts must switch to the new
names. Files are addressed as `<area>:/path` or by file ID instead of a base ID
followed by a path, `--path`, or `--to`. The area is `me`, a group's exact name
or ID, or a full area ID from `ls`; an ambiguous name fails with status 409 and
lists every candidate. Administrator commands use `--storage` instead of
`--area` and address directories as `<storage>/<users|groups>/<name>` or
`<storage>/archive/<archive-id>`. See
[Files](/en/apps/filesv2#use-the-cli).

| Old command | New command |
| --- | --- |
| `bases list` | `ls` |
| `list <base> --path <path>` | `ls <area>:/<path>` |
| `stat <base> <path>` | `stat <file>` |
| `download <base> <path> --out <local>` | `get <file> [<local>]` |
| `archive <base> <path>... --out <local>` | `get <folder> [<local>]`, `zip <entry>... --out <local>` |
| `upload <base> <local> --to <path>` | `put <local> <file>` (`--parents` creates folders) |
| `mkdir <base> <path>` | `mkdir [-p] <folder>` |
| `rename <base> <path> <name>` | `mv <file> <new-file>` in the same folder |
| `move <base> <path>... --to <folder>` | `mv <entry>... <folder>/` |
| `copy <base> <path>... --to <folder> [--target-base <base>]` | `cp <entry>... <folder>` |
| `delete <base> <path>...` | `rm <entry>... --yes` |
| `search <base> <query> --path <path>` | `search <folder> <query>` |
| `trash list <base>`, `trash restore <base> <id>` | `trash list <area>`, `trash restore <area> <id>` |
| `versions list <base> <path>` | `versions list <file>` |
| `versions download <base> <path> <id> --out <local>` | `versions get <file> <id> <local>` |
| `versions restore <base> <path> <id>` | `versions restore <file> <id>` |
| `versions comment <base> <path> <id> <text>` | `versions update <file> <id> --comment <text>` |
| `shares create <base> <path>...` | `shares add <entry>...` |
| `shares revoke <id>` | `shares revoke <id> --yes` (unchanged name) |
| `favorites add\|remove <base> <path>` | `favorites add\|remove <entry>` |
| `documents create <base> <path>` | `documents create <file>` |
| `documents markdown <base> <path>` | `documents create <file> --kind markdown` |
| `edit-url <base> <path>` | `edit-url <file>` |
| `thumbnail <base> <path> --out <local>` | `thumbnail <file> <local>` |
| `templates get <id>` | `templates show <id>` |
| `templates use <id> <base> <path>` | `templates use <id> <file>` |
| `admin templates import <base> <path>` | `admin templates import <file>` |
| `admin … --area <cloud\|freeipa>` | `admin … --storage <cloud\|freeipa>` |
| `admin files list --area --kind --name\|--archive-id --path` | `admin files ls <directory>[:/<path>]` |
| `admin files download <path> … --out <local>` | `admin files get <directory>:/<path> <local>` |
| `admin files delete <path> …` | `admin files rm <directory>:/<path> --confirm-path … --yes` |
| `admin versions list\|delete <path> …` | `admin versions list\|delete <directory>:/<path> …` |
| `admin directories archive\|retire\|delete <name> --area --kind` | `admin directories archive\|retire\|delete <storage>/<kind>/<name>` |
| `admin shares revoke <id>` | `admin shares revoke <id> --yes` (unchanged name) |

`tree` and `cat` are new. `recent`, `favorites list`, `shares list`,
`templates list`, and the remaining administrator commands keep their names.
The Files API adds `GET /api/filesv2/entries/:id`, which resolves a file ID
with the same access checks as a path. No stored data changes.

## Contacts CLI commands

`cld contacts` now uses the shared command verbs and addresses contacts by
ID or `<book>:<name>`. The old command names are removed without aliases;
scripts must switch to the new names. The `--book` and `--contact` flags and
the local default book (`use`, `current`) are gone: pass the book in every
address. `show --email <address>` finds a contact by email. Contact JSON input
is `--from <file|->` instead of `--json-input` and `--stdin`; note text is
`--from <file|->` or `--content <text>` instead of `--file` and `--stdin`.
Destructive commands need `--yes` without a terminal. See
[Contacts](/en/apps/contacts#automate-contacts-from-the-terminal).

| Old command | New command |
| --- | --- |
| `books` | `ls` |
| `use`, `current` | removed; pass the book in every address |
| `book` | `show <book>:` |
| `create-book [--use]`, `update-book`, `delete-book` | `books add`, `books update`, `books delete` |
| `list` | `ls <book>` (`--q`, `--tag`) |
| `get` | `show <contact>`, `show --email <address>` |
| `create` | `add <book>[:<name>]` |
| `update` | `set <contact>` |
| `move --target-book` | `mv <contact> <book>` |
| `delete` | `rm <contact>` |
| `notes`, `note`, `update-note`, `delete-note` | `notes list`, `add`, `update`, `delete` |
| `tags`, `create-tag`, `update-tag`, `delete-tag` | `tags list <book>`, `tags add\|update\|delete <book>:<tag>` |
| `import-preview` | `import <book> --from <file\|-> --dry-run` |
| `--query` | `--q` |
| `--output` | `--out` |
| `--firstName`, `--per_page`, and other camelCase or snake_case aliases, `--parent-contact` | the kebab-case flag (`--first-name`, `--per-page`), `--parent` |

`import` without `--dry-run` now creates the previewed contacts, skipping
matches unless `--include-duplicates` is given. `search`, `tree`, `export`,
and the `access` group keep their names. The Contacts API adds
`GET /api/contacts/resolve`. No stored data changes.

## Notebooks CLI commands

`cld notebooks` was rebuilt around note addresses and a local Markdown mirror.
The old command names are removed without aliases; scripts must switch to the
new names. Notes are addressed as a note ID, `<notebook>:<path>`, or a file in
a pulled mirror instead of `--notebook` and `--note` flags, and the local
default notebook (`use`, `current`) is gone. Content input is `--from <file|->`
or `--content <text>` instead of `--file`, `--stdin`, and `--content`. See
[Notebooks](/en/apps/notebooks#automate-notebooks-from-the-terminal).

| Old command | New command |
| --- | --- |
| `list` | `ls` |
| `use`, `current` | removed; pass the notebook in every address |
| `get` | `stat <notebook>:` |
| `notes` | `ls <notebook>[:<path>]` |
| `note`, `content`, `read` | `stat <note>`, `cat <note>` (`--json`, `--numbered`, `--blocks`) |
| `block` | `cat <note> --block <name>` |
| `create-note` | `write <notebook>:<path> [--parents]` |
| `edit --set-content` | `write <note>` |
| `move-note` | `mv <note> <target>` |
| `copy-note` | `cp <note> <notebook>[:<path>]` |
| `delete-note` | `rm <note>` |
| `lock-note` | `lock <note>` |
| `search --all`, `tag-notes` | `search [query] [--notebook] [--tags]` |
| `favorite`, `unfavorite`, `favorites` | `favorites add`, `favorites remove`, `favorites list` |
| `comments`, `add-comment`, `update-comment`, `delete-comment` | `discussion list`, `add`, `update`, `delete` (named `comments` until the page discussion moved) |
| `versions`, `version`, `restore-version` | `versions list`, `versions cat`, `versions restore --into` |
| `upload-attachment` | `attach <note> <file>` |
| `attachments`, `download-attachment`, `delete-attachment` | `attachments list`, `download`, `delete` |
| `attachment`, `attachment-usage` | `attachments list --json`, usage shown by `attachments delete` |
| `create-from-template` | `create <name> --template <id>` |
| `api-keys`, `create-api-key`, `revoke-api-key` | `api-keys list`, `create`, `revoke` |
| `snapshot`, `update-snapshot`, `snapshot-logs`, `run-snapshot` | `snapshots show`, `set`, `logs`, `run` |
| `--output-file` | `--out` |

`cld notebooks create` now creates an empty notebook without the welcome note;
the web UI still seeds it. The Notebooks API adds `GET /api/notebooks/notes/:noteId`,
`GET /api/notebooks/:id/outline`, and `GET /api/notebooks/:id/resolve`, and
`POST /api/notebooks/:id/notes` accepts `parentPath` and `createParents`. No
stored data changes.

## Spaces CLI commands

`cld spaces` now uses the shared `cld` verbs and item addresses. The old
command names are removed without aliases; scripts must switch to the new
names. An item is addressed as an item ID or `<space>:<title>` instead of a
leading space argument or `--space`, and the local default space (`use`,
`current`) is gone. Text input is `--from <file|->` instead of `--file` and
`--stdin`; `--page-size` is `--per-page`. See
[Spaces](/en/apps/spaces#automate-spaces-from-the-terminal).

| Old command | New command |
| --- | --- |
| `list` | `ls` |
| `use`, `current` | removed; name the space in every address |
| `get [space]` | `show <space>:` |
| `create` | `create` (no `--use`) |
| `items [space]` | `ls <space>` |
| `items --assigned-to me`, `unassigned` | `ls <space> --mine`, `--unassigned` |
| `items --deadline`, `--activity inactive` | `ls <space> --due`, `--inactive`; new `--due-before` |
| `item [space] <item>` | `show <item>` |
| `add-item [space] <title> --column` | `add <space>:<title> [--column]` (defaults to the first column) |
| `update-item [space] <item>` | `set <item>` |
| `update-item --column` | `mv <item> <column>` |
| none | `rm <item> --yes`, `assign <item> <user\|me\|none>`, `due <item> <date\|none>` |
| `blockers`, `blocks` | `deps <item>` |
| `block <task> <blocker>` | `deps <task> --add <blocker>` |
| `unblock <task> <blocker>` | `deps <task> --rm <blocker>` |
| `comments` | `comments list` |
| `comment` | `comments add` (new `comments update`, `comments delete`) |
| `attachments` | `attachments list` |
| `add-attachment --file <path>` | `attachments add <item> <path>` |
| `download-attachment --output` | `attachments download <item> <attachment> --out` |
| `delete-attachment` | `attachments delete` |
| `checklist add --label <text>` | `checklist add <item> <text>` |
| `references remove` | `references delete` |
| `calendar --from --to` | `calendar <start> <end>` |
| `overlap --from --to --exclude-item` | `overlap <start> <end> --exclude <item>` |
| `activity`, `work`, `claim`, `release`, `progress`, `done`, `reopen`, `invitation context`, `invitation draft`, `access …` | unchanged names; the item is one address argument |
| `--file`, `--stdin` | `--from <file\|->` |
| `--page-size` | `--per-page` |

The Spaces API adds `GET /api/spaces/items/:itemId` and
`GET /api/spaces/resolve?space=&title=`; the item filter accepts
`deadlineBefore`, and assignable users include `uid`. No stored data changes.

## Workflow action costs

Move budget counts from `plan().consumes` into the action's `cost(ctx, config)`
hook. `plan()` now produces only dry-run summaries, issues and optional output;
it is never called during execution. Both modes use `cost()` for budget counts.
Update all action declarations together with the platform; there is no fallback
to `plan().consumes`. No stored workflow data migration is required.
See [effect budgets](/en/docs/automation/effects-retry-and-reconciliation#plan-and-charge-effects).

## Contextual Universal Search

Search Queries now accept an optional resource scope in the canonical input
schema and may declare local `scopeTypes`. Update all search-provider images
together with the platform; old manifests do not match the new shared schema.
No stored data changes are required. Use
[the shared browser search API](/en/docs/platform/search#open-search-from-an-application)
in place of app-local navigation Spotlight dialogs. Selection pickers remain
separate.

## Production configuration cleanup

Built-in images use production mode and port 3000. Remove runtime `APP_ID`
and `PORT` overrides; application identity comes from its declaration. Build
and development scripts still accept `APP_ID` to select an application.

FreeIPA no longer imports environment configuration. Configure the `freeipa.*`
settings, including group rules, in administration. Remove Cloud-side
`FREEIPA_*`, `GROUPS_*`, `FILEGATE_URL` and `FILEGATE_TOKEN` bootstrap inputs. Filegate's own server configuration remains separate.

Grids query limits moved to `grids.query_pool_size`, `grids.query_concurrency`,
`grids.query_queue_limit` and `grids.query_queue_timeout_ms` on its admin page.
Remove the corresponding `GRIDS_QUERY_*` environment variables. Restart all
Grids instances after saving these settings.

Mail's unreleased Google/Microsoft managed OAuth integration has been removed:
provider environment variables, `mail.oauth.*` settings, browser callbacks,
automatic token refresh and reconnect flows are no longer available. Users
create IMAP/SMTP connections with a password, app password or manually supplied
access token. Manual access tokens are not renewed automatically. No migration
of old alpha managed OAuth connections is provided; use a fresh Mail schema.
The Cloud OAuth application and its client integrations are unchanged.

Mail's alpha migration chain (versions 1 to 126) was collapsed into a single
baseline schema. Mail has never been deployed, so no upgrade path exists: a
development database that still holds the old versions is refused at startup and
is reset with `DROP SCHEMA mail CASCADE;`.

Pulse is included in production Compose and the release image set. Fresh Core
installations use an explicitly supplied temporary `ADMIN_LOGIN_TOKEN` for
first access; see [Deployment requirements](/en/docs/operations/deployment-requirements).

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

## Mail automation authority is mandate-only

Mail incoming automations no longer create, store or forward user API tokens.
Spaces actions require a mandate and Mail's app-bound `identity:invoke`
credential. The authority-mode flag and credential backfill have been removed.

Mail is unreleased alpha, so this change does not convert old automation data.
Use a fresh Mail schema when replacing an older alpha installation. Existing
test data and previously issued credentials are not deleted automatically;
resetting them is a separate operator action, not an application startup step.

## Notebook scripts are now inert Markdown

Notebooks no longer executes fenced `script` blocks. Existing source remains
in each note as visible code. Use `:::toc` for an in-note contents list and
`:::query` with named `:::data` properties for notebook summaries. Update
automation that sends `scriptsEnabled` or uses `--scripts-enabled`; the
setting and script-specific APIs are removed.

The shared `markdown.render()` and `markdown.renderSync()` helpers also render
`script` fences as ordinary code blocks. They no longer emit executable source
carriers or output containers. Application authors must remove any custom
enhancer that depended on those carriers; Markdown rendering does not execute
user code. Help examples remain inert.

## Identity authority rollout prerequisites

Deploy Core's purpose-specific session and invocation JWKS endpoints before
their consumers. Every Core replica behind the configured JWKS origin must
support them, including when Core is itself a consumer. Mixed old/new endpoint
pools can fail on cold caches. Drain every old replica before the coordinated
hard cut; no issuance-mode or old-writer fallback remains. See the
network, database, clock, and rollout requirements in
[Runtime configuration](/en/docs/operations/runtime-configuration).

The public gateway now rejects HTTP and WebSocket paths containing an
`_internal` segment. Broker callers must use the private Core origin. This is
an ingress boundary, not a substitute for workload authentication.

## Confirmed-only mandate coordinates require a coordinated cutover

The mandate uniqueness index now covers confirmed active or paused rows only.
This prevents pending registrations from reserving another workload's identity.
The previous targeted `ON CONFLICT` statement cannot run against that new
index and fails with PostgreSQL `42P10`. This schema change is not compatible
with old mandate-writing processes.

Before starting a Core version that migrates this index:

1. stop mandate-writing Core and application processes, including background
   workers and separately deployed applications using the old Cloud package;
2. update every writer to the version using `ON CONFLICT DO NOTHING`;
3. start updated Core to migrate, then start the updated application writers;
4. verify interactive creation, pending confirmation, and background delivery
   before restoring workload creation traffic.

Do not restart old mandate writers against the new schema. An operator needing
a rolling upgrade must first deploy a compatibility release that changes only
the insert conflict handling on every writer, then deploy the index migration.
This mandate-index change does not itself revoke credentials. The JWT-only
browser and OAuth hard cut below must be coordinated with it.

## Widget response validation and budgets

Widget responses remain extensible: unknown fields are stripped. Safe relative
links and absolute HTTP(S) links remain accepted, while active schemes and
oversized or malformed payloads are rejected. Dashboard runs eight requests at
a time with 500 ms per started widget and a page budget derived from the number
of waves. See [Dashboard widgets](/en/docs/platform/dashboard-widgets).

## JWT-only sessions and internal invocations

Use the [coordinated upgrade checklist](/en/docs/operations/deployment-requirements#coordinate-an-existing-installations-identity-upgrade)
for preparation, startup order, verification, and rollback. The contract below
defines what changes for sessions and OAuth clients.

This is a coordinated hard cut, not a rolling compatibility release. All
Cloud users must sign in again. OAuth client registrations and secrets, API
keys, and background mandates are retained. OAuth sign-ins also
[end once on upgrade](#oauth-sign-ins-end-once-on-upgrade).

1. Back up PostgreSQL and the Core identity-key encryption key. Drain old Core
   and application replicas, including background workers, before migration.
2. Deploy Core and every application with the JWT-only release. Keep the
   Core-only key encryption key configured and both purpose-specific JWKS
   endpoints reachable. There is no browser or invocation issuance-mode switch.
3. Core's migration revokes existing JWT browser families once and removes the
   legacy generation column. Opaque Valkey sessions are always rejected.
   Repeated migrations preserve new logins and do not change user epochs.
4. Verify a new login, logout, WebSocket reconnect, search, widgets, and an
   existing OAuth client before restoring traffic and background work.

Do not roll an old binary back onto the migrated schema. Recovery requires a
coordinated compatible release or restoration of the backed-up database and
keys. Do not flush shared Valkey: unused opaque session keys expire naturally;
old generation keys are no longer read or written.

Application code must use request `actor` and `accessSubject`, not parse or
persist session tokens. `session.createDelegation`, `session.getData`,
`session.parseToken`, and the legacy forwarding middleware are removed.
Use `session.authenticate` for live session reauthorization and the public
capability/mandate APIs for cross-application work. Internal capability and
widget endpoints reject browser cookies, OAuth tokens, and API keys; Core
issues target- and operation-bound invocation JWTs for them.

### OAuth signing hard cut

OAuth no longer accepts `CLOUD_APP_CREDENTIAL` or the Compose input
`CLOUD_OAUTH_APP_CREDENTIAL`. Replace them with `CLOUD_OAUTH_BROKER_SECRET` on
Core and OAuth; see [Runtime configuration](/en/docs/operations/runtime-configuration).
Revoke any previously provisioned OAuth workload credential through the admin
identity API. The retired `identity:oauth-issue` scope is no longer provisionable
and remains blocked at ordinary API entry points. Client secrets are unrelated
and do not need replacement.

Include every OAuth replica in the maintenance window. Configure the same
`CLOUD_OAUTH_BROKER_SECRET` exclusively on Core and OAuth, start updated Core,
then start updated OAuth. Its migration drops only the obsolete `oauth.keys` and
`oauth.issuance_state` tables and the old code-audience compatibility trigger.
Client registrations and client secrets are retained. Older authorization codes
cannot be redeemed, and refresh families without an epoch are revoked; see
[OAuth sign-ins end once on upgrade](#oauth-sign-ins-end-once-on-upgrade).

Old OAuth access and ID tokens are no longer supported by the updated Cloud.
Clients need another authorization to obtain Core-issued tokens. No supported
OAuth grant type, PKCE, dynamic
registration, consent or resource-binding feature is removed. Clients using
discovery do not need a new client ID or secret. A client that manually pins
signing keys must load Core's keys from the unchanged public JWKS URL. An
external client's cached old keys are not remotely erased by this update.

The combined `/.well-known/cloud-identity-jwks.json` endpoint is removed.
Current applications use the separate session and invocation JWKS endpoints.
Do not restart old binaries against this schema. Restoring removed signing
material requires the pre-upgrade database backup; there is no signing-mode
rollback switch.

Scheduled AI/chat tasks without a stored mandate no longer acquire one during
background execution. Admission marks them `needs_attention`; the owner must
delete and recreate them. Existing mandated tasks are unaffected. This removes
the system-migration authority path, including the obsolete Mail variant.

## Conversation files use one namespace

The alpha `/input` versus `/files` path policy was removed. Uploads and
assistant-created artifacts now share the absolute conversation namespace, and
the durable `origin` field owns overwrite policy. Turn payloads reference every
attachment, including images; inline base64 image parts and the CLI
`--workspace` upload switch were removed without a compatibility shim.

Deprecated APIs remain for source compatibility.

Do not use them in new code. Migrate one boundary at a time and keep behavior
covered by tests.

## Server helpers

| Old | Current |
| --- | --- |
| `validator` | `v` |
| untyped `apiClient` | `api.create<TApi>()` |

`validator` is an alias. Replace the import and keep the existing schema.

The old `apiClient` is untyped. Export the final Hono router type, then create a
typed browser client with the real base URL.

See [Browser clients](/en/docs/frontend/browser-clients-and-mutations).

## Access inputs

`getEffectivePermission()` still accepts `userId`, `userGroups`, and
`serviceAccountId`.

Pass `subject` instead.

```ts
await getEffectivePermission({
  accessIds,
  subject: c.get("accessSubject"),
});
```

`userGroups` is ignored. Cloud resolves direct and nested membership from the
authoritative platform tables.

See [Authorization](/en/docs/identity/authorization).

## Encoded JSON metadata upgrade

For upgrades from the June 23, 2026 production baseline, the startup migrations
automatically repair encoded deleted-account, audit, and Venue objects. They discard
malformed Tools logs and Gateway registry snapshots, and cancel notification batches with
invalid selection containers. Valid data survives repeated startup. Stop old
writers before starting updated services; no manual repair command is required.
See [JSON metadata upgrade](/en/docs/operations/repair-jsonb-containers) for the
preservation rules and optional diagnosis. The NATS, identity, and OAuth release
prerequisites still apply independently.
Contacts can no longer be upgraded directly from that baseline; follow the
[Contacts short-ID upgrade path](/en/docs/reference/deprecations-and-migrations#contacts-requires-finished-short-ids).

## Notification email uses outgoing mail

Notification email and batches now appear in the outgoing-mail send log as app
`core`. Configure a default sender profile and keep Core's outgoing-mail runtime
running. Notification batches follow that profile's pace; set it to the
provider's limit. The old direct-SMTP notification path has been removed.

Temporary SMTP failures keep email pending while outgoing mail retries it.
Recommended fallback channels activate only after a terminal mail failure,
which can take up to the 24-hour delivery deadline. They stay deferred during
SMTP retries to avoid delivering through both channels if SMTP recovers.

The migration adds outgoing-mail IDs to deliveries, batch recipients, and legacy
message rows, plus send generations for legacy messages. Recovery updates legacy
history when accepted mail settles; resending in-flight mail reuses it.
Existing notification history remains intact. See
[Outgoing mail operations](/en/docs/operations/outgoing-mail).

## Notification delivery upgrade

When replacing the queue-based notification runtime, stop old application
instances before starting the new version. Preserve notification tables:
startup recovery resumes accepted pending deliveries and scheduled retries.
The job-based runtime does not consume old queues. Remove their transport
resources only after verifying delivery recovery.

## Notifications

The email-only `notifications.send(params)` overload and
`notifications.sendToUser()` are deprecated.

Declare a typed notification in `defineApp({ notifications })`, then send the
bound definition:

```ts
await notifications.send(app.notifications.stockLow, {
  recipient: { userId },
  data: { itemId, itemName, remaining },
  idempotencyKey: `stock-low:${itemId}:${thresholdVersion}`,
});
```

This adds runtime validation, recipient policy, channel selection, and delivery
history.

See [Notifications](/en/docs/platform/notifications).

## UI

| Old | Current |
| --- | --- |
| `DockWorkspace` | `Panes` with application-owned layout state |
| `DateTimeInput` | `DatePicker` or `DateTimePicker` |
| `SettingsModal.subtitle` | Section descriptions |
| `SettingsModal.icon` | Tab icons |

`DockWorkspace` remains only for legacy screens. Do not extend its persistence
format.

Use the [UI catalog](/ui) to inspect the current UI contract.

## Shared utilities

Import generic utilities directly from `@k2b/stdlib`.

`@k2b/cloud/shared` continues to re-export `dates`, `calendar`,
`encoding`, `fileIcons`, and `gradients` for older applications.

Cloud-specific shared helpers remain on the Cloud path.

## AI names

| Old | Current |
| --- | --- |
| `AiDataPolicy` | `AiDataBoundary` |
| `startAiRuntimeRecovery()` | `startAiRuntime()` |
| `aiConversationStore` | `aiConversations` |

The alpha AI service and runtime renames are hard cuts; there are no compatibility aliases.

## Remove compatibility code safely

1. search application source for the old symbol;
2. migrate and test each call site;
3. run the standalone package typecheck;
4. verify browser and server bundle boundaries;
5. remove local adapters that only supported the old shape.

The current package version does not assign removal dates to these APIs.

## Help moves to Postgres

Historical change. In-app Help has since been removed; see [the removal note](/en/docs/operations/in-app-help-removal).

## Workspace mobile navigation

The `AppWorkspace.SidebarMobileTrigger`, `SidebarMobile`, `SidebarMobileItems`,
and `SidebarMobileBody` slots and their prop types have been removed. There is
no compatibility renderer. Use `createNavigation` and let the host render
`Navigation`; Cloud applications bind it through `WorkspaceNavigationProvider`
or the SSR `WorkspaceNavigation` island. Keep `SidebarDesktop` for desktop.
See [Application shells](/en/docs/frontend/application-shells#supply-mobile-navigation).

## Capability protocol 2

Capability manifests now include a required `commands` array. Providers declare
`protocolVersion: 2`; compilation emits an empty array when no Commands are
published. Protocol 1 manifests are rejected, with no compatibility adapter.
Upgrade the shared package and every provider together. The existing
`/capabilities/v1` HTTP routes remain unchanged; the manifest protocol is a
separate contract. No database migration is required.

Mail's interactive task/event creation now opens the owning Spaces form through
a Command. The old Mail `POST .../conversations/:conversationId/spaces/items`
and `GET .../spaces/:spaceId` form-support routes are removed. Existing resource
link/unlink operations and calendar automation continue to use their domain APIs.

## Application keyboard shortcuts

Register browser context commands with an optional `shortcut` instead of
application `hotkeys.create()` calls or window key listeners. Remove the old
registration when moving each action; retaining both executes it twice.
Shortcut-only event relays should call the existing command or search API.
See [Context command shortcuts](/en/docs/platform/search#context-command-shortcuts).

The portable UI package no longer exports `isSpotlightShortcut` or
`SPOTLIGHT_SHORTCUT*` constants. `SpotlightButton` has no implicit shortcut
label. Supply `shortcutLabel` only when the host actually owns that binding.

## Outgoing mail sender profiles

The `mail.noreply.*` setting definitions and `/api/admin/core/settings/test-email`
route are replaced by outgoing mail profiles and the per-profile test route.
Core imports configured legacy SMTP settings automatically.
See [Outgoing mail operations](/en/docs/operations/outgoing-mail) for the upgrade
and rollback rules.

## AI model classes

The model-profile JSON setting and the five default/background/workflow/tool
model settings are removed. Configure providers, models, variants and class
assignments instead. See [Upgrading to model classes](/en/docs/operations/upgrading-to-model-classes).

Model pickers consume `AiPeopleModels["options"]`; the old `AiPublicModelProfile` type is removed. Server-side model listings use `AiModelProfile`.

Replace `requestedModelId` and `modelProfileId` request fields with
`model: { class: "balanced" }` or `model: { id: "variant-id" }`.
Structured results expose `model: AiResolvedModelRef`. Public history and
accounting fields use `modelId`; historical SQL columns keep their names.
Project defaults are `defaultModel: AiModelRequest | null`, and personal
selection is `selection: AiModelRequest | null`. Old pricing/settings CLI
commands are replaced by `admin ai models update` and `admin ai variants update`.

## Project and Skill service authorization context

Project and Skill services and their AI tool factories now require
`AiResourceContext` from `@k2b/cloud/ai`. Replace bare `AccessSubject` arguments
with `{ actor, accessSubject }` from the authenticated request or capability
context. Pass that same context as `subject` when creating a resource. Keep the
original machine actor, including its scopes; do not construct a user actor to
represent a machine credential. Keep the resolved `RequestAuthority` argument
or list option on Skill calls so app-entry checks retain the credential's scope
and effective roles. Anonymous read paths may pass `null`.

Standalone and agent credentials use their own grants within their credential
scopes. Resource-bound credentials are unsupported for Projects and Skills.
See [Projects and Skills](/en/docs/ai/files-projects-and-personalization#reuse-shared-skills).

## Code account name lookup

`POST /api/resources/code-access/accounts` and `CodeAccessAccountsInputSchema`
are removed. Return Code names with the target's rights list through
`resolveDisplayNames` after the local permission check. See
[Code account handles](/en/docs/identity/code-service-account-handles).
