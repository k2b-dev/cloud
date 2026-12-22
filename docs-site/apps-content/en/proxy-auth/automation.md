---
title: Connect a service to Traefik
navTitle: Automation
section: Platform
order: 332
description: Configure ForwardAuth for one route and check how it handles each access decision.
tags: [proxy-auth, forward-auth, traefik]
updated: 2026-12-13
---

# Connect a service to Traefik

## Connect a route

You need Cloud administrator access and control of the service's Traefik
configuration.

1. Open **Proxy Auth** and choose **New client**.
2. Enter a **Client name**, select **Allowed groups** and choose **Create**.
3. Copy **Address** under **Verify URL**. Follow **Traefik ForwardAuth setup**
   to set the ForwardAuth address on the service's router.
4. Open the protected service and check all three outcomes.

| Visitor | Expected result |
| --- | --- |
| Signed out | Cloud asks the visitor to sign in. |
| Member of an allowed group | Traefik forwards the request to the service. |
| Signed in outside all allowed groups | Cloud denies access. |

## Read the identity headers

If the service needs an identity, forward the response headers from
ForwardAuth. Use `X-Forwarded-User` for the Cloud username.
`X-Forwarded-Email` can be empty for a local account.
`X-Forwarded-Groups` lists direct and inherited groups separated by commas.

## Inspect the Proxy Auth API from the terminal

Use the [API Docs plugin](/en/apps/api-docs/automation) with your profile
in place of `work`.

```bash
cld --profile work --json api-docs operations proxy-auth --method GET
cld --profile work --json api-docs show proxy-auth GET /api/proxy-auth
```

These commands describe the [client list](/en/apps/proxy-auth/api?op=GET+%2F).
Reading the actual clients requires administrator access.
