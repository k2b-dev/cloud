---
title: Files
navTitle: Files
section: Work
order: 150
description: Keep files in personal or shared storage, edit documents, and exchange files with people outside Cloud.
tags: [files, storage, freeipa, filegate]
updated: 2026-12-23
---

# Files

Use personal and group storage to exchange files and work on documents with
your team. **Personal** is your home directory; shared storage
uses the group's name. Your current storage access applies to every action.

Start with the [user guide](/en/apps/filesv2/guide#upload-and-download-your-first-file)
to create a folder, upload a file, and download it again. Use
[Automation](/en/apps/filesv2/automation) for CLI commands, capabilities, and
administration, or the [HTTP reference](/en/apps/filesv2/api) for exact requests.

## Choose a starting point

| Open | To |
| --- | --- |
| **Recent** | Return to favorites and files you recently opened, downloaded, or changed |
| A storage location | Browse folders, search names, and organize files |
| **Activity** | Find recorded changes and recover an earlier location |
| **Shares** | Manage your public download links and upload inboxes |
| **Trash** | Restore deleted entries from one storage location |

## Current scope

Files supports uploads, previews, versions, trash, public links,
upload inboxes, Markdown editing, and file templates. Office editing requires
Collabora Online. Available versions and conflict protection depend on the
storage root. A public download link shows current contents, including later
additions to a shared folder.

Files keeps the storage of Cloud accounts and groups in object storage or on a
Filegate server; your administrator connects them. You work with both in the
same way. The only difference is that you cannot copy directly from one to the
other: download the file and upload it at the destination.

Cloud storage uses Cloud access rules. FreeIPA storage also enforces your Unix
permissions. [Stable references](/en/apps/filesv2/automation#refer-to-files-and-folders)
follow renames and moves only on roots that report stable file IDs. Other
references keep their original path meaning.

## Deployment requirements

Operators can find Filegate and Collabora prerequisites, upgrade instructions,
and acceptance checks in
[Deployment requirements](/en/docs/operations/deployment-requirements).
[Files storage for local accounts](/en/docs/operations/object-store#files-storage-for-local-accounts)
explains when new storage goes to object storage and what to check before an
upgrade.
