---
title: Item discussion capabilities
navTitle: Item discussions
section: Platform services
order: 75
tags: [chat, capabilities, permissions]
description: Read Chat messages and conversation permissions, post results, and work with provider-owned item discussions.
updated: 2026-12-30
---

# Item discussion capabilities

Chat provides five operations for an item ref whose type is declared by a
provider's `discussions` role. The type is resolved from the current catalog;
IDs are opaque strings up to 512 characters. Built-in and third-party providers
use the same contract. Discussion listing, posting, editing and deletion stay
limited to provider-owned item threads. `message.read` also reads ordinary Chat
messages as described below. An application's existing page comments remain separate.
Built-in item types include `spaces.item`, `notebooks.note`, and `filesv2.entry`.
For Files, the item reader supplies the current parent `filesv2.folder` ref;
keep both `entry.read` and `folder.read` available to the incoming authority.

| Operation | Input | Result |
| --- | --- | --- |
| `chat.discussion.list` | `ref`, optional `limit` and `cursor` | Newest-first message previews, with the messages they quote but not the quoted words. Listing never creates a conversation or thread. |
| `chat.message.read` | `id` from a `chat.message` ref | Full message body, attachments, shared refs, quoted passages, content revision, and an `open` link. |
| `chat.discussion.post` | `ref`, `body`, optional `replyTo` message ID, optional `quotes` | The stored message. Creates the item's thread when needed. |
| `chat.message.edit` | Message target, `revision`, `body` | The updated own message. |
| `chat.message.delete` | Message target, `revision` | A deleted-message marker. Text and attachments are permanently removed. |

List pages contain at most 20 messages. Previews contain at most 300 Unicode
code points; `previewTruncated` tells the caller to use `message.read`. Follow
`page.nextCursor` while `page.hasMore` is true. Deleted messages have an empty
preview and a non-null `deletedAt`. A preview's `quotes` only names the quoted
messages, `{ message }` or `{ deleted: true }`, so a page stays small; read a
message with `message.read` for the quoted words.

Messages accept at most 20,000 Unicode code points and must contain non-whitespace
text.

`quotes` lists up to 10 passages `{ message, text }` of earlier messages in the
same item discussion, together at most 20,000 Unicode code points. `text` holds
the visible words of the message: what a reader sees, without Markdown marks
such as `**` or link targets, whitespace aside. Chat stores that passage in
whole words with the message's own spacing. A passage that does not occur
returns 400. A message that is missing, deleted, or outside this discussion
returns 404, the same answer as an unknown ID. These are the same checks as a
person's quote in the Chat app. The approval review resolves the quotes the
same way and shows each stored passage and its author as a `> ` line above the
text. Quotes are part of the request, so a retry with other quotes under the
same idempotency key returns `IDEMPOTENCY_CONFLICT`.

`message.read` returns `quotes`: `{ id, author, text }` as it was when quoted,
or `{ deleted: true }` once that message was deleted or changed so that the
quoted words are gone. The quoting message's capability `revision` stays the
same; read it again to see `{ deleted: true }`.

The provider owns item identity: the same ref addresses one discussion. If a
provider returns a series ref, all occurrences share that discussion. Include
an occurrence date in the text when relevant.

## Action targets

`message.edit` and `message.delete` target `chat.message`; their `input` no
longer contains `id`. Chat tools and MCP use the flat field `message`.
`discussion.post` keeps its foreign item `ref` in `input`: the resource type
belongs to its provider, so Chat does not declare it as a Chat target.

All Chat Actions declare `code: false`, including personal notification preferences.
Resource Code cannot change personal preferences or act on a provider-owned resource;
personal Code keeps the person's existing permissions.

`notifications.set` and `thread.follow` target `chat.conversation`. Their
`input` omits `conversation`; Chat tools and MCP use that same name as the flat
target field. A followed `thread` must belong to that conversation. Notification
reads keep their existing `conversation` input.

## Access and incoming authority

Every execution and Action review reads the item once through its type's declared
reader, then reads its current container once through the container type's
reader. Both nested calls use only the standard `data.view` projection and
the incoming actor, access subject, credential limits, and cancellation signal.
There is no interactive credential or cached permission fallback. Discovery and reads share
Chat's bounded session: 60 calls, 4 MiB, and a ten-second deadline.
An unavailable or malformed reader returns `PROVIDER_UNAVAILABLE`; unknown item types and denied resources
return `NOT_FOUND`.

The item reader supplies `view.container.ref`; its type must exactly match
the container type of the provider's `discussions` role. The container reader
supplies the caller's `view.permission` at that location. Reading needs item
and container read access. Writing also needs `write` or `admin` on that
container. No provider needs Chat-specific data or a top-level container
projection. All account kinds retain their normal credential scopes and
resource binding. Edit and delete additionally require authorship and an age
below ten minutes. The database clock decides the window. Use `revision`
from the last read; reactions do not change this content revision.

