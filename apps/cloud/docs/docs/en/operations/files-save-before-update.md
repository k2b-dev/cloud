---
title: Save files before an update
navTitle: Save files before an update
section: Operations
order: 1152
description: Save every Files storage to a disk before an update, check that nothing is missing, and continue after an interruption.
tags: [operations, files, storage, backup, cli]
updated: 2026-12-28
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

If the rebuild fails, look for the files in
[Folders that the file server cannot list](#folders-that-the-file-server-cannot-list).
One of them anywhere on the file server stops it.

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
find /path/to/storage -print0 | LC_ALL=C.UTF-8 grep -zavx '.*' \
  | xargs -0 -r ls -1d --quoting-style=shell-escape
```

It prints each path as Bash reads it, so you can copy it into the next command:

```bash
mv '/path/to/storage/Gr'$'\374''n.txt' /path/to/storage/Grün.txt
```

Rename these entries and run the save again. It then ends without an error. If you
cannot rename them, copy them yourself into a folder of their own beside the save.

### Names with control characters

A name can hold a character that no one sees, such as a line break. A folder from
macOS with its own icon holds a file named `Icon` with a carriage return at the end.
Cloud refuses such names, so the command names the entry with the reason "The name
contains a control character", but cannot save it.

The command shows these characters in a written form: `\r` and `\n` for the ends of
a line, `\x1b` for the escape character. A real backslash is shown as `\\`. The list
and `--json` hold the name itself.

A file that somebody put into the **local** folder can also have a name that is not
UTF-8. The command shows each byte that it cannot read as `\x80` to `\xff`, for example
`Gr\xfcn.txt`. No other name looks like this: a file that is really called `Gr\xfcn.txt`
is shown as `Gr\\xfcn.txt`. The list and `--json` write the same byte as `\udcfc`. Python
turns such a path back into the real name with `os.fsencode(path)`.

To find these entries, run this command **on the file server**:

```bash
LC_ALL=C find /path/to/storage -name '*[[:cntrl:]]*' -print0 \
  | xargs -0 -r ls -1d --quoting-style=shell-escape
```

Rename them as above and run the save again. It then ends without an error. An
`Icon` file only holds the picture of its folder. You can also delete it.

### Folders that the file server cannot list

A socket, a pipe or a device makes its whole folder unreadable for Cloud. Programs
leave such files in home directories. On a file server without an index, a folder
with more than 100,000 entries cannot be listed either. The command names the
folder and saves nothing from it. If it is the top folder of the storage, the
command stops with "Storage is currently unavailable" and saves nothing.

To find the files, run this command **on the file server**:

```bash
find /path/to/storage \( -type s -o -type p -o -type b -o -type c \)
```

They hold no content that a save could keep. Stop the program that uses them, delete
them, and run the save again. Split a folder that is too large.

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

The command never overwrites a local file and never writes outside the folder. It
refuses a folder in which a link lies where it keeps its own files.

If the address was wrong, nothing is saved, and you can use the same folder with the
right one.

## Save all storages

`admin inventory` lists the storages of people, groups and machine accounts, and
`admin archives list` lists the archives. Each prints one page and the start of
the next one. This script reads all pages, writes down every address, and saves
one storage after the other. It needs `jq`. At the end it compares the storages that
Cloud listed with those that the saves say they hold.

```bash
#!/usr/bin/env bash
# Usage: ./save-files.sh <profile> <folder>
set -euo pipefail
# The last line always says how it ended. It goes to the screen, also if the script stops while a command writes to a file.
exec 3>&1
result="The save is incomplete. The script stopped early."
trap 'echo "$result" >&3' EXIT
trap 'exit 130' INT
profile=$1
target=$2
lists="$target/lists"
mkdir -p "$lists"
# storages.txt: every storage that Cloud lists. saved.txt: every storage of which a complete save lies here.
: > "$target/storages.txt"
: > "$target/saved.txt"
: > "$target/not-saved.txt"
# Shows control characters in a written form, so no name can change what the terminal shows.
readable='def hex($n): . as $code | reduce range($n) as $_ ({rest: $code, text: ""};
    (.rest % 16) as $digit
    | {rest: ((.rest - $digit) / 16), text: ("0123456789abcdef"[$digit:$digit + 1] + .text)}) | .text;
  def readable: explode | map(
    if . == 92 then "\\\\" elif . == 10 then "\\n" elif . == 13 then "\\r" elif . == 9 then "\\t"
    elif . < 32 or . == 127 then "\\x" + hex(2)
    elif (. >= 128 and . <= 159) or . == 1564 or . == 8206 or . == 8207
      or (. >= 8232 and . <= 8238) or (. >= 8294 and . <= 8297)
    then "\\u" + hex(4) else [.] | implode end) | join("");'

