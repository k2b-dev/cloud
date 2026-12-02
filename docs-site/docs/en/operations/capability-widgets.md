---
title: Capability widgets
navTitle: Capability widgets
section: Operations
order: 1260
description: Dashboard widgets can be declared by capability Queries without operator migration.
tags: [operations, dashboard, capabilities]
updated: 2026-12-02
---

# Capability widgets

Capability Query manifests can now include a `widget` field containing tile
sizes, a default size, a suggestion flag and normalized settings. Core
discovers these Queries alongside older widget handlers and renders their
answer views on the dashboard.

Operators need no configuration change or data migration. Existing dashboard
boards and older handlers continue to work. Application authors can adopt
[capability widgets](/en/docs/platform/dashboard-widgets) as they update their
applications; the next breaking release will remove older widget handlers.

An answer can name its tile and add a short note to it. Only a tile receives
them, so results for every other caller, and for an older Core, stay as they are.
