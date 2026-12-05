---
title: Monitor Grids transfers
navTitle: Grids transfers
section: Operations
order: 546
description: Interpret import progress and stable failure codes in Grids transfer jobs.
tags: [grids, import, export]
updated: 2026-12-05
---

# Monitor Grids transfers

Transfer clients can read active record counts and search progress from the
import checks. Retained jobs from earlier versions may have no counters;
display an unknown count rather than zero.

Failure codes are a finite enum. A mismatched stored list sum reports
`sum_mismatch`, and missing or inconsistent upload chunks report
`upload_incomplete`; both previously used `import`. Unknown historical errors
report `transfer_failed`. Diagnostic messages remain in server logs.

See [Grids v2 transfers](/en/docs/reference/grids-transfers) for the complete
check fields, failure codes and retry behaviour.