files_admin() { cld --profile "$profile" filesv2 admin "$@"; }
# Writes all pages of a listing to a file. Somebody who changes files can break a listing off. It then begins again.
pages() {
  local file=$1 page="$lists/page.json" next
  shift
  for _ in 1 2 3 4 5; do
    : > "$file"
    next=""
    while files_admin "$@" ${next:+--after "$next"} --json > "$page" \
      && jq -e '.issue == null' "$page" > /dev/null \
      && jq -c '.items[]' "$page" >> "$file" \
      && next=$(jq -r '.next // empty' "$page"); do
      [ -n "$next" ] || return 0
    done
    sleep 2
  done
  echo "Cannot list: $*" >&2
  return 1
}

for storage in cloud freeipa; do
  # Cloud does not list or open anything in an area that is switched off.
  files_admin inventory --storage "$storage" --kind users --json > "$lists/area.json"
  if [ "$(jq -r '.issue' "$lists/area.json")" = area_disabled ]; then
    echo "Switched off: $storage" >> "$target/not-saved.txt"
    continue
  fi
  pages "$lists/archives.jsonl" archives list --storage "$storage"
  jq -r --arg place "$storage/archive" '"\($place)/\(.id):/"' "$lists/archives.jsonl" >> "$target/storages.txt"
  for kind in users groups; do
    pages "$lists/$kind.jsonl" inventory --storage "$storage" --kind "$kind"
    # The name in an address cannot hold a control character or a colon.
    usable='def usable: .actions.browse and .name == (.name | readable) and (.name | contains(":") | not);'
    jq -r --arg place "$storage/$kind" "$readable $usable"'
      select(usable) | "\($place)/\(.name):/"' "$lists/$kind.jsonl" >> "$target/storages.txt"
    # An archived storage leaves its name behind with nothing in it. Its archive is saved instead.
    jq -r --arg place "$storage/$kind" --arg kind "$kind" --slurpfile archives "$lists/archives.jsonl" \
      "$readable $usable"'select(usable | not)
       # Without an account, the row is a folder on the file server, also if Cloud does not find it by its name.
       | select(.status != "missing" or .identityId == null) | .name as $name
       | select((.status == "retired" and .uid == null
           and any($archives[]; .kind == $kind and .name == $name)) | not)
       | "Cannot be opened: \($place)/\($name | readable):/ (\(.status))"' "$lists/$kind.jsonl" >> "$target/not-saved.txt"
  done
done
pages "$lists/machines.jsonl" inventory --kind machines
jq -r '.address + ":/"' "$lists/machines.jsonl" >> "$target/storages.txt"
LC_ALL=C sort "$target/storages.txt" | LC_ALL=C uniq -d \
  | sed 's/^/Several folders have this name: /' >> "$target/not-saved.txt"

while IFS= read -r address; do
  echo "== $address"
  folder="$target/${address%:/}"
  if files_admin files get "$address" "$folder" --recursive < /dev/null; then
    # The save itself says which storage it holds.
    head -n 1 "$folder/list.jsonl" | jq -r '.source' >> "$target/saved.txt"
  else
    echo "Incomplete: $address" >> "$target/not-saved.txt"
  fi
done < "$target/storages.txt"

echo "== Not saved, or not completely:"
cat "$target/not-saved.txt"
echo "== Storages listed: $(wc -l < "$target/storages.txt"), saved completely: $(wc -l < "$target/saved.txt")"
gaps=$(sed '/^Switched off: /d' "$target/not-saved.txt")
# Complete means that both files name the same storages, at least one, and that nothing is left over.
if [ -z "$gaps" ] && [ -s "$target/storages.txt" ] && cmp -s "$target/storages.txt" "$target/saved.txt"; then
  result="The save is complete."
else
  result="The save is incomplete."
  exit 1
