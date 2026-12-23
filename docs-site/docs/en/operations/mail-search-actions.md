---
title: Mail search actions
navTitle: Mail search actions
section: Operations
order: 1202
description: Upgrade Mail and the shared search together to create drafts and archive individual messages from search.
tags: [mail, search, capabilities, operations]
updated: 2026-12-23
---

# Mail search actions

Upgrade Mail and Cloud's shared search together. Mail advertises message
Actions through the existing capability manifest; no migration or new setting
is required. See [Mail capability targets](/en/docs/platform/mail-capabilities#act-on-a-search-result)
for the inputs, results, and access checks.

Reply and Forward create editable drafts and open Mail's composer. Sending
still requires the normal send flow. Existing drafts are never replaced.
Archive queues a move for one message in its current source folder and keeps
the search preview open.

If an Action is missing, check current write access, the verified sender,
and the archive folder and provider rights. An open reply leaves only Reply,
which opens it; a scheduled mail or one being sent leaves neither Reply nor
Forward. Several active source folders besides All Mail make Archive unavailable. A 409 after
selecting Archive means the placement changed; search again before retrying.
