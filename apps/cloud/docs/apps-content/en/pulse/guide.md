---
title: Read measurements in Pulse
navTitle: User guide
section: Operations
order: 421
description: Find recent values, investigate missing data, and rerun SQL in the current session.
tags: [pulse, telemetry, metrics, guide, sql]
updated: 2026-12-21
---

# Read measurements in Pulse

## Read recent values

With read access to a base, you can check its ten latest metric samples
from the last hour. This uses one SQL run and changes no data.

1. Open **Pulse** from the app menu. Under **Bases**, select the base you want.
2. On **Sources**, check **Last input**. For this example, look for a source
   that sends metrics or a Prometheus endpoint with recent input.
3. Choose **SQL**. Enter the query below and choose **Run** or press
   **Ctrl+Enter** (**⌘+Enter** on Mac).

```sql
SELECT s.ts, m.metric, s.value, m.unit, m.dimensions
FROM samples AS s
JOIN series AS m ON m.series_id = s.series_id
WHERE s.ts >= now() - INTERVAL 1 HOUR
ORDER BY s.ts DESC, s.series_id
LIMIT 10
```

Read the first row in **Result** for the newest timestamp, metric name,
value, and unit. Dimensions tell you which readings belong together, for
example those from the same host. The query looks across the whole base.

**No rows?** Try `INTERVAL 1 DAY`. For a base that receives events or states,
run one of these queries instead.

```sql
SELECT ts, kind FROM events ORDER BY ts DESC, id LIMIT 10
```

```sql
SELECT state_key, value, updated_at FROM states ORDER BY updated_at DESC LIMIT 10
```

