# Spaces CLI

## What Spaces is

Spaces is a shared-work app for tasks, events, workflow columns, assignees, comments, and lightweight planning in one work area.

Use `cld spaces` to list and change work, track agent handoffs, manage task dependencies, and check calendar conflicts. Every command needs access to the space it touches.

## Contents

- [Address spaces and items](#address-spaces-and-items)
- [List and read work](#list-and-read-work)
- [Add and change items](#add-and-change-items)
- [Templates](#templates)
- [Write Markdown](#write-markdown)
- [Track implementation work and handoffs](#track-implementation-work-and-handoffs)
- [Dependencies](#dependencies)
- [Comments, checklists, references, links, and attachments](#comments-checklists-references-links-and-attachments)
- [Calendar and invitations](#calendar-and-invitations)
- [Access](#access)
- [Command reference](#command-reference)
- [JSON contracts](#json-contracts)

## Address spaces and items

Spaces, items, columns, tags, comments, and attachments have immutable six-character IDs. Internal database UUIDs are not accepted as resource references.

An item argument accepts exactly two forms:

| Form | Example | Resolution |
| --- | --- | --- |
| Item ID | `Item01` | Always unique across spaces |
| `<space>:<title>` | `"Roadmap":"Publish release notes"` | Space by ID or exact name, then the item with exactly this title |

A space argument is a space ID or exact name. `show` takes `<space>:` (empty title) for the space itself.

- Titles are matched exactly and case-sensitively, never by prefix or search.
- When a space name or item title matches several resources, the command fails with every candidate as `path (id)`. Nothing is guessed; retry with one of the IDs.
- A space name that contains `:` cannot be written as an address; use its ID.
- Occurrence overrides of a recurring event share the series title and are addressed by ID only.
- There is no default space. Keep a repository's Space ID in its `AGENTS.md` and pass it in every address, for example `Space1:"Fix login"`.

Persist returned `id` values in automation; titles change and can collide.

## List and read work

```bash
cld spaces ls --json
cld spaces ls "Roadmap" --json
cld spaces ls "Roadmap" --mine --due-before 2026-10-01 --json
cld spaces ls Space1 --ready --unassigned --sort priority --ascending --json
cld spaces show "Roadmap": --json
cld spaces show "Roadmap":"Publish release notes" --json
cld spaces show Item01 --context --json
```

`ls` without an argument lists your spaces (`--q` filters by name or description). With a space it lists items, `--status active` by default:

| Flag | Selects |
| --- | --- |
| `--status active\|completed\|all` | Completion state |
| `--type all\|task\|event` | Item type |
| `--mine`, `--unassigned`, `--assignee <id>` | Assignment; `--mine` means you, or the service account that signed in with rights of its own |
| `--ready`, `--blocked` | Open tasks without, or with, active blockers |
| `--due overdue\|today\|week\|none` | Deadline window in your system timezone (`TZ` overrides it) |
| `--due-before <iso\|YYYY-MM-DD>` | Deadline strictly before this instant; a date means the start of that local day |
| `--inactive` | Open tasks without activity for 30 days |
| `--priority`, `--column`, `--tag` | Repeatable; columns and tags by ID or exact name |
| `--q <text>` | Search in title, description, location, and URL |
| `--sort`, `--ascending`, `--page`, `--per-page` | Order and paging (`--per-page` ≤ 100) |

`--ready` means open and unblocked; it is not a claim. `show <space>:` returns columns and tags with their IDs, and `virtualColumns` lists the enabled automatic Kanban columns (`blocked`, `overdue`) with ranks that share the column order. Automatic columns hold no items and are never a `--column` or `mv` target; the CLI does not manage statuses or automatic columns. `show <item> --context` adds work state, checklist, blockers, a page of dependent tasks, references, links, and a page of comments; follow `comments.hasNext` and `blocks.hasNext` with `--page` and `--per-page`, or read further pages through `comments list` and `deps`. Pages are fresh reads, not a frozen snapshot.

## Add and change items

```bash
cld spaces add "Roadmap":"Publish release notes" --deadline 2026-10-20 --estimate-minutes 90 --assignee me
cld spaces due "Roadmap":"Publish release notes" 2026-10-24
cld spaces due "Roadmap":"Publish release notes" 2026-10-24T17:00:00+02:00
cld spaces add "Roadmap":"Launch review" --starts-at 2026-10-20T10:00:00Z --ends-at 2026-10-20T11:00:00Z
cld spaces add "Roadmap":"Migrate the archive" --priority high --from task.md
cld spaces set "Roadmap":"Publish release notes" --priority high --from notes.md
cld spaces set Item01 --clear-tags --clear-assignees --clear-estimate
cld spaces mv Item01 "In progress"
cld spaces done Item01
cld spaces reopen Item01
cld spaces assign Item01 me
cld spaces assign Item01 ada.lovelace
cld spaces assign Item01 none
cld spaces due Item01 2026-10-20
cld spaces due Item01 none
cld spaces rm Item01 --yes
cld spaces rm Item01 --occurrence 2027-03-09T09:00:00Z --yes
cld spaces rm Item01 --occurrence 2027-03-09T09:00:00Z --expected-recurrence "FREQ=WEEKLY" --expected-start 2027-03-02T09:00:00Z --yes
cld spaces create "Hiring" --description "Open roles"
```

- `add` creates a task; `--starts-at` and `--ends-at` make it an event. Without `--column` a task lands in the space's first open column, the first one in board order that is not marked done, like `spaces.task.create`; an event lands in the first column. `add` takes the field flags of `set` except `--title`, `--expected-title`, `--expected-recurrence`, the assignee delta flags and `--clear-*`, including the description from `--description <text>` or `--from <file|->` (5,000 characters at most). It adds `--template`, `--kind`, `--date`, `--no-date`, and `--request-key`; see [Templates](#templates).
- `set` changes only the fields you pass. `--description` or `--from` replaces the description. Repeat `--tag` and `--assignee` to set several; they replace the current selection. `--clear-*` cannot be combined with new values.
- Assignees are `me`, a user or service account UUID, a username, or a service account name with access to the space. Service account names match without regard to case. `assign` replaces all assignees with one person or account, or none.
- Task deadlines default to all-day: `--deadline YYYY-MM-DD` and `due <item> YYYY-MM-DD` keep that calendar date without a timezone conversion. An ISO date-time sets a timed deadline; offset-free date-times keep their local wall-clock interpretation (`TZ` overrides the system timezone). Responses include `deadlineAllDay`: true only for an all-day deadline, false for timed or absent deadlines. `due <item> none` clears it. `--due-before` keeps its instant comparison and excludes an all-day deadline on the named date. Date-only event bounds still use local midnight, with the end including its whole day; two date-only bounds make an all-day event.
- `mv` moves an item to another column of its own space and puts it at the top of that column; it does not reorder items within a column. Moving between spaces is done with wormholes in the web interface.
- `done` fails while the task has an active blocker. `rm` needs `--yes`.
- `rm` of a repeating series deletes all its events, also the ones changed on their own. To delete one event, give the series with `--occurrence <time>`, the event's original time in the series; add `--following` for that event and all later ones. When you read the event earlier, pass the `recurrence.rrule` and `recurrence.dtstart` of its series from that read with `--expected-recurrence <rule>` and `--expected-start <time>`: if somebody moved the series or changed how it repeats since then, the time can belong to another event, so the command fails with `RECURRENCE_CONFLICT` and deletes nothing. Without these flags, `rm` compares with what it reads immediately before it deletes. `rm` of a changed event (address it by ID) deletes only that event.

## Templates

```bash
cld spaces templates ls "Roadmap" --json
cld spaces templates add "Roadmap" --kind task --name "Weekly report" --title "Report {{week}}" --icon "ti ti-report" --weekdays we,th --time 16:00 --checklist "Collect numbers"
cld spaces templates show "Roadmap":"Weekly report"
cld spaces add "Roadmap" --template "Weekly report"
cld spaces add "Roadmap" --template "Weekly report" --date 2026-10-14
cld spaces add "Roadmap":"Report for the board" --template "Weekly report" --priority high
cld spaces add "Roadmap" --template "Notes" --no-date
```

A template has a name and an optional icon, and stores defaults for new tasks or events of one space: title and description, which may contain `{{date}}`, `{{weekday}}`, and `{{week}}`, priority, tags, assignees or the person who creates the item, a task checklist, and for events location, link, start time, and duration. Its date rule proposes dates: the next matching weekdays (`Wed or Thu · all day`), today plus some days, or none. A task template without a time creates an all-day deadline and keeps today available all day. A weekday template with a time offers today only while that time still lies ahead.

- `templates add <space>` needs write access, `--kind task|event`, and `--name`. Optional flags are `--title`, `--description`, `--icon`, `--priority`, repeated `--tag` (name or ID), repeated `--checklist`, `--time HH:MM`, and either `--weekdays mo,tu,…` or `--offset-days 0..365`. Tasks accept `--estimate` in minutes; events accept `--duration` in minutes, `--all-day`, `--location`, and `--url`. A duplicate name or the limit of 100 templates per kind returns a conflict. `--icon` takes a Tabler class such as `ti ti-report` (at most 80 characters); omission uses the kind's default. Templates have no column.
- `templates ls` shows each template's kind, date rule, and the next proposals in your system timezone (`TZ` overrides it). JSON output includes `icon`; the text table has no icon column. `templates show <space>:<template>` takes a name, matched without regard to case, or an ID. A name that both a task and an event template use needs `--kind task` or `--kind event`.
- `add --template` fills every field you leave out, so `<space>` alone is enough when the template has a title. Without `--date` the first proposal applies and the text output names the others; `--date YYYY-MM-DD` picks another day, and `--no-date` makes a task without a due date. Other `add` flags win over the template; `--tag` and `--assignee` replace its lists. Pass at most one of `--date`, `--no-date`, `--deadline`, and `--starts-at`; a given `--deadline` or `--starts-at` also picks the day the placeholders use, and `--starts-at` needs `--ends-at`.
- Assignees who have lost access to the space are left out. Anyone with write access can create, update, and delete templates in the space settings or through `spaces.template.*` capabilities; `templates add` creates them from the CLI. Read access can list and read them.

## Write Markdown

Descriptions, comments, progress notes, and completion results are Markdown: headings, emphasis, strikethrough, lists, task lists, tables, links, images, inline code, code blocks, and info blocks. Task list boxes are display-only; use `checklist` for steps that people tick off. Raw HTML is shown as text. Math and diagrams do not render and stay text or a code block.

```markdown
> [!warning] Before the release
> Run the migration on a **copy** first.
```

Info blocks look the same as in Notebooks. The first line holds `[!word]` and an optional plain-text title; start every line of the block with `>`. `note`, `info`, `success`, `warning`, `danger`, `tip`, `important`, and `caution` have their own icon and color; any other word, such as `> [!recipe]`, is gray with a bookmark. Existing text may hold the older form (`:::warning Title`, the text, and a line with only `:::`), which looks the same. The body is ordinary Markdown. Write info blocks at the top level, not inside lists, quotes, or code.

## Track implementation work and handoffs

Use flat tasks and blockers to describe work, and keep the repository's Space ID in its `AGENTS.md`.

```bash
cld spaces ls Space1 --ready --unassigned --sort priority --ascending --json
cld spaces show Item01 --context --json
cld spaces claim Item01 --claim-id <worker-uuid> --json
cld spaces progress Item01 --claim-id <worker-uuid> --from handoff.md
cld spaces done Item01 --claim-id <worker-uuid> --from result.md --commit a1b2c3d
cld spaces work Item01 --json
cld spaces activity Item01 --json
```

Generate a fresh UUID for each worker's claim and keep it for progress, completion, and release. Retrying the same claim with the same ID returns that claim; a different claim gets a conflict, even under the same user. You and your personal API keys count as one, so each of you can go on with a claim of the other. Claims do not expire and do not prevent ordinary collaborative edits or moves between open columns. Claims coordinate work and do not lock it: anyone with write access may take one over, and your next `progress`, `release`, or `done` with an ended claim ID gets `409` "Task claim is no longer active", even when someone has claimed the task again since. Only open, unblocked tasks can be claimed. Completion with the correct claim clears it, and so does a wormhole transfer. A person who completes or transfers your task in the web interface takes your claim over after confirming; release the claim first if you want to hand the task off yourself.

Claiming also assigns you. When a personal API key claims a task, its person is assigned. The claim is the working state of one assignee. `ls --ready --unassigned` skips tasks that somebody has claimed; `--mine` lists the tasks assigned to you, and with a personal API key those of its person. An active service account of the organization can be assigned if the Space is shared with it, directly or through a local group. Public access is not enough. The service account of a Space can be assigned only within its own Space. The service accounts of a person and of Code cannot be chosen; for a personal API key, its person is assigned instead. Assignment grants no access.

A task whose service account is disabled or deleted is free: `work` shows no claim, `ls --ready --unassigned` still leaves it out while the account is assigned, and anyone with write access can claim it. Its activity says why. If the account is enabled before somebody claims the task, it holds the task again.

Use `release <item> --claim-id <id>` when stopping work. Releasing your own claim keeps you assigned. `release --force` also removes the previous holder from the assignees, whether a person or service account. Use it to clear a stale claim; if they were the only assignee, the task returns to the unassigned pool. Anyone with write access can take over another worker's claim with `release --force` or `done --claim-id <id> --force`, using the exact ID returned by `work`; a changed claim is rejected, and task activity records who took it over. Only `release --force` removes the previous holder's assignment; `done --force`, and a reopen, move, or wormhole transfer that ends someone else's claim, keep the assignees as they are. Claims coordinate work; they are not credentials.

`assign` and `set --assignee` or `--clear-assignees` return `409` if the replacement removes the person or service account holding an active claim. Release the claim first. A refused replacement changes nothing, including other fields sent with `set`.

`progress` saves the latest full handoff note (`--content` or `--from`). `done --result` or `--from` saves a completion result atomically with completion; `--commit` records a 7–64 digit hexadecimal SHA and needs a result. Include what changed, decisions, remaining work, and verification evidence. Notes are limited to 5,000 characters. A failed result write cannot leave the task done, and reopening keeps the last result. Earlier notes stay in `activity`; follow `nextCursor` with `--cursor`. Every service account records progress, results, claims, comments, and reactions under its own name. The author can edit and delete a comment for 10 minutes; for a comment of a personal API key this is also its person, and the other way round.

## Dependencies

```bash
cld spaces deps "Roadmap":"Publish release notes" --json
cld spaces deps "Roadmap":"Publish release notes" --add "Roadmap":"Approve release"
cld spaces deps Item01 --rm Block1
```

`deps <item>` shows both directions: `blockers` must be done first, `blocks` are tasks waiting for this one. `--add <item>` makes the given task a blocker of `<item>`; `--rm <item>` removes it. Both tasks must belong to the same space, and dependencies cannot form a cycle. The output after a change is the updated view.

## Comments, checklists, references, links, and attachments

```bash
cld spaces comments list Item01 --json
cld spaces comments add Item01 --content "Draft is ready for review."
cld spaces comments update Item01 Cmt001 --from comment.md
cld spaces comments delete Item01 Cmt001 --yes
cld spaces checklist list Item01 --json
cld spaces checklist add Item01 "Run focused tests"
cld spaces checklist add Item01 "Read the issue" --completed
cld spaces checklist update Item01 Check1 --completed
cld spaces checklist update Item01 Check1 --reopen --label "Run all tests"
cld spaces checklist delete Item01 Check1 --yes
cld spaces references list Item01 --json
cld spaces references add Item01 --type notebooks.note --id Note01 --label "Design"
cld spaces references delete Item01 --type notebooks.note --id Note01 --yes
cld spaces links ls Item01 --json
cld spaces links add Item01 https://github.com/k2b-dev/cloud/issues/263
cld spaces links add Item01 https://example.org/spec --label "Spec"
cld spaces links rm Item01 https://example.org/spec --yes
cld spaces attachments list Item01 --json
cld spaces attachments add Item01 ./bug.png
cld spaces attachments download Item01 broken-dialog.webp --out ./bug.webp
cld spaces attachments delete Item01 File01 --yes
```

An item's links are its Cloud references plus external URLs. `references` manages Cloud resources by type and ID; `links` manages external `http(s)` URLs (at most 20 per item, 512 characters each) and `links ls` returns both groups. A GitHub issue or pull request URL carries a `preview` with `repo`, `number`, `type`, `title`, and `state` (`open`, `closed`, `merged`) once the server has fetched it; the preview is display-only, cached briefly, and `null` when it is not yet known, the repository is private without a Space token, or the link is not a GitHub issue. Link a task to its issue instead of restating the issue in the description. A Space administrator stores a GitHub token for private repositories in the Space settings; the CLI does not manage it.

A reference is a resource type and ID from the app that owns the resource; `--label` is required and is the name the task shows. Spaces stores the pair without checking it, so copy both from that app's output. A note is `notebooks.note` with the six-character note ID. A file or folder in Files is `filesv2.entry` with the `resourceId` from `cld filesv2 stat --json`:

```bash
id=$(cld filesv2 stat team:/Projects/plan.ods --json | jq -r .resourceId)
cld spaces references add Item01 --type filesv2.entry --id "$id" --label "plan.ods"
```

On storage with stable file IDs (`n:…`), the reference keeps opening the file or folder after a rename or move. Elsewhere the ID names the area and path: replacing the content keeps it working, but after a move or rename the task shows only the label, so delete the reference and add the new ID. `cld filesv2 reference` explains both forms under "Keep file references" and how to upload a file first.

Comments can be edited and deleted by their author for a short time. Attachments are task images; `attachments add` uploads the file as-is, subject to the 10 MB stored-file limit. An attachment is named by ID or file name; a file name used twice fails with both IDs. Preview and download links returned by `spaces.item.read` need the same read access as the task; they are not public links.

## Calendar and invitations

```bash
cld spaces calendar 2026-10-01 2026-10-31 --json
cld spaces calendar 2026-10-01 2026-10-31 --space "Roadmap" --json
cld spaces overlap 2026-10-20T10:00:00Z 2026-10-20T11:00:00Z --exclude Item01 --json
cld --json spaces invitation context "Roadmap":"Launch review"
cld --json spaces invitation draft "Roadmap":"Launch review" \
  --mailbox <mailbox-id> --identity <identity-id> \
  --to alex@example.org --to sam@example.org \
  --idempotency-key 5d3a802d-d9e1-46e4-9779-4823c55c6c04
cld --json spaces invitation draft Item01 --mailbox <mailbox-id> --identity <identity-id> \
  --to alex@example.org --cancel --idempotency-key b534fe9e-60db-4b23-a35c-5844ab984ec4
```

`calendar` and `overlap` take a start and an end; dates are local days, and a date-only end includes that whole day. `overlap` checks a proposed time range; `--exclude <item>` ignores the item being moved.

Spaces generates iCalendar REQUEST, update, and CANCEL payloads from the canonical event. Mail only supplies an authorized verified sender and an editable delivery draft; Mail mailbox, identity, and idempotency IDs stay UUIDs. `invitation context` includes the latest draft failure. Reuse an idempotency key only to retry the same request.

## Access

```bash
cld spaces access list "Roadmap" --json
cld spaces access search-principals "Editors" --kind group --json
cld spaces access grant "Roadmap" --group "Editors" --permission write
cld spaces access grant "Roadmap" --service-account "Release bot" --permission write
cld spaces access set "Roadmap" --user ada.lovelace --permission admin
cld spaces access revoke "Roadmap" --user ada.lovelace --yes
```

`access set` updates an existing direct grant or creates it. Revocation needs `--yes`. `--service-account` takes a service account ID or exact name, also of your own accounts; `search-principals --kind service_account` finds service accounts of the organization by name. The `access list` table shows them. It leaves out the service accounts that belong to an object or an app, unless you pass `--include-service-accounts`, which lists them with type `resource-bound`. The account of Code is always in the table, with type `service account`, and `--json` returns every entry. For the account of a person the table names its owner (`serviceAccountOwnerName` in JSON).

The account of a person can be added only by that person, and only where they manage the Space. While the account has no grant that counts, everybody else gets the same refusal as for an account that does not exist, also while its grant is paused. If it has one, `access grant` with its ID answers `409` for everybody. Others who manage the Space can change the level of the grant to `read` or `write`, and can remove it. An account that acts with all rights of its person gets no grant.

A service account with rights of its own works like a person with the same grant: it lists the Spaces that are shared with it, reads and changes items, claims tasks, reports progress, comments, and reacts under its own name. Public access gives an account of the organization the level of the public entry. The account of a Space, an account of a person with rights of its own, and Code only read a public Space, also when the entry allows more. A sign-in with scopes never gets more than they allow, so a `read` or `spaces:read` token cannot write even with a `write` grant. A share with an account of a person with rights of its own is paused while the entry through which the person manages the Space does not give Manage; `access list --json` then shows `atRest`. If the person manages the Space another way now, their own `access grant` or `access set` makes the share count again. If the entry on which it rests is deleted, the share is deleted too. Creating Spaces stays limited to people and their personal API keys.

A program gets a service account of the Space, with its own API key and its own level:

```bash
cld plugins install service-accounts
cld service-accounts ls spaces.space <space-id>
cld service-accounts add spaces.space <space-id> --name "Nightly import" --level write --out import.key
```

These commands need the ID of the Space from `cld spaces ls --json`. Only a person who manages the Space can use them, signed in with the `admin` scope: `cld login <profile> --scope 'openid profile email offline_access read write admin'`. A personal API key can list the accounts, change their name and level, and create one with `--no-key`, but it cannot create, replace, or delete a key or delete an account. The key of `add` ends after 90 days unless you pass `--expires` with a date or `never`. `cld service-accounts rm … --yes` deletes the account with its key and all its access. `cld service-accounts --help` lists the commands. Deleting a Space ends its service accounts everywhere.

## Command reference

Run `cld spaces <command> --help` for every flag.

| Area | Commands |
| --- | --- |
| Browse | `ls [space]`, `show <item\|space:>` |
| Spaces | `create <name>` |
| Items | `add <space:title>`, `set <item>`, `mv <item> <column>`, `rm <item>` |
| Templates | `templates add <space> --kind task --name <name>`, `templates ls <space>`, `templates show <space:template>`, `add <space> --template <name>` |
| Quick actions | `done`, `reopen`, `assign <item> <user\|me\|none>`, `due <item> <date\|none>` |
| Dependencies | `deps <item> [--add <item>] [--rm <item>]` |
| Agent work | `work`, `claim`, `release`, `progress`, `activity`, `show --context` |
| Reactions | `reactions add <item> <emoji>`, `reactions remove <item> <emoji>` |
| Comments | `comments list`, `add`, `update`, `delete` |
| Attachments | `attachments list`, `add`, `download`, `delete` |
| Checklists | `checklist list`, `add`, `update`, `delete` |
| References | `references list`, `add`, `delete` |
| Links | `links ls`, `add <item> <url>`, `rm <item> <url>` |
| Calendar | `calendar <start> <end>`, `overlap <start> <end>`, `invitation context`, `invitation draft` |
| Access | `access list`, `grant`, `set`, `revoke`, `search-principals` |

Inline text containing the two characters `\n` and no real line break is rejected; pass multi-line text with `--from <file|->`.

Every command takes `--json` (and `--jsonl` for lists), destructive commands need `--yes`, and long text comes from `--from <file|->`. A command exits `0` only when it did everything it was asked to do.

React with exactly one fully-qualified emoji (for example `👍🏽` or `❤️`). Each person has one reaction per emoji, together with their personal API keys, and so does each service account with rights of its own, such as the one of a Space. Adding and removing are idempotent intents affecting only your own reaction and need write access. Viewing needs read access. In text output, `*` marks your own reaction. Reads include `reactions` with `emoji`, `count`, `own`, and up to three other `people`. At most 20 different emoji fit on an item. Reactions send no notifications and record no activity. Series reactions belong to the series item; generated occurrences have none.

## JSON contracts

Resource objects in JSON/JSONL output carry `permalink`, an absolute Cloud link to share with the person; never build Cloud URLs yourself.

`ls <space> --json` items carry `overdue`: true only for an open task whose deadline is before today in your timezone (the same day boundary as `--due overdue`; completed tasks and events are never overdue).

| Command | `--json` output |
| --- | --- |
| `ls` | Array of spaces `{ id, name, description, color, createdAt, updatedAt, … }` |
| `ls <space>` | `{ items, total, page, pageSize, totalPages }` with full items |
| `show <space>:` | Space with `columns`, `tags`, and `templates` |
| `templates ls` | Array of templates `{ id, kind, name, icon, title, dateRule, timeOfDay, checklist, tags, assignees, … }` |
| `templates add` | Created template, including `icon` (nullable) |
| `templates show` | The template plus `proposals` (local `YYYY-MM-DD` dates) and `timeZone` |
| `show <item>` | Item; tasks add `attachments` |
| `show <item> --context` | Item plus `attachments`, `work`, `checklist`, `blockers`, `blocks` (page), `references`, `links`, `comments` (page) |
| `add`, `set`, `mv`, `done`, `reopen`, `assign`, `due` | The resulting item |
| `rm` | `{ deleted: { id, spaceId, title } }` |
| `deps` | `{ item: { id, title }, blockers, blocks }`; `blocks` is a page `{ items, page, perPage, total, hasNext }` |
| `reactions add`, `reactions remove` | `{ reactions: [{ emoji, count, own, people }] }` in first-reaction order |
| `comments list` | Page `{ items, page, perPage, total, hasNext }` |
| `comments add`, `comments update` | The comment |
| `comments delete` | `{ deleted: { id, itemId } }` |
| `references list` | Array of references `{ ref: { type, id }, label, createdAt }` |
| `references add` | The reference |
| `references delete` | `{ deleted: boolean }` |
| `links ls` | `{ references, links }`; a link is `{ url, label, createdAt, preview }` |
| `links add` | The link with `preview: null` |
| `links rm` | `{ deleted: boolean }` |
| `attachments list` | Array of attachments `{ id, filename, mimeType, sizeBytes, kind, createdAt }` |
| `attachments download` | `{ attachment, out }` |
| `attachments delete` | `{ deleted: attachment }` |
| `work`, `claim`, `release`, `progress` | Work state `{ claim, progress, result }` |
| `calendar`, `overlap` | Arrays of calendar or overlap entries |

Each assignee has `kind` (`user` or `service_account`), its principal UUID as `id`, and a `displayName`; service accounts have no avatar hash.

An item has `id`, `spaceId`, `columnId`, `title`, `description`, `startsAt`, `endsAt`, `deadline`, `deadlineAllDay`, `estimatedDurationMinutes`, `priority`, `completedAt`, `activeBlockerCount`, `assignees`, `tags`, and timestamps. Errors print `{"error":{"message","status","exitCode"}}` with `--json`; an ambiguous address is status `409`.

### Retry task writes safely

Use `cld spaces add "Roadmap:Write notes" --request-key <stable-key>` after an
uncertain response, with the identical arguments and the same actor. The key
replays the original result for 24 hours; a different body returns
`IDEMPOTENCY_CONFLICT` (409). Keep the key yourself when retrying across CLI
processes. Without `--request-key`, each command invocation generates a new key.

`cld spaces set Item01 --title "Next" --expected-title "Original"` refuses a
stale title with `TITLE_CONFLICT` (409). Without `--expected-title`, `set` uses
the title it reads immediately before writing. Reload and review a conflict
before sending another title change.

New times of a series move all its events. `set --starts-at … --ends-at …`
refuses with `RECURRENCE_CONFLICT` (409) when somebody changed or removed the
repetition since it was read. Pass the `recurrence.rrule` you read with
`--expected-recurrence "FREQ=WEEKLY;COUNT=5"`, or `none` for an event that did
not repeat. Without the flag, `set` uses the repetition it reads immediately
before writing. Deleted dates of the series do not count.

Use `set Item01 --add-assignee me` or `--remove-assignee <account>` to change
individual assignments without replacing other people. Both flags are
repeatable. Do not combine them with `--assignee` or `--clear-assignees`, which
retain their explicit whole-list replacement behavior. Removing a claim holder
still requires releasing the active claim first.

The `spaces.task.update` capability accepts `addAssigneeIds` and
`removeAssigneeIds`; a title edit also requires `expectedTitle`. For a new time
or repetition of a series, `spaces.event.update` accepts `expectedRecurrence`. The
`spaces.task.create` Action uses its invocation idempotency key. Reuse the same
key and input after an uncertain result.
