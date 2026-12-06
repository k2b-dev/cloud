---
title: In-app Help removal
navTitle: In-app Help removal
section: Operations
order: 1128
description: Update applications after in-app Help removal and prepare for cleanup of its unused schema.
tags: [operations, migration, applications]
updated: 2026-12-06
---

# In-app Help removal

In-app Help was removed in `cloud-v0.87.0`. Application authors, including third-party authors, must remove `help` from `defineApp()` and `app.start()`, remove `defineHelp()` imports, and remove Help readers and `Layout.help` props before rebuilding. Operators should rebuild and deploy affected applications with the upgraded platform.

The Help panel, article APIs, and Assistant and MCP Help tools are no longer available. Old central Help links redirect to the application's navigation destination, or its administration destination for administrators; unavailable destinations return 404. Old `/app/<id>/help` links return 404. Older pages may still send `help` in panel context; Assistant ignores that context until those applications are rebuilt. Gustav continues to use application Skills for guidance.

## Remove the unused catalog

The release containing the `remove-help-schema` Core setup step permanently removes `help.corpora`, `help.documents`, their indexes and constraints, and the empty `help` schema. The one-release retention period after `cloud-v0.87.0` has elapsed. These tables contain derived articles, not user data. No manual SQL or configuration change is needed; fresh installations and later restarts skip the cleanup when the schema is absent.

Before upgrading, keep your normal database backup and ensure no application from before the Help removal still runs against this database. Restoring those older versions requires the pre-upgrade backup if their Help catalog is needed.

Cleanup runs in one transaction without `CASCADE`. Unexpected objects inside `help`, or external dependencies on its tables, stop setup and roll back the cleanup. Inspect the reported dependency before retrying Core; do not broaden the drop to other schemas. Lock waits use the standard migration limit of two seconds per attempt with up to eight attempts. If setup exhausts those attempts, resolve the reported blocker and restart Core. The operator-installed `pg_textsearch` extension stays installed.
