---
title: Files machine storage
navTitle: Files machine storage
section: Identity and access
order: 354
description: Give agents and standalone service accounts independent storage and explicit path permissions.
tags: [identity, files, service-accounts, authorization]
updated: 2026-12-27
---

# Files machine storage

See [Who may do what](/en/docs/identity/access-model) for the access model.

Agents and standalone service accounts can own Cloud storage independently of
people. Ownership reserves a storage binding; it does not grant access. An
administrator grants named principals access to that binding and a relative
file or folder path.

## Create storage and grant access

In **Administration → Files → Storages → Machines**, select **Machine storage**,
choose an agent or standalone service account, then select **Create storage**.
Files creates it where new storage of people and groups goes: in Filegate or in
the default bucket. See
[Files storage for local accounts](/en/docs/operations/object-store#files-storage-for-local-accounts).
An installation that has only a bucket needs no Filegate. In Filegate, the
storage is a separate directory under the configured Cloud homes location, and
Files uses its existing service identity there.

Machine storage and its human grantees do not require local Linux identity
provisioning in either store. Files allocates no Unix UID and does not use the
Unix identity of the person who created the machine account.

An account has one storage. It stays where it was created, also after an
administrator changes where new storage goes. The list shows the store and the
path of each storage: a storage in the bucket has `S3` in front of its path.

Open the storage row and add a named principal. An empty **Relative path** grants
access to the whole storage. A nonempty path includes that folder and its
descendants; it does not grant access to parent folders or similarly named
siblings. Use the exact path when addressing a narrower grant through the API
or capabilities. Copying a file into its current folder creates a new name and
requires write access to that folder.

| Permission | Allowed operations |
| --- | --- |
| Read | Browse, search, preview and download the granted path. |
| Read and write | Read, create, upload, rename, move and change file versions. |
| Read, write and share | Read and write, plus create public download links or upload inboxes. |

Cloud administrators manage storage grants. Removing the last grant is allowed:
this deliberately leaves the storage inaccessible until an administrator grants
access again. The durable binding continues to name its machine owner after the
account is deleted; it is not assigned to another account.

The lower of the current path grant and credential scope applies. Files
recognizes `read`, `write`, `admin`, `filesv2:read`, `filesv2:write`,
`filesv2:admin` and `filesv2:*`. A scope never creates a grant. Resource-bound
accounts do not acquire machine storage through an unrelated application binding.

Administrative OAuth clients need the `admin` scope to create storage or change its access.

The administration API lives under `/api/filesv2/admin/machine-storage`:

- `GET /` lists a page; pass the returned `next` as `after`. Each item names its
  `backend` (`filegate` or `s3`) and its `path`.
- `POST /` accepts `ownerId` and `area: "cloud"`, and creates no grant.
- `GET /:id/grants` lists a page of the binding's named path grants; pass `next` as `after` to continue.
  `accounts=code` lists only Code service accounts and `accounts=other` everyone
  else, so each list pages on its own.
- `POST /:id/grants` accepts `principal`, `path` and `permission` (`read`,
  `write` or `admin`).
- `DELETE /:id/grants/:accessId` revokes that exact grant.

Granting the same principal and path again updates its permission and returns
the same grant ID. Retrying a request does not leave a second grant behind.

Use the returned `baseId` with the existing Files API, file providers and
capabilities. Template permissions are independent: a machine needs a template
read grant and a destination storage write grant to create a file from a template.

Share owners can revoke their own links after their storage grant is removed.
For a standalone service account or agent, revocation still requires an
administration-scoped credential. A read or write credential cannot administer
links. Human and personal delegated callers keep their owner cleanup access.

## Transfers and revocation

Transfers from machine storage return expiring Cloud URLs. Each download, archive request,
upload segment, session status or renewal request checks the account and its
current storage grant. Upload publication checks them again. Disabling an
account or removing its grant denies the next request, including requests made
with an already issued transfer URL. A revoked public link also denies its
issued transfer URLs. This is the same in both stores: Cloud never gives a
machine account a signed address of the bucket, because such an address would
work until it expires.

A request already admitted can finish. Transfer expiry controls admission;
it does not interrupt a response already streaming. The store of the storage sets
the file and archive limits, session deadlines and segment sizes. Cancellation of
the client request cancels the upstream transfer.

Public links owned by machines resolve that machine's current authority.
They do not use the person who created the machine account. A public link needs
the creator's current sharing permission in addition to the read or write
permission its operation needs.

## Recover from unavailable storage

If provisioning fails, check the connection to the store and retry **Create
storage** with the same owner. Files continues the operation that it started and
does not assign the path to another account. The retry stays in the store of the
first try. Without Filegate and without a bucket, Files answers `not_configured`.

A changed Filegate address or storage location requires the operator to restore
or reconcile the bindings in Filegate before access resumes. Storage in the
bucket does not depend on the Filegate address.

FreeIPA storage requires an independently provisioned machine Unix identity
and explicit Unix rights. Cloud currently has no supported machine Unix
provisioning contract; Files returns `identity_incomplete` for a machine
FreeIPA binding. Granting Cloud access does not change Unix rights or provision
an identity. Operators must establish that contract before enabling machine
FreeIPA access.

Files records the acting machine, storage binding and request ID for changes.
Authorization audit entries use a path hash and depth. File contents and transfer
bearer URLs do not belong in audit metadata.

Code service accounts have their own **Service accounts** section, as in every
share dialog: the title with its count, one row per grant with the account's
description, its level and the path (for example "Service account of a mailbox ·
may edit · reports"), the level menu with View and Edit, and Remove. View grants
`read` and Edit grants `write`; a Code account never gets `admin`, so the
permission chosen above stops at Edit when it adds one. People, groups, and
agents stay in the path grants above. Level changes and removal apply at once,
like every storage grant.

The section offers **Add service account**, and the picker also
accepts an exact Code handle. Both use the shared platform lookup with
the `filesv2.storage` resource and its `storage.read` reader, which requires the
same live Cloud-administrator authority as the storage share editor. The reader
returns an administration link and grants no storage access. Managed storage
and template share lists show Code accounts with their title snapshots.
