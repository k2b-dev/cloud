---
title: Find the app behind a route
navTitle: User guide
section: Operations
order: 401
description: Trace a failing request from the route table to an app, a job or a storage warning.
tags: [gateway, operations, observability, admin]
updated: 2026-12-22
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

## Read older entries

Scroll down to load the next batch. Bookmark a detail to keep the filters
and open the batch that contains the entry.

- In **Logs**, live updates pause while you read older entries. Choose
  **Newest entries** to return to the top and resume updates if they were on.
- In **Runs**, select a kind of work to see its complete history. The overview
  groups only the latest entries of each kind. **Per minute** shows counts.
- In **Workflows**, a plus sign after a count means more rows are available.
  If a bookmarked page no longer has entries, the first page opens.
- In **Capabilities**, selecting a call highlights it even when several calls
  belong to the same request.
- In **Notifications**, opening a message loads the body. Closing it returns
  you to the matching rows.
- In **Sync**, the oldest failed messages come first. Removing an earlier
  message keeps your place in the stream.
- In **NATS**, streams and consumers load separately. A partial inventory
  can omit either one.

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
