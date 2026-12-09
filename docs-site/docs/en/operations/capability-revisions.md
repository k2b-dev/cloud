---
title: Capability revisions pause mandates and Code
navTitle: Capability revisions
section: Operations
order: 1263
description: What operators see when an application reuses a capability ID with a new meaning.
tags: [operations, capabilities, mandates, code, upgrades]
updated: 2026-12-09
---

# Capability revisions pause mandates and Code

An application can reuse a capability ID with a new meaning by declaring a
[revision](/en/docs/platform/capabilities#reuse-a-local-id-with-a-new-meaning).
At the first start of that application version, before it registers, Cloud
pauses every active mandate that names the operation and every active Code
whose approved version declares it.

## What changes at the upgrade

- Core creates the table `auth.capability_revisions` in its migration. Every
  application with capabilities reads it at start, so upgrade Core before or
  with the applications, as usual. Such an application does not start until
  the table exists.
- Routines, automations, and other background work whose mandate is paused
  stop with "Mandate is not active". The owning application resumes the
  mandate when a person confirms the new meaning, or it creates a new one.
  Administrators see the paused mandates in `GET /api/admin/identity/mandates`.
- Paused Code shows "Paused: approval revoked" in Administration › Code. An
  execution editor resumes it, or activates a new version, to approve the new
  meaning. An activation that was still running for a version declaring the
  operation is cancelled.
- Each pause or cancellation has an audit event,
  `mandate.capability_revision.pause`, `code.capability_revision.pause`, or
  `code.capability_revision.activation_cancel`, with the application, the
  operation, and its revision.
- Later starts and other replicas of the new version find the revision applied
  and change nothing. Mandates and Code approved after the upgrade stay active.

## Database grants

With separate database roles, start Core first and grant each application role
read access (replace `application_role`):

```sql
GRANT USAGE ON SCHEMA auth TO application_role;
GRANT SELECT ON auth.capability_revisions TO application_role;
```

An application that declares a revision also writes when the revision moves.
It pauses mandates and Code, cancels their events, and writes audit events.
Grant its role these rights as well:

```sql
GRANT INSERT, UPDATE, DELETE ON auth.capability_revisions TO application_role;
GRANT SELECT, UPDATE ON auth.mandates TO application_role;
GRANT USAGE ON SCHEMA code, events, audit TO application_role;
GRANT SELECT, UPDATE ON code.policy, code.codes, code.activations, code.databases TO application_role;
GRANT SELECT ON code.versions TO application_role;
GRANT SELECT, UPDATE ON events.app_subscriptions, events.app_deliveries TO application_role;
GRANT INSERT ON audit.events TO application_role;
```

`UPDATE` on `code.policy` is needed for its row lock, and `code.databases` for
Core's trigger that runs with the pause. Without the read grant, the
application does not start; without the others, the start that moves a
revision fails and changes nothing.

## Roll out with old and new replicas

Finish the rollout before people resume or approve again. While replicas of
both versions run, a restarting old replica lowers the revision, and the next
start of a new replica pauses again, also what was approved in between. An old
replica that keeps running after the first new one started can still serve
calls approved for the old meaning; those approvals are not paused later.

## Roll back across a revision

Starting an earlier application version that declares a lower revision lowers
the stored revision and logs a warning. The next start of the newer version
pauses again, including mandates and Code approved while the earlier version
ran.

A release from before capability revisions does not lower anything. After a
rollback to such a release, pause the mandates and Code that were approved in
the meantime and name the operation by hand before you roll forward again.

## Grids

Grids declares revision 2 for `base.read`, `base.search`, `record.read`,
`record.create`, and `record.update`, which the old Grids used for its own
bases and records. Mandates and Code that name one of these operations, for
example `grids.record.create`, pause at the first start of the new Grids.
