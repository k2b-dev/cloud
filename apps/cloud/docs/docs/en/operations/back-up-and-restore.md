---
title: Back up and restore Cloud
navTitle: Back up and restore
section: Operations
order: 1134
description: What belongs to a complete backup of Cloud, what is lost without each part, and the order of a backup and a restore.
tags: [operations, backup, restore, recovery, deployment]
updated: 2026-12-29
---

# Back up and restore Cloud

A complete backup holds every store in this table that your installation uses,
together with its keys, all from the same moment. Stop Cloud before you copy
them.

**Keep `APP_SECRET` safe. Nobody can repair its loss.** It encrypts the saved
settings, mailbox passwords, and access keys in the database. Without it, even a
complete backup gives you none of them back.

| Store | What is in it, when you have it, and what is lost without it |
| --- | --- |
| Keys and settings: `.env`, `secrets/`, your Compose and proxy files | `APP_SECRET`, `CLOUD_IDENTITY_KEY_ENCRYPTION_KEY`, passwords, app keys, and the release number. Every installation has them. **Without `APP_SECRET`** you lose what it encrypts. **Without the identity key**, Core does not become ready. App keys can be made again. |
| PostgreSQL | Accounts, permissions, settings, and the content of the built-in apps. Every installation has it. **Without it** you lose everything. |
| NATS JetStream, all streams | The last edits to notes and mail drafts, waiting jobs, and attachments of waiting system mail. Every installation has it. **Without it** you lose these edits and attachments, and Cloud stops saving new edits to existing notes and mail drafts. |
| Object storage, every bucket | Files kept there, attachments in Grids, contact photos, menu pictures, and Mail files after their move. You have it if you connected it. **Without it** you lose these files, because the database holds only their names. Previews can be made again. |
| RSQL | Tables and records of Grids, and databases of Code projects. You have it if you use one of the two. **Without it** you lose all of this. |
| Filegate: its folders and its state folder | Files of people, groups, and machines. You have it if you connected it. **Without it** you lose these files. **A file copy brings back only the files.** Links that were saved to them and their earlier versions are lost, even if you copy the state folder too. |
| ClickHouse | Measurements in Pulse. You have it if you connected it. **Without it** you lose the measurements. |
| Valkey | Caches, counters, and sign-ins in progress. Every installation has it. **Without it** you lose nothing you need. It can start empty. |

The containers of Cloud hold nothing to save. An app of another vendor can use
these stores too, or have one of its own.

## Make a backup

1. Run `cld login`. This sign-in lasts 90 days. Then run
   `cld admin maintenance on --quiesce`. It closes Cloud and stops background
   work. Wait until `cld admin maintenance status` counts every app as quiet.
2. Stop the containers of Cloud, the gateway included, and everything else that
   writes to the folders of Filegate, such as SSH or NFS.
3. Copy every store in the table with its own backup method. While nothing
   writes, the order does not matter.
4. Save the keys and settings in a different place from the data. Add the whole
   folder `~/.config/cloud/cld`, with this sign-in and the `admin` commands.
   Note the time and the release of Cloud.
5. Start Cloud and run `cld admin maintenance off`.

## Restore a backup

1. Put back the keys and settings, and fetch the images of the same release of
   Cloud. Give Core a new `ADMIN_LOGIN_TOKEN` for step 7, because no sign-in
   link goes out by mail.
2. Restore every store, all from the same backup. Start with an empty Valkey.
3. Block the connections of the server to the outside, except to your stores,
   and to FreeIPA if people sign in with it. Core sends waiting system mail as
   soon as it starts. Keep the public address closed for everyone but you.
4. Start Core. When it is ready, start only OAuth and the gateway.
5. Put back the saved folder of `cld`. A newer sign-in does not work here. If the
   saved one has ended, sign in as in step 7, but without the first link, and run
   `cld login`. The start page says "Bad Gateway" until step 6.
6. Run `cld admin maintenance on --quiesce`, also if you made the backup in
   maintenance: that ends by itself after seven days. Start the other apps and
   wait until all are quiet.
7. Open the link from `cld admin maintenance bypass`. In the same browser, sign
   in with the token at `/auth/login?method=admin&redirectTo=/admin/people`. Your
   content belongs to your own account, so open it in the list. Choose
   **Create sign-in token**, copy the link, sign out, and open it. With FreeIPA,
   use your password instead. Then open a note, a file, and a table in Grids.
8. Run `cld admin maintenance off`. Edit the note and reload it. Take the token
   away from Core, allow the connections again, and open the public address.

From then on, Cloud fetches and sends mail and runs its schedules. Mail that
waited when you made the backup can go out a second time.

The project has not yet tested a complete restore in this order. Try it on
another server before you need it. Keep the connections of that server blocked,
or it fetches and sends mail beside your real Cloud.

## Why everything has to be from the same moment

The stores refer to each other, and no store knows the age of another one. Cloud
has no backup order that is proven to work while it runs.

| After the restore | What happens |
| --- | --- |
| NATS is empty or older than PostgreSQL | People can edit their existing notes and mail drafts, but Cloud does not save the new text. It takes the edits for old ones. Cloud has no repair for this. |
| The object storage is older than PostgreSQL | Newer files are listed but do not open. |
| The object storage is newer than PostgreSQL | Files without an entry stay and use space. Files deleted since the backup can be missing. |
| RSQL is older than PostgreSQL | Newer bases do not open. Grids later deletes attachments that no restored record names. |
| ClickHouse does not match PostgreSQL | Pulse [accepts no measurements](/en/docs/operations/deployment-services#provide-clickhouse-for-pulse) until an administrator checks it. |

Files, Mail, and contact photos keep deleted files in the object storage for a
while, so for them a bucket copy can be a little newer. The page about the
[object store](/en/docs/operations/object-store#keep-deleted-objects-for-a-restore)
says how long. The other stores need the stop.

## More about each store

- Keys: [the encryption key](/en/docs/data/secrets-and-persistent-state#keep-the-encryption-key-stable),
  [identity keys](/en/docs/operations/identity-key-operations),
  [app keys](/en/docs/operations/app-keys#rotate-or-recover-a-key), and the
  [push key of Cloud Login](/en/docs/operations/cloud-login).
- PostgreSQL: if you use BM25 ranking, the server you restore into needs
  [the same library](/en/docs/operations/deployment-upgrades#restore-a-backup-without-the-library).
  Cloud Login can use a database of its own.
- Object storage: [move Mail files](/en/docs/operations/mail-object-storage) and
  [attachments in Grids](/en/docs/operations/grids-base-files).
- RSQL: [databases of Code projects](/en/docs/operations/code-storage#bound-code-database-storage).
- Filegate: [what its copy has to keep](/en/apps/filesv2/automation#check-root-capabilities-and-transfers),
  and why links and versions are lost.
- [Maintenance mode](/en/docs/operations/maintenance-mode#quiet-background-work-stage-ruhe):
  what the quiet stage stops.

The snapshots that Notebooks can write to a bucket are exports. Cloud cannot
restore from them. Accounts in FreeIPA and mail on the server of the provider
need a backup there.
