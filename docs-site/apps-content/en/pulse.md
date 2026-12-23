---
title: Pulse
navTitle: Pulse
section: Operations
order: 420
description: Check whether data is arriving, read measurements, and get alerts when values cross a threshold.
tags: [pulse, telemetry, metrics]
updated: 2026-12-13
---

# Pulse

A Pulse base brings together measurements from related sources. Everyone with
read access can query the whole base. Use separate bases for different
audiences or retention periods.

| I want to | Start here |
| --- | --- |
| See the latest measurements | [Read recent values in the user guide](/en/apps/pulse/guide#read-recent-values) |
| Find out why a source went quiet | [Check source status](/en/apps/pulse/guide#see-what-needs-attention) |
| Send data from a service | [Send a batch with HTTP ingest](/en/apps/pulse/automation#send-a-batch-with-http-ingest) |
| Collect data from an endpoint | [Scrape Prometheus metrics](/en/apps/pulse/automation#scrape-prometheus-metrics) |
| Alert the team or share a chart | [Set an alert](/en/apps/pulse/automation#manage-alert-rules-and-source-expectations) or [build a Code page](/en/apps/pulse/automation#show-pulse-data-on-a-page) |

## Choose what to record

Use a **metric** for a number you measure repeatedly, like queue depth.
Use an **event** for each occurrence, like a completed job. Use a **state**
for the latest known value, like whether a worker is online. Current states
remain available after their history expires.

A service can send all three kinds over HTTP. Pulse can also fetch metrics
from Prometheus endpoints. See [Automation](/en/apps/pulse/automation) for
CLI, SQL, and capability examples and the [HTTP reference](/en/apps/pulse/api)
for request and response schemas.

## Connect the data store

Pulse needs a dedicated, single-node ClickHouse instance (26.9 or newer)
with its own volume. Each base has its own database, read user, and restricted
views. Postgres holds the configuration and access rules.

1. As a Cloud administrator, open **Administration → App administration → Pulse**.
   **Data store** opens first.
2. Choose **Setup script** and have the ClickHouse administrator run the script.
3. Enter the service address and credentials. Choose **Check and connect**.
   Look for **Connected**. Pulse checks the version, permissions, and query
   profiles before saving. A failed check leaves the previous connection intact.

Until setup succeeds, users see **Pulse is not set up yet** and data requests
return `503 PULSE_STORE_NOT_CONFIGURED`. Administration and other apps remain
available.

## Deployment requirements

See [Deployment requirements](/en/docs/operations/deployment-requirements)
for Cloud prerequisites and [Provide ClickHouse for Pulse](/en/docs/operations/deployment-requirements#provide-clickhouse-for-pulse)
for sizing and backups. Before upgrading an older installation, read
[Pulse requires ClickHouse and starts empty](/en/docs/reference/deprecations-and-migrations#pulse-requires-clickhouse-and-starts-empty).
