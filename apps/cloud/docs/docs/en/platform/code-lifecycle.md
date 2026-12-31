---
title: Code owner lifecycle
navTitle: Code lifecycle
section: Platform services
order: 964
description: Report owner deletion transactionally, clean up its account and pause Code whose owner is missing.
tags: [code, identity, permissions]
updated: 2026-12-31
---

# Code owner lifecycle

Deleting an owner permanently deletes its Code, versions, runs and Code account,
and removes every explicit permission granted to that account. Restoring the
owner after that does not restore its Code. Explain this consequence before asking
the person to confirm deletion.

Deleting a person deletes their personal Code. Code of a resource or an
application works on when the person who wrote it or switched it on leaves:
when they are locked, reach their end date, lose access or are deleted. It
keeps its account, its name, its access, its schedules and events, and the
limits of its mandate. Its budget for models belongs to the resource or
application, never to the author. The one thing that can end with a person is
an [approval](/en/docs/platform/code-versions#when-an-approval-ends). Removing an
application after explicitly removing its retained listing pauses its Code; it
never starts automatic deletion. A temporarily missing live registry lease is
an outage, so a normal application restart does not permanently pause Code.
Each lasting Code has a lazy database, created on its first `db` call. New
versions keep the same database. Code deletion also removes its database;
Core retains the deletion job and retries if RSQL is temporarily unavailable.
There is no automatic deletion of an unused database while its Code exists.

## Report deletion in the owning transaction

Call `resourceEnded()` from `@k2b/cloud` in the transaction that deletes or
soft-deletes the resource:

```ts
import { busyOnLockConflict, resourceEnded, sql } from "@k2b/cloud";

await busyOnLockConflict(() =>
  sql.begin(async (tx) => {
    const [project] = await tx<{ id: string }[]>`
      UPDATE example.projects SET deleted_at = now() WHERE short_id = ${projectId} RETURNING short_id AS id`;
    if (project) await resourceEnded(tx, { type: "example.project", id: project.id });
  }),
);
```

The same call ends the other service accounts of the resource. Its rules, and
`resourceRestored()` for a resource that comes back, are in
[End the accounts with the object](/en/docs/identity/resource-api-keys#end-the-accounts-with-the-object).

For Code, use the public resource ID from the canonical reader. If your API keys belong
to another ID of the same resource, call the function once for each of the two.
Report every Code owner removed indirectly, including children removed with a
parent. Duplicate reports are safe. In the same transaction, the account of the
Code is disabled and loses its access, and nobody can create Code for this
resource any more. Core also reports personal owners when their user row is deleted.

Your delete dialog says what goes along before this happens: `core.code.summary`
gives the numbers. A soft delete is final for the Code even when the resource
can be restored, so say that too.

The function writes to the platform's transactional outbox. Core consumes the
committed report at least once without depending on event-stream retention.
Before contacting another application, Core atomically marks the Code
`deleting`, disables its account, revokes its version mandates, cancels runs and
stops unfinished activations.

## Follow account cleanup

Core persists one `code.delete` job. It waits for the activation worker to drain
and for owner-deletion reports to be acknowledged, then deletes the Code,
account and owned records. Foreign keys remove the account's normal access rows
and application junctions. No remote grant-removal request is needed. A retry
cannot recreate access or remove another principal's shares.

Administration clients use `POST /api/code/cleanup` with
`{ codeId?, cursor?, limit? }`. Cloud administrator authority is required.
`limit` defaults to 20 and cannot exceed 50. Responses contain
`{ data: { items, nextCursor } }`; reuse `nextCursor` as the next `cursor`.

Core exports `listCodeCleanupJobs`, `codeLifecycleContracts`,
`CodeCleanupJobSchema` and `CodeCleanupJob` from `apps/cloud/services/core/src/code` for
Administration › Code. Every item includes the Code title, job kind (`code.delete` or `database.delete`),
attempt count, next retry time and a stable `lastError` code. Its state is
`pending`, `running` or `waiting`. Completed jobs disappear. The deletion job remains visible until cleanup succeeds.

## Implement a managed-owner batch

An application with `code.owners` can supply one management projection for the
[managed Code overview](/en/docs/platform/code-data-model#load-a-code-overview-during-ssr).
Import `codeOwnerRead` from `@k2b/cloud/contracts`, use its `input` and `data`
schemas on an ordinary application-wide Query, and name that Query in
`code: { owners: ["item"], ownerRead: "code.owner.read" }`.
The Query declares `code: false`; it has no resource `target` and is not an
app-only capability. Its local ID is chosen by the application.

The input is `{ owners: [{ type, id }] }`, with 1 to `CODE_LIST_MAX_ITEMS` (50)
exact public owner references. Return `{ items: [{ ref: { type, id }, title }] }`
only for requested, active resources the caller currently manages. Use the same
permission service and grant predicates as the individual canonical reader:
`actor` supplies identity, credential limits and audit; `accessSubject` selects
grants. An explicit Code share or resource Read/Write grant does not qualify.
Missing and refused resources both produce no item. A provider failure must
fail the Query so Core can show a partial result with retry. Never return counts
or details about omitted resources, unrelated references or duplicate items.
Titles are nonempty strings of at most 500 characters.

Core uses the existing target- and operation-bound root invocation path under
the person's authority, with one call per application and candidate batch.
This adds no credential forwarding and does not change the child-Query limit.
No binding is required for older applications: their canonical individual
readers remain supported. Deploy batch-capable Core before applications publish
the new binding; see [rollout](/en/docs/operations/upgrade-to-code#managed-code-owner-batches).

## Resolve a short owner reference

An application can let people create Code with `cld code init <app>/<owner>`.
Declare an optional `code.ownerLookup` Query alongside `code.owners`:

```ts
import { codeOwnerLookup } from "@k2b/cloud/contracts";

// In the application's capability declaration:
const code = { owners: ["item"], ownerLookup: "code.owner.lookup" };
const lookupSchemas = {
  input: codeOwnerLookup.input,
  data: codeOwnerLookup.data,
};
```

The binding names an app-wide `code: false` Query with those exact schemas,
no target or additional references. Input is `{ reference: string }`, a trimmed
nonempty value of at most 500 characters. The application defines its exact
ID, name or existing slug matching; it must not choose a likely fuzzy match.
Grids and Mail prefer an authorized exact ID match before trying a
case-insensitive exact name. Both accept UUIDs in either letter case; Mail also
accepts its public short IDs and returns those in owner references.

Return `{ items: [{ ref: { type, id }, title }], hasMore: boolean }`. Include
only live owners the caller currently manages, using the request's `actor`
for credential limits and `accessSubject` for grants. Apply permission and
resource-binding restrictions before the result limit. Return at most
`CODE_LIST_MAX_ITEMS` (50) candidates; fetch one extra to establish `hasMore`.
Never include inaccessible candidates or denial counts. Every reference must
belong to this application's declared `code.owners`.

Core resolves through this manifest binding with the original request
authority. It accepts exactly one candidate only when `hasMore` is false;
duplicate, foreign or undeclared references fail closed. An incomplete answer
without candidates is a provider failure. Ambiguity lists
authorized titles, types and IDs with `cld code init <app>/<id>` commands;
the caller can also use the explicit owner flags.
Lookup itself creates nothing. The existing creation service still checks
live owner administration and the one-Code-per-resource rule.

Applications without the optional binding keep explicit owner references.
See [Code CLI](/en/docs/platform/code-cli) and the
[rollout note](/en/docs/operations/upgrade-to-code#short-code-owner-references).

## Check the owner before running

A resource's canonical reader supplies `codeResourceTitle(tx, id)`. This
server-only projection uses the supplied read-only transaction and returns the
current title, or `null` only when the resource is missing or deleted. Database
or provider failures throw. Readers of types listed in `code.owners` must supply it; startup rejects a reader that omits it.

Core reads only this projection under authority bound to the exact owning Code
account. It never impersonates the former activator or reads the full resource.
A missing title pauses Code with `pauseReason: "owner_not_found"`
(**Besitzer nicht gefunden**). Queued runs become `skipped` with the same
outcome. A reader outage refuses admission for retry. Neither case deletes
Code; deletion requires the explicit helper.

Core asks for the owners of these paused Codes about once a minute. When an
owner is back, for example a base restored from the trash, its Code goes on by
itself with the same version, account and mandate. It stays paused if that
version has no valid approval any more or its account cannot read a place whose
events start it. Someone can then resume it by hand and sees the reason. Events
from the time in between are not replayed. A manual pause, a policy pause and a
revoked version stay as they are.

What the trash means depends on the application. If it keeps the owner in the
trash and reports the end only when the owner is deleted for good, as Grids does
for a base, the Code stops in the trash and comes back. If it reports the end
when a person deletes the owner, as Mail does for a mailbox, the Code is
deleted for good and restoring the owner does not bring it back.

Core exports `checkCodeOwnerBeforeRun(code)` and
`readCodeRunOwnerTitle(code, db)`. The scheduler calls the guard after committing
the claim and immediately before signing the runner lease. Call it outside
caller transactions and dispatch locks: it reads the title first, then commits
any pause in a short transaction. A `false` result means no runner token may be
issued; the scheduler skips the claimed run with its generation fence. An
outage also issues no token and allows retry through lease recovery. This check
covers owners removed while work was queued. Run insertion remains a storage
primitive; the scheduler owns this execution check.

The same reader projection checks normalized targets of Code accounts before a
capability executes. A missing target returns `CODE_TARGET_DELETED` with
**Target deleted** or **Ziel gelöscht**, according to the invocation locale.
Without a projection, the normal domain service decides the target result and
checks current rights. Ordinary permission refusals and missing objects inside the
operation's input retain their own errors.

See [Code activation](/en/docs/platform/code-activation) for version switching and
[Code data model](/en/docs/platform/code-data-model) for owned records.
