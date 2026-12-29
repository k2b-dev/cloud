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
| Filegate: its folders and its state folder | Files of people, groups, and machines. You have it if you connected it. **Without it** you lose these files. Without the state folder, saved links to files break. |
| ClickHouse | Measurements in Pulse. You have it if you connected it. **Without it** you lose the measurements. |
| Valkey | Caches, counters, and sign-ins in progress. Every installation has it. **Without it** you lose nothing you need. It can start empty. |

The containers of Cloud hold nothing to save. An app of another vendor can use
these stores too, or have one of its own.

## Make a backup

1. Run `cld admin maintenance on --quiesce`. It closes Cloud and stops
   background work. Wait until `cld admin maintenance status` counts every app
   as quiet.
2. Stop the containers of Cloud, the gateway included. Also stop everything else
   that writes to the folders of Filegate, such as SSH or NFS.
3. Copy every store in the table with its own backup method. While nothing
   writes, the order does not matter.
4. Save the keys and settings in a different place from the data. Note the time
   and the release of Cloud.
5. Start Cloud and run `cld admin maintenance off`.

## Restore a backup

1. Keep the public address closed for everyone but you, and Cloud stopped.
2. Put back the keys and settings, with the same release of Cloud.
3. Restore every store from the same backup. Never mix two backups. Start with an
   empty Valkey.
4. Start Core. When it is ready, start the other apps, and the gateway last. If
   maintenance is still on, run `cld admin maintenance off`.
5. Sign in. Open a note, a file, and a table in Grids. Edit the note and reload
   it.
6. Open the public address.

Without maintenance, a restored Cloud fetches and sends mail and runs its
schedules at once. Mail that waited when you made the backup can go out a second
time.

The project has not yet tested a complete restore in this order. Try it on
another server before you need it, and block the connections of that server to
the outside first.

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
[object store](/en/docs/operations/object-store#back-up-and-restore-with-the-database)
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
- Filegate: [what its copy has to keep](/en/docs/reference/deprecations-and-migrations#files-supports-filegate-7),
  such as owners and extended attributes.
- [Maintenance mode](/en/docs/operations/maintenance-mode#quiet-background-work-stage-ruhe):
  what the quiet stage stops.

The snapshots that Notebooks can write to a bucket are exports. Cloud cannot
restore from them. Accounts in FreeIPA and mail on the server of the provider
need a backup there.
