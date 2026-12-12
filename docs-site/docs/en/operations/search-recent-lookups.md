---
title: Recently opened search lookup upgrade
navTitle: Recent search lookup upgrade
section: Operations
order: 1262
description: Roll out per-resource search tags and storage lookup audits.
tags: [operations, upgrades, search, capabilities, audit]
updated: 2026-12-06
---

# Recently opened search lookup upgrade

Update Core before the application images that return the optional resource
view `tag`. Older application images still work with the updated Core. No
configuration or database migration is needed for this search change.

Files lookup access writes one `files.storage.read` event per storage in the
bounded request. Each event names its storage target and contains hashed
paths with their individual outcomes. A partially readable batch is `denied`,
with `checked` and `readable` counts; readable results still appear. Audit
readers should inspect those counts and the path decisions when investigating
a mixed outcome. Plain paths are not stored in these events.
