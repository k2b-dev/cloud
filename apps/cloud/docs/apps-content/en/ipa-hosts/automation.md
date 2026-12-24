---
title: Automate Hosts
navTitle: Automation
section: Operations
order: 412
description: Read FreeIPA host records and the sync schedule from the CLI and handle membership errors.
tags: [freeipa, hosts, hostgroups, automation, cli]
updated: 2026-12-13
---

# Automate Hosts

Use an administrator profile for the CLI or the
[HTTP API](/en/apps/ipa-hosts/api). Hosts publishes no Cloud capabilities.

## Inspect Hosts from the terminal

Replace `work` with your [Cloud CLI](/en/docs/operations/cli-administration)
profile. Install the plugin if needed. The list commands read the mirror.

```bash
cld --profile work plugins install ipa-hosts
cld --profile work ipa-hosts hosts list --search lab --json
cld --profile work ipa-hosts groups list --json
cld --profile work ipa-hosts sync status --json
```

Replace `lab` with part of a hostname in your directory. The lists return
`hosts` or `hostgroups` and `pagination`. If `pagination.has_next` is true,
pass the next `--page` with the same filters. Each page holds up to 100 records.

Copy the exact `fqdn` from the host list in place of `lab01.example.org`.

```bash
cld --profile work ipa-hosts hosts get lab01.example.org --json
```

Check `memberofHostgroup` for group names. An empty array means the mirror
shows no membership. Compare it with the group's `hosts` list before making
a change.

## Check the schedule and last sync

`sync status` returns the configured `cron` and `timezone`. To verify that a
run finished, check [the sync logs in Hosts](/en/apps/ipa-hosts/guide#check-a-missing-host-or-an-old-value).
A successful `sync run --yes` submits a refresh. Cloud skips the run when
FreeIPA is disabled. A configuration error can still cause the run to fail.

Use `cld --profile work ipa-hosts help` to find commands and the command's
`--help` to check the arguments. Changing the schedule and adding a
membership take effect without a confirmation flag. Removing a membership,
deleting a host or group, and starting a manual sync require `--yes`.

## Handle membership errors

- HTTP 400 for an individual FreeIPA rejection leaves that membership
  unchanged in the mirror. Check the entry error before retrying. If FreeIPA
  rejects the entire request, the API keeps the status mapped for that error.
- HTTP 500 with `DIRECTORY_ACCEPTED` means FreeIPA added the host but Cloud
  could not record the change. Wait for a sync or repeat the same addition,
  then read the host again.

For a host and group already in the mirror, adding an existing membership or
removing an absent one succeeds and updates the local record to match FreeIPA.
