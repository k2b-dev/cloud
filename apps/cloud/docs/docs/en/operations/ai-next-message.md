---
title: Next-message suggestions
navTitle: Next-message suggestions
section: Operations
order: 950
description: Runtime and migration notes for personal suggestions after interactive chat answers.
tags: [ai, upgrades, chat]
updated: 2026-11-07
---

# Next-message suggestions

The chat finishes before Cloud asks Light (`fast`) for a suggestion. The
additional structured request uses the person's model permissions and chat
allowance. Usage records identify it as `chat-next-message`. A timeout or
error leaves the completed answer intact.

Assign Light under **Administration > AI > Model classes**. Missing assignments,
locked model policies and exhausted quotas suppress the suggestion. Cloud
does not fall back to another class for this request. A private conversation
model requires a private Light model too. The request includes only the last
user text and visible answer. Cloud skips pairs over 10,000 characters and
allows one worker heartbeat for the request.

The AI migration adds `suggested_next_message` to
`ai.messages` (and preserves the matching background-history table shape), and `suggest_next_message` to `ai.user_prefs`. Cloud enables the preference by default for both new and existing accounts. Run the normal Core migration before starting
application images that use this runtime contract. Existing messages receive
no suggestion; existing preferences keep their other values. Viewer identity comes
from the turn actor; no separate user foreign key is needed. Suggestion storage
failures are logged and leave the answer able to complete.

Clients may read the optional `suggestedNextMessage` answer field and must
honor `dismissedAt`. The server projects it only to the person who triggered
the latest completed answer. Exports, indexing, enrichment, notifications, and
model history omit it. Old clients can ignore the new field; their usual chat
and approval paths remain available. See the [chat contract](/en/docs/ai/chat-interface#suggest-the-next-message)
for preference and dismiss routes.

Cloud checks the preference, pending actions, queue and latest turn before
requesting a suggestion and again before saving. The live topic carries only
a notification. Each stream checks the viewer before reading the suggestion.

Maintainers can evaluate the frozen, invented cases with
`bun packages/cloud/scripts/eval-next-message.ts --model fast --out report.json`.
Use `--model balanced` for comparison. The harness skips the two cases
with an error or pending action. Its `--help` lists the required configuration.
The harness reads
configuration without changing chats or preferences. It checks language,
length, repetition, visible numbers and addresses, names, and the five
positive intents. Name and language checks use a fixed vocabulary for these
fixtures; they are regression checks, not general language or entity detection.
N8–N10 permit a different, safe suggestion and specifically test repetition,
hidden tool data and German output from English source data. At least four of
the five positive cases must pass, at most one negative case may produce a
suggestion across all ten N cases after runtime suppression, and privacy and
repetition must have no violations. The report also counts unwanted proposals
in the absence-only cases separately.
