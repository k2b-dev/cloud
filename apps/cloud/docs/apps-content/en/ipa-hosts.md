---
title: Hosts
navTitle: Hosts
section: Operations
order: 410
description: Find FreeIPA machines without a host group and check when Cloud last refreshed the list.
tags: [freeipa, hosts, hostgroups, operations]
updated: 2026-12-13
---

# Hosts

Only Cloud administrators can open Hosts or use its API. Managing a group in
[Accounts](/en/apps/accounts) gives no access to machines.

Start with the [user guide](/en/apps/ipa-hosts/guide#use-hosts) to check a
machine's group membership. Use [Automation](/en/apps/ipa-hosts/automation)
to inspect the same records and the sync schedule from the terminal.

## Understand the Hosts model

A host is a machine registered in FreeIPA. A host group can contain machines
and other host groups. A machine can belong to several groups. **Without a
group** shows machines with no recorded membership in Cloud's local copy.

## How Hosts fits Cloud

Hosts reads from a local mirror. A scheduled or manual sync refreshes it from
FreeIPA. Edits to a host, its membership, or a group go straight to FreeIPA.
Cloud records these changes in the audit log. The **IPA hosts** widget shows
whether any mirrored hosts lack a group.

## Related developer documentation

See the [HTTP reference](/en/apps/ipa-hosts/api) for operations and schemas,
[Audit events](/en/docs/platform/audit-events) for change history, and
[Application settings](/en/docs/platform/settings) for configuration.

## Deployment requirements

Operators can find prerequisites and functional checks in
[Deployment requirements](/en/docs/operations/deployment-requirements).
Check [FreeIPA operations](/en/docs/operations/freeipa) for directory setup.
