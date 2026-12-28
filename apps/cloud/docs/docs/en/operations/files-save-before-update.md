---
title: Save files before an update
navTitle: Save files before an update
section: Operations
order: 1152
description: Save a Files storage to a disk before an update, list all storages, check a save, and continue after an interruption.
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

A **whole storage** can be such an entry too: a folder without an account whose name
holds a backslash, or that is a symbolic link. It then stands in no list of storages
either. So run the same command on each folder that holds all storages of people or
of groups. An entry that lies directly in such a folder is a whole storage.

For the last kind, rebuild the index before the save. The new index has these files:

```bash
cld --profile work filesv2 admin root rebuild --storage cloud --yes
```

This rebuilds the index for storage from Cloud. For storage from FreeIPA, write
`--storage freeipa` instead.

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

Rename these entries. A file server with an index does not notice this by itself, so
rebuild the index with the command from
[What the command cannot see](#what-the-command-cannot-see). Then run the save again.
It now saves them. If you cannot rename them, copy them yourself into a folder of their
own beside the save.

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

Rename them as in [Names that are not UTF-8](#names-that-are-not-utf-8), also with the
index, and run the save again. It now saves them. An `Icon` file only holds the picture
of its folder. You can also delete it.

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

They hold no content that a save could keep. Stop the program that uses them, and delete
them. If they stopped the rebuild of an index, rebuild it now. Then run the save again.
Split a folder that is too large.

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

Write `freeipa` instead of `cloud` for accounts and groups from FreeIPA, also for their
archives. For a part of a storage, add its path after `:/`, for example
`cloud/groups/team:/Projects`.

The folder then holds:

- `files/`, the tree as it is in the storage
- `list.jsonl`, with the path, size, SHA-256 and date of every file and with every
  folder, also the empty ones

The list also holds every problem that the command named, with its reason. The
type `missing` is an entry that is not saved, or not known to be saved whole. If
several entries share one name, `entries` says how many. The path `/` means the
saved folder itself. The type `extra` is an entry that lies in the local folder, but
not in the storage. The first line counts both.

The command never overwrites a local file and never writes outside the folder. It
refuses a folder in which a link lies where it keeps its own files.

If Cloud refuses the address, nothing is saved, and you can use the same folder with the
right one.

In the Files administration, the history shows every downloaded file with your
name.

### When a save is complete

The command ends with the exit code 0 and the line "The save is complete." With
`--json`, `problems` is empty instead of that line. In every other case the command ends
with an error, and the save is not complete.

The folder shows it too, also weeks later: `list.jsonl` exists, and its first line says
`"missing":0` and `"extra":0`. In the same line, `source` is the address that was saved.
The list appears only at the end, so a folder without it holds no finished save.

None of this tells you about the entries under
[What the command cannot see](#what-the-command-cannot-see).

## Save all storages

There is no single command for all storages. List them, and save one after the other
with the command from [Save one storage](#save-one-storage). Keep a list of your own
of what is done. Neither this page nor the command checks whether you saved every
storage. That is up to you.

These commands list the storages of people, groups and machine accounts, and then the
archives. Run them in this order:

```bash
cld --profile work filesv2 admin inventory --storage cloud --kind users --json
cld --profile work filesv2 admin inventory --storage cloud --kind groups --json
cld --profile work filesv2 admin inventory --storage freeipa --kind users --json
cld --profile work filesv2 admin inventory --storage freeipa --kind groups --json
cld --profile work filesv2 admin inventory --storage cloud --kind machines --json
cld --profile work filesv2 admin archives list --storage cloud --json
cld --profile work filesv2 admin archives list --storage freeipa --json
```

Each prints one page. If `next` is not `null`, run the same command again with
`--after '<next>'`, until `next` is `null`. A page can be empty and still have a next
one.

The address of a storage needs the `name` of a person or a group, and the `id` of an
archive. A machine account has its whole `address` in the list. Put an address in
quotes if the name holds a space.

Watch for this in the lists:

- **The order.** List the archives after people and groups. A storage that somebody
  archives in between then stands in at least one list. What somebody creates or
  restores after you began may stand in none.
- **`issue` is not `null`.** The list is not whole. With `area_disabled`, the area is
  switched off in the settings of Files. Cloud lists nothing of it, and the command
  for its archives ends with "This storage area is disabled." Its files can still lie
  on the file server.
- **`missing` with a `baseId`.** Cloud set this storage up, but does not find its
  folder now. Look for the reason before the update.
- **`missing` without a `baseId`.** With an `identityId`, Cloud never set up a storage
  for this account. A FreeIPA home that vanished before Cloud first looked at it is
  shown the same way. Without an `identityId`, a folder lies on the file server, but
  Cloud cannot open it by its name, for example because the name is
  [not UTF-8](#names-that-are-not-utf-8).
- **The same address twice.** Several folders share it, and it opens at most one of
  them. On the file server this happens with
  [names that are not UTF-8](#names-that-are-not-utf-8). Rename the folders with such a
  name and list the storages again.
- **`orphaned`, `unassigned` or `legacy`.** The folder is there, but Files gives it to
  nobody now, for example because the account is gone. It can hold files, so save it
  too.
- **`retired`.** Files no longer uses this storage. If somebody archived it, it stands
  in the list of archives. If its folder is still there, save it like any other.
- **An archive with the `state` `pending`.** The storage is still being archived, and
  the address of the archive does not work yet. Finish this in the Files
  administration, and list the archives again.
- **`conflict` or `unknown`.** Cloud found a contradiction or could not check the
  storage. The `reason` says more. Look at it in the Files administration.
- **A name with a colon.** A group can have such a name, but no address can hold it, so
  the command cannot save the storage. Copy its folder on the file server yourself, into
  a folder of its own beside the save. The list shows its place as `path`. Do not rename
  the folder: Cloud would no longer find the storage, and the group would lose its
  files. In object storage there is no such folder. There, a member of the group can
  download the files in Files.
- **A name with a control character.** Cloud cannot open such a folder, so nobody uses it
  through Files. Rename it as in
  [Names with control characters](#names-with-control-characters), and list the storages
  again.
- **Storages that no list has.** The file server never lists some whole storages. See
  [What the command cannot see](#what-the-command-cannot-see) for how to find them.

## Check a save later

First look into `list.jsonl` whether the save was complete at all, see
[When a save is complete](#when-a-save-is-complete). The command below cannot tell you
that. It only shows whether the saved files are still unchanged, for example after you
copied the save to another disk. Run it on a Linux computer with `jq`:

```bash
cd /path/to/save/files && jq -r 'select(.type == "file") | "\(.sha256)  \(.path)"' ../list.jsonl \
  | sha256sum --check --quiet
```

It compares every entry of the type `file` with its SHA-256 in the list. If all of them
are there and unchanged, it prints nothing and ends with the exit code 0. Otherwise it
names each file that is gone or different, and ends with an error.

It does not look at:

- entries of the type `missing` and `extra`, for which the list has no checksum
- folders
- files that somebody added later
- the list itself: if the end of `list.jsonl` is cut off, the files from there on are not
  compared, and the exit code can still be 0

If the first line of the list says `"files":0`, there is nothing to compare. The command
then ends with the error "no properly formatted checksum lines found", also for a
complete save.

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
