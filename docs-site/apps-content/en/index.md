---
title: Cloud applications
navTitle: Overview
section: Start
order: 10
description: Choose an app for a task, find it in your installation and follow the steps in its guide.
tags: [apps, products]
updated: 2026-12-13
---

# Cloud applications

## Start with a task

| Task | Where to start |
| --- | --- |
| Plan a project | [Create a board in Spaces](/en/apps/spaces#create-a-project-board) and assign yourself a task. |
| Answer a request | In [Mail](/en/apps/mail#take-a-request-from-a-shared-inbox), pick a conversation from **Unassigned**. |
| Write together | In [Notebooks](/en/apps/notebooks), choose **New notebook** and invite an editor. |
| Organize records | In [Grids](/en/apps/grids), choose a base and open a table. |
| Automate work | [Build a dashboard, schedule a report or handle an event](/en/code) with feat/code. |

## Find an app in Cloud

Use the app menu to open an installed app. Your account determines which
apps and shared resources you see. If you can open Spaces but a particular
board is missing, ask the person who manages that Space to check your access.

From a terminal, use the [Cloud CLI](/en/docs/operations/cli-administration)
with the profile for your installation. List the apps available to you, then
open the help for one of them.

```bash
cld apps list --json
cld spaces help
```

The first command returns the app list for your account. The second shows
the Spaces commands and options. For example, [list your own tasks](/en/apps/spaces#check-your-tasks-from-the-terminal).

## Work

| Application | Use it for |
| --- | --- |
| [Assistant](/en/apps/assistant) | Ask Gustav questions, summarize documents and work with files |
| [Contacts](/en/apps/contacts) | Shared contact books, structured records, tags, notes, and hierarchy |
| [Files](/en/apps/filesv2) | Browsing Cloud and FreeIPA storage, editing office documents, and downloading files directly |
| [Grids](/en/apps/grids) | Bases of tables and records, with views, rules, finalization, and SQL reads |
| [Mail](/en/apps/mail) | Searching, organizing, and collaborating on email |
| [Notebooks](/en/apps/notebooks) | Collaborative notebooks, structured notes, and realtime editing |
| [Spaces](/en/apps/spaces) | Boards, tasks, events, and team planning |

## Everyday tools

| Application | Use it for |
| --- | --- |
| [Quotes](/en/apps/quotes) | Showing a cached quote in Cloud surfaces and dashboards |
| [Tools](/en/apps/tools) | Small utilities for recurring day-to-day tasks |
| [Venues](/en/apps/venue) | Opening hours, staffing shifts, public status pages, and feedback |
| [Weather](/en/apps/weather) | Saved locations, forecasts, radar, and weather displays |

## Platform administration

| Application | Use it for |
| --- | --- |
| [Accounts](/en/apps/accounts) | Account requests, users, groups, and access administration |
| [API Docs](/en/apps/api-docs) | Browsing the OpenAPI contracts published by Cloud applications |
| [Core](/en/apps/core) | Shared authentication, search, administration, and platform surfaces |
| [Dashboard](/en/apps/dashboard) | A personal home assembled from application widgets |
| [OAuth](/en/apps/oauth) | OAuth and OIDC clients, redirects, scopes, and secrets |
| [Proxy Auth](/en/apps/proxy-auth) | Forward-auth clients and callback access flows |

## Operations

| Application | Use it for |
| --- | --- |
| [Gateway](/en/apps/gateway-ops) | Gateway status, registered applications, routes, and operational events |
| [Hosts](/en/apps/ipa-hosts) | FreeIPA hosts, host groups, and mirrored membership data |
| [Pulse](/en/apps/pulse) | Sources for collecting metrics, events, and states |

The [UI catalog](/en/ui) in Fibel documents the reusable component package.

## Companion apps

These apps run separately and connect to your Cloud installations.

| Application | Use it for |
| --- | --- |
| [Cloud Login](/en/apps/cloud-login) | Approving sign-ins to multiple Cloud accounts from one installable app |

## Know which reference to use

| Question | Source |
| --- | --- |
| What does this application provide? | This Apps catalog |
| What do I need to deploy these applications? | [Deployment requirements](/en/docs/operations/deployment-requirements) |
| How do I build or extend a Cloud application? | [Developer documentation](/en/docs) |
| Which shared components can I use? | [UI catalog](/en/ui) |
| What can my installed CLI do? | `cld help` and `cld <module> help` |

Installed applications depend on the deployment and the current user's access.
