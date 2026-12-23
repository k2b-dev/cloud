---
title: Capability widgets
navTitle: Capability widgets
section: Operations
order: 1260
description: Dashboard widgets can be declared by capability Queries without operator migration.
tags: [operations, dashboard, capabilities]
updated: 2026-12-13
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

An answer can name its tile, give it a sign and add a short note to it. Only a
tile receives them, so results for every other caller, and for an older Core,
stay as they are.

Built-in widgets move to Queries one app at a time. A moved tile keeps its key,
size and place on every board, also on one saved before sizes existed. A
dashboard that was already open asks for a reload in a moved tile. Update Core
with the app: a Core from before capability widgets does not find the moved
tile. Notebooks' recent notes, the current weather, Venue's today, Spaces' today
and the platform health have moved; the endpoints
`/api/notebooks/widget/recent`, `/api/weather/widget/current`,
`/api/venue/widget/today`, `/api/spaces/widget/today` and
`/api/gateway/widget/health` are gone. The platform health stays visible to
administrators only.

## Forms in search and on the dashboard

Update Core, Dashboard and Assistant together when enabling interactive
forms. Search previews and dashboard widgets submit forms to
`POST /api/capabilities/v1/forms` on Core. Core keeps each issued form in
Valkey for up to 15 minutes and binds it to the session that received it.
If the entry expires or Valkey loses it, reopen the preview or refresh
the widget to get a new form. Gustav uses the form in the conversation.

No database migration or new environment variable is required.
