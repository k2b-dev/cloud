---
title: Audit events
navTitle: Audit events
section: Platform services
order: 550
description: Record security-relevant and administrative actions as durable audit evidence.
tags: [audit, security, operations]
updated: 2027-01-01
---

# Audit events

Audit events answer who attempted a sensitive action, what they targeted, and
whether it succeeded.

Record permission changes, credential lifecycle events, administrative
mutations, and denied security decisions. Do not use audit storage for routine
diagnostics or product analytics.

Domain history belongs to its application (Grids record history, Files `activity`);
security evidence belongs to audit events.

The Accounts audit page hides automatic app runtime entries by default; **Show**
includes them within the selected time range and filters, while API and CLI lists
remain complete.

## Record an outcome

```ts
import { audit } from "@k2b/cloud/services";
import { auth } from "@k2b/cloud/server";

const { account, person } = auth.getCaller(c);
await audit.record({
  action: "inventory.item.permission.update",
  outcome: "allowed",
  // The person whose rights applied, or else the account by its ID. Never store a name.
  actor: person
    ? { userId: person.id, uid: person.uid, provider: person.provider, roles: person.roles }
    : { uid: account.id },
  target: {
    type: "inventory_item",
    id: itemId,
    label: itemName,
  },
  requestId,
  metadata: { permission: "write" },
});
```

Use a stable, dotted action name. Outcomes are `allowed`, `denied`, and
`failed`.

For a bounded operation that needs several audit events, use
`audit.recordMany(events, db?)`. It writes all events in one SQL statement,
atomically, with the same actor, text and metadata sanitization as
`audit.record`. The caller bounds the batch; an empty batch does not write.
Keep one target and an honest outcome per event rather than merging distinct
security decisions into one allowed event.

The actor and target are optional because system work may have no user and
some decisions have no persisted target. Include them when known. Map the
request actor deliberately: a resource-bound service account has no user.

## The account that acted

Cloud adds the acting account to every entry that is written during a request. You
do not pass it. `actor.account` has the `kind` (`person` or `service_account`) and
the `id`, and `actor.userId` is the person whose rights applied. An API key of a
person therefore gives both, and an API key of an object gives only the account. For
an account of a person with rights of its own, `actor.userId` is the owner. An
entry stores ids, never the name of an account.

An entry has no `actor.account` when:

- it names somebody else as `actor`, such as work in the name of another person, or
  has `metadata.provenance` set to `system`
- it is written outside a request, by a job, by a stream, inside `withoutRequestSql`,
  or after the answer was sent. Cloud never gives such work the account of a request
  that happens to run
- it records a sign-in with an API key. The account is then in `metadata.serviceAccountId`
- it was written before Cloud recorded accounts. Cloud does not fill in old entries,
  and they look as before

The log then reads "anna · via Backup script". When an account belongs to a
person, Cloud stores the sign-in name of that person in `actor.uid`, whatever your
application passes there. If the person is deleted, the name of the account goes, and
the entry reads "anna", like an entry that the person made in the browser.

