---
title: Tools
navTitle: Tools
section: Everyday
order: 230
description: Convert images and documents, generate codes, and check a connection or webhook.
tags: [tools, utilities, generators, network]
updated: 2026-12-13
---

# Tools

## Use Tools

Open **Tools** and search by task, format, or name. Start with the
[user guide](/en/apps/tools/guide#copy-a-color-for-a-web-page) to turn a hex
color into CSS. Use [Automation](/en/apps/tools/automation) for scripts or
the [HTTP reference](/en/apps/tools/api) for request details.

## Understand the Tools model

Image, text, and security tools process input in your browser. Document
conversion sends the file to Cloud. Cloud stores incoming webhook requests.

| Task | Where it runs |
| --- | --- |
| [Resize a batch of images](/en/apps/tools/guide#convert-images-in-bulk) | In your browser |
| [Extract Markdown from a document](/en/apps/tools/guide#convert-a-document-to-markdown) | On Cloud after sign-in |
| [Turn Markdown into a PDF](/en/apps/tools/guide#convert-markdown-to-pdf) | On Cloud after sign-in |
| [Merge or split PDF pages](/en/apps/tools/automation#process-pdf-pages-through-the-api) | On Cloud through the HTTP API |
| [Check your connection](/en/apps/tools/guide#measure-your-connection) | Between your device and a measurement server |

For local scripts, [convert a color or generate UUIDs](/en/apps/tools/automation#run-tools-from-the-terminal)
with the Tools CLI.

## How Tools fits Cloud

You can open the catalog at `/tools` without signing in. Use your own account
to [inspect webhooks](/en/apps/tools/guide#inspect-a-webhook). Each receiving
address and its history belong to the person who created it.

## Related developer documentation

See [Application shells](/en/docs/frontend/application-shells),
[Authentication](/en/docs/identity/authentication), and
[Build typed HTTP APIs](/en/docs/server/http).

## Deployment requirements

Operators can check [deployment requirements](/en/docs/operations/deployment-requirements)
for document conversion and [set up a speed test server](/en/docs/operations/speedtest-server).
