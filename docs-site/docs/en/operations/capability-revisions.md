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
- Paused Code shows "Paused: approval revoked" in Administration › Code. Its
  owner resumes it, or activates a new version, to approve the new meaning.
- Each pause has an audit event, `mandate.capability_revision.pause` or
  `code.capability_revision.pause`, with the application, the operation, and
  its revision.
- Later starts and other replicas find the revision applied and change nothing.
  Mandates and Code approved after the upgrade stay active.

## Roll back across a revision

Starting an earlier application version that declares a lower revision lowers
the stored revision and logs a warning. The next start of the newer version
pauses again, including mandates and Code approved while the earlier version
ran.

A release from before capability revisions does not lower anything. After a
rollback to such a release, pause the mandates and Code that were approved in
the meantime and name the operation by hand before you roll forward again.

## Grids

Grids declares revision 2 for `base.search`, which the old Grids used for its
own bases. Mandates and Code that name `grids.base.search` pause at the first
start of the new Grids.
