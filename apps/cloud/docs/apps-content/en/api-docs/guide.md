---
title: Find an operation in API Docs
navTitle: User guide
section: Platform
order: 341
description: Check the response fields of a live API without sending a request.
tags: [api-docs, openapi, cli]
updated: 2026-12-13
---

# Find an operation in API Docs

## Use API Docs

1. Open **API Docs** at `/app/api-docs` on your Cloud installation.
2. Choose **Quotes** in the source selector. Search for `quote`.
3. Open **Get quote of the hour** and expand the `200` response.

The schema lists `text` and `author`. You now know which fields to display
without sending a request. Compare the [version in Fibel](/en/apps/quotes/api?op=GET+%2F)
if the fields differ.

## Find a missing source

Reload the page to refresh the list. If Quotes is missing, choose another
available source and search for a route or schema. An app must be registered,
publish a valid OpenAPI URL and be available to your account. You can also
[list the live sources](/en/apps/api-docs/automation#search-api-docs-from-the-terminal).

## Read an error response

Check the operation's parameters, request body and accepted credentials.
For invalid input, `400` usually returns JSON with a `message` and sometimes
a stable `code`. Malformed JSON can fail before validation and return
a plain-text `400` instead.
