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

Transfer clients can read user-table and active record counts and search
progress from the import checks. `readable.tables` includes empty user tables;
internal tables, audit entries and trash snapshots are excluded from the
counts. Retained jobs may have no counters, or a record count without a table
count; display an unknown count rather than zero.

Failure codes are a finite enum. A mismatched stored list sum reports
`sum_mismatch`, and missing or inconsistent upload chunks report
`upload_incomplete`; both previously used `import`. Unknown historical errors
report `transfer_failed`. Diagnostic messages remain in server logs.

See [Grids v2 transfers](/en/docs/reference/grids-transfers) for the complete
check fields, failure codes and retry behaviour.
