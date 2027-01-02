---
title: Files machine storage
navTitle: Files machine storage
section: Identity and access
order: 354
description: Give service accounts of the organization independent storage and explicit path permissions, and see which accounts can use Files.
tags: [identity, files, service-accounts, authorization]
updated: 2027-01-02
---

# Files machine storage

See [Who may do what](/en/docs/identity/access-model) for the access model.

Service accounts of the organization can own Cloud storage independently of
people. Ownership reserves a storage binding; it does not grant access. An
administrator grants named principals access to that binding and a relative
file or folder path.

## What each account can use

The owner of a service account and the rights it uses decide what it gets in Files:

| Account | What it can use |
| --- | --- |
| Uses the rights of a person, such as a personal API key | The personal folder, folders of groups, storages, templates, favorites and recent files of the person. Through a capability it cannot read the file history |
| Owned by the organization | The storages, folders and templates shared with it. It can also own a storage |
| Of a [shared agent](/en/docs/identity/service-accounts#the-account-of-a-shared-agent) | The storages, folders and templates shared with it, with **Read** or **Read and write** |
| Managed by Core for Code | The storages and folders shared with it, with **View** or **Edit**, and the templates shared with it |
| Owned by a person, with [rights of its own](/en/docs/identity/service-accounts#an-account-of-a-person-with-rights-of-its-own) | Nothing |
| Owned by any other object, or with which an app itself signs in | Nothing |

An account of a person with rights of its own gets neither the folder of its person nor the folder of a group.
It gets its access from somebody who manages the target, and nobody manages a storage as a person: the
administration does. So nobody can add such an account to a storage or a template, and the search for a machine
storage does not offer it.

A person and the programs with all rights of this person share their favorites and recent files. They can also
repeat each other's uploads: the same request with the same idempotency key stays one upload and creates one file.
This holds when both requests use the HTTP API, or both use the same capability. One request over HTTP and one
through a capability are two uploads.

Files does not compare the content. If the upload is finished, a repeated request gets the first result and the
file stays as it is. The same key with another path or size gets `409`.

## Create storage and grant access

In **Administration → Files → Storages → Machines**, select **Machine storage**,
choose a service account, then select **Create storage**. Files creates a
separate directory under the configured Cloud homes location using its existing
Filegate service identity. Machine storage and its human grantees do not require
local Linux identity provisioning. It neither allocates a Unix UID nor uses the
machine account creator's Unix identity.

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
A read-only credential of a person's program cannot write or share either.

Administrative OAuth clients need the `admin` scope to create storage or change its access.

The administration API lives under `/api/filesv2/admin/machine-storage`:

- `GET /` lists a page; pass the returned `next` as `after`.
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
For a service account of the organization, revocation still requires an
administration-scoped credential. A read or write credential cannot administer
links. Human and personal delegated callers keep their owner cleanup access.

## Transfers and revocation

Transfers from machine storage return expiring Cloud URLs. Each download, archive request,
upload segment, session status or renewal request checks the account and its
current storage grant. Upload publication checks them again. Disabling an
account or removing its grant denies the next request, including requests made
with an already issued transfer URL. A revoked public link also denies its
issued transfer URLs.

A transfer can take longer than the call that began it, also when Cloud passed this call on from another
application. A link to a machine storage works until the transfer expires. For a service account, and for work
under a mandate, it also ends with what allowed the call:

| The call came through | The link ends early when |
| --- | --- |
| An API key | The key ends or is removed |
| An OAuth client that signs in as its service account | The sign-in ends, or the client is removed |
| A mandate, such as the work of Code | The mandate ends, is paused or is changed |

If an older Core does not pass on when the sign-in of such an OAuth client ends, the link ends with the call, after 30 seconds.

The same holds for an archive and for a document that is open in the office editor. An upload that an Action
streams to a machine storage asks the same before each part and before it creates the file.

In a machine storage, the same checks apply to the links of a key with all rights
of a person. In every folder, they apply to a document that a service account has
open and to an archive that Cloud builds for it from object storage. They fail when
the key was removed or has ended, when the account or its person is disabled, or
when the account lost its access. The answer is then `403` with the code
`key_ended`. For a link or an archive, a message says that the key no longer works
here. An open document gets only the code. The answer names neither the account
nor the storage. A request that signs in with the ended key itself, such as one for a new
link, gets `401` without a reason. To go on, sign in with a key that works and
request a new link. For an upload, send the same request with the same idempotency key:
it continues an upload that is still open. That works with another key of
the same account, and with every key of the same person that has all their rights.

Visitors of a public link do not learn that a key ended.

A request already admitted can finish. Transfer expiry controls admission;
it does not interrupt a response already streaming. Filegate continues to enforce
path confinement, file and archive limits, session deadlines and segment sizes.
Cancellation of the client request cancels the upstream transfer.

Public links owned by machines resolve that machine's current authority.
They do not use the person who created the machine account. A public link needs
the creator's current sharing permission in addition to the read or write
permission its operation needs.

### Links outside a machine storage

In the folder of a person or a group, Files checks the account, its key and its
access when it issues a link. Nothing checks them again when somebody uses the
link, so it works until it expires, also after the key has ended:

| Link | Valid for |
| --- | --- |
| Download of a file or of an older version | 60 seconds |
| Upload | 300 seconds |
| Archive from Filegate | 300 seconds |

A program needs a key that works to get a new link and to finish an upload. An
upload that is not finished creates no file.

## Recover from unavailable storage

If provisioning fails, check the Filegate connection and retry **Create storage**
with the same owner. Files resumes its existing directory operation rather than
assigning the path to another account. A changed gateway or storage location
requires the operator to restore or reconcile that binding before access resumes.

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
accounts of the organization stay in the path grants above. Level changes and removal apply at once,
like every storage grant.

The section offers **Add service account**, and the picker also
accepts an exact Code handle. Both use the shared platform lookup with
the `filesv2.storage` resource and its `storage.read` reader, which requires the
same live Cloud-administrator authority as the storage share editor. The reader
returns an administration link and grants no storage access. Managed storage
and template share lists show Code accounts with their title snapshots.
