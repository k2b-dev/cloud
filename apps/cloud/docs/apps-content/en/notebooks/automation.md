---
title: Automate Notebooks
navTitle: Automation
section: Work
order: 122
description: Use the CLI and capabilities to edit notes safely, react to discussions, and configure integrations.
tags: [notebooks, automation, cli, capabilities, code]
updated: 2027-01-02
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

## Connect a program to one notebook

A script that works in one notebook gets a service account of this notebook, with an
API key of its own. As a manager, open **Settings → Sharing → Service accounts** and create
one. Choose the lowest level that works:

| Level | What the program can do |
| --- | --- |
| **View** | Read notes, comments, and attachments |
| **Edit** | Also write notes and comment on passages |
| **Manage** | Also change access and notebook defaults, and delete the notebook. It cannot manage service accounts |

Cloud shows the key once, so store it at once. The list also shows the Code of the notebook.
Everyone with access of their own to the notebook sees which service accounts have access to
it, with name and level. Only people with **Manage** see their keys.
Deleting the notebook deletes its service accounts, and their keys stop working. A new
notebook from a template starts without service accounts.

In a terminal, use the plugin `service-accounts`. It needs the ID of the notebook from
`cld notebooks ls` and a sign-in with the `admin` scope:

```bash
cld login work --scope 'openid profile email offline_access read write admin'
cld --profile work plugins install service-accounts
cld --profile work service-accounts add notebooks.notebook <notebook-id> --name "Nightly import" --level write --out import.key
```

The key ends after 90 days unless you pass `--expires never` or a date. Only a person can
manage these accounts. A service account cannot, also with **Manage**.

## Share a notebook with a service account

Share a notebook with an account that exists already if one program works in several
notebooks. A manager grants the account access under **Settings → Sharing → Access**.
An account needs Edit to write. If several entries count for an account, the highest
decides. The sign-in is an upper limit on top, so a program that signed in only to
read never changes anything.

The search under **Access** does not find the account of another notebook. Take its ID
from the notebook it belongs to, and share in the terminal:

```bash
cld --profile work service-accounts ls notebooks.notebook <source-id>
cld --profile work notebooks access grant "Team handbook" --service-account <account-id> --permission write
```

Here, `<source-id>` is the ID of that other notebook. To see its accounts, you have to manage it,
too.

An account sees the notebooks that were shared with it and those that are
public, in every list, search, backlink, query and capability. Without such
access it learns neither the title of a notebook nor how many there are.

In a public notebook, an account of the organization can do what the entry **Public** allows.
The entry **Public** alone lets every other account with rights of its own only read, also if it
allows Edit. An account that the notebook was also shared with has the access of its own entry.

| Account | What it reaches |
| --- | --- |
| Has all your rights | What you reach, with your name |
| Yours, with rights of its own | What you share with it, up to Edit. You need Manage at the notebook. When the entry that gives you Manage no longer does, its access stops |
| Of a notebook | Its notebook up to Manage, and others that were shared with it up to Edit |
| Of the organization | What was shared with it, up to Manage |

To share the notebook with an account of your own, select the add field under **Access**. Your
accounts stand there before you type, and **New service account** creates one. The account gets
access when you save. In the terminal, use the name or ID of the account:

```bash
cld --profile work account service-accounts list
cld --profile work notebooks access grant "Team handbook" --service-account "Backup script" --permission write
```

Only you can add your account. Other managers see it in the list with your name. They can
change its level to View or Edit, and can remove its entry. An account that has all your
rights needs no share.

The entry of your account rests on the entry that let you manage the notebook when you shared it.
If that one no longer allows **Manage**, the entry of your account says **Paused** and gives no
access. It counts again when the same entry allows **Manage** again. If you still manage the
notebook in another way, for example through a group, share it with your account once more. If
somebody removes the entry that let you manage the notebook, the one of your account goes with it.

Only a person, or a program with all their rights, creates, copies or imports a
notebook and writes in the page discussion.

Managing access requires Manage and an `admin` credential scope. Grant another
manager before removing the last one (`LAST_MANAGER`, 409).
Revoking the grant removes the access its existing tokens obtained from it.

Activity, versions, comments and decisions about suggestions name the program
that acted, such as "Anna via Backup script". The name stays after the account
was deleted.

Use the [HTTP reference](/en/apps/notebooks/api) for access operations, and
[the routes for the service accounts of an object](/en/docs/identity/resource-api-keys#the-routes)
for service accounts.

Managers can reserve note deletion and permanent locking for admins:

```bash
cld --profile work notebooks update "Team handbook" --note-delete-permission admin
```

Use `write` instead of `admin` to restore the default. Under the admin-only
rule, other writers get `NOTE_DELETE_ADMIN_ONLY` or `NOTE_LOCK_ADMIN_ONLY`
(403). Ask a manager rather than removing the note's content as a workaround.

Personal Code runs as its person. Resource Code service accounts need a direct
share by their Code handle, with View or Edit. They can read a public notebook
without a share, but never change it. Activation grants nothing, and Code
accounts cannot receive Manage. See
[Code with access](/en/docs/identity/authorization#code-with-access).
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
You and the programs with all your rights count as one author. An account with
rights of its own is an author of its own.
Resolve/reopen changes the thread state. Suggestions have their own
`open`, `accepted`, or `rejected` state. Any writer may reject a suggestion.
Everyone with Edit can undo an accept or a rejection. The exception is a service
account that a person gave rights of its own: it can undo only what it accepted
or rejected itself.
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
