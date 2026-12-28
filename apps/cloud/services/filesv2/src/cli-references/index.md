# Files CLI

Files (`cld filesv2`) works with personal, group and explicitly granted machine
storage in Cloud, and authorized FreeIPA storage. Check `cld apps list --json` and `cld filesv2 help` before
using the commands.

Resource objects in JSON/JSONL output carry `permalink`, an absolute Cloud link to share with the person; never build Cloud URLs yourself.

Agents and standalone service accounts need an explicit storage path grant; ownership and token scopes alone grant nothing. Use the full returned area ID, such as `cloud:users:<machine-account-uuid>:/reports`, for machine storage. Credential scopes cap the path grant. A narrow grant does not permit listing its parent.

## Address files

A file argument is `<area>:/path` or a file ID:

- `me` is the user's personal area: `me:/Documents/report.pdf`.
- A group area is its exact group name or its group ID: `team:/Shared`.
- A full area ID from `cld filesv2 ls --json` also works:
  `cloud:groups:<uuid>:/Shared`. It is the only way to reach a group area that
  `ls` hides, such as a personal Linux group, or a group named `me`.
- A file ID is the `resourceId` from `stat --json` or the `filesv2.entry` ref
  from the capability catalog. It needs no area. See [Keep file
  references](#keep-file-references).
- `me:` and `me:/` are the area root. A trailing `/` names a folder to put
  entries into (`put`, `mv`).

Names are matched exactly. When a name matches more than one area, such as a
Cloud and a FreeIPA group both called `ops`, the command fails with exit code 1,
status 409 in `--json` mode, and lists every candidate as
`storage/kind/name (area-id)`. Retry with one of the IDs. Nothing is guessed.
Arguments that start with `/`, `./`, `../`, or `~` are local paths.

```bash
cld filesv2 ls --json                                  # your areas
cld filesv2 ls me:/Documents --json                    # one folder page
cld filesv2 ls me:/Documents --after '<next>' --json
cld filesv2 tree team:/Projects --depth 2 --json
cld filesv2 stat me:/Documents/report.pdf --json
cld filesv2 cat me:/Notes/todo.md
cld filesv2 search me:/Documents report --json
```

## Keep file references

To remember a file or folder, or to hand it to another app, keep its file ID
exactly as Cloud returned it. Never build one from a path or change its form.

- On storage with stable file IDs, the ID is `n:<area-id>:<file-id>`. It keeps
  naming the same file or folder after a rename or move inside its area and
  after replacing its content or restoring a version. A copy gets its own ID.
  Deleting a file and creating a new one at the same path does not carry the
  ID over.
- Elsewhere the ID names the area and path, as an opaque string or
  `p:<hash>` for long paths. A rename or move breaks it; a new file at the
  same path takes it over.
- IDs saved earlier keep their own form and keep working. The same file can
  therefore have an older path ID and a newer stable ID. Equal IDs name the
  same entry, but different IDs do not prove different files. `stat --json`
  through either ID returns the current `resourceId`.
- An ID grants no access. Every use rechecks it. An entry in the trash, in an
  area you lost access to, or deleted is `not_found` (404); storage outages
  stay `unavailable` (503), so do not treat them as deletion.

`ls --json` reports `stableIds` for each area; administrators see it per root
as `root.stableIds` in `admin inventory`. An older Files CLI plugin reads
`n:…` as an area named `n`; run `cld plugins update filesv2`.

## Commands

| Command | Does | `--json` result |
| --- | --- | --- |
| `ls` | Lists the areas you can use | `{items, issues, editor}`; `items[]` are areas with `id`, `name`, `kind` (`users` is `me`), `area` (storage: `cloud` or `freeipa`), `status`, `reason` |
| `ls <folder>` | Lists one folder page | `{base, path, items, next}` |
| `tree <folder> [--depth 3]` | Lists a folder and its subfolders, following every page | `{base, path, depth, items}`; items carry `depth` |
| `stat <file>` | Shows details | `{base, entry, favorite, resourceId}` |
| `cat <file> [--out <local>]` | Prints a UTF-8 text file | `{baseId, path, bytes, content}`; with `--out`, `{path, bytes}` |
| `get <remote> [<local>]` | Downloads a file, or a folder as ZIP | `{path, bytes}` |
| `zip <remote>... --out <local>` | Downloads several entries of one area as ZIP | `{path, bytes}` |
| `put <local> <remote> [--parents] [--replace] [--expected-revision <rev>]` | Uploads one file | `{base, entry}` |
| `mkdir [-p] <folder>...` | Creates folders in one area | One argument: `{base, entry}`; several: `{base, results}` |
| `mv <source>... <destination>` | Renames or moves inside one area | `{base, entries, results}` |
| `cp <source>... <folder>` | Copies into a folder of any area | `{base, entries, results}` |
| `rm <entry>... --yes` | Moves entries to the trash | `{entries, results}` |
| `search <folder> [query]` | Searches names and folder names below a folder | `{base, path, query, scope, items, next, total}` |
| `trash list <area>` | Lists the trash | `{entries, next}` |
| `trash restore <area> <trash-id> [--to <path>]` | Restores an entry | `{base, entry}` |
| `versions list <file>` | Lists versions | array of `{id, created, size, pinned, comment, author}` |
| `versions get <file> <version-id> <local>` | Downloads a version | `{path, bytes}` |
| `versions restore <file> <version-id> [--as <name>]` | Restores a version | `{base, entry}` |
| `versions update <file> <version-id> --comment <text>` | Sets a version comment | the version |
| `shares list` | Lists your links | `{items, next}` |
| `shares add <entry>... --title <title>` | Creates a link or inbox | the share, with `url` once |
| `shares revoke <share-id> --yes` | Revokes a link | the share, `state: "revoked"` |
| `recent`, `favorites list` | Lists marked entries | array of `{base, entry, markedAt}` |
| `favorites add <entry>`, `favorites remove <entry>` | Marks or unmarks | `{favorite}` |
| `documents create <file> --kind <kind>` | Creates an empty document | `{base, entry}` |
| `edit-url <file>` | Prints the editor address | `{url}` |
| `thumbnail <image> <local> [--size small]` | Saves an image preview | `{path, bytes}` |
| `templates list`, `templates show <id>`, `templates use <id> <file>` | Finds and uses templates | the page, template, or `{base, entry}` |

`--jsonl` prints one item per line for list commands, without the page or
cursor. Warnings go to stderr in every mode. A command exits `0` only when it did
everything; a multi-entry `mv`, `cp`, or `rm` with a failed item exits `1` after
printing all `results`. Successful items are not rolled back; retry only the
failed paths.

## Browse and search

`ls <folder>` returns one page. Pass its `next` unchanged as `--after` until it
is null, keeping the folder, sort, and filters. `ls` and `search` accept
`--sort name|modified|size`, `--order asc|desc`, `--type all|files|directories`,
and `--no-group-folders`. Defaults are name ascending, all entries, and folders
before files across pages. A `cursor_invalid` error means: restart without
`--after`.

`tree` follows every page down to `--depth` levels (default 3). It fails
instead of truncating when the result exceeds 10,000 entries, the server's scan
budget for one listing; choose a narrower folder or a lower depth.

`search <folder> [query]` searches below the folder, recursively; `--scope
folder` limits hits to its direct entries. By default it matches names and
folder names below the folder (`--in path`), tolerates typos and abbreviations
(`--match fuzzy`), and returns the best matches first (`--sort relevance`,
which ignores `--order` and folder grouping). Use `--match exact --in name` for
exact name parts only. Filters, or `--type files|directories`, narrow before
ranking and make the query optional: `--ext pdf,docx` (excludes folders), `--min-size` and `--max-size` in
bytes, `--modified-after` (inclusive) and `--modified-before` (exclusive) as
RFC 3339 times. A query has at most eight words.

```bash
cld filesv2 search me:/ rechnug --json
cld filesv2 search me:/Projects --ext pdf --modified-after 2026-10-01T00:00:00Z --sort modified --order desc --json
```

JSON output adds `total`, the number of all hits or null when unknown,
`truncated`, true when relevance kept only the best hits so the pages end
before `total`, and per item `highlight`: `[start, end)` Unicode code point ranges into the item's path
below the searched folder. Every search has a 10-second budget; `search_limited`
means it ran out, so narrow the folder, query, or filters instead of retrying
unchanged. Storage without an index can only be searched in smaller folders.
`search_busy` means other searches occupied the root; retry shortly. FreeIPA
search uses Unix-scoped live filesystem scans. An unreadable subtree fails the
entire search. Continuations return `cursor_invalid` when the results changed,
403 for revoked access, or 404 for externally removed results; restart without
`--after`.

Missing, conflicting, or unknown storage is an error, never an empty folder;
unknown statistics remain null.

### Find a file in every area

`search` needs an area. When you do not know the area, search every area you
can use:

```bash
cld filesv2 ls --json | jq -r '.items[] | select(.status == "existing") | .id' |
  while IFS= read -r area; do
    cld filesv2 search "$area:/" report --json < /dev/null |
      jq -r --arg area "$area" '(.items[] | "\($area):/\(.path)"), (select(.next) | "\($area): more hits, narrow the query")'
  done
```

Each line is an address that `stat`, `get`, and the other commands accept, or a
note that an area has more hits than one page holds. When the search of an area
fails, the loop prints the error and goes on, so a missing hit does not prove
that the file does not exist.

For a signed-in person, one call of the `capabilities` module is quicker, but it
searches at most ten areas, one page each, and returns at most 100 hits:

```bash
cld capabilities query filesv2 entry.search --input '{"query":"report","tags":[],"limit":100}' --json
```

`query`, `tags`, and `limit` are required, `tags` even when it is empty. Each
`data[].ref.id` is a file ID that the commands accept, and a `summary` says
when areas or hits were left out.

## Transfer files

```bash
cld filesv2 get me:/Documents/report.pdf                 # ./report.pdf
cld filesv2 get me:/Documents/report.pdf ./downloads/    # into a local folder
cld filesv2 get team:/Photos ./photos.zip                # a folder as ZIP
cld filesv2 zip me:/Documents me:/Photos/team.jpg --out ./selection.zip
cld filesv2 cat me:/Notes/todo.md
```

Downloads obtain a short-lived lease through the authenticated Cloud API, then
stream directly from the storage. Its public URL must be reachable from the
machine running the CLI. The CLI never sends Cloud credentials to Filegate and
never prints the lease. It writes to a new file only: existing files and
symlinks are never overwritten, and a failed, truncated, or interrupted transfer
leaves no output file. Retry by running the command again. Without `<local>`,
`get` uses the remote name (`<folder>.zip` for a folder) in the working
directory. For an S3 folder or a `zip` selection, the CLI sends the encrypted
`manifest` as a form field to the Cloud transfer URL returned by Files.
The request expires after five minutes. Run the command again if it expires.
Cloud checks access when the transfer starts and streams the ZIP from S3.
Select up to 100 paths. Split archives above 10,000 entries or 100 GiB of
file data, including folder contents.

`cat` prints UTF-8 text up to 50 MiB, the same budget as the `content.read`
capability. It refuses binary content and larger files before printing
anything; use `get` or `cat --out` for those.

`put` opens a Filegate upload session through Cloud, streams disk-backed
segments to the session lease without Cloud credentials, and commits through
Cloud; see [Upload local files](#upload-local-files) for targets, folders, and
replacing. A stale `--expected-revision` is a `write_conflict`. Unmanaged
`fs:<modified>:<size>` tokens are not atomic filesystem preconditions.
`idempotency_conflict` means the
upload ID was reused with different parameters; inspect the original operation.
`operation_conflict` and `write_conflict` do not authorize overwriting.
Retries and lease renewal are bounded. Target resolution, folder creation with
`--parents`, and session opening have a 60 s deadline. To finish a large upload,
`put` waits up to about four minutes for Cloud. A run that stops there resumes
with the same upload identity when run again. Transfer control
requests have a 30 s deadline; each segment PUT gets 60 s plus its body size at
64 KiB/s (about 0.5 Mbit/s), the slowest supported uplink. The deadline covers
the whole request, including its response body. A deadline ends that attempt.

`put` retries network failures, stalled requests, and busy answers up to five
times, waiting 2, 5, 15, 30, and 60 s, or a larger Retry-After. Every attempt
reopens the same Filegate session with the same upload ID and resumes from
acknowledged segments. HTTP 429 with Retry-After waits as requested without
spending that budget, at most ten times per run; without Retry-After it
counts as busy. Retry-After above five minutes is not waited out. Other
server errors and final answers are not retried automatically. When the
budget is exhausted, the command exits non-zero and keeps the upload ID, so
rerunning the unchanged command resumes. A rerun starts a fresh retry budget.

A Cloud deadline before commit reports "No response from Cloud within 60 seconds."
A commit deadline reports "Cloud did not finish the upload in time. Run the command
again to continue."
Transfer failures report "No response from the file server.", "No connection
to the file server.", or "The file server is busy. Try again later."
The busy message covers HTTP 408, 502, 503, and 504. HTTP 429 reports
"Too many uploads in a short time. Try again later." A Cloud network failure
reports "No connection to Cloud." Other Cloud server errors keep the server's
message with its status prefix. Other Filegate failures, including HTTP 500,
report "Filegate upload failed." Cancellation reports "Upload cancelled."
These messages follow the CLI language. SIGINT or SIGTERM also ends a retry
wait immediately and reports cancellation.

In text mode, `put` writes progress to stderr. A terminal shows acknowledged
bytes and percent on one updating line, followed by finishing and done messages.
A long file name is shortened so the line fits the terminal width.
Each automatic wait adds one reason and retry delay on stderr, followed by
another uploading phase line before progress resumes. Without a terminal,
it prints the phase and wait lines. `--json` and `--jsonl` print no progress
or wait lines. Standard output keeps the command result.

Interruption before commit requests an abort. The key is kept until that abort
is confirmed. The CLI stores one logical upload ID in its active profile before
requesting a session. Temporary failures keep the session and ID. Running the
same command again with unchanged local file metadata, target, and conflict
policy resumes from acknowledged segments. A lost commit answer also keeps
the ID, so retry can recover the result. Final start answers discard the ID.
Final failures before commit discard an open session through a confirmed abort;
a closed, unknown, or changed session drops the ID directly. A definite name or
write conflict at commit also aborts the unpublished session and drops the ID
only after confirmation. Other final commit answers drop the ID without aborting.
Terminal receipts last seven days. Check the destination after an uncertain
result before starting a different upload.

## Upload local files

`put` uploads one local file of any type; Files stores the bytes as they are and
converts nothing.

```bash
cld filesv2 put ./report.pdf me:/Documents/                         # keeps the name
cld filesv2 put ./report.pdf team:/2026/Q3/report-final.pdf --parents  # new folders, new name
cld filesv2 mkdir -p team:/2026/Q4                                  # folders only
```

A remote ending in `/` or an area root keeps the local file name; otherwise the
last segment is the new name. Without `--parents`, the parent folder must exist.
An existing file fails with `path_conflict`; check first with `stat`, which
fails when nothing exists at the path.

To replace a file, read its revision and pass it, so that a newer change by
someone else is a conflict instead of being overwritten:

```bash
cld filesv2 stat team:/2026/Q3/report.pdf --json    # entry.revision
cld filesv2 put ./report.pdf team:/2026/Q3/report.pdf --replace --expected-revision '<entry.revision>' --json
```

When `entry.revision` is missing, the storage keeps no managed revisions; pass
`fs:<entry.modified>:<entry.size>` from the same `stat` result instead. The
replaced file keeps its owner and permissions. Whether the previous content
becomes a version depends on the storage; `versions list` shows it.

There is no recursive upload. Upload a folder file by file, one at a time:

```bash
( cd ./handout && find . -type f -print0 | while IFS= read -r -d '' f; do
    cld filesv2 put "$f" "team:/Events/Handout/${f#./}" --parents --json < /dev/null || exit 1
  done )
```

The loop stops at the first failure and exits 1; files uploaded before it stay
in place. The parentheses keep your shell in its current folder.

### Office files with content

`cld filesv2` cannot fill a document with content. Create the file locally with
a tool that is available, such as LibreOffice or a document library, check it,
then upload it with `put`. LibreOffice converts without a window:

```bash
profile="-env:UserInstallation=file:///tmp/lo-convert-$(id -u)"
soffice "$profile" --headless --convert-to ods --infilter=CSV:44,34,76,1 participants.csv   # UTF-8 CSV, comma-separated
soffice "$profile" --headless --convert-to xlsx --infilter=CSV:44,34,76,1 participants.csv
soffice "$profile" --headless --convert-to odt minutes.html
soffice "$profile" --headless --convert-to 'docx:MS Word 2007 XML' minutes.html
cld filesv2 put ./participants.ods team:/Events/ --parents
```

The output lands in the working directory under the input's name with the new
extension. `-env:UserInstallation` gives the conversion its own LibreOffice
profile: a LibreOffice that is already open holds the default profile, and a
conversion that shares it is handed to that instance and can end without
writing a file. Check that the output file exists before you upload it.
Convert a CSV that is not UTF-8 first, for example with
`iconv -f WINDOWS-1252 -t UTF-8 input.csv > participants.csv`.

Without LibreOffice, Python writes `.xlsx` with `openpyxl` and `.docx` with
`python-docx`; `.ods` and `.odt` need LibreOffice. Install the libraries into a
virtual environment when the system Python has neither; on Debian and Ubuntu,
`python3 -m venv` needs the `python3-venv` package. Then write the file with a
short script:

```bash
python3 -m venv .office && .office/bin/pip install openpyxl python-docx
.office/bin/python make-participants.py
```

Write numbers and dates as numbers and dates, not as text. Use real data from
the user or another Cloud source; do not invent rows. `documents create --kind
spreadsheet` only creates an empty document for the browser editor.

## Organize files

```bash
cld filesv2 mkdir -p me:/Documents/2026/Q3
cld filesv2 mv me:/Documents/draft.txt me:/Documents/final.txt
cld filesv2 mv me:/Documents/a.txt me:/Documents/b.txt me:/Archive/
cld filesv2 cp me:/Documents/report.pdf team:/Shared/
cld filesv2 rm me:/Documents/old.txt --yes
cld filesv2 trash list me --json
cld filesv2 trash restore me <trash-id> --json
cld filesv2 trash restore me <trash-id> --to /Documents/recovered.pdf --json
```

`mkdir` accepts one or more folders in the same area. Without `-p`, each parent
must exist and an existing name fails. `mkdir -p` (`--parents`) creates missing
ancestors in one batch and reuses existing folders, including folders inside
read-only parents. Existing files fail. A batch includes at most 100 folders,
counting ancestors. Both modes stop at the first failure and name the folders
already created and those not attempted.

Commas are literal in CLI names. For siblings, pass separate arguments or use
shell expansion: `cld filesv2 mkdir -p team:/2026/{Q1,Q2}`. One argument keeps
`{base, entry}` output; several return `{base, results}` with per-folder states
(and ancestors with `-p`). Text output lists each requested folder as Created
or Exists.

The last `mv` argument is the destination. An existing folder, a trailing `/`,
or several sources move the sources into that folder. Otherwise, the single
source is renamed in its folder. `mv` never overwrites and never leaves its
area; combine `cp` and `rm` for that, and move and rename in two steps. `cp`
copies into a folder of the same or another area and keeps the names and the
originals. Cloud-to-FreeIPA and FreeIPA-to-Cloud copies use independent
authorized source and destination execution contexts.

`rm` needs `--yes`. It moves entries to their area's trash and returns the
restorable trash IDs. Permanent deletion is an administrator operation
(`admin files rm`); there is no user-level purge. Trash lists include pending
moves and filesystem entries without Cloud records; an unknown `original` or
`deletedAt` is null. `trash restore --to` takes a full path inside the same
area, including the name, and is required when the original location is
unknown. Restore never overwrites an existing destination.

## Find file history and old locations

```bash
cld filesv2 history me:/Documents/report.pdf --json
cld filesv2 history team:/Projects --folder --json
cld filesv2 history --search 'Old Projects/offer.pdf' --action item.move --json
cld filesv2 history --actor <user-uuid> --from 2026-10-01T00:00:00Z --to 2026-10-20T23:59:59Z --limit 10 --json
cld filesv2 history --search 'Old Projects/offer.pdf' --action item.move --after '<next>' --json
cld filesv2 history show <activity-uuid> --json
cld filesv2 history chain <activity-uuid> --json
cld filesv2 shares access <share-uuid> --from 2026-10-01 --to 2026-10-20 --json
```

`history` reads one page, newest first. An address selects that path even
when it no longer exists; `--folder` includes descendants. Without an address,
it reads visible activity across bases. `--search` matches visible names and
paths, including old paths and evidence from moved ancestor folders. Stable
file IDs select identity history; inline path references select path history.
Persisted `p:` references are resolved to their stored path without touching
storage.
History does not provision a missing home or adopt an unbound area.

Filters are `--actor` (user UUID), `--action` (a history action code),
`--from` and `--to` (inclusive ISO timestamps with a timezone). Use
`cld filesv2 history --help` for action codes. `--limit` accepts 1–50 and
defaults to 50. JSON and JSONL return the complete page object:
`{items,next,visibleCount,batches,exhausted,scanLimitReached,searchLimitReached}`.
Counts describe only the visible page. Pass `next` unchanged to `--after`
with the same address and filters. A page can be empty and still have `next`:
continue until it is null. Each request checks at most 500 candidate entries;
a search stops after 200 visible matches. Narrow the filters when
`searchLimitReached` is true.

Current read permissions determine which sides of an entry are visible.
Your own actions and administrator views can include saved snapshots;
a snapshot grants no current access. A hidden side contains no path or
identity. A disappearance-only side contains its old name and path,
`directory` (null for unknown legacy metadata), and `publicBaseId` (null
without current access to that base). It contains no size, revision, item ID,
or observation. A side that is a whole storage has `storage` with its `kind`
(`users` or `groups`) and technical `name`. For an administrator, a side
without `publicBaseId` has `recordedBaseId`, the area it was recorded in; it
names the place and grants nothing. `gone: true` on a snapshot means that
nothing was at its path when the history was read. Fully visible `share.create` and `share.revoke` entries can
include `share.expiresAt`; null means no expiry or a missing retained share.
History
never returns raw operation details, passwords or public-link tokens.

`history show` reads one visible event by its UUID. Hidden or missing events
return the same not-found result.

`history chain` starts from an activity UUID returned by `history` and follows
at most 20 movement steps. `endpoint` is null when no current authorized target
can be established. `certainty: "verified"` means the endpoint's stable
identity was checked; `"probable"` means only path evidence is available.
`truncated` warns that the bounded chain stopped early. `historyComplete`
is always false: retention gaps and changes outside Cloud remain possible.
The command neither moves nor restores anything.

`shares access` is available only to the link's creator and current
administrators. Both UTC dates are inclusive; the inclusive window may not exceed
3650 days. The result is `{from,to,pages,pageNetworks,downloads,passwordFailed,networks,timeline}`. A
download count records an authorized download request, not proof of a
completed transfer.

`networks.items` contains shortened IPv4 `/24` or IPv6 `/48` networks from
retained hourly buckets within the last 30 days, with per-network counters
and `firstSeen`/`lastSeen` bucket times. These are not exact request times or
individual people. Networks are ordered by page plus download counts,
descending, with canonical network keys breaking ties. Password failures do
not affect that order. `networks.known` counts distinct known retained networks;
`overflow: true` means additional unclassified access exists, so the known
count is only a lower bound. `rolledUp: true` means some totals have been
aggregated by day and cannot identify networks. Follow `networks.next` with
`shares access --after '<next>'` and the same dates. `--limit` selects 1–50
networks per page (default 50). Ordering uses fresh totals on every page;
concurrent access may reorder networks. `share_access_cursor_expired`/409
means the cursor's network expired or the period changed: reload the first
page. `networks.incomplete` also covers expired and unclassified accesses;
when true, do not present `known` as the exact count for the whole period.

`timeline.items` holds at most 50 latest UTC buckets with `date`,
`granularity` (`hour` or `day`), `pages`, `pageNetworks`, `downloads`, `passwordFailed`,
`knownNetworks`, and `overflow`. Hourly detail covers at most 30 days;
expired or rolled-up days use daily rows. A day containing any expired or
rolled-up data is combined into one daily row. Daily rows have null
`knownNetworks` and retain no overflow evidence. Unclassified hourly access
also gives null `knownNetworks`; hourly overflow marks a lower bound.

Each row's required nullable `pageNetworks` counts distinct networks with
page views in that bucket, excluding download-only and password-only
networks. It is null for daily rows or hourly unknown/overflow page views.
Unknown/overflow activity without page views does not invalidate it; an
hourly row without page views returns zero. Use the row's `pages` and
non-null `pageNetworks` for a bucket's page-view sentence; when null, show
only the page count. `knownNetworks` still covers all access kinds.

Pass `timeline.next` unchanged to `shares access --timeline-after '<next>'`
with the same dates. Timeline and network cursors are independent; neither
changes the period totals. There are no visitor identities or per-request
timestamps in this response.

The top-level `pageNetworks` is the exact number of networks with page views,
excluding networks with only downloads or password failures. It is null when
expired, rolled-up, overflow, or unclassified page views prevent an exact
count. Use top-level `pages` and non-null `pageNetworks` for a whole-window
sentence about page views; do not substitute the count of all access networks.

Assistant and other capability clients use `activity.list`, `activity.get`, `activity.chain`
and `share.access` with the same current-user authorization. Capability
responses exceeding the platform byte limit fail with `result_too_large`;
request a smaller `limit` for a history page, or use the CLI for a large chain.
The CLI reads the API directly.

## Versions

```bash
cld filesv2 versions list me:/Documents/report.pdf --json
cld filesv2 versions get me:/Documents/report.pdf <version-id> ./report-v1.pdf
cld filesv2 versions restore me:/Documents/report.pdf <version-id>
cld filesv2 versions restore me:/Documents/report.pdf <version-id> --as report-v1.pdf
cld filesv2 versions update me:/Documents/report.pdf <version-id> --comment "Sent to the board"
```

`versions restore` without `--as` replaces the current content and keeps the
current state as a new version. `--as <name>` writes the historical bytes next
to the file without changing the original. There is no user-level version
deletion. `stat --json` of a file returns `versionRule`: the numbers that decide
which versions stay (`last`, `days`, `weeks`, `months`), `"server"` when the file
server decides, or `"paused"` while no version is removed.

## Shares and inboxes

```bash
cld filesv2 shares add me:/Documents/report.pdf --title "Report" --expires-in 7d --json
cld filesv2 shares add team:/Incoming --kind inbox --title "Send files" --expires-in 7d --max-file-size 104857600 --max-total-size 1073741824 --public-note "Send your documents here" --json
cld filesv2 shares add me:/Documents --title "Documents" --password-file ./password.txt --json
cld filesv2 shares list --after '<next>' --json
cld filesv2 shares revoke <share-id> --yes --json
```

`--kind download` (default) shares the listed entries of one area; `--kind
inbox` shares exactly one folder as an anonymous upload target. Both print the
public URL once, on creation only; treat that response as a secret. `shares
list` returns only your own links and never returns the URL again (`url` is
null). `shares revoke` disables a link at once; it stays listed with `state:
"revoked"`. Creators can revoke their links after losing file access.

Read a password with `--password-file`. The UTF-8 file must contain 8–256
characters; one trailing line ending is removed. Keep the file private, send the
password separately, and never put a password in an argument. Lists expose only
`passwordProtected`. `--expires-in` accepts `1d`, `7d`, `30d` (default), `90d`,
or `unlimited`. `--note` stays private; `--public-note` is shown to visitors.
Inbox limits are bytes: 100 MiB per file and 1 GiB total by default; total means
confirmed bytes plus pending reservations, and deleting files does not
replenish it. `--show-upload-names` shows visitors only the names of successful
uploads through that inbox. Download shares include later additions to shared
folders. Public actions recheck the creator's current access.

## Recent, favorites, documents, and templates

```bash
cld filesv2 recent --json
cld filesv2 favorites add me:/Documents/report.pdf
cld filesv2 documents create me:/Documents/Minutes --kind text
cld filesv2 documents create me:/Notes/ideas.md --kind markdown
cld filesv2 edit-url me:/Documents/Minutes.odt
cld filesv2 templates list --search Minutes --json
cld filesv2 templates show <template-id> --json
cld filesv2 templates use <template-id> me:/Documents/Minutes.odt
cld filesv2 thumbnail me:/Photos/team.jpg ./team-preview.png --size large
```

`recent` lists entries the user opened or downloaded (newest first, at most
30); favorites are explicit marks. Both resolve their area on every read and
check current access. A favorite can be removed after the file is gone.

`documents create` with `text`, `spreadsheet`, or `presentation` needs Collabora
configured by an administrator and appends the configured format's extension
(`odt`/`ods`/`odp` or `docx`/`xlsx`/`pptx`); `markdown` needs a `.md` path. It
fails with `path_conflict` when the file exists. `edit-url` prints the Cloud
address that opens the browser editor; editing happens in the browser.
`templates use` creates an independent file, never overwrites, and requires
write access to the destination. `thumbnail --size` is `small` (320 px) or
`large` (1024 px); unsupported images return an error.

## Capability lists and on-demand download links

Read the live capability catalog before composing a Studio list or CLI workflow:

```bash
cld capabilities query filesv2 bases.list --input '{}' --json
cld capabilities query filesv2 entry.list --target '{"type":"filesv2.entry","id":"<returned-root-ref-id>"}' --input '{"path":"Documents"}' --json
cld capabilities query filesv2 content.download --input '{"id":"<filesv2.entry-ref-id>"}' --json
```

`bases.list` returns each base's root ref as `data.items[].ref`. Pass it as
`--target` when browsing or changing entries; paths stay relative to that root.
`entry.copy` also needs `--refs '{"targetRootId":{"type":"filesv2.entry","id":"<destination-root-ref-id>"}}'`.

`entry.list` and `entry.search-in-base` return `data.items` with a qualified
`filesv2.entry` ref next to each entry. Its `id` is the same file ID that the
CLI accepts. Continue with `data.next` as `after` until null. Lists do not
issue download leases. Refs follow [Keep file references](#keep-file-references):
stable refs survive rename and move, path refs do not. They grant no access.

Only request `content.download` when downloading a selected file. The result's
`data` is `{url,method:"GET",expires}`; the bearer URL is valid for 60 seconds.
This explicit capability command prints the private URL, unlike `cld filesv2
get`; do not log it or save it in shared state. For a local file, prefer `cld
filesv2 get`. For code analysis, use `content.read` with the capability stream
commands.

Each new lease rechecks current access, including FreeIPA Unix permissions.
Machine storage also rechecks account, credential and path grants on every
transfer request and upload publication; already admitted streams may finish.
403 is denied; 404 is missing or no longer visible; `not_file` (400) rejects
folders. `identity_changed` (409) requires refreshing access or identity state.
After expiry or a failed transfer, request a fresh lease. If access is denied,
stop. Do not create public shares or construct storage URLs.

## Administer storage

These commands require a Cloud administrator account and use the same server
authorization as the administration UI. `--storage` is `cloud` (default) or
`freeipa`; `--kind` is `users` (default) or `groups`, and `admin inventory` also
takes `machines` for the storage of machine accounts.

```bash
cld filesv2 admin inventory --storage cloud --kind users --json
cld filesv2 admin inventory --storage freeipa --kind groups --status orphaned --search alumni --after '<next>' --json
cld filesv2 admin inventory --kind machines --json
cld filesv2 admin configuration get --json
cld filesv2 admin adopt <identity-uuid> --storage cloud --kind users --yes --json
```

Inventory includes configuration, availability, the current root's
capabilities and statistics, one page of directory entries, `next`, and
`issue`. `--search` and `--status` filter on the server; pass the same filters
when following a cursor; `--search` matches display names, names, and paths.
Entries include `uid`, `gid`, `displayName` (the account or group display name,
`null` when no identity exists for the directory name), and the currently
allowed `actions`. Statuses are `existing`, `missing`, `unassigned`,
`conflict`, `unknown`, `orphaned`, `retired`, and `legacy`. Recorded personal-group directories are `legacy` and are preserved until an administrator deliberately archives or migrates them. File and directory counts and
byte totals are known only for complete observed scans; `observation` exposes
`complete`, `freshness`, `source`, `started`, `completed`, and `indexBuilt`.
Root statistics cover the whole root, including when a prefix is configured.
An unknown state does not prove an identity or directory was deleted.

`--kind machines` returns `{items, next}`. Each item has `address`, `name` and
`identityId` of the machine account, `baseId` and `state`. `address` is what the
file commands below take. `--search` and `--status` do not work with it.

Before `admin adopt`, inspect the inventory entry and verify its `identityId`,
`path`, and `actions.adopt`. Adoption binds an existing directory to its
current eligible identity and leaves its files in place. Read inventory again
afterward.

### Address directories

Administrator file commands address a directory, not an area:

- `<storage>/<users|groups>/<name>` for a current directory, for example
  `cloud/groups/team`, with the exact name from inventory;
- `cloud/machines/<account-id>` for the storage of a machine account;
- `<storage>/archive/<archive-id>` for an archived directory;
- followed by `:/path` for an entry inside it: `cloud/groups/team:/trash/old.pdf`.

```bash
cld filesv2 admin files ls cloud/groups/team:/trash --json
cld filesv2 admin files ls freeipa/archive/<archive-uuid>:/Documents --after '<next>' --json
cld filesv2 admin files get freeipa/archive/<archive-uuid>:/Documents/report.pdf ./report.pdf --json
```

Unlike `ls`, `admin files ls` shows the reserved `trash` folder. It returns
`basePath`, the current relative `path`, entries, and `next`; entry paths are
relative to `basePath`. Downloads use the same direct lease and no-overwrite
rules as `get`.

### Save a whole storage

```bash
cld filesv2 admin files get cloud/users/alex:/ ./save/alex --recursive
cld filesv2 admin files get cloud/machines/<account-uuid>:/ ./save/scanner --recursive
cld filesv2 admin files get freeipa/archive/<archive-uuid>:/ ./save/archive --recursive --json
```

`get --recursive` writes the tree to `files/` in the folder and `list.jsonl`
beside it, with path, size, SHA-256 and date of every file and with every folder.
Files and folders keep their dates. It never overwrites a local file. It names
every entry in which the folder differs from the storage, goes on with the rest,
and exits non-zero. JSON output is `{source, folder, list, files, folders, bytes,
kept, trashLeftOut, neverListed, problems}`; `problems` holds `{path, reason}` for
each of these entries, and the path `/` means the saved folder itself. The list
holds the same entries as lines of the type `missing` or `extra`. Report success
only when the command exits zero.

A name that is not UTF-8 is named, but not saved. The file server sends the
character � for each byte that it cannot read, so several names can arrive as one
path. Such a problem also holds `entries`, the number of entries behind the path.
Add these numbers when you count what is missing.

A name with a control character is named, but not saved, because Cloud refuses it.
The text output shows such characters in a written form, such as `\r`, and a real
backslash as `\\`. JSON and the list hold the name itself. In a name of the local
folder, `\x80` to `\xff` is a byte that is not UTF-8; JSON and the list write it as
`\udc80` to `\udcff`, as Python does. A socket, a pipe or a device makes the file
server refuse its whole folder. The page "Save files before an update" has the
commands that find all of these on the file server.

The file server never lists symbolic links, names with a backslash, names that
begin with `.fg-` and the name `.filegate`. The command can neither save nor name
them, also when it exits zero. Say this when you report a save. A file server with
an index also does not list files that somebody put there without Cloud after the
index was built.

A refused address leaves the folder free for another one. A folder that holds a save
takes only the address of that save.

Run the same command again after an interruption or to load what was named. Do not
change the folder in between. A save sends one request for each file, so 100,000
files need at least 28 minutes at the default limit. Earlier versions, trash,
shares, public links, permissions, favorites and tags are not part of a save.
Machine storage can only be read this way, not changed. No command saves all storages.
How to list them, and what to watch for, is in the documentation under "Save files
before an update".

### Create, archive, or retire a directory

```bash
cld filesv2 admin directories create <identity-uuid> --storage freeipa --kind groups --yes --json
cld filesv2 admin directories archive freeipa/groups/alumni --archive-path archiv --yes --json
cld filesv2 admin directories retire cloud/groups/alumni --yes --json
```

Check the inventory entry's `actions` first. FreeIPA creation uses the
identity's actual UID and GID and the configured modes. The server checks
eligibility and path boundaries again for every action. Archiving moves the
directory under the archive path, which is relative to the storage's configured
prefix; omit `--archive-path` to use the configured archive. Retirement leaves
the data and Unix permissions in place, blocks access through Files, and
prevents automatic recreation; administrators can still browse and save it.

Lifecycle responses include `{id, state, path}`. `state: "pending"` means the
operation is not complete; keep the ID and inspect inventory or the archive
again. Do not report completion based on the exit status alone.

```bash
cld filesv2 admin operations retry <operation-uuid> --yes --json
```

Use the operation result's `id`, or the `operationId` from inventory or a
pending archive entry. Retrying can complete the originally requested creation,
archival, restoration, or permanent deletion; confirm that the user still wants
it. The server rechecks administrator access, identity, configuration, and the
original source. A failed precondition does not authorize a different target.

### Archives

```bash
cld filesv2 admin archives list --storage freeipa --search alumni --after '<next>' --json
cld filesv2 admin archives restore <archive-uuid> --confirm-path '<originalPath>' --yes --json
```

Archive entries contain `id`, `path`, `originalPath`, `state`, `createdAt`,
`canRestore`, and `canDelete`. Restore requires the exact `originalPath`; the
server checks the destination before moving anything.

### Shares and uploads

```bash
cld filesv2 admin shares list --json
cld filesv2 admin shares revoke <share-id> --yes --json
cld filesv2 admin uploads list --json
```

Administrators manage links independently of the creator's file access. Both
lists accept `--after`. `admin uploads list` shows unresolved inbox
reservations with the share ID, path, declared size, state, and error. A missing
session receipt is not proof of an abort; background reconciliation keeps
uncertain bytes reserved. Do not clear reservations manually.

### Permanently delete data

Only run these after an explicit user request to permanently delete the exact
target. They bypass the trash and require both `--yes` and `--confirm-path`.
`--location-key` is required when the storage is in object storage; pass it always:

```bash
cld filesv2 admin files ls cloud/groups/team:/trash --json
cld filesv2 admin files rm cloud/groups/team:/trash/old.pdf --confirm-path '<basePath>/trash/old.pdf' --location-key '<locationKey>' --entry-id '<entryId>' --revision '<revision>' --yes --json
cld filesv2 admin directories delete freeipa/groups/alumni --confirm-path '<inventory-path>' --location-key '<locationKey>' --entry-id '<entryId>' --yes --json
cld filesv2 admin archives delete <archive-uuid> --confirm-path '<archive-path>' --yes --json
cld filesv2 admin versions list cloud/groups/team:/Documents/report.pdf --json
cld filesv2 admin versions delete cloud/groups/team:/Documents/report.pdf <version-id> --confirm-path '<basePath>/Documents/report.pdf' --location-key '<locationKey>' --yes --json
```

Use the exact root-relative path, including any configured prefix. For an entry
in the admin browser, combine its `basePath` with the entry's relative `path`.
Whole-directory deletion uses the inventory `path`; archive deletion uses the
archive entry's current `path`, not `originalPath`. Never guess a path from a
display name. The server validates the confirmation again.

The same path can belong to another storage later, for example after an operator
connected another storage server. Inventory entries and the JSON of
`admin files ls` therefore contain `locationKey`, an opaque value for exactly the
storage that was shown. Pass it unchanged with `--location-key` to
`admin directories archive`, `retire`, and `delete`, to `admin files rm`, and to
`admin versions delete`. The server then refuses with `binding_changed` when the
name means another storage by now. When the name leads to a storage in object
storage (`backend` is `s3` in the inventory), the three permanent deletions
require the key, and the server refuses with `location_key_required` without it.
Storage on Filegate and targets under `archive/<archive-uuid>` work without the
key. Read the inventory again before you decide.

Inventory entries and the entries of `admin files ls` also contain `entryId` and
`revision`, where the storage has them. Pass both unchanged with `--entry-id` and
`--revision` to delete exactly the entry that was shown. The server refuses with
`source_changed` when the entry is another one or was edited since.

A deletion that was interrupted stays pending for the entry it was confirmed for.
Repeating the command continues it, but never deletes an entry that was edited in
the meantime. To delete the edited entry, list it again and pass its new
`entryId` and `revision`: the new deletion takes the place of the pending one.
When the interrupted removal may already have begun, the server refuses with
`operation_unresolved`. Check the current files first.

### Root metadata

```bash
cld filesv2 admin root refresh --storage cloud --json
cld filesv2 admin root rebuild --storage cloud --yes --json
```

Rebuild requires an enabled Filegate index and affects the entire root, even
when the storage uses a prefix. Do not replace unknown values with zero.

### Configuration

Read the configuration, edit the intended fields, then submit the complete
configuration. `get` exposes `tokenConfigured` and `unreadable`, never the
backend token. The optional `collabora` block holds `url` (empty disables
editing), `internalUrl`, `wopiOrigin`, and `documentFormat` (`odf` or `ooxml`). Each storage block
contains `enabled`, `root`, `prefix`, `homes`, `groups`, and `archive`; the
top-level `url` is the Filegate backend URL. The Cloud block also contains
`autoCreate` (default `false`), `autoArchive` (default `true`), and the optional
`newStorage`: `filegate` (the default) or `s3`. It decides where new Cloud storage
goes while a Filegate `url` is set; `s3` needs the installation's default object
storage bucket. Without a `url`, new storage always goes to that bucket, and `url`
and `token` can stay empty when only the Cloud storage is enabled. Existing
storage never moves.
Top-level `activityRetentionDays` retains folder history for 365 days by
default and accepts integers from 30 to 3650. Preserve it when editing
other settings.

`versions` decides how many versions of a file in object storage stay, for the
whole installation: `last` (1 to 100, default 10), `days` (0 to 365, default 30),
`weeks` (0 to 260, default 0), and `months` (0 to 120, default 12). The last
versions stay, and the newest version of each of the newest days, weeks, and
months that have one. Pinned versions always stay and are not counted. Lower
numbers make maintenance remove versions, also of files that nobody edits.
Without `versions`, or with `null`, the saved numbers stay. `get` returns `null`
while they cannot be read; no version is removed then. Files on Filegate follow
the policy of their root.

`get` also writes `versionsBefore`, the numbers it read. If somebody saves other
numbers before you run `set`, `set` saves nothing and fails with HTTP 409
`versions_changed`. Run `get` again and repeat your change. To replace the
numbers in any case, such as with a configuration that you keep in a file,
remove `versionsBefore`.

```bash
cld filesv2 admin configuration get --json > ./filesv2.json
# Edit ./filesv2.json before submitting it.
cld filesv2 admin configuration set --input-file ./filesv2.json --json --yes
```

`set --stdin` also works. Inline `--input` is rejected so secrets stay out of
arguments. Omit `token` or leave it empty to keep the saved token; a nonempty
`token` replaces it. Saving replaces both storages' configuration; preserve
unrelated settings. Paths and prerequisites are validated by the server.

When `unreadable` is `true`, Files cannot read its saved configuration and both
areas are disabled in the returned fallback. Saving without a nonempty `token`
fails with HTTP 409 `configuration_unreadable`. Restore the correct `APP_SECRET`
to read the original configuration, or submit a complete configuration with a
new token to replace it explicitly. To remove the saved configuration and use
disabled defaults:

```bash
cld filesv2 admin configuration reset --yes
```

Reset requires an administrator and does not delete files. It also sets
`versions` back to the defaults, and maintenance removes versions that no longer
fit.

### Templates

- `cld filesv2 admin templates list --json` lists the complete catalog.
- `cld filesv2 admin templates upload ./Minutes.odt --name Minutes [--description ...]` stores an independent snapshot (one file, up to 20 MiB).
- `cld filesv2 admin templates import me:/Documents/Minutes.odt --name Minutes` snapshots an accessible file.
- `cld filesv2 admin templates update <id> --name Minutes [--description ...] [--file ./replacement.odt]` replaces metadata and optionally the snapshot; an omitted description becomes empty.
- `cld filesv2 admin templates replace <id> ./Minutes.odt` replaces only the snapshot.
- `cld filesv2 admin templates delete <id> --yes` removes the template and its grants.
- `cld filesv2 admin templates access list <id> --json` reads grants.
- `cld filesv2 admin templates access grant <id> --input-file ./grant.json` accepts `{"principal":{"type":"user","userId":"..."}}`, `group` with `groupId`, or `authenticated`; `--stdin` also works.
- `cld filesv2 admin templates access revoke <id> <access-id>` revokes future use.

Template grants are ordinary Cloud read permissions, independent of the
source's storage access. Changing a template never changes files created from
it. Snapshot bytes are in PostgreSQL and belong in database backups.
