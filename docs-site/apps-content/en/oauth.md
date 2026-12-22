---
title: OAuth
navTitle: OAuth
section: Platform
order: 320
description: Decide whether to approve an external app and check who may use it.
tags: [oauth, oidc, identity]
updated: 2026-12-13
---

# OAuth

When an app asks to use your Cloud account,
[check the sign-in request](/en/apps/oauth/guide) before you approve it.
Administrators can [inspect an existing client](/en/apps/oauth/automation)
or [register an integration](/en/apps/oauth/guide#register-a-client).

## Understand the OAuth model

A client identifies one integration in one environment. Its redirect and
logout URLs determine where the browser may return. Scopes limit the data
it can request. The audience identifies the intended recipient of a token.
A service account can provide a machine identity for unattended work.

## How OAuth fits Cloud

OAuth 2.0 authorizes access. OpenID Connect lets the app identify the person
who signed in. Each Cloud app still checks what that person or service
account may do with its records.

## Related developer documentation

See [OAuth clients and flows](/en/docs/identity/oauth),
[request identity](/en/docs/identity/authentication) and
[resource authorization](/en/docs/identity/authorization).

## Deployment requirements

See [deployment requirements](/en/docs/operations/deployment-requirements)
for sign-in prerequisites and checks.
