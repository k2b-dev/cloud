---
title: Move a Files storage to object storage
navTitle: Move Files storage
section: Operations
order: 1144
description: Save a whole Files storage from the file server, upload it into object storage, and check that both hold the same files.
tags: [operations, files, storage, s3, cli]
updated: 2026-12-27
---

# Move a Files storage to object storage

A storage is everything that one account or one group keeps in Files. This page
moves one storage from the file server (Filegate) to
[object storage](/en/docs/operations/object-store). You save it to a folder on
your computer with one command and upload that folder with another. Cloud then
reads every stored file back and compares it with the save.

You can use the same two commands to keep a save of a storage.

## What does not move

The save holds the current files and folders. These stay behind with the old
storage:

- earlier versions of files
- the trash
- favorites
- shares and public links, which stop working
- permissions on paths of a machine storage, which you have to grant again

The history keeps its old entries. Each uploaded file appears in it as an upload
by you.

## Before you start

- **An administrator account.** Both commands need it for every request. An API
  key or token needs the scope `admin` or `write`; a key that may only read can
  save but not upload.
- **The Cloud CLI** with the Files module. See
  [Automate Files](/en/apps/filesv2/automation#use-the-cli). Replace `work` in
  the examples with your profile.
- **Room on your disk** for the whole storage. The inventory shows how large the
  file server is in total.
- **A connection to the file server.** The save downloads files from its public
  address. The upload goes through Cloud only.
- **The largest file.** **Maximum object size (bytes)** in **Administration >
  Storage** is 32 MiB by default. Raise it above your largest file before you
  upload. The command names every file that is larger.
- **A file system that keeps names apart.** Use a disk that takes `Report.txt`
  and `report.txt` as two files if the storage holds such names. Linux disks do.
  Most Windows and macOS disks do not; the command then names the second file as
  missing.

Only storage of local accounts, local groups and machine accounts can be the
destination. Storage under `freeipa/` belongs to Linux identities. You can save
it, but the upload refuses it.

### How long it takes

The upload sends about five requests for each file, and Cloud limits the
requests of one account. With the default of 60 requests per second, expect
about 10 small files per second. The command waits by itself when it reaches the
limit. To move many small files, raise **Requests Per Second** in the
administration for that time.

For each file Cloud also reads the stored content back once. That traffic is
between Cloud and object storage and does not reach your computer. One GiB means
reading one GiB from the bucket.

## 1. Find the storage

```bash
cld --profile work filesv2 admin inventory --kind users --search alex
```

Use `--kind groups` for groups and `--kind machines` for machine accounts. The
address of a storage is `cloud/users/<name>`, `cloud/groups/<name>` or
`cloud/machines/<account-id>`.

**Check:** the storage is listed once and its status is `existing`.

## 2. Save it while people still work

```bash
cld --profile work filesv2 admin files get cloud/users/alex:/ ./trial/alex --recursive
```

This is a trial. It shows how long the save takes and which files cause trouble,
and nobody has to stop working.

The folder then holds:

- `files/`, the tree as it is in the storage
- `list.jsonl`, with path, size and SHA-256 of every file and with every folder,
  also the empty ones

**Check:** the command ends without an error. If it lists entries under
**Missing**, solve them now. See [Missing files](#missing-files).

## 3. Stop changes

Tell the people who use the storage. From here until the upload has finished,
they cannot open their files in Cloud. Then retire the storage:

```bash
cld --profile work filesv2 admin directories retire cloud/users/alex --yes
```

Files no longer shows the storage to its owner, and nobody can change it through
Cloud. Its files and its record stay, and you can still save it. If people also
reach the directory on the file server in another way, stop that as well.

**Check:** the inventory shows the status `retired`.

## 4. Save it again

```bash
cld --profile work filesv2 admin files get cloud/users/alex:/ ./save/alex --recursive
```

Use a new, empty folder, because the command never overwrites a local file. This
save is the one you upload.

**Check:** the command ends without an error and names no missing entry. Compare
the number of files with the trial. Then keep the folder as it is: do not open,
rename or sort files in it.

## 5. Send new storage to the bucket

Open the Files administration, select **Settings**, and set **New storage** to
**Object storage**. Read
[Before new storage goes to the bucket](/en/docs/operations/object-store#before-new-storage-goes-to-the-bucket)
first. The setting applies to every storage that Files creates from now on. It
moves nothing.

**Check:** the settings page shows **Object storage** after you save.

## 6. Upload

```bash
cld --profile work filesv2 admin files put ./save/alex cloud/users/alex:/ --recursive
```

The command works in this order:

1. It compares the folder with `list.jsonl`. If a file is missing, changed or not
   in the list, it names the file, ends, and has sent nothing.
2. It creates the new storage for the same account, because the old one is
   retired.
3. It uploads the files, four at a time. It skips a file that is already there
   with the same content.
4. It has Cloud read every uploaded file back and compares the content with the
   list.

**Check:** the last line is "Every file and folder of the list is in the storage
with the same content." and the command ends without an error.

Then sign in as the owner or ask them to look. In the Files administration, the
storage now shows **Object storage**, and the history shows the uploads with your
name.

From now on `cloud/users/alex` means the new storage. The old directory stays on
the file server under the path that the inventory showed in step 1. Remove it
there when you no longer need it. Cloud does not delete it.

## 7. Restore what did not move

- Ask people to mark favorites and to create shares and public links again.
- For a machine storage, grant the permissions on its paths again under
  **Storages > Machines** in the Files administration.

Automatic creation never replaces a retired storage. Only this upload does.

## Stop and continue

Press Ctrl-C to stop either command, and run the same command again to continue.
It skips finished files and continues a large upload where it stopped. A lost
connection works the same way.

A save without `list.jsonl` is not finished. The upload refuses such a folder.

## Missing files

A command that could not handle every entry goes on with the rest, names each
entry with the reason, and ends with an error. For scripts, add `--json`:
`missing` holds the entries of a save and `problems` those of an upload, always
sorted by path.

| The command says | What to do |
| --- | --- |
| It changed while it was saved | Save again after step 3 |
| This computer takes the name for the same as another one | Rename one of the two files in the storage, or save to a Linux disk |
| This computer cannot store the name | Rename the file in the storage, or save to a Linux disk |
| The folder already holds a different file | Save into a new, empty folder |
| The path is too long for this storage | Shorten the names of the folders above it in the storage, then save again. Object storage takes paths up to about 1,300 bytes; an umlaut has two |
| This file is larger than this Cloud allows | Raise **Maximum object size (bytes)** and run the same upload again |
| The storage holds a different file here | Look at both files. Run the upload with `--replace` to replace all such files; on object storage the old content becomes a version |
| Its content differs from the list | Somebody changed the save. Save again into a new folder |
| Missing in the save | The save was not complete. Repair the save, then upload again |
| The file server or Cloud reports an error | Look at the file on the file server, for example its permissions, and run the same command again |

To change something in a retired storage, change it on the file server, because
Files no longer opens it for its owner.

Do not remove the old directory while an entry is named as missing.

## Refusals of the upload

- **The retired directory still stands where the new one would go.** New storage
  still goes to the file server. Do step 5, or move the old directory away on the
  file server. A machine storage always goes to the file server.
- **The list is incomplete or damaged.** Somebody cut off or edited
  `list.jsonl`. Save again into a new folder.
- **Files under freeipa/ belong to Linux identities.** The administration cannot
  upload there.
