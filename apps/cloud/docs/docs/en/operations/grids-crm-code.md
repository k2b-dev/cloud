---
title: CRM template Code
navTitle: CRM template Code
section: Operations
order: 557
description: Enable a bounded pipeline report with explicit Code and visitor access.
tags: [grids, templates, code]
updated: 2026-12-07
---

# CRM template Code

New CRM bases save an inactive, owner-bound Code project with a pipeline report.
The manager configures its group, grants the Code account Read access to the
base, obtains approval and activates it. The audience starts empty. Visitors
also need Read access to the base, because this page shows shared deals.
Creation and archive import grant no access and activate no Code. Existing
bases retain their saved source; this change performs no migration.

The report reads at most 50 deals per request, with a phase filter and paging.
Monetary totals and phase summaries describe the current page, while the
matching count describes every matching deal. The page is read-only and sends
nothing. Revoking the Code account’s base grant stops later queries.
Unexpected failures answer 500 under the
[HTML status contract](/en/docs/operations/code-checker#html-error-responses-and-run-counts).
No extra service, setting or worker is needed.

See [Contacts and deals template](/en/docs/reference/grids-v2-templates#contacts-and-deals-template)
for setup and scope.
