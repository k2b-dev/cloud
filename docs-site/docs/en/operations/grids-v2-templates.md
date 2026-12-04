---
title: Grids v2 template installation
navTitle: Grids template installation
section: Operations
order: 552
description: Publication, time budgets and cleanup when creating a Grids v2 base from a template.
tags: [grids, templates]
updated: 2026-12-04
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
