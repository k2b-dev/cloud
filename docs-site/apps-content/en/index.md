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
| Plan a project | [Create a board in Spaces](/en/apps/spaces/guide#create-a-project-board) and assign yourself a task. |
| Handle a request | [Take a conversation in Mail](/en/apps/mail/guide#take-a-request-from-a-shared-inbox) and leave an internal note. |
| Write together | [Create a note in Notebooks](/en/apps/notebooks/guide#create-your-first-note) and read it in Book. |
| Organize records | [Start a Grids base](/en/apps/grids/guide#start-a-base) and edit a sample company. |
| Store a document | [Upload a file in Files](/en/apps/filesv2/guide#upload-and-download-your-first-file) and download it again. |
| Automate work | [Build a dashboard, schedule a report or handle an event](/en/code) with feat/code. |
| Integrate an app | [Look up an HTTP operation or download its OpenAPI contract](/en/apps/api). |

## Find an app in Cloud

Use the app menu to open an installed app. Your account determines which
apps and shared resources you see. If you can open Spaces but a particular
board is missing, ask the person who manages that Space to check your access.

From a terminal, use the [Cloud CLI](/en/docs/operations/cli-administration)
with your profile in place of `work`. List the apps available to you, then
open the help for one of them.

```bash
cld --profile work apps list --json
cld --profile work spaces help
```

The first command returns the app list for your account. The second shows
the Spaces commands and options. For example, [list your own tasks](/en/apps/spaces/automation#check-your-tasks-from-the-terminal).

## Work

| Application | Use it for |
| --- | --- |
| [Assistant](/en/apps/assistant) | [Draft a reply with Gustav](/en/apps/assistant/guide#use-assistant) and check it before sharing |
| [Contacts](/en/apps/contacts) | [Create an address book](/en/apps/contacts/guide#use-contacts) and find a contact |
| [Files](/en/apps/filesv2) | Browse shared folders, edit documents, and share files |
| [Grids](/en/apps/grids) | Organize records in tables, validate entries, and finalize invoices |
| [Mail](/en/apps/mail) | Find conversations, assign requests, and follow up on replies |
| [Notebooks](/en/apps/notebooks) | Write together, discuss a passage, and share a handbook |
| [Spaces](/en/apps/spaces) | Plan tasks on a board and events on a shared calendar |

## Everyday tools

| Application | Use it for |
| --- | --- |
| [Quotes](/en/apps/quotes) | [Add a quote to your dashboard](/en/apps/quotes#use-quotes) |
| [Tools](/en/apps/tools) | [Convert colors, images, and documents](/en/apps/tools/guide) |
| [Venues](/en/apps/venue) | [Find gaps in a shift schedule](/en/apps/venue/guide#use-venues) and check opening hours |
| [Weather](/en/apps/weather) | [Save a city and check the forecast](/en/apps/weather/guide#save-your-first-city) |

## Platform administration

| Application | Use it for |
| --- | --- |
| [Accounts](/en/apps/accounts) | [Check your groups](/en/apps/accounts/guide#use-accounts) and manage access |
| [API Docs](/en/apps/api-docs) | [Look up a response schema](/en/apps/api-docs/guide#use-api-docs) on your installation |
| [Core](/en/apps/core) | [Find your username and roles](/en/apps/core/guide#use-core) |
| [Dashboard](/en/apps/dashboard) | [Add a shortcut or widget](/en/apps/dashboard/guide) to your start page |
| [OAuth](/en/apps/oauth) | [Check a sign-in request](/en/apps/oauth/guide#use-oauth) or register a client |
| [Proxy Auth](/en/apps/proxy-auth) | [Open a protected service](/en/apps/proxy-auth/guide#use-proxy-auth) with your Cloud account |

## Operations

| Application | Use it for |
| --- | --- |
| [Gateway](/en/apps/gateway-ops) | [Find which app owns a route](/en/apps/gateway-ops/guide#use-gateway-ops) and check errors |
| [Hosts](/en/apps/ipa-hosts) | [Find FreeIPA hosts without a group](/en/apps/ipa-hosts/guide#use-hosts) |
| [Pulse](/en/apps/pulse) | [Read recent measurements](/en/apps/pulse/guide#read-recent-values) and save a query |

The [UI catalog](/en/ui) in Fibel documents the reusable component package.

## Companion apps

These apps run separately and connect to your Cloud installations.

| Application | Use it for |
| --- | --- |
| [Cloud Login](/en/apps/cloud-login) | [Pair your phone](/en/apps/cloud-login/guide#pair-your-phone) and approve sign-ins |

## Know which reference to use

| Question | Source |
| --- | --- |
| What does this application provide? | This Apps catalog |
| What do I need to deploy these applications? | [Deployment requirements](/en/docs/operations/deployment-requirements) |
| How do I build or extend a Cloud application? | [Developer documentation](/en/docs) |
| Which shared components can I use? | [UI catalog](/en/ui) |
| What can my installed CLI do? | `cld help` and `cld <module> help` |

Installed applications depend on the deployment and the current user's access.
