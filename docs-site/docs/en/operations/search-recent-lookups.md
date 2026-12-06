---
title: Recently opened search lookup upgrade
section: Operations
description: Roll out per-resource search tags and storage lookup audits.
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
