---
title: Automate Quotes
navTitle: Automation
section: Everyday
order: 212
description: Read the current quote over HTTP and inspect the live contract with the Cloud CLI.
tags: [quotes, automation, api, cli]
updated: 2026-12-13
---

# Automate Quotes

## Read the current quote

Call `GET /api/quotes` on your Cloud installation. This public endpoint
requires no sign-in and applies rate limits. A successful response contains
`text` and `author`. See the [HTTP reference](/en/apps/quotes/api?op=GET+%2F) for the
response schema.

Reuse the result for up to an hour. A cache failure still allows Quotes to
return a valid provider response. If no quote is available, show an
unavailable state and retry later.

## Inspect Quotes from the terminal

Quotes has no dedicated CLI module or capabilities. Use the
[Cloud CLI](/en/docs/operations/cli-administration) with the `api-docs` plugin.
Replace `work` with your profile. If needed, install the plugin with
`cld --profile work plugins install api-docs`.

```bash
cld --profile work --json api-docs operations quotes
cld --profile work api-docs spec quotes > quotes.openapi.json
```

The first command lists the operations on your installation. The second
writes the OpenAPI document to `quotes.openapi.json`. Use the
[quote endpoint](#read-the-current-quote) for the text itself.
