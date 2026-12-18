---
title: Spaces
navTitle: Spaces
section: Work
order: 130
description: Plan tasks and events with your team. Switch between a board, list, table and calendar while keeping one copy of each item.
tags: [spaces, tasks, calendar]
updated: 2026-12-13
---

# Spaces

Plan tasks and events in a shared Space. Views show the same items; changing a
view never copies work or changes who can access it.

[Get started](#create-a-project-board) · [Cloud app](#check-off-tasks-in-the-cloud-app) ·
[CLI](#automate-spaces-from-the-terminal) · [API reference](#api-reference)

## Create a project board

1. Open **Spaces → New space**; on a phone, open **Spaces ⌄** first.
2. Choose **Task board**, name the Space **Product**, review the starting view,
   and create it. Other starters are **Blank space**, **Event calendar**, and
   **Project tracker**; all fields stay editable.
3. Choose **New task** (the round **+** on phones), enter **Review the homepage**,
   assign yourself, and save.
4. Open **My work → For me** to find the same task across your Spaces.

Use one Space for work with the same team and access boundary. Create another
when the audience or lifecycle differs.

## Check your tasks from the terminal

With the [Cloud CLI](/en/docs/operations/cli-administration) and your own account:

```bash
cld spaces ls "Product" --mine --json
cld spaces show "Product":"Review the homepage" --json
```

Use the returned item ID if a title is ambiguous. See the [CLI reference](#automate-spaces-from-the-terminal)
for changes and automation.

## Choose a view

| View | Best for |
| --- | --- |
| **List** | Scanning tasks and opening discussions |
| **Table** | Comparing deadlines, priorities, and assignees |
| **Kanban** | Moving work between status columns |
| **Calendar** | Events, recurring schedules, and task deadlines |

## Use Spaces

The sidebar offers **My work**, accessible Spaces, and **New space**; pinned
Spaces come first. On phones, use the title's **⌄** menu. The sidebar width is
resizable and shared across Space pages.

| Control | What it does |
| --- | --- |
| **For me** | Open tasks assigned to you, including tasks you claimed |
| **Today** | Today's tasks and events |
| **Upcoming** | Open future work; excludes today's items, overdue tasks, and events that ended before today |
| **Load more** | Adds rows until the displayed count is reached |
| Search and filters | Narrow work by person, priority, tag, date, state, or activity; **Reset** clears them |
| **Inactive** / **In progress** | Open tasks without activity for 30 days / tasks with a claim |
| **Activity** | Recent authorized changes from the web, CLI, and capabilities; repeated item edits are grouped |
| **…** | Space settings, enabled iCal feed URL, and Kanban keyboard shortcuts |

Views and filters survive reload and Back. Searches keep focus and existing
results while loading; Enter submits immediately, including without JavaScript.
Changing filters keeps the open editor and comment draft. Failed refreshes keep
loaded rows and offer **Retry**; an initial failure offers retry instead of an
empty list. Failed saves keep dialogs and entered values; failed automatic-column
changes restore the saved state.

In Kanban, press **+** in a column to open a new task in that column.
The form starts blank. If the Space has task templates, you can choose one above the title.

**Show n more** extends a column's first five cards. Drop beneath a
card to keep that position after reload; hold a card to drag on touchscreens.
**Overdue** orders by urgency, then deadline; **Blocked** follows status order.

The calendar has day, week, month, and year views. Day view also links to overdue
tasks and your undated tasks (up to five each). Week and month retain completed
tasks, struck through. Day/week run 06:00–06:00 with empty nights folded; scrolling
loads neighboring weeks and preserves your position when opening an item.
In month view, click a day and choose **Event** to edit the start and end times.
**With details** carries both times into the full form. A selection in day or week
view keeps the time slot you chose.

Month scrolls through weeks, keeps weekday headers visible, and holds at most
366 days; use the arrows to continue beyond that. Old `cv=timeline` links open month.
See [Day and week views](/en/ui/content/calendar#day-and-week-views-with-dayhours).

In the administration area, open a Space to see its creation date, open item
count, recent changes and access list. Close the detail to return to the same
search and page.

## React to an item

Open a task or event and press an emoji below its properties to add or remove
your reaction. Hover a chip for names; editors can also focus it. **Add reaction**
searches emoji in English or German. At 20 different emoji, choose an existing
one. A failed save restores the previous state and offers **Try again**.
Readers see read-only chips; Kanban cards and generated occurrences show none.

## Check off tasks in the Cloud app

> **Preview:** the Cloud app is not released yet.

The [Cloud app](/en/docs/frontend/mobile-app-pages) offers Spaces on Start and,
when room permits, its tab bar for the `user` role; guests do not see it.
`/pwa/spaces` shows **For me**, **Today**, and **Upcoming** across readable Spaces.
Counts can exceed the displayed rows: **For me** shows up to 100, the others 30,
with a link to the remaining work on the web. Search finds open tasks across
readable Spaces; returning to the app or reconnecting refreshes work.

Tap a task's circle to complete it; **Undo** reopens it. Your last tap wins.
Your own claim is sent automatically; another person's claim needs one takeover
confirmation. Blocked or read-only tasks stay open with an explanation; deleted
tasks disappear. These refusals offer no retry. A failed save restores the saved
state and offers **Retry**. Events are completed on the web. Offline, loaded work
stays readable and changes are disabled with an explanation.

### Switch to a Space

Open **My tasks** in the title to choose a Space; pinned order follows the web.
The picker shows open counts or **Read only** and offers search from eight
entries. `/pwa/spaces/<space>` groups tasks by board status; done groups start
folded. Each group starts with 30 tasks and offers **Load more**. Rows show
blockers, deadline, checklist progress, tags, and assignees.

**Assigned to me**, **Tag**, and search persist in the URL. **Reset filters**
recovers an empty result. Live updates preserve row positions. Failed loads offer
**Try again** and keep filters; unavailable Spaces lead back to **My tasks**.
**…** opens the Space on the web or copies its link; board, table, and calendar
remain web views.

### Add a task

**New task** opens a field above the keyboard. In a Space, choose **Blank task**
or a template first; **Create template …** opens the web. Choose status, **Due**,
and **Assigned** before pressing Enter; the field stays open for another task.
From **My tasks**, choose a Space (the device remembers the last one); **Me**
assigns you. Changing Spaces resets status to its first open column.

Closing preserves the device draft. A new row appears with a spinner; **Not
confirmed → ↻** safely repeats the same create without duplicates. Refusals
explain why. A filtered-out new task remains visible until leaving, with **Open**
in the notice. Offline, text stays but creation is off. Creation needs write
access and an open status; missing access hides the action, while no open status
explains why it is disabled.

### Open a task

A row opens `/pwa/spaces/<space>/<task>`. Reload and rotation keep it; Back returns
to the originating list and Forward reopens it. Space links retain `list=space`
and filters. A direct link returns to **My tasks** without trapping Back on the
task. Read access is required. Below 64 rem (1024 px), the task replaces the list;
on wider screens they sit side by side.

| Action | Behavior |
| --- | --- |
| Circle or checklist | Saves in place with a spinner; failure restores saved state and offers retry |
| **Status** | Moves to the top of the selected column; **Undo** restores position. Blockers prevent completion |
| **Due**, **Assigned** | Pickers save in place. Assignment adds/removes individuals, preserving concurrent edits; **Assign to me** only adds you |
| Title / **… → Change title** | Enter or **Save** commits. On conflict, your draft stays beside the current title; **Use the new title** accepts it |
| **Comment** | Device draft survives app restart. Retry repeats safely; a late response cannot clear newer text. Full/blocked storage keeps text visible and asks you to free space |
| **Open in Spaces** | Opens the web editor for other fields |

Live updates preserve drafts and pending checklist changes. Lost access makes the
task unavailable with a way back; lost live updates offer **Reload** and failed
refreshes retain the task with **Try again**. Offline and read-only views disable
changes; read-only tasks have no comment field.

## Understand the Spaces model

| Resource | Responsibility |
| --- | --- |
| Space | Permission boundary for columns, tags, items, and settings |
| Item | Task (deadline) or event (schedule and optional recurrence) |
| Column / tag | Ordered workflow status / cross-cutting label |
| Checklist entry | Label and completion only; no assignee, date, or separate page; changes count as task activity |
| Assignee / claim | Responsible account / the assignee currently working; assignment grants no access |
| Comment / reaction | Discussion / one emoji intent per account |
| Link / reference | External URL / another Cloud resource |

Deadlines start all-day. **Add time** makes one timed; **Remove time** restores
all-day. All-day deadlines become overdue the following day in the application
timezone and appear in the calendar's all-day row. Timed deadlines retain their
time when dragged; month moves preserve all-day dates. Dragging an undated task
into calendar free time sets a timed deadline; selecting free time creates an event.

Task details group planning, description/checklist/attachments, assignment,
work notes, dependencies, and links, then reactions, comments, and collapsed
**Details**. Empty parts stay hidden for readers. Events show schedule, location,
link, and invitations instead of task planning.

Attachments allow **20 images/videos per task**, **10 MB per file**. **Add image
or video** accepts device files, connected apps such as Files, or drops. The web
downscales large images; supported videos (`.mp4`, `.m4v`, `.mov`, `.webm`, `.ogv`)
keep their bytes. Unsupported video formats are refused. Playback depends on the
browser and codec; otherwise download the file. Partial upload success is kept;
**Try again** resends only failures. See [upload privacy](#image-upload-privacy).

**Links & resources** holds Cloud references and up to 20 external URLs. GitHub
issues/PRs show `repo#number`, title, and state. Public repositories need no setup;
a manager can store an encrypted, Space-specific token under **Space settings →
Connections → GitHub** for private previews. The token is never redisplayed.
Previews load after the page, are cached per Space for five minutes, and never
write to GitHub. Without a token, private URLs remain plain links.

## Templates

Choose a template in the create form or in calendar quick create.
You can edit every field. Spaces asks before replacing your text. **Save as template** in an item's **…** menu starts from that item.
Manage templates under **Space settings → Templates** with write access;
read access can list/read them.

| Template contract | Value |
| --- | --- |
| Capacity | 100 tasks and 100 events per Space; names unique per kind; no column stored |
| Defaults | Title, description, priority, tags, assignees, or **Assign to me**, checklist/estimate, or event location, link, all-day state, duration |
| Placeholders | `{{date}}`, `{{weekday}}`, `{{week}}`; follow selected date until you edit text; title/description stop at 200/5,000 characters |
| Weekday rule | Next three matching local dates; today remains eligible all day without a time, otherwise until that time |
| Offset rule | Today plus 0–365 days |
| No rule | Undated task; event today, default start 09:00 |
| Icon | Optional Tabler class, e.g. `ti ti-report`, at most 80 characters; `null` restores default |

Proposals use the person's timezone and preserve calendar days through daylight
saving. Selected calendar time wins over template time. Unavailable default
assignees are omitted until access returns. Created items retain no template link.
Menus offer search from eight templates; create-form chips use a searchable list
above six. An unmatched menu query becomes a blank item's title. Header **+**
links to `spaces.task.compose` / `spaces.event.compose`, optionally with
`templateId`, so direct links and pre-hydration creation still work.

## How Spaces fits Cloud

Spaces owns work, views, recurrence, and discussions. Cloud supplies identity,
resource access, API keys, discovery, widgets, and capability registration. Mail
passes authorized invitation context; Spaces owns the resulting event.

## Related developer documentation

[Resource authorization](/en/docs/identity/authorization) ·
[URL state and navigation](/en/docs/frontend/url-state-and-navigation) ·
[App capabilities](/en/docs/platform/capabilities) ·
[Safe task writes](/en/docs/reference/spaces-task-mutations)

## API reference

Use `cld spaces` for terminal work, the HTTP API for browser/external clients,
and capabilities for Assistant, MCP, Code, and cross-app calls. All enforce the
current Space permission. Public IDs identify resources; principal IDs are UUIDs.

### Automate Spaces from the terminal

Address items by ID or `<space>:<exact-title>`, Spaces by ID or exact name.
There is no default Space. Ambiguity fails without changes and lists candidates
as `path (id)`; retry with an ID.

```bash
cld spaces add "Product":"Write release notes" --deadline 2026-10-20 --assignee me
cld spaces set Item01 --add-assignee me
cld spaces due Item01 2026-10-24T17:00:00+02:00
cld spaces done Item01
cld spaces reactions add Item01 "👍🏽"
```

| Area | Commands after `cld spaces` |
| --- | --- |
| Read | `ls [space]`, `show <item>`, `show <space>:` |
| Change | `create`, `add`, `set`, `mv`, `rm`, `done`, `reopen`, `assign`, `due` |
| Templates | `templates ls`, `show`, `add`; `add <space> --template <name> [--date YYYY-MM-DD \| --no-date]` |
| Work | `work`, `claim`, `release`, `progress`, `activity`, `deps`, `show --context` |
| Collaboration | `reactions`, `comments`, `attachments`, `checklist`, `references`, `links` |
| Calendar | `calendar`, `overlap`, `invitation context`, `invitation draft` |
| Access | `access list`, `grant`, `set`, `revoke`, `search-principals` |

Every command supports `--json`; lists also support `--jsonl`. Destructive
commands need `--yes`; long text uses `--from <file|->` with real line breaks.
Run `cld spaces help` or `<command> --help` for flags. `--assignee`/`assign` accept
`me`, a person/service-account UUID, username, or accessible service-account name.
Repeated `--assignee` replaces the set; `--add-assignee`/`--remove-assignee`
preserve other assignments. Template `add` flags override defaults; explicit
`--deadline`/`--starts-at` sets the placeholder date, and `--starts-at` needs `--ends-at`.
JSON resource objects include `permalink`; use it for links.

### Assistant workflows

Capability IDs below have the prefix `spaces.`. Queries need read access;
resource changes need write access unless stated otherwise. Read the selected
item before changing content; resolve assignees through `space.assignee.list`.

| Query | Input / result |
| --- | --- |
| `space.browse`, `space.list` | `query`, `minimumPermission`, `cursor`, `limit`; choose `minimumPermission: "write"` for creation |
| `space.read` | `id`; full Space description, column/tag IDs and truncation flags; no extra read needed for default task creation |
| `space.assignee.list` | `spaceId`; accessible people and service accounts with `kind` |
| `task.focus` | Across accessible Spaces: assignment, deadline, priority, blockers, inactivity; optional `spaceId`, `claimed: true` |
| `task.list`, `event.list` | One Space, with `activity` and `deadlineFilter`; readable column names when available |
| `item.read` | `id`; full item with bounded attachment metadata and authenticated preview/download links |
| `event.agenda` | Offset-aware `from`, `to`; open event occurrences, not task deadlines; see [calendar rules](#calendar-and-pagination) |
| `space.activity` | `space`, optional `item`, `timeZone`, `cursor`; exclusive ISO `before`/`after`; default limit 50, range 1–100 |
| `template.list`, `template.read` | `spaceId` / `templateId`, optional `timeZone`; rule and next proposed dates, application timezone by default |
| `task.checklist.list` | `itemId`, `cursor`, `limit`; entries `{ id, label, completed }` |
| `task.blocker.list`, `task.blocks.list` | `itemId`; prerequisites / paged dependents, default dependent limit 100; refs use `spaces.item` |
| `task.work.read` | `itemId`; `{ claim, progress, result }` |

| Action | Required input / behavior |
| --- | --- |
| `task.create` | `title` or `templateId`; optional `columnId`, default first open column in board order (numeric rank, then ID) |
| `event.create` | `columnId`, `title`, `startsAt`, `endsAt`; template may supply title/times |
| `task.update`, `event.update` | `itemId` plus changed fields; task title requires `expectedTitle`; event start/end change together |
| `task.set-completed` | `itemId`, `completed`; optional `claimId`, `force`, `result`, `commit`; see [claims](#implementation-tasks-and-agent-handoffs) |
| `task.checklist.create` | `itemId`, `label`, optional `completed`; at most 100 per task |
| `task.checklist.update` | `itemId`, `entryId`; only supplied `label`/`completed` changes |
| `task.checklist.delete` | `itemId`, `entryId`; deletes the entry, never the task |
| `task.blocker.add`, `task.blocker.remove` | `itemId`, `blockerItemId`; same-Space tasks; add returns saved blocker and ref |
| `template.create`, `template.update`, `template.delete` | Template fields / `templateId`; write access; see [template defaults](#templates) |
| `reaction.add`, `reaction.remove` | `itemId`, `emoji`; idempotent intents under the calling account |
| `item.reference.add`, `item.reference.remove` | `itemId`, `reference` / `ref`; `item.reference.find` finds existing links |
| `item.tags.set` | `itemId`, `tagIds`; whole-set replacement |
| `comment.create`, `comment.update`, `comment.delete` | Create on `itemId`; changes use `commentId` and require the user-backed author within 10 minutes; read through `comment.list` / `comment.read` first |

Checklist mutations share UI permissions and activity. Template creates fill all
omitted fields, including checklist; `date` chooses a proposal, defaulting to the
first. An explicit `deadline`/`startsAt` supplies the placeholder day instead;
choose one date source. Task `noDate` suppresses a template deadline.

### Call capabilities with a Space target

Resource Actions take the Space beside `input`; creation inputs contain no
`spaceId`. All item, column, tag, checklist, template, and blocker IDs must belong
to that Space, even if you can write to both Spaces.

```json
{
  "target": { "type": "spaces.space", "id": "Space1" },
  "input": { "title": "Write release notes" }
}
```

Chat/MCP arguments stay flat: `task.create` takes `{ space, title }`.
Queries keep their existing inputs. See the [invocation and review contract](/en/docs/platform/capabilities#name-the-resource-an-operation-acts-on).

### HTTP endpoints

Paths start with `/api/spaces`; `:id` is the public Space ID. The tables cover
contracts used above; the app's OpenAPI describes the full HTTP surface.

| Method and path | Request / result |
| --- | --- |
| `GET /items/:itemId`, `GET /resolve?space=&title=` | Resolve item addresses with read access |
| `GET /overview/work?view=mine\|today\|upcoming` | Unbound user-backed actor; `nextOffset` continues as `offset`; same authorized read as SSR |
| `POST /:id/items` | Create; `checklist` and `assignCreator` included atomically; optional `requestKey` for retries |
| `PATCH /:id/items/:itemId` | Changed fields, optional `expectedTitle`; assignee replacement or deltas; claim checks apply |
| `POST /:id/items/filter` | `sort: "urgency"`: priority urgent→none, deadline/event start, manual order; `sortDesc` reverses; list/table UI uses its own supported sort |
| `POST /:id/items/:itemId/move` | `columnId`, optional `afterItemId` or `beforeItemId`; see [ordering](#safe-writes-and-ordering) |
| `GET, POST /:id/templates` | List / create templates |
| `GET, PATCH, DELETE /:id/templates/:templateId` | Read / update / delete |
| `GET /:id/templates/:templateId/draft?date=&noDate=&timeZone=` | Proposals and the filled create request; saves nothing; Space detail also includes `templates` |
| `POST /:id/items/:itemId/comments` | `content`, optional UUID `requestId`; safe retry while the original comment exists unchanged |
| `PUT, DELETE /:id/items/:itemId/reactions/:emoji` | Percent-encoded emoji; returns `{ reactions }`; no `recurrence_id` |
| `/:id/access` | List/change grants; Manage plus `admin` credential scope |

### Safe writes and ordering

| Concern | Contract |
| --- | --- |
| Deadlines | `YYYY-MM-DD` stays a calendar date; ISO date-time normalizes to an instant; `deadlineAllDay` is true only for date-only values. `deadline: null` clears it. `--due-before` compares instants, placing all-day dates at local midnight |
| Title conflict | `expectedTitle` mismatch returns `TITLE_CONFLICT` (409), changing nothing; keep the draft and review the current title. CLI supplies its resolved title if the flag is omitted |
| Assignment | Use `assigneeIds` replacement **or** `addAssigneeIds`/`removeAssigneeIds`; mixing, or adding/removing the same ID, returns 400. Deltas preserve concurrent changes; at most 100 assignees |
| Create retry | Same actor, unchanged body and `requestKey` replay the first result for 24 hours; changed body → `IDEMPOTENCY_CONFLICT`; deleted/transferred result → `CREATE_RESULT_GONE` (409). Current write access remains required |
| CLI/capability retry | Keep `--request-key` across CLI processes; otherwise each invocation gets a new key. `task.create` uses its required invocation idempotency key. Unkeyed REST retries can duplicate |
| Comment retry | Reuse `requestId`; original comment returns without duplicate activity. Changed author, item, occurrence, or content → 409 |
| Move position | Neighbor ID wins over explicit `rank`; no neighbor/rank means top. Moves serialize per Space, including unloaded cards; without `completed`, target column's done state completes/reopens |
| Stale neighbor | Missing/from another Space → 404; wrong column or concurrently moved → 409. Nothing changes: reload the column before retrying |

See [Retry and concurrent Spaces task writes](/en/docs/reference/spaces-task-mutations)
for exact retry and approval policies.

### Calendar and pagination

| Surface | Rules |
| --- | --- |
| Capability pages | Follow `page.nextCursor` while `page.hasMore`; keep filters unchanged. Work/checklist pages may be shorter than `limit` to fit the byte budget without losing entries |
| List previews | Tasks/events show at most three assignees/tags; `assigneeCount` includes omitted people. Say “3 of 11” or read the item before naming everyone. `relationsTruncated` marks partial previews; resource previews stop at 2,000 characters |
| Space descriptions | `descriptionTruncated`: use `space.read` for the complete description |
| Overdue | Use returned `overdue` from `task.list`/`task.focus`: open task, deadline before today in application timezone; completed tasks are never overdue |
| Agenda | `[from, to)`, at most 31 days; recurrence uses application timezone. Follow even empty pages; each page keeps series/overrides together and is chronological. Collect all pages and sort by `startsAt`. Changing interval, Space, or assignment needs a fresh cursor |
| Recurrence failure | Budget error is not an empty agenda; inspect the series with `event.list` and `item.read` |
| Activity | Actor, icon, localized sentence, last time, ref, bucket count; excludes comments and deleted items. See [item events](/en/docs/operations/chat-system-chats#read-item-events) |

### Calendar invitations

| Capability / concern | Contract |
| --- | --- |
| `calendar-invitation.preview` | Read Mail invitation context before import |
| `calendar-destination.list` | Writable Mail destinations; up to 100/page; follow cursor |
| `calendar-invitation.import` | Use selected Space target; Spaces owns the resulting event |
| `event.invitation.prepare`, `event.invitation.commit` | Mail draft workflow; `code: false` |
| `calendar-invitation.response.prepare`, `calendar-invitation.response.commit` | Response workflow; commit is `code: false`, has no Space target, resolves event through Mail correlation |
| Prepared calendar size | Above 96 KiB JSON-encoded UTF-8, prepare rolls back. Reduce content/attendees; an oversized stored preparation needs a new idempotency key |
| Timezones | IANA and Windows IDs accepted; Windows uses CLDR global mapping; unknown IDs use matching embedded `VTIMEZONE`; vendor `X-` properties are not fields |
| Custom zone rules | Yearly only: `BYMONTH`, `BYDAY`, `BYMONTHDAY`, `UNTIL`, `COUNT`, `INTERVAL`, `WKST`; shared 10,000-occurrence lookup budget; invalid/unsupported/excessive zones return explanatory 400 |

### Reactions and attachment content

| Contract | Behavior |
| --- | --- |
| Reaction summary | `{ emoji, count, own, people }`; at most three other people. Item reads include it; unrelated mutation responses omit it, so retain existing summary |
| Reaction limits | One per account/emoji, 20 distinct emoji/item, ordered by first remaining reaction; invalid emoji → 400, 21st → `REACTION_LIMIT_REACHED` (409) |
| Reaction effects | No notifications or activity; does not reset inactivity. Series item owns series reactions; generated occurrences have none, saved overrides their own |
| Attachment access | Preview/download requires item read access; links are authenticated, content is not embedded in capability results |
| Content serving | Single byte range → 206; other Range headers ignored with full response. Database slices stream on demand. Images/playable videos inline; other files download |

## Share a Space with an integration or agent

Use **Sharing → Access** for people, groups, standalone service accounts, or
agents. **Manage** (`admin`) plus an `admin` credential scope permits either
account kind to list/grant/change/revoke access; `read`/`write` scopes cannot.
Resource API keys stay bound to their Space, and creating them needs a
user-backed identity. Revoking a grant removes the access existing tokens derived
from it.

Grant the new manager before lowering/removing the old one. Agents may be the
remaining manager; removing the last manager returns `LAST_MANAGER` (409).
See [which entries count](/en/docs/identity/authorization#keep-at-least-one-manager).

## Implementation tasks and agent handoffs

Assign people with direct/group access or service accounts with direct access.
Space keys can only be assigned in their own Space; personal automation keys
cannot be assignees. Assignment never grants access. Agent, service-account, and
Space-key icons identify account kinds; reviews resolve selected IDs beyond the
first directory page and label unavailable accounts rather than showing raw IDs.

**I'm on it** claims a task and assigns you; click again to release, optionally
saving a handoff note. The worker appears first in cards and **Assigned**, once,
with a green ring, label, and start time. Legacy/deleted holders outside assignees
remain visible without a remove action. **Latest status** and **Last result**
show the latest notes; earlier notes stay in activity and reopening preserves results.

```bash
cld spaces ls Space1 --ready --json
cld spaces show Item01 --context --json
cld spaces claim Item01 --claim-id <worker-uuid>
cld spaces progress Item01 --claim-id <worker-uuid> --from handoff.md
cld spaces done Item01 --claim-id <worker-uuid> --from result.md --commit a1b2c3d
```

| Operation | Claim contract |
| --- | --- |
| `task.claim` / `claim` | Open, unblocked task; caller-generated UUID; reuse only for retries. Competing workers conflict even under one account; claims do not expire |
| Ordinary edits/moves | Claims coordinate, not lock. Open→open and done→done column moves need no claim ID; column remains the only status |
| Complete/reopen/transfer | Exact holder's `claimId`; `force` for another holder. Completion and wormhole transfer end claim; completion blockers still apply |
| `task.release` / `release` | Own release keeps assignment; forced release removes previous holder's assignment |
| **Take over** | Releases exact observed claim and claims/assigns you; removes previous holder from assignees. Any writer may take over |
| Remove holder | Ends claim. API needs `claimId` and another holder's `force`; stale assignment writes return 409 with no fields changed. CLI `assign`/`set` and update capabilities require release first |
| Forced state change | Completion/reopening/move/transfer keeps assignees. Web asks once, cancels without moving the card, and records takeover in activity |
| Ended claim | Old progress/release/completion returns 409 “Task claim is no longer active”, even after a new claim |
| `task.progress` | Full handoff; claim ID when claimed; 5,000 characters |
| `task.set-completed` | Optional `result` (5,000 characters) and `commit` saved atomically with completion; commit needs result; results only on completion |

Release when stopping or completing from another session. `release --force` and
`done --claim-id <id> --force` use the exact observed claim. `task.list` and
`task.focus` accept `claimed: true`. **Assigned**/**Unassigned** include service
accounts; **Assigned to me**/**For me** select your account.

`show --context` includes work, checklist, attachments, references, links,
blockers, and pages of comments/dependents. Follow `hasNext` through `comments
list` and `deps`; `comments list` and `deps.blocks` are paginated objects.
Use `activity --cursor` for older notes. Pages are fresh reads and may change.
Keep the repository's Space ID in agent instructions and use it in item addresses.

## Deployment requirements

See [Deployment requirements](/en/docs/operations/deployment-requirements) for
startup prerequisites, integrations, configuration, and functional checks.
Upgrades preserve person assignments, extend item/template assignments to service
accounts, and add existing non-personal service-account claim holders as assignees.

## Commands in global search

**Actions** (or `>`) creates tasks/events in the current writable Space, or asks
for one elsewhere. An open writable item adds named edit and completion actions;
blocked/completed tasks offer no completion. Object actions precede page actions
and update an open palette in place.

| Keys outside inputs/dialogs | Action |
| --- | --- |
| Cmd/Ctrl+Shift+K | Search current Space |
| C / Cmd/Ctrl+Alt+N | Create item / new task (event in calendar) |
| E / M / D | Edit / assign yourself / complete or reopen selected item |
| Kanban arrows / Enter | Navigate cards / open |
| Calendar H, J/K or arrows, 1–4, G | Today, page, switch view, go to date |
| Calendar N / Shift+N | Blank event / task; year opens full form on shown date |

## Image upload privacy

New JPEG, PNG, and WebP task attachments lose location/device metadata without
quality loss; orientation, colour profiles, transparency, and supported animation
remain. Malformed containers return 422. Files originals, old uploads, and HEIC,
AVIF, TIFF, SVG, video, GIF, BMP, and unknown formats remain unchanged and may
retain metadata. See [supported formats and limits](/en/docs/platform/image-upload-privacy).

## Integrate resource discussions

The `space` and `item` readers return localized `view` data with title and caller
permission; item adds owning Space and one-line context. Existing fields remain.
The [discussions role](/en/docs/platform/resource-types-and-discussions) nests
`item` inside `space`, discovers authorized containers with `space.containers`,
and reads `space.activity`. Its `container` alias and published `space` input
must name the same Space when both supplied.

## Code access to a Space

Managers share View/Edit with a Code service account by exact handle in the
normal dialog. Use the public Space ID and `spaces.space` target; no adapter or
Code declaration is needed, and Spaces declares no Code owners in Phase 1.
Every call checks current rights. Code gets no Manage, inherited group/public/
signed-in rights, or manager status. Activation/version approval grants no access;
revocation applies at the next check and reactivation cannot restore it.
Administrative and `code: false` operations keep their restrictions.
See [Code with access](/en/docs/identity/authorization#code-with-access).

## Connect automations to a Space

Resource events identify created/completed items, new comments, assignment/deadline/
status changes, and due open tasks by public refs and Space; read content through
authorized capabilities. Delivery checks current read access. Due events start
with due times reached after the first successful sweep, excluding tasks already
overdue then. Moving a deadline into the future permits a new due event.

With a mandate and current write access, background actions can create plain
items, link resources, add comments under the calling identity, and set tags.
Creating items from templates and changing assignees still need confirmation.
See [Spaces task writes](/en/docs/reference/spaces-task-mutations#use-actions-from-background-work)
and [resource events](/en/docs/platform/app-events#built-in-resource-events) for
exact policies, due-time rules, and delivery limits.
