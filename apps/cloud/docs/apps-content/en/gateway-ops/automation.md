---
title: Check gateway traffic and health
navTitle: Automation
section: Operations
order: 402
description: List routes with errors, interpret gateway counters and configure operator alerts.
tags: [gateway, operations, observability, admin]
updated: 2026-12-13
---

# Check gateway traffic and health

## Inspect Gateway Ops from the terminal

Use your administrator [Cloud CLI](/en/docs/operations/cli-administration)
profile in place of `work`.

```bash
cld --profile work --json admin status
cld --profile work --json admin routes list --range 24h --errors --sort errors
```

The first command reports health. The second lists active routes that
recorded errors in the last day. In each entry under `items`, use
`prefix` and `appId` to identify the owner. Compare `errors` and `slow`
with the total request `count`.

To include routes with no errors, omit `--errors`. Use `--search /api`
to narrow the results by prefix, or `--app spaces` to check one app.
For the same window in the browser, [open Routes](/en/apps/gateway-ops/guide#use-gateway-ops).

## Monitor app health

For an administrator integration, use `health` for platform health and
`app-status.summary` or `app-status.detail` for
[app status](/en/docs/platform/app-status).

Health webhooks deliver changes to a public HTTP target by default.
They never follow redirects. Operators can allow specific internal targets
with `GATEWAY_OPS_WEBHOOK_ALLOWED_TARGETS` in the Gateway Ops container.

## Configure NATS cluster diagnostics

Open **Administration → Observability → NATS → Diagnostics access**.
Choose the system account format and enter the matching credentials in
**System access**. The CA field accepts PEM certificates. Changes apply
to the next connection. An empty server list disables cluster diagnostics.

See [NATS diagnostics access](/en/docs/operations/nats-operations#give-gateway-ops-access-to-diagnostics)
for permissions and migration from the old `NATS_ADMIN_*` settings.
