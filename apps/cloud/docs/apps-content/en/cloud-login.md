---
title: Cloud Login
navTitle: Cloud Login
section: Companion apps
order: 500
description: Approve sign-ins and individual Actions for accounts on several Clouds from one device.
tags: [authentication, pwa, devices]
updated: 2026-12-13
---

# Cloud Login

Cloud Login runs separately from the Clouds you use. Each account gets its
own device key. You can use a browser or install the app on your phone.

Start at `/me/security` on your Cloud. Under **Paired devices**, choose
**Install app** to find the address your administrator configured. Use the
[project-hosted Cloud Login](https://cloud-login.pwa.k2b.dev) only if that
address matches.

## Choose a guide

- [Connect your first account](/en/apps/cloud-login/guide#start-using-it)
  and review requests on your phone.
- [Install on Android](/en/apps/cloud-login/guide#install-on-android) or
  [turn on notifications](/en/apps/cloud-login/guide#get-notified).
- [Remove a lost device](/en/docs/accounts/devices#review-or-remove-a-device)
  or [set up app sign-in for a Cloud](/en/docs/accounts/app-sign-in).

## Deployment requirements

Operators can [host Cloud Login](/en/docs/operations/cloud-login) at a
stable HTTPS address. It uses Cloud's public app approval SDK and shared
UI components. It needs no central account server.
