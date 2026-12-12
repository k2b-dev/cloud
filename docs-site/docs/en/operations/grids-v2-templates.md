---
title: Grids v2 template installation
navTitle: Grids template installation
section: Operations
order: 552
description: Publication, time budgets and cleanup when creating a Grids v2 base from a template.
tags: [grids, templates]
updated: 2026-12-07
---

# Grids v2 template installation

The v2 create-base API accepts an optional template and example-data choice.
Invoice-template installation has one 30-second deadline across schema,
settings and example writes. It publishes the manager grant only after all
steps succeed, rechecking that the account may still create a base.

Failed installations are removed. The existing orphan sweep also collects
installations stopped before publication after its two-minute grace. Operators
need no additional worker or setting. A failed creation can be retried normally.
See [Grids v2 base templates](/en/docs/reference/grids-v2-templates).

The receipt template now carries inactive Code for DATEV export alongside its
schema. It uses the existing owner-bound installation and retry notice. There is
no additional service or setting. A manager must configure the page audience,
grant the Code account Read access to the base, approve and activate it.
Exports do not modify receipts or finalize batches. Archived source stays with
the base and is installed for the imported base's new owner; importing grants no
Code access or activation. See the [receipt template](/en/docs/reference/grids-v2-templates#receipt-capture-template)
for the accounting inputs, limits and duplicate-import warning.
