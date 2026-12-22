---
title: Find the app behind a route
navTitle: User guide
section: Operations
order: 401
description: Trace a failing request from the route table to an app, a job or a storage warning.
tags: [gateway, operations, observability, admin]
updated: 2026-12-13
---

# Find the app behind a route

## Use Gateway Ops

You need administrator access.

1. Open **Gateway → Routes** at `/admin/observability/gateway/routes`.
2. Choose **24 h**. In **Filter routes**, enter a prefix such as `/api`
   or an app ID.
3. Find the prefix that matches your request. Check the owning app,
   request count and errors for that window.
4. Open **Administration → Apps** to check whether the app is running.

If nothing matches, clear the filter and check the unmatched request
count. If traffic data is unavailable, you can still check route ownership.

## Follow an error

- In **Telemetry**, narrow the time range to the incident. Open a request
  and compare its time with the app's **Logs**.
- For background work, open **Jobs** or **Workflows** and check the run
  history. Use **Notifications** to check delivery.
- A failed query shows an error. Retry it before concluding there were
  no events.

Timestamps use your configured time zone unless a chart says UTC.
Gateway error percentages round to whole numbers. Telemetry shows one
decimal place.

**Clear** resets the filters. Telemetry keeps the time range, Jobs keeps
the source and Notifications keeps the current view. Changing filters
returns you to the first page.

## Read storage warnings

Amber notices flag warnings and red notices flag critical findings.
Check the title for the specific problem.

| Signal | How to interpret it |
| --- | --- |
| Postgres sessions | Check the oldest transaction and active query. Unavailable sessions or indexes mean the query failed. |
| Tables and indexes | Row counts are estimates. Scans and deadlocks accumulate since the last statistics reset. A sequential scan alone cannot tell you whether an index is missing. |
| Connections | Counts include other databases on the same server. Under transaction pooling, sessions represent shared backends. Check PgBouncer separately for waiting clients and pool limits. |
| Valkey prefixes | The view samples keys. A missing prefix may still exist. |

## Remove an offline app

If the app should still run, investigate its deployment first. Removing
an offline app in **Administration → Apps** forgets its registration and
stops its offline audit. It leaves the deployment untouched.
