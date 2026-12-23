---
title: Accounts
navTitle: Accounts
section: Platform
order: 310
description: Check which groups you belong to, manage membership, and review account requests.
tags: [accounts, groups, access]
updated: 2026-12-13
---

# Accounts

Start with the [user guide](/en/apps/accounts/guide#use-accounts) to find your
groups and see who manages them. Use [Automation](/en/apps/accounts/automation)
to look up a group from the terminal or search from another app.

## Understand the Accounts model

| Who you are | What you can do |
| --- | --- |
| Full account holder | Browse groups, see their members and managers, and check your own memberships |
| Group manager | Add and remove members in the groups you manage |
| Administrator | Create accounts and groups, appoint managers, approve or deny requests, review API keys, and trace changes |

Guests cannot open Accounts. A group can contain other groups. You can inherit
access through a group even if your name is missing from its direct members.

## How Accounts fits Cloud

Cloud stores local accounts and groups. Changes to FreeIPA accounts and groups
go to FreeIPA. Each app decides which resources a person or group can use.

Administrators choose the available [account types](/en/docs/operations/account-categories)
under **Administration → Sign-in & security → Sign-in**. The Accounts dashboard
links to **Operations** for maintenance.

## Related developer documentation

See the [HTTP reference](/en/apps/accounts/api) for request and response schemas.
Read about [request identity](/en/docs/identity/authentication),
[resource authorization](/en/docs/identity/authorization), and
[resource API keys](/en/docs/identity/resource-api-keys).

## Deployment requirements

Operators can find prerequisites and functional checks in
[Deployment requirements](/en/docs/operations/deployment-requirements)
and directory setup in [FreeIPA](/en/docs/operations/freeipa).
