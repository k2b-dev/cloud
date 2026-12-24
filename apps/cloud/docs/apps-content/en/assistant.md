---
title: Assistant
navTitle: Assistant
section: Work
order: 100
description: Ask Gustav to draft a reply, compare documents, or turn a table into a report.
tags: [assistant, gustav, ai, chats]
updated: 2026-12-13
---

# Assistant

Open **Gustav** in Cloud. Sharing a Project lets others read its files and
instructions. Your chats in that Project stay private.

| I want to | Start here |
| --- | --- |
| Turn notes into a draft without sending anything | [Write your first reply](/en/apps/assistant/guide#use-assistant) |
| Check a result against the original and keep a copy | [Work with files and sources](/en/apps/assistant/guide#work-with-files-and-sources) |
| Give the team the same instructions and examples | [Share Project context](/en/apps/assistant/guide#project-access-and-linked-skills) |
| Get a reminder or a regular briefing | [Choose an alarm or a schedule](/en/apps/assistant/automation#schedule-a-morning-briefing) |
| Continue a chat from a terminal or editor | [Use the CLI](/en/apps/assistant/automation#use-assistant-from-the-terminal) or [connect an editor](/en/apps/assistant/automation#use-assistant-in-an-editor) |

## Understand the Assistant model

| Part | What you can reuse |
| --- | --- |
| Chat | Your messages, Gustav's answers, files, and results in one conversation |
| Project | Instructions, knowledge, files, Cloud references, and a default model for members' chats |
| Skill | A workflow Gustav can load when the task calls for it |
| Personalization | Facts and preferences for your own chats across Projects |
| Remembered approval | Your consent to repeat a specific action within the scope you accepted |

## How Assistant fits Cloud

Gustav can read a document from [Files](/en/apps/filesv2), find work in
[Spaces](/en/apps/spaces), or prepare a reply in [Mail](/en/apps/mail) when
those apps are available to you. Each app checks your access. A draft in a
shared mailbox can be visible to others. Ask for the wording **in chat** if
you want to review it privately first.

Cloud supplies models, usage limits, and notifications. Review
[requests for approval](/en/apps/assistant/guide#review-an-action) before
Gustav sends or shares anything.

## Related developer documentation

Use [Automation](/en/apps/assistant/automation) for CLI examples and app
integrations. The [Assistant HTTP reference](/en/apps/assistant/api) covers
the workspace. Core owns the shared [chat runtime and streaming](/en/docs/ai/chat-runtime-and-streaming),
[files, Projects, and personalization](/en/docs/ai/files-projects-and-personalization),
and [tools and approvals](/en/docs/ai/tools-and-approvals).

## Deployment requirements

Operators can find AI prerequisites, optional web and PDF services, and
functional checks in [Deployment requirements](/en/docs/operations/deployment-requirements).

### Studio retirement

Upgrading removes Studio apps and their data without conversion. Chat scripts,
files, secrets, approvals, and native views remain. Follow
[Studio retirement](/en/docs/operations/studio-retirement) before upgrading.
Use [feat/code](/en/code/first-code) for new applications.
