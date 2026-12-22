---
title: Grids
navTitle: Grids
section: Work
order: 140
description: Keep structured records in shared bases with tables, views, validation, and recoverable drafts.
tags: [grids, tables, records]
updated: 2026-12-13
---

# Grids

Track invoices, contacts, inventory, projects, or bookings in a base of tables.
Use saved table, tile, and calendar views to work with the same records.
Everyone with access to a base can read all its tables; use separate bases
when the audience changes.

Start with the [user guide](/en/apps/grids/guide#start-a-base) to create a sample
base and save your first change. Use [Automation](/en/apps/grids/automation)
for the CLI, capabilities, and feat/code.

## Choose how to start

Choose **Empty base** for your own fields or use a template:

| Template | Start with |
| --- | --- |
| **Invoices** | Customers, invoice lines, payments, and dunning status |
| **Receipt capture** | Receipts, attachments, VAT lines, and approvers |
| **Contacts and deals** | Companies, people, deals, and activities |
| **Inventory** | Items, movements, and loans |
| **Project planning** | Projects, tasks, and dependencies |
| **Appointment planning** | Resources and bookings protected against overlap |

**With sample data** adds invented records to try. Template updates apply to
new bases; existing bases keep their configuration. Some templates also supply
inactive Code. See [template details](/en/docs/reference/grids-v2-templates).

## Understand a base

A base owns its tables, attachments, history, and number sequences. It can be
exported as one SQLite file or restored as a whole. A view changes how records
appear, without making another copy or changing access.

Tables can validate values, enforce unique keys, and prevent overlapping
bookings. Finalization assigns a number and permanently locks a record;
corrections use a reversal or counter-entry. Drafts can go to trash and be restored.

This version replaced the old Grids. Old bases, forms, documents, published
apps, and workflows were not migrated; see [Grids cutover](/en/docs/operations/grids-cutover).

## Related reference

Use the [HTTP reference](/en/apps/grids/api) for request schemas and the
[automation guide](/en/apps/grids/automation) for CLI examples and concurrency
rules. Further contracts cover [SQL](/en/docs/reference/grids-v2-sql),
[trash](/en/docs/reference/grids-trash), [retention](/en/docs/reference/grids-retention),
[attachments](/en/docs/reference/grids-base-files),
[table identity](/en/docs/reference/grids-table-incarnations), and
[events](/en/docs/reference/grids-events).

## Settings and deployment

Operators can find prerequisites, integrations, configuration, and functional
checks in [Deployment requirements](/en/docs/operations/deployment-requirements).
Grids uses RSQL; the SQL console needs RSQL 1.4.0 or later. Storage planning is
covered in [attachment budgets](/en/docs/operations/grids-base-files) and
[trash operations](/en/docs/operations/grids-trash).
