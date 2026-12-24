---
title: Automate Core
navTitle: Automation
section: Platform
order: 302
description: Check the account behind a CLI profile, inspect Cloud settings and target Core Actions.
tags: [core, automation, cli, capabilities]
updated: 2026-12-13
---

# Automate Core

## Inspect Core from the terminal

Use the `account` plugin for your own account. Replace `work` with a signed-in
Cloud CLI profile. If the plugin is missing, run
`cld --profile work plugins install account`.

```bash
cld --profile work --json account whoami
cld --profile work account help
```

Compare `uid` in the first result with the username on `/me`. Check
`provider` and `roles` before using the profile in a script. If the username
differs, choose the correct profile before making changes.

## Inspect apps and legal pages

You need the administrator role and the `admin` plugin. Install it if needed
with `cld --profile work plugins install admin`.

```bash
cld --profile work --json admin apps list
cld --profile work admin legal list
cld --profile work --json admin legal get terms
cld --profile work admin help
```

These commands show registered apps and their health, the source of each
legal page, the terms configuration, and available commands. For changes,
`admin legal set` publishes local Markdown or an external URL.
`admin legal reset <document> --yes` resets the entire document to its defaults.

To refresh announcements, administrators can call
`DELETE /api/admin/core/announcements/cache`. The route and service both
check administrator access. See the [Core HTTP reference](/en/apps/core/api)
and [CLI administration](/en/docs/operations/cli-administration).

## Capability action targets

For an Action on an existing resource, pass its reference as the target.
Chat tools and MCP expose the target as a single field.

| Action | Target type | Chat or MCP field | Omit from `input` |
| --- | --- | --- | --- |
| Skill Actions except `ai.skill.create` | `core.ai.skill` | `ai.skill` | `skillId` |
| `ai.chat.send` | `core.ai.chat` | `ai.chat` | `chatId` |

Skill creation has no resource target. Reference paths and grant IDs select
entries within the targeted Skill. Queries keep their own inputs and access
checks. Scheduled chat routine Actions are no longer available.
See [Capabilities](/en/docs/platform/capabilities).
