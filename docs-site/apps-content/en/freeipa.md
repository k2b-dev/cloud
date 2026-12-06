---
title: FreeIPA
navTitle: FreeIPA
section: Operations
order: 410
description: Administer FreeIPA hosts, hostgroups, mirrored membership, and synchronization in the FreeIPA application.
tags: [freeipa, hosts, hostgroups, operations]
updated: 2026-12-06
---

# FreeIPA

The FreeIPA application, formerly Hosts (`ipa-hosts`), manages what Cloud
mirrors from FreeIPA. Today it holds the **Hosts** page at `/admin/freeipa`;
the earlier `/admin/ipa-hosts` pages redirect there. Accounts and groups
still synchronize through Core until a later release moves them here.

Hosts presents a local mirror of FreeIPA hosts and hostgroups. Administrators
can review directory membership, write selected changes back to FreeIPA, and
synchronize the mirror on demand or on a schedule.

## Use Hosts

- Find a host or hostgroup without browsing the directory manually.
- Review mirrored hosts that do not belong to any hostgroup.
- Update host metadata such as description, locality, location, or MAC
  addresses.
- Add or remove hostgroup membership and maintain hostgroup descriptions.
- Run a synchronization or change its recurring cron schedule.

FreeIPA remains the source of truth. If a record is missing or a value reverts,
first determine whether the directory write failed or the local mirror needs a
successful synchronization.

When FreeIPA rejects a host-group addition or removal for a host, the API returns
the entry error as HTTP 400 and keeps that relationship unchanged in its list.
The screen names the groups whose additions failed. A rejection of the whole
request keeps its mapped status. For hosts and groups already in Cloud's list,
repeating an addition for an existing membership or a removal for an absent one
succeeds and brings the membership list into agreement with FreeIPA.

## Understand the Hosts model

| Resource | Responsibility |
| --- | --- |
| Host | Mirrored FreeIPA machine record and editable directory metadata |
| Hostgroup | FreeIPA group containing hosts and optional nested hostgroups |
| Membership | Directory relationship between a host and a hostgroup |
| Local mirror | Read model used by the Hosts interface and searches |
| Sync schedule | Five-field cron expression controlling recurring mirror refreshes |

An ungrouped host is a mirrored host with no hostgroup membership. The app
surfaces these records because they usually need an administrator decision.

## How Hosts fits Cloud

The FreeIPA application owns the host mirror, admin UI, CLI module, synchronization job,
and FreeIPA adapter. FreeIPA owns the authoritative host and hostgroup records.
It uses the connection that Core configures under **FreeIPA**. Cloud supplies
administrator identity, settings, scheduled work, widgets, API
publication, and audit events for write actions.

## Related developer documentation

Developers can read [FreeIPA operations](/en/docs/operations/freeipa),
[Audit events](/en/docs/platform/audit-events), and
[Application settings](/en/docs/platform/settings) for the shared contracts
the app adopts.

## Inspect Hosts from the terminal

The native module uses the same administrator API as the web interface. Start
with read commands before changing directory state:

```bash
cld freeipa hosts list --json
cld freeipa groups list --json
```

Run `cld freeipa help` for the available areas. Run
`cld freeipa <area> <command> --help` before a write, membership change, or
sync action; mutations require the same administrator access and confirmation
rules as the supported CLI command.

## Deployment requirements

See [Deployment requirements](/en/docs/operations/deployment-requirements) for
this app’s startup prerequisites, optional integrations, configuration and
functional checks.
