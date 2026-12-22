---
title: Inspect OAuth clients
navTitle: Automation
section: Platform
order: 322
description: List clients, check a registration and choose the right flow for an integration.
tags: [oauth, oidc, identity]
updated: 2026-12-13
---

# Inspect OAuth clients

## Inspect OAuth clients from the terminal

Use an administrator's [Cloud CLI](/en/docs/operations/cli-administration)
profile in place of `work`. Replace `calendar` with part of the client name.

```bash
cld --profile work --json oauth clients list --search calendar --page 1 --per-page 50
cld --profile work --json oauth clients get CLIENT_ID
```

Use the client ID from the list for `CLIENT_ID`. Compare its registered
redirect URLs and allowed scopes with the integration's configuration.
The [client list operation](/en/apps/oauth/api?op=GET+%2Fadmin%2Fclients)
documents the filters and response. For changes, check
`cld --profile work oauth help` first.

## Choose a flow

| Who runs the integration? | Flow |
| --- | --- |
| A person using a browser | [Authorization code](/en/docs/identity/oauth#authorization-code-flow) |
| A person signing in on another device | [Device authorization](/en/docs/identity/oauth#device-authorization-flow) |
| A service acting on an application resource | [Client credentials](/en/docs/identity/oauth#client-credentials-flow) |

The API tab covers client administration. For sign-in endpoints and
scope settings, see [Configure an OAuth client](/en/docs/identity/oauth#configure-an-oauth-client).