fi
```

The script writes the addresses down once, at its start. It does not save a storage
that somebody creates later.

If the script ends before it saves the first storage, a listing failed or the folder
cannot be written. Correct the reason it prints and start again.

The last line always says whether the save is complete, also when the script stops
early. Only "The save is complete." comes with exit code 0. If Cloud lists no storage
at all, nothing is saved, and the script says "incomplete" too.

Above the last line, the script prints how many storages Cloud listed and how many are
saved completely, and before that `not-saved.txt`:

- `Incomplete`: `cld` named entries of this storage above. See
  [When an entry is named](#when-an-entry-is-named).
- `Cannot be opened`: Cloud knows the storage, but cannot open it. Look at it in
  the Files administration. With `retired`, the storage has neither a folder nor an
  archive. That is right only if somebody deleted it on purpose. With `missing` or
  `orphaned`, a folder without an account lies on the file server, and its name is
  [not UTF-8](#names-that-are-not-utf-8) or holds a colon or a
  [control character](#names-with-control-characters). Rename it there.
- `Several folders have this name`: their names are
  [not UTF-8](#names-that-are-not-utf-8) and look the same. Rename them on the file
  server.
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
   `storages.txt` holds as many storages as you expect. `saved.txt` names the same
   storages.

To check a save again later, for example after you copied it to another disk, use
this script. It compares the names and contents with the list, and prints what the
list itself names as missing.

```bash
#!/usr/bin/env bash
# Usage: ./check-save.sh <folder of one save>
set -euo pipefail
# The last line and the exit code always say how it ended, also if the script stops early.
exec 3>&1
result="The save could not be checked."
code=2
work=""
trap '[ -z "$work" ] || rm -r "${work:?}" || true; echo "$result" >&3; exit "$code"' EXIT
# Shows control characters in a written form, so no name can change what the terminal shows.
readable='def hex($n): . as $code | reduce range($n) as $_ ({rest: $code, text: ""};
    (.rest % 16) as $digit
    | {rest: ((.rest - $digit) / 16), text: ("0123456789abcdef"[$digit:$digit + 1] + .text)}) | .text;
  def readable: explode | map(
    if . == 92 then "\\\\" elif . == 10 then "\\n" elif . == 13 then "\\r" elif . == 9 then "\\t"
    elif . < 32 or . == 127 then "\\x" + hex(2)
    elif (. >= 128 and . <= 159) or . == 1564 or . == 8206 or . == 8207
      or (. >= 8232 and . <= 8238) or (. >= 8294 and . <= 8297)
    then "\\u" + hex(4) else [.] | implode end) | join("");'
export LC_ALL=C
cd "$1/files"
work=$(mktemp -d)
# The first line of the list counts the others, so a list that was cut off never passes.
jq -en 'input as $head | reduce inputs as $line ({file: 0, folder: 0, missing: 0, extra: 0};
    .[$line.type] += ($line.entries // 1))
  | . == ($head | {file: .files, folder: .folders, missing, extra})' \
  ../list.jsonl > /dev/null || { echo "list.jsonl is not the whole list of a save." >&2; exit 2; }
jq -r "$readable"'select(.type == "missing" or .type == "extra")
  | "\(.path): \(.reason)" | readable' ../list.jsonl > "$work/problems"
# One entry each: "folder" or the SHA-256, and the path. A NUL ends it, because a name can hold a line break.
jq -j 'select(.type == "file" or .type == "folder")
  | "\(.sha256 // "folder")  ./\(.path)\u0000"' ../list.jsonl | sort -z > "$work/listed"
{
  find . -mindepth 1 -type d -printf 'folder  %p\0'
  find . -type f -print0 | xargs -0 -r sha256sum --zero
  # A link, a pipe or a device is no saved file, wherever it leads.
  find . ! -type d ! -type f -printf 'no file  %p\0'
} | sort -z > "$work/found"
comm -z -3 --output-delimiter='>' "$work/listed" "$work/found" > "$work/different"
cat "$work/problems"
jq -Rrs "$readable"'split("\u0000")[] | select(. != "")
  | if startswith(">") then "> " + .[1:] else "< " + . end | readable' "$work/different"
if [ ! -s "$work/problems" ] && cmp -s "$work/listed" "$work/found"; then
  result="The save is complete and unchanged."
  code=0
else
  result="The save is incomplete, or somebody changed it."
  code=1
fi
```

Its last line and its exit code say how it ended:

| Exit code | Last line | Meaning |
| --- | --- | --- |
| 0 | The save is complete and unchanged. | The list and the folder agree. |
| 1 | The save is incomplete, or somebody changed it. | The lines above name each difference. A line with `<` is an entry from the list, and a line with `>` is one in the folder. `no file` is a link or something else that is not a file. |
| 2 | The save could not be checked. | A command failed, for example because the disk for temporary files is full, or `list.jsonl` is not whole. This says nothing about the files. Correct the reason and check again. |

The script shows � where a name is not UTF-8. It needs Bash, `jq` and the usual tools of
a Linux computer, and room for two lists of all paths where `TMPDIR` points, normally
`/tmp`.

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
| The name contains a control character | See [Names with control characters](#names-with-control-characters). |
| The file server cannot list it, or "Storage is currently unavailable" for one storage only | See [Folders that the file server cannot list](#folders-that-the-file-server-cannot-list). |
| It lies in the folder, but not in the storage | Somebody put it there. Move it away. |
| This computer takes the name for the same as another one | Save to a Linux disk, or rename one of the two in the storage. |
| This computer cannot store the name | Save to a Linux disk, or shorten the name in the storage. A whole path can have at most 4,096 bytes on a Linux disk, together with the folder of the save. For a longer one, save a folder deeper in the storage by itself. |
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
