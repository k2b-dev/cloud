---
title: Save files before an update
navTitle: Save files before an update
section: Operations
order: 1152
description: Save every Files storage to a disk before an update, check that nothing is missing, and continue after an interruption.
tags: [operations, files, storage, backup, cli]
updated: 2026-12-27
---

# Save files before an update

A storage is everything that one person, one group or one machine account keeps
in Files. `cld` saves a storage with all its folders and files to a folder on
your computer. It works for storage on the file server (Filegate), for storage in
object storage, and for archives.

Save every storage before a large update of Files. The save holds only the
current files, so it does not replace a backup of the database and the stores.

## What is not saved

- earlier versions of files
- the trash
- shares and public links
- permissions, also those on paths of a machine storage
- favorites and tags

A person may have a folder named `trash` somewhere deeper in the storage. That
folder is saved like any other. Files and folders keep the date of their last
change, on the disk and as `modified` in the list.

### What the command cannot see

The file server leaves some entries out of its listings without a message. The
command cannot save them, and it cannot name them:

- symbolic links
- names with a backslash
- names that begin with `.fg-`, and the name `.filegate`
- on a file server with an index: files that somebody put there without Cloud after
  the index was built

Every save says this at its end. The list repeats it in its first line, as
`neverListed`.

Such entries exist only where people also work on the file server without Cloud,
for example in FreeIPA home directories. To find the first three kinds, run this
command **on the file server**, with the folder of the storage:

```bash
find /path/to/storage \( -type l -o -name '*\\*' -o -name '.fg-*' -o -name .filegate \)
```

It prints one path for each entry. Copy these entries yourself, into a folder of
their own beside the save.

For the last kind, rebuild the index before the save. The new index has these files:

```bash
cld --profile work filesv2 admin root rebuild --storage cloud --yes
```

With `managed: false` in the configuration of the file server, a change that keeps
both the size and the date of a file is invisible too. Ordinary programs give a
changed file a new date.

### Names that are not UTF-8

Old home directories can hold names from before UTF-8. The command names such an
entry, but it cannot save it. The file server sends the character � for each byte
that it cannot read, so several entries can arrive under the same name. The command
then says how many there are, counts each of them, and saves none of them. Only an
administrator of the file server can tell them apart. To find them, run this
command **on the file server**:

```bash
find /path/to/storage -print0 | LC_ALL=C.UTF-8 grep -zavx '.*' | tr '\0' '\n'
```

Rename these entries on the file server and run the save again, or copy them
yourself into a folder of their own beside the save.

## Before you start

- **An administrator account.** Cloud checks the role for every file. An API key
  needs the scope `read`. A machine account cannot save a storage this way, even
  its own.
