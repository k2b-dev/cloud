---
title: Core
navTitle: Core
section: Platform
order: 300
description: Sign in, check your account and manage how Cloud apps reach you.
tags: [core, accounts, administration]
updated: 2026-12-13
---

# Core

Open `/me` on your Cloud to check which account you are using. The
[user guide](/en/apps/core/guide) covers sign-in, devices, notifications,
and approvals. For the command line, see [Automation](/en/apps/core/automation).

## Understand the Core model

Your browser session identifies you across Cloud apps. Your profile,
sign-in methods, and notification preferences belong to your account.
Administrators use `/admin` for installation-wide settings, legal pages,
announcements, and links to individual apps' administration pages.

## How Core fits Cloud

Core handles sign-in and recovery, global search, and the page you see when
no app matches a URL. Each app controls access to its own records. For
example, administrators set sign-in policy in Core, manage individual users
in [Accounts](/en/apps/accounts), and manage clients in [OAuth](/en/apps/oauth).

## Related developer documentation

See the [Core HTTP reference](/en/apps/core/api),
[Request identity](/en/docs/identity/authentication),
[Application settings](/en/docs/platform/settings), and
[Notifications](/en/docs/platform/notifications).

## Deployment requirements

Operators can find Core's prerequisites and functional checks in
[Deployment requirements](/en/docs/operations/deployment-requirements).
