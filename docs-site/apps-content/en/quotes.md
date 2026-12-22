---
title: Quotes
navTitle: Quotes
section: Everyday
order: 210
description: Show a quote and its author on your Cloud dashboard.
tags: [quotes, dashboard, widgets, api]
updated: 2026-12-13
---

# Quotes

## Use Quotes

Add the widget to your [Dashboard](/en/apps/dashboard). Quotes has no
separate workspace.

1. Sign in and choose **Arrange dashboard → Widget**.
2. Find **Quote of the hour** and choose **Add**. If it says **On the board**,
   close the gallery to find the existing widget.
3. Choose **Done**. The widget shows the quote with the author's name below it.

If you see **No quote right now**, try again in a minute.

## Understand the Quotes model

Cloud reuses a quote for up to an hour. Reloading the dashboard usually
shows the same text. Removing the widget changes only your dashboard.

## How Quotes fits Cloud

The widget and the [public HTTP API](/en/apps/quotes/api) use the same
source. Quotes checks the text and author before caching a response from
ZenQuotes.

Use the [Cloud CLI](/en/apps/quotes/automation#inspect-quotes-from-the-terminal)
to inspect the live contract or [read the quote over HTTP](/en/apps/quotes/automation#read-the-current-quote).

## Related developer documentation

See [Dashboard widgets](/en/docs/platform/dashboard-widgets) and the
[public API surface](/en/docs/reference/api-surface).

## Deployment requirements

Operators can check [deployment requirements](/en/docs/operations/deployment-requirements)
for outbound access to ZenQuotes.
