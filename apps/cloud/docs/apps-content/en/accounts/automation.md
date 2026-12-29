---
title: Automate Accounts
navTitle: Automation
section: Platform
order: 312
description: Inspect group membership, search the directory with a capability, and check account changes from the CLI.
tags: [accounts, groups, automation, cli, capabilities]
updated: 2026-12-13
---

# Automate Accounts

## Inspect Accounts from the terminal

Use a full account. Replace `work` with your
[Cloud CLI](/en/docs/operations/cli-administration) profile. Install the plugin if needed.

```bash
cld --profile work plugins install accounts
cld --profile work accounts groups list --scope member --json
cld --profile work accounts groups list --scope managed --json
```

The first list shows your memberships. The second shows the groups you manage.
Use `--scope all --search Editors` to find a group outside those lists.
Replace `Editors` below with its exact name or ID.

```bash
cld --profile work accounts groups members list Editors --json
cld --profile work accounts groups members list Editors --recursive --json
```

The second call includes nested members. Check `relation.direct` before
removing a membership. If `pagination.has_next` is true, request the next `--page`
with the same filters. Group managers can change members in their own groups.
Only administrators can change managers.

## Search with a capability

Use the `capabilities` plugin with a full user account. The `accounts.search`
Query rejects a resource `scope`. This example returns up to ten matches
with links you can open.

```bash
cld --profile work --json capabilities query accounts search \
  --input '{"query":"Editors","tags":[],"limit":10}'
```

Users and group managers see groups. Administrators can also find people and
service accounts. Accounts publishes no Actions. For changes, use the CLI
or the [HTTP reference](/en/apps/accounts/api).

## Inspect an account as an administrator

Replace `alice` with the person's UID. The `admin` plugin provides the Linux
preview. It shows one page without changing any identities.

```bash
cld --profile work accounts users list --search alice --json
cld --profile work accounts users linux get alice --json
cld --profile work admin linux preview --json
cld --profile work accounts requests list --scope open --json
cld --profile work admin service-accounts keys list --status active --json
cld --profile work accounts audit list --days 30 --json
```

The service account command lists API keys with their accounts and owners. For notification batches, the
audit log records the administrator and batch ID on draft creation, draft
deletion, finalization, and retries of failed recipients. It omits message
content and recipient email addresses.

Run `cld --profile work accounts help` to find commands. Check the command's
`--help` for required fields and confirmation before writing.

## Handle an email conflict

A conflicting new or changed email returns HTTP 409.
[Check the existing accounts](/en/apps/accounts/guide#review-duplicate-email-addresses)
before retrying. Creating a FreeIPA account can promote a local one. An exact
stored email match takes precedence. Otherwise, a single local account must
match after trimming spaces and ignoring case. Promotion preserves the ID
and stored email spelling. Directory synchronization can still import
duplicates created in FreeIPA.
