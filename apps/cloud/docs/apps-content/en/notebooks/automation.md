---
title: Automate Notebooks
navTitle: Automation
section: Work
order: 122
description: Use the CLI and capabilities to edit notes safely, react to discussions, and configure integrations.
tags: [notebooks, automation, cli, capabilities, code]
updated: 2026-12-21
---

# Automate Notebooks

Read and change notebook content from the CLI, Assistant, or capabilities.
Every call checks current notebook access. For scheduled work, follow the
[feat/code walkthrough](/en/code/first-code) and
[Code access rules](/en/code/control#one-account-per-code).

## Automate Notebooks from the terminal

Replace `work` with your configured [Cloud CLI profile](/en/docs/operations/cli-administration).
Install the plugin once, then list notebooks and read a note before changing it.

```bash
cld --profile work plugins install notebooks
cld --profile work notebooks ls
cld --profile work notebooks cat "Team handbook":first-meeting --json
cld --profile work notebooks pull "Team handbook" ./handbook-mirror
```

A note address can be its stable ID, an exact notebook name or ID followed by
its slug path (`"Team handbook":first-meeting`), or a file in a pulled mirror.
Duplicate names or path segments fail with candidate IDs instead of choosing one.
Slugs lowercase titles, transliterate accents (including `ä ö ü ß` to
`ae oe ue ss`), and join other character runs with `-`.

### Preview an edit before saving

You need Edit access. Copy `contentHash` from `cat --json`, replace `HASH` below,
and preview the append. The quoted here-document is the proposed Markdown.

```bash
cld --profile work notebooks edit "Team handbook":first-meeting \
  --append --if-content-hash HASH --dry-run --from - <<'MD'

## Getting help

Ask the team in the project Space.
MD
```

Inspect the proposed content. Run the same command without `--dry-run` to save,
then read the note again or open it in Book. If the hash changed, reread and
merge your edit with the current text before retrying. Do not remove the
precondition to force the change.

`write --from <file>` replaces the whole note or creates it when a path does
not exist. `--parents` creates missing parent notes. The first `# Heading`
supplies the title. Prefer a structural `edit` when only one block should change.

### Keep a local Markdown mirror

`pull` stores leaves as `<slug>.md`, parents as folders with `index.md`, and
attachments in `_attachments/`. Each file has identity front matter;
`.cld-notebook.json` tracks paths and hashes. Duplicate sibling titles get an
ID suffix in mirror filenames. Keep that manifest with the mirror.

Mirror links become relative paths; writing them back restores `note://` and
`attach://` references. Heading anchors survive both ways. Use
`note://Ab12Cd#backup-restore`, without Book's `heading-` prefix; repeated
headings use `-2`, `-3`, and so on.

`write`, `edit`, `mv`, and `rm` accept mirror files and update the mirror.
Writes check its saved content hash. Pull follows remote renames, moves,
deletions, and changed links, but reports locally changed files and exits 1.
When both sides changed, copy your local version aside, pull the current
server version with `--force`, merge, then write. `--force` can replace local
work, so preserve it first.

Use `mv --before`, `--after`, `--first`, or `--last` to arrange siblings.
Moving notes between notebooks is unsupported; copying and deleting are
separate operations. Run `cld --profile work notebooks help` and the command's
`--help` for the full options and bundled Markdown references.

## Share a notebook with an integration or agent

A manager grants the account access under **Settings → Sharing → Access**.
Use View for reads and Edit for writes. Standalone agents use the same resource
grants as people; credential scopes can only lower those grants.

Managing access requires Manage and an `admin` credential scope. Grant another
manager before removing the last one (`LAST_MANAGER`, 409). Resource API keys
stay bound to their notebook; creating one requires a user-backed identity.
Revoking the grant removes the access its existing tokens obtained from it.
Use the [HTTP reference](/en/apps/notebooks/api) for access and API-key operations.

Managers can reserve note deletion and permanent locking for admins:

```bash
cld --profile work notebooks update "Team handbook" --note-delete-permission admin
```

Use `write` instead of `admin` to restore the default. Under the admin-only
rule, other writers get `NOTE_DELETE_ADMIN_ONLY` or `NOTE_LOCK_ADMIN_ONLY`
(403). Ask a manager rather than removing the note's content as a workaround.

Personal Code runs as its person. Resource Code service accounts need a direct
share by their Code handle, with View or Edit; activation grants nothing and
Code accounts cannot receive Manage. See [Code with access](/en/docs/identity/authorization#code-with-access).
Page comments also require a user-backed identity: do not assume resource Code
can create them merely because it has Edit.

## Capability action targets

Note, page-comment, and passage-annotation Actions target `notebooks.notebook`.
Use the notebook ref as `target`; Chat and MCP expose the flat field `notebook`.
Note, parent, comment, reply, and placement IDs stay in `input` and must belong
to that notebook. A mismatch returns `NOT_FOUND` at review and execution.

Use `notebook.browse`, `note.children`, and `note.search` to find content without
loading a whole tree. Follow `page.nextCursor` even after a short page.
`note.tree` returns at most 100 entries per response.

`note.read` returns source windows and the complete document's `contentHash`.
Follow `nextContentOffset` and require an unchanged hash before joining windows.
Only `contentComplete: true` from offset zero describes the whole source.
Never replace a whole note with a partial window. Prefer `note.edit` with
`ifContentHash`; `blockLimit: 0` returns a compact receipt with both hashes.

For exact appends, use `{ kind: "append", content: chunk, separator: "none" }`.
Each fragment permits 10,000 UTF-16 characters, with at most 20 edits per call,
and the serialized input must fit the 256 KiB capability request budget.
`note.edit` uses hashes and rejects idempotency keys; `note.create` requires a
stable key. Reconcile an uncertain edit with `note.read` before retrying.
The old hash alone does not prove a delayed edit will not finish. An uncertain
create needs inspection to recover its note ID, not another blind create.

Use `note.preview` to check query and TOC drafts without saving or returning
HTML. It requires a user-backed identity; draft previews need Edit and an
unlocked note. It does not validate every Markdown feature or table formula.

### Automate comments on the text

Passage threads (`notebooks.annotation`) are separate from page discussions
(`notebooks.comment`). The CLI calls them `comments` and `discussion` respectively:

```bash
cld --profile work notebooks comments list "Team handbook":welcome --state open --author me
cld --profile work notebooks discussion list "Team handbook":welcome
```

List and read a thread and its current passage before proposing a reply.
`annotation.list` / `annotation.read` return source offsets, quotes,
`headingPath`, state, replies, and current author permissions. Lists and replies
contain up to 30 entries; follow `nextCursor` or `repliesNextCursor`.
Compare the annotation's `contentHash` with `note.read` before using its offsets.

Create and reply require retry keys. Editing, deleting, and restoring require
the original author within ten minutes; a root with replies cannot be deleted.
Resolve/reopen changes the thread state. Suggestions have their own
`open`, `accepted`, or `rejected` state. Any writer may reject a suggestion.
Accept requires an open thread, an open suggestion, and an unlocked note.
Agents should propose changes as replies and accept only when the person asks.

Accept/undo requires a stable `operationId` UUID. Retry that ID after an
uncertain result. A conflicting passage returns 409 with `currentText` and
`operationId`; text over 2,000 UTF-16 characters is truncated and says so.
Choose a smaller passage for a new suggestion. Quote lookup can fail with
`ANNOTATION_PASSAGE_NOT_FOUND` or `ANNOTATION_PASSAGE_AMBIGUOUS`; supply context
or a 1-based `occurrence` rather than guessing.

The [HTTP reference](/en/apps/notebooks/api) supplies annotation requests.
Run `cld --profile work notebooks comments --help` for CLI flags and the bundled
`comments.md` reference for retry IDs, reply suggestions, and pagination.

## Connect automations to a notebook

`notebooks.comment.created` reports a new page discussion post. It identifies
the post and notebook without text, titles, or author names. Read current
content through `comment.read`; delivery checks current notebook read access.
Passage annotations, discussion edits, and deletion do not emit this event.

`note.create` and `comment.create` declare shared silent policies with required
retry keys. In a signed-in chat, Assistant creates notes without asking. For
comments and note edits, you can let Assistant remember your approval for the
same chat and notebook. Unattended Code still needs its approved manifest,
policy, and current grants. Moving and deleting notes retain their
confirmation behavior.
See [Notebooks automation capabilities](/en/docs/reference/notebooks-automation).

Use [feat/code event handlers](/en/docs/platform/code-sdk#react-to-resource-events)
for subscriptions and [Test Code](/en/docs/platform/test-code) for fixtures with
a fixed clock, seed, and mocked capability replies. Run `code check` and
`code test` before submitting a version; tests must not fall through to real
notebook data. The [CLI walkthrough](/en/code/first-code) covers submission,
approval, and switching on. After activation, inspect **Runs** and open the
created note or comment to confirm the result. Pause Code before revising a
faulty automation.

## Apply a table action through the API

The [table-action operation](/en/apps/notebooks/api) requires Edit, the current
restore revision, captured anchors, and an `actionId` UUID. Wait for local edits
to be confirmed before submitting. Locked notes, incomplete history, and removed
targets reject it. The response identifies the published cursor and receipt;
current text arrives through the live stream.

`actionId` correlates local undo; it does not deduplicate. After failure,
`accepted: false` means rejected, `true` means published but saving failed, and
`null` means unknown. Preserve accepted receipts and synchronize rather than
resubmitting automatically. This operation does not enable the formatted table editor.

## Read the notes list

`GET /api/notebooks/{id}/note-list` returns up to 50 notes. Each request
checks the caller's notebook access and requires an identity tied to a user.
Pass `page` starting at 1, `sort` (`updated`, `created`, `title`, `attachments`, or
`editor`), and `direction` (`asc` or `desc`). Optional filters are `q`, `tag`, and
`favorite` (`yes` or `no`).

The response contains `page`, `items`, and `hasMore`. Each item includes the
note's public ID and the caller's favorite status. Keep the same filters and
sort order when requesting the next page.

## Read and change the properties of notes

A property has a name and a kind for the whole notebook. Each note stores its
own values in the first lines of its text, under the property's fixed key:

```text
@_properties
:::data
status: open
due: 2027-01-15
:::
```

- `GET /api/notebooks/{id}/properties` lists the properties with `key`, `name`
  and `kind`, in their order. It needs Read.
- `POST /api/notebooks/{id}/properties` creates one from `name` and `kind`. The
  answer holds its `key`. It needs Edit, like all requests below.
- `GET /api/notebooks/{id}/properties/{key}/usage` counts the notes with a
  value. Add `?kind=` to count the values that would not fit another kind.
- `PATCH /api/notebooks/{id}/properties/{key}` changes `name`, `kind`, or both.
- `DELETE /api/notebooks/{id}/properties/{key}` deletes the property.

None of these requests writes to a note. To set a value, use a `set-property`
operation in `PATCH /api/notebooks/{id}/notes/{noteId}/content`, or in the
capability `note.edit`:

```json
{ "operations": [{ "kind": "set-property", "property": "Status", "value": "open" }] }
```

`property` is a key or a name. `null` takes the value away. A value that does not
fit the kind is refused with status 400.

| Kind | Stored value |
| --- | --- |
| `text` | Text in one line |
| `number`, `euro` | A number such as `1234.5` |
| `percent` | `12` for 12 % |
| `date` | A day such as `2027-01-15` |
| `checkbox` | `true` or `false` |

`note.read` returns every property of the notebook in `properties`, with its name,
its kind and the value in this note, or `null`. If you replace the whole text of a note, keep the block at its top, or the values
are gone. In the terminal, use `cld notebooks properties` and
`cld notebooks edit --set-property`. The export of a notebook holds the
properties in `notebook.json`.

## Read the rows of a database

A [database](/en/apps/notebooks/guide#show-the-notes-below-a-note-as-a-table) shows the
notes below a note, at any depth, as a table. The block in the note names the
keys of its columns and nothing else:

```text
:::database
columns: status, due
:::
```

- `GET /api/notebooks/{id}/notes/{noteId}/database` returns the rows with the
  stored values of each note, all properties of the notebook and the number of
  rows in `total`. Add `offset` and `limit`, at most 500. The oldest note comes
  first. It needs Read, and works for every note, with or without the block.
- `POST /api/notebooks/{id}/notes/{noteId}/database/rows` creates a note
  directly below this note. It needs Edit, like the request below.
- `PATCH /api/notebooks/{id}/notes/{noteId}/database/rows/{rowId}` changes a
  title with `{ "title": "…" }`, or a value with
  `{ "property": "status", "written": "open" }`. With `ifTitle` or `ifWritten` it
  changes nothing and answers 409 if somebody else was faster.

A change goes into the text of that note, like one that a person types there.
Assistants read the rows with the capability `note.rows` and change a value
with `set-property` of `note.edit`. In the terminal, use
`cld notebooks database rows`.

## Change how the boxes of a notebook look

A notebook keeps one look for each kind of box, such as `recipe` for
`> [!recipe]`. The look applies to every box of this kind in all notes of the
notebook. Notes do not show saved looks yet. You can save and read them, and
every box keeps its default look on the page for now.

- `GET /api/notebooks/{id}/callouts` lists the looks that differ from their
  default. It needs Read.
- `PATCH /api/notebooks/{id}/callouts/{kind}` changes the fields that you name
  and returns the whole look. It needs Edit.
- `DELETE /api/notebooks/{id}/callouts/{kind}` brings back the default look. It
  needs Edit.

Upper and lower case name the same kind. This request gives all boxes named
`recipe` a chef's hat on a gradient:

```json
{ "icon": "chef-hat", "color": "amber", "colorTo": "#b45309", "angle": 90 }
```

| Field | Value |
| --- | --- |
| `icon` | Name of a Tabler icon without `ti-` |
| `color` | `zinc`, `red`, `orange`, `amber`, `emerald`, `cyan`, `blue`, `violet`, `rose`, or a color code such as `#b45309` |
| `colorTo` | Second color of a gradient. `null` removes the gradient |
| `angle` | Direction of the gradient, a whole number from 0 to 359. 0 points up, 90 to the right |
| `showName` | Whether a box without a title shows its word |

A gradient needs both `colorTo` and `angle`. A look that equals the default is
not stored. A notebook holds up to 100 looks, and the next one is refused with
status 409.

Everyone with Edit can change a look, and it also applies to locked notes. Their
text does not change. Looks belong to their notebook. A copied note or an
exported notebook does not include them.

## Review notebook activity

Cloud administrators can open `/admin/notebooks` to find notebooks with no
access grants or no changes in the last 30 days. Open a notebook and use
Back to return to the same search, view, and page. History shows note titles
only to people who can read that notebook. A change of how boxes look names the
kind of box.

`GET /api/notebooks/admin/activity` returns up to 100 notebooks per page
with counts and access previews. It omits note content. Pass `page` starting
at 1. Use `search` to match names and `view=noaccess` or `view=quiet` to filter.

## Integrate resource discussions

The `notebook` and `note` readers return localized resource views and current
caller permission. The [discussions role](/en/docs/platform/resource-types-and-discussions)
nests notes inside notebooks. `notebook.containers` discovers readable containers;
`notebook.activity` reads their changes. Its `container` and legacy `notebook`
inputs must identify the same notebook when both are supplied.

Activity groups edits by actor, note, and hour. New passage threads add their
own `annotation.create` row; replies, edits, resolution, and acceptance do not.
Deleted or unreadable notes and comments are omitted. Follow `page.nextCursor`
with `cursor`; the default limit is 50, with 1–100 allowed. See
[Chat item events](/en/docs/operations/chat-system-chats#read-item-events) for
exclusive time bounds and the shared event contract.

## Operate S3 snapshots

Notebook managers configure snapshots under **Settings → Data → Export &
snapshots**. Save a changed destination before choosing **Upload now**; an
upload always goes to the saved one.

Operators own the network allowlist. Public storage is allowed by
default; internal S3 endpoints need `NOTEBOOKS_SNAPSHOT_ALLOWED_TARGETS` in the
Notebooks container. Use an exact host/IP or the smallest required CIDR;
entries cover every port and path. Invalid entries, including `/0`, stop startup.
Failed or empty lookups refuse uploads.

`NOTEBOOK_SNAPSHOT_TARGET_BLOCKED` (400) keeps the saved configuration but
refuses uploads until the operator allows the internal target. A notebook
manager can always turn snapshots off. See
[Deployment requirements](/en/docs/operations/deployment-requirements) for
settings and functional checks. The [admin settings API](/en/apps/notebooks/api)
accepts `replaceUnreadable: true` alongside `value` to explicitly replace an
unreadable saved setting, including `notebooks.snapshot_cron`.
