---
title: Gateway Ops
navTitle: Gateway
section: Operations
order: 400
description: Find the app behind a route and investigate errors, slow requests and failed jobs.
tags: [gateway, operations, observability, admin]
updated: 2026-12-13
---

# Gateway Ops

Administrators can [find the owner of a route](/en/apps/gateway-ops/guide),
[check traffic from the terminal](/en/apps/gateway-ops/automation)
or open **Administration → Apps** to check an app's current status.

## Understand the Gateway Ops model

The router table shows which app owns each prefix now. Traffic counters
cover the time window you select. A request can appear in that history
even after its app goes offline.

## How Gateway Ops fits Cloud

The gateway routes requests. Gateway Ops supplies traffic, errors and links
to [App status](/en/docs/platform/app-status). Each app reports its own
health and logs. Open **Administration → Apps** to check registration and
health, or **Gateway → Routes** to compare prefixes across apps.

## Related developer documentation

See [Observability](/en/docs/operations/observability),
[Application lifecycle](/en/docs/build/lifecycle) and
[Runtime configuration](/en/docs/operations/runtime-configuration).

## Deployment requirements

See [deployment requirements](/en/docs/operations/deployment-requirements)
for service connections and startup checks.
