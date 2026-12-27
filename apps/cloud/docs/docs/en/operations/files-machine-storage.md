---
title: Operate machine file storage
navTitle: Machine file storage
section: Operations
order: 1250
description: Provision, preserve and recover independently owned Files storage for machine accounts.
tags: [operations, files, storage, service-accounts]
updated: 2026-12-27
---

# Operate machine file storage

Files supports independent Cloud storage for agents and standalone service
accounts. Configure the Cloud area in Files settings and connect Filegate, the
[default bucket](/en/docs/operations/object-store#files-storage-for-local-accounts),
or both. Then create a binding and explicit grants under **Storages → Machines**
in the Files administration. New machine storage goes to the same store as new
storage of people and groups. See
[Files machine storage](/en/docs/identity/files-machine-storage) for permissions
and API requests.

Storages use the path `machine-<account UUID>` under the configured Cloud homes
location in both stores. In Filegate this is a directory, and Filegate uses its
existing service execution identity, independently of local Linux identity
provisioning. This feature adds no operator UID range, account allocator or human
impersonation rule. Ownership claims survive account deletion and prevent path
reuse. The human account lifecycle scanner does not archive these storages.

Existing machine storage stays where it is when you change **New storage** or
connect a bucket. No setting moves it. An installation can hold machine storage
in both stores; the list in the administration and
`cld admin files machines list` show the store and the path of each one. While
Filegate holds machine storage, keep it connected: without its address, these
storages are unavailable, and those in the bucket keep working.

Back up the Files database together with the existing Filegate data and state, and
with the bucket if it holds storage of Files.
Machine ownership, exact storage bindings, path grants and upload reservations
are durable database state. Expiring transfer tickets contain encrypted lease
information of the store; preserve the existing Cloud secret encryption key when
restoring the database. A gateway or path change does not silently rebind a
machine's storage. Restore the recorded configuration before retrying a pending
operation, and reconcile a migration explicitly.

Machine transfers pass through Cloud so each new request can check account,
credential and grant state. API keys and OAuth client credentials keep their
captured expiry and scopes; retained transfer and editor capabilities also
check the live API key or OAuth client. Keep the normal gateway request cancellation and upload streaming
configuration. The transfer and session limits of the store still apply;
this feature adds no alternate storage quota policy. Machine accounts never get a
signed address of the bucket, so the bucket needs no address that they can reach. Already admitted streams
can finish after revocation; subsequent requests and upload publication are
denied.

FreeIPA machine access stays denied without a supported independently
provisioned machine Unix identity. Do not assign a human UID to work around
`identity_incomplete`. Machine Unix provisioning and authoritative UID ownership
must be agreed before implementing that integration.