For Assistant tool restrictions and mandates, permit both type reader Queries
as well as the Chat operation. Chat does not implicitly grant that dependency. See
[Nested capability reads](/en/docs/platform/capabilities#read-from-another-capability-handler).

## Writes and retries

All three Actions require an idempotency key. Reuse the same key and input when
the outcome is unknown. Chat maps it to the existing message `clientId` and
rechecks current access before provider-side replay. Core may return its
previously recorded Action result without executing the provider again, under
the shared [idempotency contract](/en/docs/platform/capabilities). If Core returns
`IDEMPOTENCY_UNCERTAIN`, stop automatic retries and inspect current state before
deciding on a new action.

For posts to the same item in the same container, reusing a key with a different
body, `replyTo` or quotes returns `IDEMPOTENCY_CONFLICT` (HTTP 409), even after Core's
claim expires. Use a new key for a new post. After Core's claim expires, an
identical retry returns the existing message's current state, including later
edits. Deletion removes the post's input fingerprint; provider-side post
retries then return
`IDEMPOTENCY_CONFLICT`. Use `discussion.list` for the item to inspect its
current messages.

Posting supports remembered approval for one current container. Approval does
not replace current access checks. In a chat with Gustav, editing and deleting ask
for approval every time.
The approval view retains the complete proposed or deleted text, including
messages at the 20,000-code-point limit. Writes share Chat's send rate limits; a
`429` includes `details.retryAfter` in seconds, and the HTTP capability route
also sets `Retry-After`.

## Visible provenance

Posts and edits persist the framework's `context.via`. Chat shows **via
Assistant** or **via MCP** beside the author, including the reader's own
messages. A later direct edit preserves an existing mark; an Assistant or MCP
edit sets its current surface. Existing content has no backfill. Callers cannot
provide `via` in the input. The mark describes the calling surface and grants
no permission; a missing mark does not prove human authorship.

## Post a message to a Chat conversation

Use `chat.message.post` with `conversation` (the six-character Chat ID) and
`body` to publish Markdown in a Chat conversation or channel's general thread.
The caller needs current write access, including any credential scope or
resource binding. This Action does not create a chat or start an AI turn.
For a discussion attached to an application item, use `chat.discussion.post`.

The message has at most 20,000 Unicode characters and must contain more than
whitespace. Supply a stable idempotency key for each intended message. Retrying
with the same key and body returns the existing message; changing the body
with that key returns `IDEMPOTENCY_CONFLICT`. Chat's normal write rate limits
apply, and `RATE_LIMITED` includes the retry delay.

The explicit `silent: "shared"` policy allows authorized background work to
post results into a writable chat, including a chat shared with its account.
It grants no chat access. Interactive approval can be remembered for the
conversation. Reviews show the complete proposed message in English or German.
The result contains the message ID, conversation ID, creation time, and an
`open` link to the posted message.

## Read ordinary Chat messages and conversation permissions

`chat.conversation.read` accepts `{ id }` from a `chat.conversation` ref and
returns `data.view` with the current `title` and `permission` (`read`, `write`
or `admin`), plus an `open` link. It supports ordinary conversations and
channels. System conversations remain outside this Type because their item
threads can have separate permissions.

`chat.conversation.search` brings Chat into Cloud's search (tag `chat`). It
finds the ordinary conversations, channels and direct messages the caller may
read by their title. A direct message's title is the other person's name. It
also finds their threads by name.

- **Order:** the best match comes first, and the most recent follows.
- **A chat:** the result is a `chat.conversation` ref for
  `chat.conversation.read`.
- **A thread:** the result is a `chat.thread` ref, a Type without a reader. Its
  context line names its chat ("Thread in …"), and its `open` link opens the
  thread there.
- **Cost:** one search is one statement of at most `limit` rows.
- **Item discussions:** they are not search results. Whether a reader may see
  one is the owning app's answer, not a row in Chat. The item itself is found
  through its own app.

`chat.message.read` also accepts a message ID from an ordinary conversation,
channel or manually created thread. It returns the full body, attachments,
shared refs, author, timestamps, content revision, provenance and reply target,
plus an `open` link. Ordinary-message results carry `conversation` as a
`chat.conversation` ref and `thread` as a thread ID or `null`. Item-discussion
results retain their existing `item` ref and result shape.

Both readers use the caller's current access, credential scopes and resource
binding. A resource ref alone grants nothing. The item-discussion reader
continues to check the provider's item and container readers. Edit and delete
capabilities remain limited to item discussions.

New ordinary messages publish the reference-only
[`chat.message.posted` event](/en/docs/platform/app-events#chat-posted-messages),
including posts through `chat.message.post`. A background handler that posts
results into its input chat must skip messages whose `data.author` matches its
own account before performing effects. `cause.requestId` joins the event to its
capability execution; it does not itself prevent a response loop.
`cause.serviceAccountId` names the account when a service account posted.
