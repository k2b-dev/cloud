---
title: Spaces
navTitle: Spaces
section: Work
order: 130
description: Track tasks and deadlines on a board and plan events in a shared calendar.
tags: [spaces, tasks, calendar]
updated: 2026-12-13
---

# Spaces

Everyone with access to a Space can read its tasks, events, and discussions.
Create a separate Space when the audience changes.

Start with the [user guide](/en/apps/spaces/guide#create-a-project-board) to
create a board, assign yourself a task, and find it in **My work**. For scripts,
agents, and scheduled work, use [Automation](/en/apps/spaces/automation).

## Choose a view

Switch views to look at the same items. A view does not copy work or change
access.

| View | Use it to |
| --- | --- |
| **List** | Scan tasks and open their details or discussion |
| **Table** | Compare deadlines, priorities, and assignees |
| **Kanban** | Move work through status columns |
| **Calendar** | Plan events and see task deadlines, from a single day to a year, or as a list |

**My work** brings together your work across readable Spaces. **For me** shows
open tasks assigned to you. **Today** and **Upcoming** group work by date.
You can pin a Space to keep it near the top of navigation.

## Understand the Spaces model

A task can have a deadline. An event has a start and end and can repeat. Both can
have a description, assignees, tags, comments, and links to other resources.

| Part | What it means for your work |
| --- | --- |
| Space | One access boundary for its items, workflow, and settings |
| Status | A workflow column. Moving an item to a done column completes it |
| Checklist | Small steps within a task, without separate dates or assignees |
| Assignee | Someone responsible for the item. Assignment grants no access |
| Claim | One assignee is working on the task now, shown by **I'm on it** |
| Blocker | Another task in the same Space that must be completed first |

Use a separate task when a step needs its own owner or deadline. Use a
checklist for steps completed as part of one task.

## How Spaces fits Cloud

Link notes from [Notebooks](/en/apps/notebooks), entries from
[Files](/en/apps/filesv2), and other Cloud resources to a task instead of
copying their content. GitHub issue and pull request links can show previews.
[Mail](/en/apps/mail) supplies invitation context and delivery drafts. Spaces
owns the event itself.

Cloud supplies accounts and sharing. **View** lets someone read, **Edit** lets
them change work, and **Manage** lets them control access and integrations.
The [user guide](/en/apps/spaces/guide#share-a-space) explains how to share a
Space and what each level permits.

## Related developer documentation

Use [Spaces automation](/en/apps/spaces/automation) for CLI and capability
examples, or the [HTTP reference](/en/apps/spaces/api) for request schemas.
Application authors can read about
[resource authorization](/en/docs/identity/authorization) and
[capabilities](/en/docs/platform/capabilities).

## Deployment requirements

Operators can find prerequisites, integrations, and functional checks in
[Deployment requirements](/en/docs/operations/deployment-requirements).