Search finds the entries of an account by its name, also after the account was deleted,
and by the sign-in name of the person it belongs to. It also finds the account of
another person that has rights of its own, which no search and no picker shows. While
such an account exists, administrators also see it in the
[list of keys](/en/docs/identity/service-accounts#see-every-key-and-its-owner) and on
the record of the person. The search of the log does not find the title of an
object that owns Code, because it would tell somebody who may not see the title whether
they guessed it. `cld accounts audit list` and the API give the same sentence as
`actor.label`. To show accounts in a history of your own, see
[Show who acted in a history](/en/docs/identity/service-accounts#show-who-acted-in-a-history),
which also says what stays after an account is deleted.

## Audit a service result

`audit.recordResult()` maps a Cloud `Result` to an audit outcome and returns the
same result. An error with status `401` or `403`, or with the code
`ONLY_FOR_PEOPLE`, is `denied`. Every other error is `failed`. Pass the
transaction when the domain change and audit record must commit together:

```ts
import { sql } from "@k2b/cloud";

return sql.begin(async (tx) => {
  const result = await inventory.update(input, tx);

  return audit.recordResult({
    action: "inventory.item.update",
    actor: auditActor,
    target: { type: "inventory_item", id: input.id },
    requestId,
    result,
    db: tx,
  });
});
```

Outside a shared transaction, `recordResult()` runs after the operation. An
audit write failure rejects the call, but it cannot undo a completed side
effect.

Use `recordResultAfterSideEffect()` only when the side effect has already
happened and cannot be rolled back. It logs an audit storage failure instead of
masking the completed operation.

## Record denials

`audit.deny()` records a denied outcome and returns a forbidden `Result`:

```ts
return audit.deny({
  action: "inventory.item.delete",
  actor: auditActor,
  target: { type: "inventory_item", id: itemId },
  message: "Access denied",
});
```

Authorization still belongs in the domain service. The audit call records its
decision. See [Resource authorization](/en/docs/identity/authorization).

## Protect audit records

Cloud sanitizes audit metadata before storage:

- sensitive keys such as password, secret, token, cookie, authorization, API
  key, private key, and session are replaced with `[REDACTED]`;
- strings are limited to 500 characters;
- arrays are limited to 50 entries;
- nested values stop after eight levels.

Sanitization is a safety net. Do not pass credentials, request bodies, or
unbounded domain data.

Audit storage is durable evidence. A write failure rejects `record()`,
`recordResult()`, and `deny()`. Handle that failure like any other failed
security operation.

Use [logging](/en/docs/platform/logging) for diagnosis and
[tracing](/en/docs/platform/tracing) for timing and execution flow.

## List the log for administrators

`audit.browse({ filter, perPage, at })` returns one page of the log, newest
first, and is the read for a page that people open. Its cost does not grow with
the log:

```ts
const first = await audit.browse({ filter: { days: 30, automatic: "hide" }, perPage: 100, at: { page: 1 } });
if (first.cursors && first.hasNext) {
  await audit.browse({ filter: { days: 30, automatic: "hide" }, perPage: 100, at: { olderThan: first.cursors.last } });
}
```

- `cursors` names the first and the last entry of the page. `olderThan` reads
  the next older entries from a cursor, `newerThan` the next newer ones. Put the
  cursor in the address of the next page. A reload then shows the same entries,
  also when new ones arrived. `{ page }` reads past every entry before that page,
  so use it only for the first page.
- `total` and `hiddenAutomaticCount` are exact below 50,000 matching entries.
  With `countsAreLowerBounds` they cover only the newest 50,000. Show them as
  "at least".
- A filter that few entries match, such as a search, still reads its whole time
  range. Set `days`.

`audit.list({ filter, pagination })` returns numbered pages with the exact
`total`. The API and the CLI use it. It counts the whole range on each call.

## Show a person their account activity

`audit.listSelfServiceActivity({ userId, days, pagination })` returns the
person's own account events of the last `days` (30 by default, at most 365),
newest first, with `total` and `outcomes` (the number of `denied` and `failed`
events in the whole range). `audit.selfServiceActions` is the frozen list of the
actions it returns. An app that shows these events in its own words checks in a
test that it has words for every action in that list.

Core uses the same event rows in the security preview and the sign-in
history under **My account → Activity**. Each row keeps the original
timestamp alongside the localized time. A denied or failed attempt shows
its outcome once. The delivery history keeps the reason for a failure
visible with its source and links the title to the destination when one
is available.

## Accounts notification batches

The batch mutation methods on `notificationBatches` require an `actor` with
`userId` and optional audit identity fields (`uid`, `provider`, and `roles`).
`createDraft` and `finalize` derive their stored creator or approver from this
actor. The Accounts API supplies the authenticated administrator.

Successful mutations write `accounts.notification_batch.create`, `.delete`,
`.finalize`, `.retry_failed`, or `.retry_recipient` in the same transaction as
the batch change. An audit failure rolls back that change. Delivery jobs are
submitted after commit. These events describe the administrative action, not
mail delivery success. They contain batch IDs, counts, or a retried user ID;
message content and recipient email addresses are omitted.

## Remembered AI approvals

Remembering an AI tool approval for one chat or always writes
`ai.approval.remember`. Revoking it through the approvals page or API, or
`forgetAiToolApproval`, writes `ai.approval.revoke`. A Core migration can also
revoke approvals as system work, with a stable `reason` code and no actor.
Each changed preference writes one event with outcome `allowed` in the same
transaction as the change. An audit failure rolls back the change. A revoke
that deletes nothing writes no event. Remembering the same approval again
keeps its preference ID and writes another `ai.approval.remember` event.

The target has type `ai_approval`, the preference ID, and the tool name as its
label. Metadata contains `toolName`, `approvalScope`, `remember` (`chat`
or `always`), `conversationId` for chat approvals, and `accessSubject`.
The actor records the request's user or delegated user. `accessSubject` is
derived from the request actor and includes `delegatedByServiceAccountId`
for a delegated user. Service-account requests also record `serviceAccountId`
in metadata. Calls without request identity record the preference's owner in
both fields. System revocations have no actor and record the owner as
`accessSubject`, or null when the approval has no owner.
The event includes the request ID when known.

No chat content, tool input, or model reason is stored. Deleting a chat or a
Studio retirement cancels its pending approvals; historical records remain.

## Geo service transitions

Core records `core.geo.provider_key_rejected` (`failed`) on a provider 401/403,
and `core.geo.monthly_budget_exhausted` (`denied`) on the first reservation
that cannot fit the Cloud monthly budget. Each event is recorded at most once
per local calendar month, across Core replicas. The transition marker and
audit row commit together; a failed audit write rolls back the marker.

The actor is the request actor, including service accounts, and `requestId`
links the event to its capability execution. Metadata contains only the month.
There is no per-call geo audit event and no address, search text, coordinates,
provider body, or key in these rows. See
[Places and maps](/en/docs/platform/places-and-maps) for budgets and recovery.

Administrator changes on **Administration → Places and maps** are recorded as
`core.geo.key_set` (metadata `replaced`), `core.geo.key_removed`, and
`core.geo.budget_changed` (the saved plan and limits), all `allowed`, in the
same transaction as the settings write. The page names a person only when
the event belongs to the write that produced the stored value; a later write
without such an event shows the date alone. A refused or unverified key
records nothing and never appears in an event. Saving a standard plan resets
unreadable custom-plan values and lists them under `resets`.
