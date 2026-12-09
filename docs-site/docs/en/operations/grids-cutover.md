---
title: Grids cutover
navTitle: Grids cutover
section: Operations
order: 1129
description: Prepare for the release in which the new Grids replaces the old Grids without migrating its data.
tags: [operations, migration, grids]
updated: 2026-12-08
---

# Grids cutover

In this release the new Grids, built on one SQLite database per base, replaces
the old Grids. It opens at `/app/grids` for everyone; the `grids.v2_preview`
setting is gone. The old Grids is switched off, and its data is not carried
over.

## Export before you upgrade

Old bases, tables, records, views, forms, documents, published apps and
workflows are not migrated. Before upgrading, ask the people who use them to
export what they want to keep with the old Grids' CSV and JSON exports and
document downloads. After the upgrade, the old data stays in the database but
no screen, API or command reads it any longer; a later release removes it.
Keep your normal database backup from before the upgrade.

## What people see after the upgrade

- `/app/grids` shows the new Grids. Addresses of the preview under
  `/app/grids/v2` redirect permanently to the same address under `/app/grids`.
- An address of an old base, its admin pages, a shared form or document under
  `/share/grids` and a published app under `/apps` show one page that says the
  address belongs to the old Grids and is no longer available, with status
  404.
- Requests to the old Grids API answer 404 with the error code
  `grids_v1_removed`. That covers these prefixes under `/api/grids` and every
  path below them: `/access`, `/admin` (except `/admin/settings` and `/admin/v2`), `/apps`,
  `/bases`, `/documents`, `/email-templates`, `/evidence-exports`, `/fields`,
  `/forms`, `/formulas`, `/gql`, `/html-template-fields`, `/records`,
  `/resolve`, `/tables`, `/templates`, `/views`, `/workflows`, `/workspace`
  and `/ws`. Any other unknown path gets an ordinary 404. The new API under
  `/api/grids/v2`, `/api/grids/admin/settings` and the administrators' base report
  under `/api/grids/admin/v2` are unchanged.
- `cld grids` offers only `cld grids v2 records`. The old schema, document and
  app commands are gone.
- Global search finds bases of the new Grids. Recent searches and links that
  point to the old Grids drop out quietly.

## Code and automations

Code linked to an old base has no owner any longer: its page and lists show
the base as not available, and event handlers on old bases are refused when
the Code is activated or resumed. Code made with the Grids preview must be
linked to its base again. Old workflows no longer run; their queued runs stay
unclaimed until the cleanup release removes them.

## Settings, notifications and monitoring

- The admin setting `grids.workflow_concurrency` is gone; a stored value is
  no longer read. The old Grids' workflow email notifications are gone too.
- Gateway health no longer reads the old Grids' processing view: the Grids
  signals "Grids processing needs intervention" and "Grids processing is
  delayed" are gone, and Grids health follows its request availability only.
- The Grids metrics group exports only the request availability metrics
  (`cloud_app_request_availability_ratio`, `cloud_app_request_fast_ratio`
  and `cloud_app_request_slo_observed_seconds` with `app_id="grids"`). The
  `cloud_grids_*` metrics of the old Grids' outbox, workflows, documents and
  queries are gone; remove alerts and dashboards that use them.
