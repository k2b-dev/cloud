---
title: Capability revisions pause mandates
navTitle: Capability revisions
section: Operations
order: 1263
description: What operators see when an application reuses a capability ID with a new meaning.
tags: [operations, capabilities, mandates, upgrades]
updated: 2026-12-09
---

# Capability revisions pause mandates

An application can reuse a capability ID with a new meaning by declaring a
[revision](/en/docs/platform/capabilities#reuse-a-local-id-with-a-new-meaning).
At the first start of that application version, Cloud pauses every active
mandate that names the operation. The application then registers as usual.

## What changes at the upgrade

- Core creates the table `auth.capability_revisions` in its migration. Upgrade
  Core before or with the applications, as usual. An application that declares
  a revision does not start until this table exists.
- Routines, automations, and other background work whose mandate is paused
  stop with "Mandate is not active". A person resumes the mandate to approve the
  new meaning; administrators see the paused mandates in
  `GET /api/admin/identity/mandates`.
- Each paused mandate has an audit event
  `mandate.capability_revision.pause` with the application, the operation, and
  its revision.
- Later starts and other replicas find the revision applied and change nothing.
  Mandates created after the upgrade stay active.

## Grids

Grids declares revision 2 for `base.search`, which the old Grids used for its
own bases. Mandates that name `grids.base.search` pause at the first start of
the new Grids.
