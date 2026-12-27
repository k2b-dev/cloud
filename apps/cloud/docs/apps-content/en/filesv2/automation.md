---
title: Automate Files
navTitle: Automation
section: Work
order: 152
description: Use the Files CLI, integrate capabilities and upload events, and administer storage safely.
tags: [files, automation, cli, capabilities, filegate]
updated: 2026-12-27
---

# Automate Files

Use the [CLI](#use-the-cli) for direct file work, [capabilities](#analyze-and-organize-files-through-capabilities)
for integrations and agents, and [upload events](#react-to-uploaded-files) for
[feat/code](/en/code/use-cases). Every call checks current storage access.
Exact HTTP requests belong to the [generated API reference](/en/apps/filesv2/api).

## Use the CLI

Replace `work` with your Cloud CLI profile. Sign in to your installation and
install its Files module if needed:

```bash
cld --profile work login --server https://cloud.example.com
cld --profile work plugins install filesv2
cld --profile work filesv2 ls --json
```

The last command lists your available storage and its status without changing
anything. Use a location with status `existing`. An agent or standalone service
account needs an explicit path grant; ownership and token scopes grant no
access. Use its returned full area ID and the exact granted path. A narrow
grant does not permit listing its parent.

### Address and inspect files

Addresses use `<area>:/path`. `me` is your personal area; a group accepts its
exact name or ID. A full returned ID such as `cloud:groups:<uuid>` avoids
ambiguous names. A file's returned `resourceId` also works as its address.

```bash
cld --profile work filesv2 ls me:/Documents --sort modified --order desc --json
cld --profile work filesv2 tree team:/Projects --depth 2
cld --profile work filesv2 stat me:/Documents/report.pdf --json
cld --profile work filesv2 cat me:/Notes/todo.md
cld --profile work filesv2 search me:/Documents report --json
```

Replace these example paths with existing ones. Names match exactly. An
ambiguous area fails with status 409 and lists candidate IDs; retry with one
of them. Personal Linux groups may be absent from `ls` but remain addressable
by their full ID. JSON resource objects include a `permalink`; use it instead
of constructing Cloud links.

`ls` returns one page. Pass `next` unchanged as `--after` with the same folder,
sort, and filters until it is null. `--json` preserves this cursor; `--jsonl`
emits individual list items. An invalid cursor requires restarting without
`--after`. `tree` follows pages down to `--depth` and fails above 10,000 entries;
narrow the folder or depth instead of treating that failure as a complete tree.

`ls` and `search` accept `--sort name|modified|size`, `--order asc|desc`,
`--type all|files|directories`, and `--no-group-folders`. Search also accepts
`--sort relevance`, `--match fuzzy|exact`, `--in path|name`, `--ext pdf,docx`,
byte limits `--min-size` and `--max-size`, and RFC 3339 times
`--modified-after` and `--modified-before`. A filter makes query words optional.
Search covers names below the folder, not contents. `total` can be unknown;
`truncated` means relevance kept only the best hits. Narrow a search that
returns `search_limited` rather than repeating it unchanged.

### Upload and download a sample

Use a small local file without sensitive content and a new destination name.
These commands create a folder and file in your personal storage:

```bash
cld --profile work filesv2 mkdir -p me:/Automation-check
cld --profile work filesv2 put ./meeting-notes.txt me:/Automation-check/meeting-notes.txt --json
cld --profile work filesv2 stat me:/Automation-check/meeting-notes.txt --json
cld --profile work filesv2 get me:/Automation-check/meeting-notes.txt ./meeting-notes-downloaded.txt --json
```

Compare the downloaded file with the original. The local download path must
not exist. `get` and `cat --out` never overwrite local files; interrupted
or failed downloads remove their incomplete output. `get` can download a
folder as a ZIP, and `cat` prints UTF-8 text up to 50 MiB, rejecting binary
content. Your machine must reach Filegate's public download address.

`put` uploads one file. A trailing `/` keeps the local filename; otherwise the
last path segment is the destination name. `--parents` creates missing parent
folders. Existing files fail unless you explicitly choose `--replace`.
Before replacing, inspect `stat --json` and pass its `entry.revision` as
`--expected-revision`. On unmanaged storage, use
`fs:<entry.modified>:<entry.size>` from that same result; it is an observation,
not an atomic filesystem condition.

Progress goes to standard error in text mode; structured modes print no progress.
Temporary failures retry with the same upload ID and acknowledged segments.
Rerun the unchanged command to recover a lost response. Cancellation before
commit requests an abort. A lost commit answer can already represent a
published file: inspect the destination and preserve the original upload
identity instead of bypassing an uncertain result with a different name.
Terminal receipts last seven days.

### Organize, restore, and share

```bash
cld --profile work filesv2 mv me:/Automation-check/meeting-notes.txt me:/Automation-check/notes.txt
cld --profile work filesv2 versions list me:/Automation-check/notes.txt --json
cld --profile work filesv2 favorites add me:/Automation-check --json
```

`mv` stays inside one area; `cp` can cross areas when both sides allow it.
`rm <entry> --yes` moves an entry to the trash. Use `trash list <area>` to find
its ID, then `trash restore <area> <trash-id>` to restore it. Multi-entry
commands exit with status 1 if any item fails. Successful items remain;
retry only failed paths.

`mkdir -p <folder>...` uses one batch, adds ancestors, and reuses existing
folders. Without `-p`, folders are created individually in argument order and
existing names fail. All arguments must use one area. Commas remain literal;
pass sibling folders as separate arguments.

Other commands include `shares add|list|revoke`, `documents create`,
`edit-url`, and `templates list|show|use`. Public links expose the selected
current contents; create them only when that is intended. Copy a new share's
URL immediately because it cannot be recovered later. Use
`cld --profile work filesv2 <command> --help` for current arguments.

## Analyze and organize files through capabilities

First inspect your installation without writing data:

```bash
cld --profile work capabilities catalog --json
cld --profile work capabilities query filesv2 bases.list --input '{}' --json
```

`filesv2.bases.list` returns each base's storage-root ref in `data.items[].ref`.
Use an available root as the `target` for `entry.list`, `entry.search-in-base`,
`trash.list`, `content.create`, and folder, rename, move, copy, trash, and
restore actions. Keep paths relative to that root. A nested-folder target
returns `root_target_required`; put the folder in `input.path` instead.
Resolving a root does not require listing it, so a traversal-only caller can
still address a readable descendant.

HTTP and SDK calls send `target` beside `input`. Chat and MCP tools use the flat
field `entry`. A copy also needs the destination root in `refs.targetRootId`;
chat and MCP use `targetRootId`. Both roots are checked during review and
execution, even for a copy within the same base. Refresh cached schemas when
these contracts change.

Actions use the normal approval flow and recheck current permissions.
New uploads create files by default; replacement requires a current revision.
Permanent deletion remains administrative. `provider.save` is the portable
file-chooser action and has `code: false`; use the explicit root-bound
`content.create` for a capability upload. Binary streams support files up to
50 MiB, matching the code-mode file budget. Direct transfers have their own
limits. Streams are unavailable to mandate-backed background work.

`entry.read` returns current metadata, a resource ref, and an `open` link. Use
these returned values instead of constructing paths. `content.read` reports
media type from the filename without inspecting bytes.

### Test before allowing writes

Start with `bases.list` and a read of one known permitted folder. For a Code
project, pull the current SDK with `cld --profile work code sdk pull`, inspect
its checks, and use [Code tests with mocked capability responses](/en/docs/platform/test-code)
before submitting or switching on a workload. Include an inaccessible target
and a failed storage response; a failed read must not become an empty list.

For folder plans, the [batch directory operation](/en/apps/filesv2/api?op=POST%20%2Fbases%2F%7BbaseId%7D%2Fdirectories%2Fbatch)
supports `dryRun: true`. It creates nothing and checks independent paths even
after a failure. A dry run reserves nothing: recheck the result of the real
run, which can retain earlier creations after a later failure. The operation
creates exactly the supplied paths; callers include ancestors explicitly.

Give background work only the storage paths and permission levels it needs.
[Machine storage](/en/docs/identity/files-machine-storage) explains grants,
credential ceilings, and independent ownership. A resource ref or SDK method
never grants access by itself.

## React to uploaded files

Use version 1 resource events `filesv2.entry.created` and
`filesv2.entry.replaced` to react to a committed upload. They carry the file
ref and its containing folder ref, both `filesv2.entry`, with empty `data`.
Subscribe to the exact folder ref; subscriptions do not include descendants.
Storage roots use the empty-path ref returned by `provider.list`.

These events serve workloads with a valid mandate, not ordinary application
subscriptions. In [feat/code](/en/code/use-cases), test the event handler with a
mock event before enabling it. Check the exact folder ref, the required grants,
and the [Files upload event contract](/en/docs/platform/app-events#files-uploads).

Private, capability, and inbox uploads use the same receipt path to announce
completion. Aborted or failed uploads, editor saves, snapshots, and thumbnails
produce no arrival event. A folder upload produces one event per committed
file, subject to the shared capacity budget. Plan bulk work using
[Files upload volume](/en/docs/operations/app-events#files-upload-volume).
Read metadata through `filesv2.entry.read`; content streams remain subject to
the caller's execution mode and limits.

## Refer to files and folders

Keep returned `filesv2.entry` refs as opaque values. Spaces links, Grids resource
fields, Assistant App data, and copied Cloud references use the same contract.
Only Files mints refs; WOPI editor IDs are separate and remain path-based.

| Returned form | Meaning |
| --- | --- |
| `n:<baseId>:<fileId>` | Stable identity on a root that reports stable file IDs |
| Inline encoded path | Base and path, when the encoded ref fits 512 characters |
| `p:<sha256>` | A stored path ref for longer paths |

An entry not yet identified by Filegate can still have a path ref on a stable-ID
root. Old refs retain their original meaning; Files does not rewrite refs saved
by other applications. Equal refs name the same entry, but different refs need
not mean different files. The [entry reader](/en/apps/filesv2/api?op=GET%20%2Fentries%2F%7Bid%7D)
and `stat --json` return the current `resourceId` through either form.

| Change | Stable ref | Path ref |
| --- | --- | --- |
| Rename or move within its base, including a moved ancestor | Follows the entry | Breaks |
| Replace content or restore a version | Keeps working | Keeps working |
| Copy | The copy gets a new identity | The copy gets a new path ref |
| Move to trash | Not found | Not found |
| Restore from trash | Works again, including under a new name | Works only at its old path |
| Delete and create at the same path | Does not name the new file | Names the new file |
| Lose access to the base | Not found | Not found |

Resolution checks current base access, confinement, trash exclusion, and
identity. A ref grants no access and pins no bytes. Unknown or inaccessible
refs return `not_found` (404); an accessible but unusable base can return 403
with its reason. Storage outages remain `unavailable` (503). FreeIPA may
answer 404 for an unreadable entry and 403 for denied traversal.

`/app/filesv2/ref/<id>` resolves the entry's current location. **Copy Cloud
reference** copies this link for stable refs; path refs copy the folder link
with the entry selected. Prefer returned `open` links in integrations.

## Offer files to other apps

Files is a [file provider](/en/docs/platform/file-providers). A chooser in
another app, such as Mail attachments, offers **Files** next to **This device**.
Choosing a file copies it into that app; subsequent changes there do not alter
the original.

`provider.list` lists accessible bases under their display names, then readable
folders and files. A root storage outage fails with `unavailable`, even when
other bases work, so it cannot appear as missing storage. In-folder browsing
filters names; chooser search can search descendants and reports incomplete
results when Unix permissions require a narrower fallback.

`content.read` reads files up to 50 MiB. `provider.save` creates a new file up
to 50 MiB in a writable folder and never replaces an existing name. A conflict
returns `FILE_NAME_CONFLICT` (409); other failures keep their own codes. A
retry with the same idempotency key returns the same upload. Every call checks
current storage access and FreeIPA Unix permissions.

## Compose private file lists and downloads

List accessible bases, then use `entry.list` or `entry.search-in-base` with a
returned root target. Preserve each item's `filesv2.entry` ref as its identity.
Keep paths and filters unchanged while passing `data.next` as `after` until
null, including empty filtered pages. Refresh stale rows before acting.

Listing issues no download URL. When a person requests a single-file download,
call `filesv2.content.download` with that ref's ID. It returns a private bearer
URL, method `GET`, and `expires`. Use the exact URL without Cloud cookies or
authorization headers. Its lease is valid for 60 seconds; honor the returned
expiry. Keep it out of saved App state, shared lists, logs, and public shares.

A denied base or traversal returns 403. A missing, unreadable, or no-longer-visible
file or ref returns 404; `not_file` (400) rejects folders. On
`identity_changed` (409), refresh access and identity state. Storage failure is
an error. After expiry or transfer failure, discard the URL and request a new
lease; stop on denied access. Ordinary leases may remain usable until expiry
after revocation; machine-storage transfers recheck current access per request.

Use `content.read` with authenticated capability streams for processing bytes.
A download lease does not bypass stream limits. `cld filesv2 get` saves the file
without printing its URL; an explicit `content.download` query returns the
private lease. See [capabilities](/en/docs/platform/capabilities) for discovery
and consent.

## Create PDFs through the API

The [PDF operation](/en/apps/filesv2/api?op=POST%20%2Fbases%2F%7BbaseId%7D%2Fpdf)
merges PDFs or extracts pages into a new PDF beside the first source. Sources
remain unchanged and name conflicts choose a new name. Read access is required
for every source and create access for the destination. OAuth callers need the
write scope.

Select extraction pages against the current source revisions. Page numbers
start at one across all sources in order; a changed source returns
`pdf_changed` rather than extracting different pages. The reference owns the
request schema. The configured [PDF operation limits](/en/docs/platform/pdf-and-templates#budget-a-whole-operation)
apply to sources, bytes, pages, and the complete operation.

Read the NDJSON response until its terminal `done` or `error` record. HTTP
success or progress alone does not establish completion. Validation and access
can fail before streaming. `pdf_busy` means another action occupies the
per-person or process capacity; retry later. Cancel the request to stop work;
a file already committed remains. To undo, move the returned file to the trash.

## Tags on files and folders

- Authenticated entry details include `tags` for eligible entries.
- `POST /api/filesv2/entries/:id/tags` accepts a stable entry ID and
  `{ "tag": "Invoices", "attached": true }`. Set `attached` to `false` to remove
  one label. Retrying the same change is safe. Changes to other tags survive.
- `GET /api/filesv2/tags` suggests tags from readable entries. Pass the current
  `baseId` to put its entries first. Add `tag` to find entries with that exact
  tag across available storage. Pass `next` as `cursor` with the same parameters
  to continue. Only a null `next` means the end. Each page rechecks access at
  the current paths. Suggestions can repeat across pages.

## Configure storage

Administrators open `/admin/filesv2` to inspect storage, directories, archives,
shares, templates, and settings. Check the actual state before adopting,
creating, archiving, or deleting a directory. The overview reports each root's
capabilities; unknown or incomplete statistics are not live quotas or totals
for a configured prefix.

Each area has its own enabled state, named Filegate root, optional relative
prefix, and home, group, and archive paths. Connection changes stay drafts
until saved. Disabling an area preserves its files and assignments. The
Filegate token stays server-side and is never returned to the browser.

New Cloud personal and group storage goes to the named Filegate root while
Filegate is connected, and to the default bucket of object storage otherwise. If
you have both, choose the store under **New storage**. Existing storage stays
where it is. Object storage needs no Linux identity. On Filegate, Cloud
storage requires enabled local Linux identities, and only groups with a GID have
storage. The inventory marks each directory with its backend. See
[Files storage for local accounts](/en/docs/operations/object-store#files-storage-for-local-accounts)
for the rules and the size limit.

FreeIPA storage always uses Filegate and needs enabled FreeIPA and valid POSIX
identities. Nested group membership is considered in both areas. Machine storage
uses Filegate with independent ownership and explicit grants, without local Unix
provisioning; see [machine storage](/en/docs/identity/files-machine-storage).

### Check root capabilities and transfers

Filegate owns indexing, versioning, managed mode, and execution per root.
**Managed** promises exclusive Filegate writes; keep it off with external
writers such as NFS clients. It provides atomic conditional publication among
Filegate operations, without preventing external writes.

Stable file IDs require `index: true` and `managed: true`, writable `user.*`
extended attributes on the actual mount, and no hard links to indexed files.
Backups must preserve device and inode identity: stop Filegate and back up roots,
`.filegate`, ownership, ACLs, extended attributes, and the complete `state_dir`
together. Copying onto new inodes or devices loses stable identities. Test a
restore before relying on them. Turning managed mode off makes stable refs
unresolvable until it is restored; Filegate retains the IDs.

FreeIPA roots require execution with explicitly configured daemon privileges.
Files supplies the caller's UID, primary GID, and supplementary groups; missing
support fails instead of using the daemon account. Numeric identity switching
does not bypass filesystem or export permissions. Cloud files use the service
identity; cross-area copies read under the source identity and publish under
the destination identity. Different execution contexts need distinct roots.

Use a browser-facing Filegate origin outside Cloud's cookie scope; different
ports do not isolate cookies. Configure the exact Cloud origin in CORS.
Server-side transfers use Filegate's configured backend address. Filegate needs
space for a second copy while committing large uploads; a long commit can make
other work on the root busy. Follow the [deployment and upgrade checks](/en/docs/operations/deployment-requirements)
for Filegate 7.1.0 and Collabora instead of assuming a working connection proves
production readiness.

### Settings and templates

**History → Keep history for** sets retention to 30–3,650 days, default 365.
[History operations](/en/docs/operations/files-history) covers exports and
unresolved work. Pending upload reservations remain until their outcome is
known. Finish active inbox uploads before upgrading: older sessions without a
stored backend address cannot be reconciled automatically against a different
server, and their reserved bytes remain reserved.

Administrators manage templates under **File administration → Templates**.
Upload a file or import one from accessible storage. A template is an independent
PostgreSQL snapshot, up to 20 MiB, included in the application database backup.
Grant ordinary read access to people, groups, or authenticated users; without
a grant it is administration-only. Destination permissions remain separate.
The CLI provides `admin templates` and `admin templates access` commands.

Configuration commands require administrator permissions:

```bash
cld --profile work filesv2 admin inventory --storage freeipa --kind groups --json
cld --profile work filesv2 admin configuration set --input-file ./filesv2.json --json
```

The first command inspects state. The second replaces the complete configuration;
review the file before running it and keep secrets out of Git and logs. An
omitted or empty token preserves the existing secret. Reads expose
`tokenConfigured` and `unreadable`, never the token.

If configuration is unreadable, restore the correct `APP_SECRET`, or replace
it with a complete configuration and a nonempty Filegate token. Saving without
a token returns `configuration_unreadable` (409) and preserves the row.
**Reset configuration**, or `admin configuration reset --yes`, removes saved
configuration and disables both areas without deleting files. It also sets the
numbers of the versions back to their defaults, and maintenance removes the
versions that no longer fit.

`versions` in the configuration holds how many versions of a file in object
storage stay: `last` (1 to 100), `days` (0 to 365), `weeks` (0 to 260), and
`months` (0 to 120). A file without `versions`, such as one that an older script
wrote, keeps the saved numbers. `versionsBefore` holds the numbers that
`admin configuration get` read. If other numbers are saved by the time you run
`set`, it saves nothing and returns `versions_changed` (409). Run `get` again, or
remove `versionsBefore` to replace the numbers in any case. See
[Decide how many versions stay](/en/docs/operations/object-store#decide-how-many-versions-stay).

## Create and reconcile directories

Choose **Create** for a missing home or group directory. Optional automatic
creation covers missing eligible Cloud storage; it never adopts an existing
unassigned directory or recreates retired or archived storage. Existing Cloud
directories need explicit administrator assignment. Durable bindings prevent a
new account with a reused name from inheriting the old account's data.

FreeIPA creation is explicit and uses the identity's real UID/GID. Shared
folders use setgid and a default ACL for future children. Existing directories
are inspected, not overwritten or recursively chmodded. A directory at the
configured path can be recognized after identity and Unix permission checks
even when Cloud did not create it.

A directory is an orphan only after an authoritative identity check. FreeIPA
checks the upstream directory independently of Cloud synchronization filters;
its service account needs visibility of all relevant identities. Failed checks
remain **Unknown**. Investigate reused names and ownership conflicts before
assignment. Inspect inventory before using `admin adopt`.

## Archive, restore, and delete

Archiving moves a directory within its storage to a unique entry under
the configured archive path. That path stays inside the area prefix and outside
active home and group trees. A private container restricts Unix traversal while
preserving the subtree's original ownership and ACLs.

Administrators may inspect, download, restore to the original path, or delete
archives. Restore requires a matching eligible identity and never overwrites
an occupied destination. Archived data remains inspectable after its identity
is gone. Permanent deletion requires confirmation of the exact target path
and removes its versions. In object storage, the contents leave the bucket after
the delay for deleted objects. Ordinary users cannot perform it.

`admin directories retire` stops Files access and automatic recreation while
leaving files and Unix permissions unchanged. Use archival when filesystem
access must also be restricted. Administrative file addresses are
`<storage>/<users|groups>/<name>:/path`, `cloud/machines/<account-id>:/path` or
`<storage>/archive/<archive-id>:/path`.

`admin files get <storage>:/ <folder> --recursive` saves a whole storage, and
`admin files put <folder> <storage>:/ --recursive` uploads it and compares both
sides. After you retire a storage, the upload creates a new one for the same
account or group. Follow
[Move a Files storage to object storage](/en/docs/operations/files-move-to-object-storage)
step by step.

Permanent CLI deletion needs `--yes` and `--confirm-path` matching the complete
path returned by inventory or the administrator browser. Never derive it from
an unverified name. `--location-key` takes the `locationKey` from the current
inventory or `admin files ls`. It is required when the storage is in object
storage, and optional for storage on Filegate. The same name can mean another
storage after a change of the storage server, so the server refuses an old key
(`binding_changed`) and, for storage in object storage, a request without the key
(`location_key_required`). The API routes for permanent deletion have the same
rule. Read the inventory again, then confirm the deletion again.

A pending result is unfinished; investigate before
`admin operations retry <operation-id> --yes`. A pending deletion takes only the
entry it was confirmed for. If the entry was edited in the meantime, the retry
is refused with `source_changed`. To delete the edited entry, confirm it again
with its current `entryId` and `revision`; the administration page does this for
you. The new deletion replaces the pending one only when no removal has begun.

Rebuild and statistics commands affect the entire Filegate root, including paths
outside a configured prefix.

Automatic archival covers previously assigned Cloud directories after confirmed
local identity deletion. On Filegate, it also covers a group that loses its POSIX
status; in object storage, that group keeps its storage. It never archives
FreeIPA storage. Disabled categories, expiration, and failed lookups do not prove
deletion. Bounded maintenance resumes incomplete operations; ambiguous states
remain visible instead of overwriting other data. Disabling automatic archival
is respected even when automatic creation is enabled.

## Understand the source of truth

On Filegate, the filesystem decides which files exist, and the index is derived
metadata, not proof of ownership or identity deletion. In object storage, the
Files tables in PostgreSQL decide; the bucket holds only contents. Cloud identities and assignments
decide storage access; FreeIPA Unix permissions also apply to traversal, reads,
changes, historical versions, and ZIP streaming.

FreeIPA listing and filename search observe the live filesystem under the
caller's Unix identity, even with an index. An unreadable subtree fails the
search. Continuations recheck traversal and parent read access; revoked access
can return 403 and deleted results 404. Restart without a cursor for a fresh
observation. Inventory scans can return a continuation when their time budget
runs out; continue the scan rather than treating partial results as complete.
Slow or cancelled checks remain unknown and authorize no archival or deletion.

For everyday tasks and recovery, use the [user guide](/en/apps/filesv2/guide).
Operators should also read [Files history](/en/docs/operations/files-history)
and [Deployment requirements](/en/docs/operations/deployment-requirements).
