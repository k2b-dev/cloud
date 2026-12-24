---
title: Export a live OpenAPI contract
navTitle: Automation
section: Platform
order: 342
description: Find an operation with the Cloud CLI and save the app's OpenAPI document.
tags: [api-docs, openapi, cli]
updated: 2026-12-13
---

# Export a live OpenAPI contract

## Search API Docs from the terminal

Use your [Cloud CLI](/en/docs/operations/cli-administration) profile in
place of `work`. If needed, install the plugin with
`cld --profile work plugins install api-docs`.

```bash
cld --profile work --json api-docs list
cld --profile work --json api-docs operations quotes --method GET
cld --profile work api-docs show quotes GET /api/quotes
```

Look for `quotes` in the source list. The next commands list its GET
operations and show the request and response for the current quote.
To search another source, use its app ID. For example, run
`cld --profile work --json api-docs search "account request" --app accounts`.

## Save the contract

```bash
cld --profile work api-docs spec quotes > quotes.openapi.json
```

The file contains the entire Quotes contract. Check its `servers` and
`paths` before generating a client. Repeat the export after an app upgrade
to compare the operations your integration uses.