An empty base needs a [source](#connect-a-source) before it has values to read.

## Open a base

Pulse opens the last base you used. If you lost access or deletion started,
it opens the most recently changed base you can read. Open Pulse from the app
menu if it is missing from the app bar.

- The sidebar and phone menu show the 50 most recently changed bases you can
  read plus the open base. For another base, follow its link or
  [find it from the terminal](/en/apps/pulse/automation#read-what-a-base-contains).
- On **No access**, choose **Copy link** and send it to someone who manages
  the base. Sharing a link grants no access.
- If you have no base, ask for access to an existing one. To start collecting
  your own data, choose **New base**, or **+** beside **Bases**. Your Cloud
  administrator can restrict creation. Wait for the new base to become active.

Old links to **Overview**, **Data**, or **Usage** open **Sources**. A former
dashboard link opens the base with a notice. Choose **Got it** to dismiss it.
Public dashboard links have expired. Use a [Code page](/en/apps/pulse/automation#show-pulse-data-on-a-page)
to share results with other readers.

## See what needs attention

Use the search icon to find a source by name. Press **Escape** in the search
field to clear it and see **Needs attention**. Pulse shows up to five
sources, failures before overdue deliveries, and up to 50 alerts. Critical
alerts come first, then warnings, failed checks, and missing data.

- **Open a source** to see its status and **What does not arrive** when
  something is wrong. The list shows 30 sources per page, refreshes every
  five seconds, and charts input by hour over the last 24 hours.
- **Open an alert** to inspect its SQL and parameters without running it.
  The row shows the condition, value when available, and when the problem
  began. **… → Adjust with Gustav** prepares an unsent draft. To change the
  rule, use [alert automation](/en/apps/pulse/automation#manage-alert-rules-and-source-expectations).
- **Check the date** before comparing totals. **Entries today** counts retained
  samples, events, and current state rows updated since midnight in the base
  time zone. Repeated reports of one state count once. Totals can lag by five
  minutes or be unavailable while the query queue is busy.

| What you see | What to check |
| --- | --- |
| **Stale** | Compare the newest data timestamp with **Expected data**. A sender can contact Pulse and still send old values. |
| Refused requests | Read the last failing field and time. Fix the sender and check that **Last input** advances. Unknown keys never count against a source. |
| A failed fetch | Check the endpoint, credentials, and last error. With edit access, choose **Fetch now** after the fix. |
| **Data store unreachable** | Read the reason and contact a Cloud administrator. Reads and writes stop. While visible, the page checks every 30 seconds and reloads the list when the store recovers. |
| **Pulse is not set up yet** | Ask a Cloud administrator to [connect the data store](/en/apps/pulse#connect-the-data-store). |

## Connect a source

You need edit access. On **Sources**, choose **New source** and pick who takes
the first step:

- **Your system sends** fits a server or script that reports by itself. Under
  **When does data arrive?**, choose how often you expect it, or
  **Irregularly**. Pulse then tells you when data is late. After **Add**, a
  base administrator opens the source and creates a separate service account under
  **Service accounts** for each
  [HTTP collector](/en/apps/pulse/automation#send-a-batch-with-http-ingest).
- **Pulse fetches** fits an address with metrics in Prometheus format. Enter the
  **Address**, choose the interval under **How often?**, and enter a **Key** if
  the address needs one. Then choose **Add**. If the dialog says **Not released**,
  the address is internal and needs
  [approval for this base](/en/apps/pulse/automation#scrape-prometheus-metrics).

The **Name** is optional, but it helps you find the source again. If Pulse
refuses the source, your entries stay in the dialog. If you are signed out,
choose **Sign in again**. The sign-in opens in a new tab; then return to the
dialog and choose **Add** once more.

Some settings are only in **Edit**, after the source exists:

- For a source that sends, choose **Other interval** or **Daily by a time** under
  **Expected data**. The time is in the base time zone.
- For a source that Pulse fetches, choose **Other interval** to enter your own
  number of seconds. To collect only some metrics, enter their names or a prefix such as
  `node_*` under **Only these metrics (empty = all)**.

Look for **Delivers** and a recent **Last input**. If the initial fetch fails,
open the new source and correct its settings. If Pulse lost the response to
**Add**, choose **Check sources** before trying again. The source may exist.

Use **Edit → Expected data** to change a sender's schedule. **Last input**
highlights delays longer than two intervals. Pulse marks a scraped source
stale after three scrape intervals. A fresh timestamp alone cannot tell you
whether every entry arrived. Removing a source ends its service accounts and leaves its
historical measurements in the base.

## Query one base with SQL

Run a separate query for each base. You can read `samples`, `series`,
`rollups` (hourly values), `events`, `states`, and `sources`. Internal tables,
credentials, sensitive event fields, and payloads stay private.

To narrow the first query to one metric, add `AND m.metric = :metric` before
`ORDER BY`. Enter a name from your result in the `:metric` field below the
editor. Leave the quotes out. See [Bind parameters](/en/apps/pulse/automation#bind-parameters)
for dates, durations, and time zones.

- While a query runs, the timer includes waiting and network time. The editor and parameters stay locked. **Cancel**, Ctrl+Enter or Cmd+Enter stops the request.
  An error leaves your SQL and values in place. Editing clears the old result.
- For a chart, return a time column and numbers, then sort by time. Pulse
  uses the first date or time column, up to eight numeric series, and the first
  480 rows in the order returned. Inspect a point for its time and UTC offset.
  The axis uses the column's time zone or UTC. Dates alone show no time.
- For a large table, choose **Show 100 more rows**. At 10,000 rows there may
  be more. Narrow the period or aggregate the data if you hit a size, memory,
  or time limit. If the hourly quota runs out, you can still edit the draft.
  Wait for the displayed reset time before running it again. If usage fails
  to reload, choose **Try again** to refresh the limits.

### Console URLs and Assistant drafts

Open `/app/pulse/:baseId/sql`. **Tables** lists the nine public read views
and their column types. Search by table or field and select a field to insert
it at the cursor. Opening the list does not run SQL. Drag the divider to adjust
its width. On a small screen, use **Tables and history** above the editor.

**History** holds up to 20 runs in memory while this console is open. It includes
failed and cancelled attempts that reached the client transport. Selecting one
loads its SQL and parameters without running it. Reloading clears the list.

The current draft survives reload. The URL includes SQL and parameter values
if the link fits in 4,000 characters after percent encoding. Anyone with the
link can read those values, so keep secrets out of queries. Longer drafts
stay in the current tab's history entry. To share them, copy the SQL and
parameter values separately. Result rows never enter URLs or browser history.

**Ask AI** opens an unsent draft with your SQL, parameter values, and base
reference. It loads the `cloud-pulse` skill and the `sql.run`, `base.read`,
and `source.list` tools. Review the draft before sending. If the Assistant
fails to open, your query stays in the editor.

## Bases and administration

| Base access | What you can do |
| --- | --- |
| Read (`read`) | Inspect sources, settings, usage and alerts. Run SQL. |
| Edit (`write`) | All read permissions plus changes to sources, telemetry submissions and alert rules. |
| Manage (`admin`) | All edit permissions plus control over members, service accounts, settings, retention, clearing, and deletion. |

### Base settings

Open **…** and choose the settings entry for your base, such as **Settings
for Operations**. Readers can see whom to contact. Only base administrators
can change these settings.

- **General** sets the name, description, icon, color, and time zone. The
  six-character identifier stays fixed. New bases inherit Cloud's time zone.
  The color choices are gray, blue, green, amber, and red.
- **Members** controls access. Give a colleague read access to share a report.
- **Retention** offers presets and exact values. Before shortening a period,
  review the cutoff, affected rows, and estimated bytes. If another admin
  changed the settings, review the new preview. Shorter sensitive retention
  clears fields and keeps the events. See [retention periods and cleanup](/en/apps/pulse/automation#retention-and-complete-metric-hours).
- **Usage and limits** shows measured storage, SQL usage, and the query
  profile. The ingestion rate is a limit. This view does not measure live
  input or total series. A missing measurement is unknown. Only Cloud
  administrators can [change quotas and profiles](/en/apps/pulse/automation#quotas-storage-and-outages).

### Clear or delete a base

Check the base name and identifier before opening **Clear and delete**.
**Clear telemetry** discards measurements but keeps the base, sources,
service accounts, settings, and access. Senders can start filling it again. Deleting the base
ends its service accounts, those of its sources, and database read access, then
removes the database.

Both operations run in the background. Base administrators can follow up to
20 deletions under **Being deleted**. Others get a 404 for a deleting base.
Open pages check progress every five seconds. If the status is unknown,
**Retry** checks again. After five failed attempts, **Retry** restarts the
failed operation. A Cloud administrator can also retry it under **Bases**.
For blocked writes after a restore, [check the backups](/en/apps/pulse/automation#recover-after-a-restore)
before discarding data.