- **The Cloud CLI** with the Files module, see
  [Automate Files](/en/apps/filesv2/automation#use-the-cli). Replace `work` in
  the examples with your profile.
- **A connection to the store.** The files come straight from the public address
  of the file server or of the object storage.
- **A disk with enough room.** A Linux disk takes every name. Most Windows and
  macOS disks take `Report.txt` and `report.txt` for one file. The command then
  saves the first and names the second as missing.

Ask people not to change files while you save. At the end the command reads every
folder of the storage once more and compares it with the save. It names what was
added, changed, moved or deleted in the meantime. It cannot see what happens in a
folder after this last look.

A change in any storage also makes the file server break off a listing that is
being read. The command then reads the folder again, up to 20 times.

### How long it takes

The command sends one request for each file, and one for every 1,000 entries of a
folder, twice. Cloud allows 60 requests a second for one account by default.
100,000 files therefore need at least 28 minutes, however small they are. Large
files need the time of their download on top. The command loads four files at a
time and waits by itself when it reaches the limit.

## Save one storage

```bash
cld --profile work filesv2 admin files get cloud/users/alex:/ ./save/alex --recursive
```

| Whose storage | Address |
| --- | --- |
| A person | `cloud/users/<name>` |
| A group | `cloud/groups/<name>` |
| A machine account | `cloud/machines/<account-id>` |
| An archive | `cloud/archive/<archive-id>` |

Write `freeipa` instead of `cloud` for accounts and groups from FreeIPA. For a
part of a storage, add its path after `:/`, for example
`cloud/groups/team:/Projects`.

The folder then holds:

- `files/`, the tree as it is in the storage
- `list.jsonl`, with the path, size, SHA-256 and date of every file and with every
  folder, also the empty ones

The list also holds every problem that the command named, with its reason. The
type `missing` is an entry that is not saved, or not known to be saved whole. If
several entries share one name, `entries` says how many. The path `/` means the
saved folder itself. The type `extra` is an entry that lies in the local folder, but
not in the storage. The first line counts both. The save is complete only if both
are 0.

The command never overwrites a local file and never writes outside the folder.

## Save all storages

`admin inventory` lists the storages of people, groups and machine accounts, and
`admin archives list` lists the archives. Each prints one page and the start of
the next one. This script reads all pages, writes down every address, and saves
one storage after the other. It needs `jq`.

```bash
#!/usr/bin/env bash
# Usage: ./save-files.sh <profile> <folder>
set -euo pipefail
profile=$1
target=$2
mkdir -p "$target"
: > "$target/not-saved.txt"

listing() {
  local page next=""
  while :; do
    page=$(cld --profile "$profile" filesv2 admin "$@" ${next:+--after "$next"} --json) || return 1
    # A listing that a problem cut short is no listing.
    jq -e '.issue == null' <<<"$page" > /dev/null \
      || { echo "Cannot list $*: $(jq -r '.issue' <<<"$page")" >&2; return 1; }
    jq -c '.items[]' <<<"$page" || return 1
    next=$(jq -r '.next // empty' <<<"$page") || return 1
    [ -n "$next" ] || break
  done
}
# Somebody who changes files can break off a listing. It then begins again.
pages() {
  local items
  for _ in 1 2 3 4 5; do
    if items=$(listing "$@"); then echo "$items"; return 0; fi
    sleep 2
  done
  return 1
}

for storage in cloud freeipa; do
  # Cloud does not list or open anything in an area that is switched off.
  issue=$(cld --profile "$profile" filesv2 admin inventory --storage "$storage" --kind users --json \
    | jq -r '.issue // empty')
  if [ "$issue" = area_disabled ]; then
    echo "Switched off: $storage" >> "$target/not-saved.txt"
    continue
  fi
  archives=$(pages archives list --storage "$storage")
  jq -r --arg place "$storage/archive" '"\($place)/\(.id)"' <<<"$archives"
  for kind in users groups; do
    items=$(pages inventory --storage "$storage" --kind "$kind")
    jq -r --arg place "$storage/$kind" \
      'select(.actions.browse) | "\($place)/\(.name)"' <<<"$items"
    # An archived storage leaves its name behind with nothing in it. Its archive is saved instead.
    jq -r --arg place "$storage/$kind" --arg kind "$kind" --slurpfile archives <(echo "$archives") \
      'select((.actions.browse | not) and .status != "missing") | .name as $name
       | select((.status == "retired" and .uid == null
           and any($archives[]; .kind == $kind and .name == $name)) | not)
       | "Cannot be opened: \($place)/\($name) (\(.status))"' <<<"$items" >> "$target/not-saved.txt"
  done
done > "$target/storages.txt"
items=$(pages inventory --kind machines)
jq -r '.address' <<<"$items" >> "$target/storages.txt"

failed=0
while read -r address; do
  echo "== $address"
  cld --profile "$profile" filesv2 admin files get "$address:/" "$target/$address" \
    --recursive < /dev/null || { echo "Incomplete: $address" >> "$target/not-saved.txt"; failed=1; }
done < "$target/storages.txt"
if grep -q "^Cannot be opened" "$target/not-saved.txt"; then failed=1; fi
echo "== Not saved, or not completely:"
cat "$target/not-saved.txt"
exit "$failed"
```

The script writes the addresses down once, at its start. It does not save a storage
that somebody creates later.

If the script ends before it saves the first storage, a listing failed. Correct
the reason it prints and start again.

At the end the script prints `not-saved.txt`:

- `Incomplete`: `cld` named entries of this storage above. See
  [When an entry is named](#when-an-entry-is-named).
- `Cannot be opened`: Cloud knows the storage, but cannot open it. Look at it in
  the Files administration. With `retired`, the storage has neither a folder nor an
  archive. That is right only if somebody deleted it on purpose.
- `Switched off`: this area is off in the settings of Files, so nothing of it is
  saved. For `freeipa` that is right if your Cloud never used it. If it did, its
  files can still lie on the file server. Switch the area on to save them.

## Check the save

1. **The command ends without an error**, and its last line is "The save is
   complete." In a script, check that the exit code is 0. With any other exit
   code the save is incomplete.
   Neither tells you about the entries under
   [What the command cannot see](#what-the-command-cannot-see).
2. **`list.jsonl` exists.** It appears only at the end. A folder without it holds
   an interrupted save.
3. **`not-saved.txt` is empty** or names only an area that you do not use, and
   `storages.txt` holds as many storages as you expect.

To check a save again later, for example after you copied it to another disk, use
this script. It compares the names and contents with the list, and prints what the
list itself names as missing.

```bash
#!/usr/bin/env bash
# Usage: ./check-save.sh <folder of one save>
set -euo pipefail
cd "$1/files"
problems=$(jq -r 'select(.type == "missing" or .type == "extra") | "\(.path): \(.reason)"' ../list.jsonl)
[ -z "$problems" ] || echo "$problems"
# One line for each entry: "folder" or the SHA-256, and the path.
listed() {
  jq -j 'select(.type == "file" or .type == "folder")
    | "\(.sha256 // "folder")  ./\(.path)\u0000"' ../list.jsonl | sort -z | tr '\0' '\n'
}
found() {
  { find . -mindepth 1 -type d -printf 'folder  %p\0'
    find . ! -type d -print0 | xargs -0 -r sha256sum --zero; } | sort -z | tr '\0' '\n'
}
diff <(listed) <(found)
[ -z "$problems" ]
```

It prints nothing and ends with exit code 0 if the save is complete and unchanged.
Otherwise a line with `<` is an entry from the list, and a line with `>` is one in
the folder. It needs Bash, `jq` and the usual tools of a Linux computer.

In the Files administration, the history shows every downloaded file with your
name.

## When an entry is named

The command goes on after a file that it cannot save. At the end it names every
entry in which the folder differs from the storage, and ends with an error. With
`--json`, the entries are in `problems`. The command compares both sides
again in every run, so run it again after you removed the cause.

| The command says | What to do |
| --- | --- |
| It changed or was added while it was saved | Run the same command again. It loads only these files. |
| The folder already holds a different file | The file changed in the storage after an earlier save. The local file stays as it is. Save into a new folder, or move the local file away and run the command again. |
| It is no longer in the storage, but still in the folder | It was deleted or moved in the storage after it was saved, in this run or an earlier one. The local file stays, because it can be the last copy. Save into a new folder if you need the current state. |
| Several entries arrive under this name, or the file server does not find it under this name | See [Names that are not UTF-8](#names-that-are-not-utf-8). |
| It lies in the folder, but not in the storage | Somebody put it there. Move it away. |
| This computer takes the name for the same as another one | Save to a Linux disk, or rename one of the two in the storage. |
| This computer cannot store the name | Save to a Linux disk, or shorten the name in the storage. |
| Something else already lies at this place | Save into a new folder. |
| The file server broke off the listing again and again | People changed files the whole time. Run the command again when they are done. [Maintenance mode](/en/docs/operations/maintenance-mode) does not help here, because it also stops `cld`. |
| The folder was saved, but not compared with the storage again | Run the same command again. |
| The download failed, or another reason from Cloud | Run the command again. If the file is named again, open it in the Files administration and look at it on the store. |

A folder that could not be read is named once, with everything in it.

## Continue after an interruption

Run the same command again. This also helps after Ctrl-C, a lost connection, a
restart of your computer, or when the store stopped answering. The command skips
every file that is complete and loads a file that was cut off from its beginning.
The list at the end is the same as after a run without interruption, if nobody
changed the storage in between.

Do not open, rename or sort files in the folder before the save is complete. The
command keeps its own state in `.cloud-files-save` in the folder and removes it at
the end.
