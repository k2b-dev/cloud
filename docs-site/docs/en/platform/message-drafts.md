---
title: Draft messages for people
navTitle: Message drafts
section: Platform services
order: 571
description: Create a message draft for people through any application that offers the messageDrafts role, without naming that application.
tags: [capabilities, mail, contracts]
updated: 2026-12-09
---

# Draft messages for people

Use the `messageDrafts` role when your application prepares a message that a
person sends, for example an invitation with a calendar file. Your application
asks for the senders of the person, creates a draft, and links to it. The
person checks the draft and sends it in the application that owns it. Nothing
is sent automatically.

Your application does not name the provider. It discovers providers through
the capability catalog, as with [discussions](/en/docs/platform/resource-types-and-discussions)
and [calendar sources](/en/docs/platform/calendar-sources). Mail is the
built-in provider. A third-party application can offer the same role.

## Offer the role

A provider declares one Query and one Action in its capability declaration:

```ts
messageDrafts: {
  senders: "message-draft.senders",
  create: "message-draft.create",
}
```

Each value names a local Query or Action in the same application. Use the
schemas from `@k2b/cloud/contracts`. `messageDrafts` bundles the two operation
contracts, and `MESSAGE_DRAFT_FUNCTIONS` lists their names.
`messageDraftsIssues(manifest)` explains incompatibilities.

- Both operations declare `openWorld: false`.
- People call both under their own authority: the Query is not `appOnly`, and
  the Action has no `appCallers`.
- The Action requires an idempotency key and is not destructive.
- A silent Action policy declares `routines: false`. The account is input, not
  a target, so a mandate without grants could otherwise create drafts in any
  account of its owner without supervision.
- Both the review and the run of the Action check that the caller may write in
  the account. Mail sets `code: false` on it, so resource-owned Code keeps
  using Mail's targeted `draft.create`.

Startup rejects an incompatible declaration. The registry ignores an
incompatible live role and logs it once per manifest. The other capabilities of
the application stay available.

| Function | Input | Result data |
| --- | --- | --- |
| `senders` | `MessageDraftSendersInputSchema` | `MessageDraftSendersDataSchema` |
| `create` | `MessageDraftCreateInputSchema` | `MessageDraftCreateDataSchema` |

### List the senders

`senders` takes `{ cursor?, limit? }`. `limit` is an integer from 1 through
`MESSAGE_DRAFT_SENDERS_PAGE_LIMIT` (100), 50 by default. Continue with the
`page` of the result, as with every capability list.

Return only the senders that the caller can create a draft from now. For Mail,
these are the verified senders of mailboxes in which the caller may write new
mail. Mail reads at most 200 such mailboxes, the limit of its own From picker,
and does not report the ones beyond. When the sender that a Mail cursor
continues after is gone, Mail answers `409 CONFLICT`; list the senders again
without a cursor. Each sender has these fields:

| Field | Meaning |
| --- | --- |
| `account` | The `CloudResourceRef` where the draft is created, for example a mailbox. |
| `accountTitle` | The name of the account for people. |
| `identity` | The `CloudResourceRef` of the sender. |
| `label` | The name of the sender in a picker. |
| `name` | The display name in the From header, or `null`. |
| `address` | The address in the From header. |
| `isDefault` | Whether this is the default sender of the account. |

### Create the draft

`create` takes the `account` and the `identity` of one sender, and the message:

- `to`: 1 to `MESSAGE_DRAFT_MAX_RECIPIENTS` (200) recipients, each
  `{ name?, address }`;
- `subject`: at most `MESSAGE_DRAFT_SUBJECT_MAX` (998) characters;
- `text`: a plain-text body of at most `MESSAGE_DRAFT_TEXT_MAX_BYTES` (64 KiB in
  UTF-8);
- `attachments`: at most `MESSAGE_DRAFT_MAX_ATTACHMENTS` (1), each
  `{ filename, contentType, base64 }`, with at most
  `MESSAGE_DRAFT_ATTACHMENT_MAX_BYTES` (105 KiB) decoded.

The field limits are those of Mail's public `draft.create` Action. Added up,
they can exceed the capability request budget of 256 KiB, for example with 200
long recipient names. So the whole input, as `JSON.stringify` output in UTF-8,
is also limited to `MESSAGE_DRAFT_CREATE_INPUT_MAX_BYTES` (255 KiB). The schema
checks every limit, so parse the input before the call. An input beyond a
limit fails with `400 VALIDATION_FAILED`.

The result data is `{ draft }`, a `CloudResourceRef`. The same idempotency key
with the same input returns the same draft. The same key with another input
fails with `IDEMPOTENCY_CONFLICT`. Refuse an account or identity of another
type with `BAD_INPUT`, and an unavailable sender with an error. Do not create a
draft in another account.

## Use the role

Discover the providers per request with `messageDraftProviders(caller,
{ deadline })` from `@k2b/cloud/capabilities/server`. It returns each provider's
catalog entry and the local IDs of `senders` and `create`. It has the same
budget as the other role discoveries: 60 catalog pages, 4 MiB, and your
deadline. It keeps no cache. When no provider is found, do not show the
feature. Discover when a person opens the feature, not on every page load:
Spaces discovers when it reads the invitations of one event, so a Space without
an open event makes no call to Core.

Call the operations with the caller's request, as any other capability, and
send an idempotency key with `create`. Link to the draft with
`cloudResourceHref(draft)`. The link opens the draft in its provider for
editing. Store the provider's app ID and the draft reference when your
application must find the draft again. Do not parse the IDs.

## Test a provider

Compile the manifest with `compileCapabilityManifest` from
`@k2b/cloud/capabilities/testing`, and expect no `messageDraftsIssues`. Test
with the real data layer that the same idempotency key returns the same draft.
