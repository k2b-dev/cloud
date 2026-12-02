---
title: In-app Help removal
navTitle: In-app Help removal
section: Operations
order: 1128
description: Update applications when upgrading to the release that removes in-app Help.
tags: [operations, migration, applications]
updated: 2026-11-30
---

# In-app Help removal

In-app Help has been removed. Application authors, including third-party authors, must remove `help` from `defineApp()` and `app.start()`, remove `defineHelp()` imports, and remove Help readers and `Layout.help` props before rebuilding against this release. The Help panel, article APIs, and Assistant and MCP Help tools are no longer available. Old central Help links redirect to the application's navigation destination, or its administration destination for administrators; unavailable destinations return 404. Old `/app/<id>/help` links now return 404. Operators should rebuild and deploy affected applications with the upgraded platform. The unused `help.corpora` and `help.documents` tables stay in existing databases for now. Older pages may still send `help` in panel context; Assistant ignores that context until those applications are rebuilt. Gustav continues to use application Skills for guidance.
