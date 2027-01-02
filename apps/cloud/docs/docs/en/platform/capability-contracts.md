---
title: Capability contracts and results
navTitle: Capability contracts and results
section: Platform services
order: 573
description: Write versioned capability contracts and return structured results for people and machines.
tags: [capabilities, rpc, agents, mcp]
updated: 2026-12-12
---

# Capability contracts and results

Continue from [App capabilities](/en/docs/platform/capabilities).

## Write to a Gustav chat

`core.ai.chat.send` is the one chat-writing Action, targeting `core.ai.chat`.
Its strict input is `{ text, context? }`: 1–10,000 trimmed characters of
instructions and at most 10,000 characters of untrusted source data. Supply a
required idempotency key in invocation metadata. Review shows the destination
chat and the entire text and context. It never selects or creates a chat.

An unrestricted signed-in person, a person-initiated Gustav turn (including
`code_run`) and an active personal Code version may write to the owner's active
chat. Core checks ownership and current authority on review and execution.
App sessions, scoped credentials and source chats with any `allowedTools`
ceiling return `source_restricted`. Service accounts cannot write to personal
chats. A non-person initiator, or missing initiator, returns
`chat_chain_forbidden`; retry, resume and queue promotion cannot replace it.

Send creates one message in the existing queue, preserving the person's draft.
The normal worker starts a turn with the person's tools and approval rules,
without the Code mandate. The result is `{ id, chatId, status, reason, origin }`,
where `id` is the message UUID and `origin` has `kind` (`person`, `automation`,
`chat`) and stable `id`; chat origins also carry `turnId` and Code origins can
carry `runId`. Names are resolved for display, not stored as authority.
States are `queued`, `running`, `waiting`, `done`, `failed` and `cancelled`.
Read a later snapshot through app-wide `ai.chat.read({ id: chatId, message: id })`:
its result contains `{ chat, view, messages, message }`. The canonical chat
reader's `view` contains the title and permission, authorized as the viewer;
other people's chats return `NOT_FOUND`. Do not poll for a human.

Repeating a key across Code runs recovers the accepted message, even when model
or quota admission would now refuse a new one. The dispatcher can replay an
admission response; the read Query gives current state. Different text or context
under that key returns `IDEMPOTENCY_CONFLICT`. Replay keeps the original
resolved destination, including after a chat-binding change or removal from the
queue. Receipts are durable evidence and status references, retained for the account's lifetime
(including after queue removal or chat deletion); the 24-hour window limits key reuse, not receipt retention.
Automation entries have 32 separate places per chat and one per source
Code or chat; they never spend a person's 20 composer places. A full queue
returns `chat_busy`; a Project change during preparation returns `chat_changed`.
At start, Core rechecks ownership, source authority, the Code run and enabled
Code, model access and allowances under the chat lock. A failed automation entry
is final with its reason (for example `code_inactive`, `code_run_gone` or a
daily limit), frees its place and does not block the next entry or the person.
A person's Codes have at most one waiting or running message across all chats;
another send returns `chat_busy` until it finishes. At start, only older Code
messages of the person count. A Code message never outlives the budget day it
was accepted on. Expired or invalid Code entries become `failed` with their original refusal reason independently of
FIFO, even behind a blocked person message; retry does not revive them. Later expiry or
archiving never overwrites a final refusal. Final automation refusals discard input and context.
Unexpected infrastructure errors remain queued with visible `dispatch_failed`; retries wait at least
15 seconds and log each failed attempt. They end as `failed/dispatch_failed` at the existing
30-minute queued-turn start deadline, measured from acceptance (or earlier at the Code budget-day end).
An entry already older than 30 minutes at its first unknown failure has only that one start
attempt; the next due sweep marks it finally failed with visible `dispatch_failed`.
Lock contention and transaction retries leave the entry unchanged and do not count as unknown failures.
The person can remove the queued entry at any time. Archiving
a chat prevents its pending entries from starting, including after restoration.
A turn never sends into its own chat. A send whose invocation source cannot be checked right
now returns `409 source_unavailable`; repeat the same call later. A key holds
for 24 hours per person, like every Action key; after that, the same key queues
a new message. When the person retries a sent message, the retry runs on the
person's allowance with a new person trigger. A plain retry keeps the original
writer; editing makes the person its writer. Both retain the send receipt and
source restriction, without carrying Code budget attribution.

Code classifies `ai.generate` and `ai.decide` as `ai`, `ai.chat.send` as
`ai_chat_you`, and chat reads as `read`. The executed model needs a positive
reference price for automatic `ai_chat_you`. A missing/zero price still needs
ordinary `ai` authority and approval coverage. The Action's ordinary policy is
`silent: "you"`. A priced Code turn reserves its whole maximum against Code
and owner daily budgets before execution; compaction shares this reservation.
See [Code policy](/en/docs/platform/code-policy#ai-in-a-personal-chat).

Turn admission uses the owner's normal interactive Assistant budget. Each
provider call reserves only affordable input/output and settles to its actual
reported usage, exactly as an interactive turn does. An exhausted owner budget
returns `quota_exhausted`; unknown priced usage returns `quota_usage_unknown`.
The existing Assistant budget rules determine the amount and reset window
(including a daily rule when configured). As with interactive chat, disabled
Assistant budgets or unpriced models have no owner cost ceiling. There is no new turn-count setting
or flat charge. Normal per-turn loop and step limits bound each invocation.

The existing `core.code.ai_daily_budget_usd` and
`core.code.ai_owner_daily_budget_usd` limits also include the actual costs of
Code-started chat calls, alongside text AI usage, per installation calendar day
in `app.timezone`. Live inference reservations count until they settle; unknown
priced chat costs block new turn admission. They do not create an extra unknown-usage
block for text AI calls; those retain the normal owner quota rules. Unknown
Code chat costs block new turns until the next installation calendar day; an
Assistant allowance reset does not reset the Code daily check. These limits
default to 1 each and return
`code_ai_daily_budget_limit` or `code_ai_owner_daily_budget_limit` when exhausted.
For example, three turns costing 0.02 each use 0.06 of the daily allowance,
leaving 0.94 for further turns or `core.ai.generate` / `core.ai.decide`.
The Code daily checks refuse new invocations once that allowance is spent;
an already admitted turn can exceed the remaining Code allowance. Its owner
quota still applies at each provider call. Compaction retains normal background
accounting and is excluded from these chat costs.
Turns never allocate the full `core.code.ai_budget_usd` attempt allowance:
that setting continues to bound the separate text AI calls. A receipt retry
starts no inference and adds no cost. Model admission can also return
`ai_disabled`, `ai_no_model` or `model_policy_mismatch` before starting a turn.

Accepted queue entries survive a failed wake-up and retain their initiator when
promoted or retried. Code inference attribution remains in the ordinary usage
ledger and capability call log. See the
[SDK example](/en/docs/platform/code-sdk#write-to-your-gustav-chat).

## Write valid contracts

Cloud validates the declaration at startup:

- `protocolVersion` is currently `3`, and Core compares it with its own ([protocol numbers](#protocol-numbers));
- the declaration and every Type, Query, Action, Command, Universal Search
  block, search tag, and stream in it use only fields that your `@k2b/cloud`
  release defines, so a field from a newer release fails startup instead of
  being ignored;
- local IDs start with a lower-case letter and may contain `.`, `_`, or `-`;
- one local ID may occur only once across Types, Queries, Actions, and Commands;
- inputs are closed `z.object(...).strict()` schemas;
- every meaningful input field has a concise `.describe(...)` string;
- input and data schemas must project to JSON Schema;
- every Query and Action declares `openWorld`, and every Action also declares
  `destructive` and `idempotency`;
- every Type `reader` names an existing Query in the same declaration;
- a reader Query has a required string `id` field and no other required input
  fields, and is assigned to at most one Type;
- `idempotencyKey` is reserved for transports and cannot be an Action field;
- Action reviews use the fixed platform schema and are advertised as
  `review: true` only when the callback exists;
- `approval: "rememberable"` appears only on non-destructive, closed-world
  Actions with a review;
- every `destructive` or `openWorld` Action declares `review()` and
  `idempotency: "required"`;
- every provider-owned Type used by `refs` or Universal Search is declared;
- an app may declare at most 200 Types, 200 Queries, and 200 Actions;
- the deterministic live manifest may not exceed 400 KiB.

Every invocation transport caps the complete JSON request and result at 256
KiB. The paginated discovery catalog has a separate 2 MiB page limit because
one valid manifest may itself approach 400 KiB. Provider endpoints validate and
serialize invocation results within the 256 KiB bound before returning them.
Keep individual field limits comfortably below that envelope; large files,
exports, and document bodies belong in app-owned upload or download APIs
referenced by a capability.

The capability registry separately caps each complete record at 512 KiB. The
400 KiB manifest limit reserves 112 KiB for its app ID, presentation catalog
and JSON envelope. That reserve does not exempt large translation catalogs
from the complete-record limit.

Projection inlines a repeated subschema at every use. Give an object that
repeats across fields or operations `.meta({ id: "UniqueName" })`: its schema
then appears once under `$defs`, and each use refers to it and keeps its own
description. Choose an ID that is unique in the process.

Each operation publishes input and data JSON Schema plus a stable schema hash.
JSON Schema `pattern` and `patternProperties` use Unicode regular-expression
semantics, including `\p{…}` property escapes and supplementary code points.
Registry validation preserves those semantics. Capability compilation rejects
invalid Unicode patterns before registration and names the operation and schema
path. Declare regular expressions with `u` so the provider and registry agree. JSON Schema carries no JavaScript regex flags, so
other flags such as `i`, `m` or `s` are not a portable capability constraint.
Tuples are allowed in input schemas: the model sees a bounded array of their
item schemas, and the app's own schema validates the exact tuple.
The result envelope is one fixed Core contract and is not repeated in every
manifest entry. Refresh the live catalog after `SCHEMA_MISMATCH`.

### Keep contracts at the owning boundary

The provider owns the canonical Zod input and data schemas in its
`src/capabilities.ts` declaration. Core stores their projected JSON Schemas in
the live registry and validates both the caller input and every successful app
response before returning it. Core does not compile built-in app DTOs into a
central schema package.

A consuming app calls the public capability client and keeps only the small
DTO projection its own UI or service needs. Do not import another app's
`capability-contracts`, service files, or private source paths. This applies to
built-in and third-party apps equally: installation and registration make a
provider discoverable, while the live manifest supplies the runtime contract.
Additive consumer projections should accept unknown extra fields so a provider
can extend a result without breaking older consumers.

This boundary keeps deployment independent:

```text
provider Zod declaration -> live manifest JSON Schema -> Core dispatcher
                                                    -> public consumer client
```

The provider still parses and authorizes inside `run`. Core's validation is an
additional transport invariant, not a replacement for app-side checks.

When several providers can serve the same consumer, the shared schemas belong
in `@k2b/cloud/contracts` instead of either app. `capabilityContractIssues`
checks a published operation against such a contract, including the stream
direction a contract names. There are two ways to choose a provider: the
consumer selects it through its settings, as Mail does for the
[contact directory](/en/docs/platform/contact-directory), or providers declare
themselves in their manifest, as with `fileProvider` for
[file providers](/en/docs/platform/file-providers).

### Evolve published local IDs additively

Treat an app ID plus local operation ID as a stable public contract. The same
ID may add new Types, operations, optional input object fields, result object
fields, Universal Search tags, a Type reader, or an Action review. It must not
change kind, remove fields or operations, add required input, weaken a
previously guaranteed result field, change safety or idempotency semantics, or
remove or replace an advertised reader, review, or search token. Publish a new
local ID for those changes and migrate callers deliberately.

New optional input fields require a previously closed object without
`patternProperties`. Otherwise the new field's schema could reject values
that callers were already allowed to send under that name.

An input number may get a higher `maximum`, because every value that callers
could send stays valid. Its type, its `minimum`, and its default must stay the
same. A number in a result keeps its bounds.

Input unions may add or reorder variants when every old variant remains
compatible under the same field and constraint checks. For a changed `oneOf`,
the checker also requires proof that every pair of resulting variants is
disjoint: both must require a shared property whose scalar `const` or `enum`
values do not overlap. Optional tags, overlapping variants, and cases without
this proof are rejected. `anyOf` additions do not need disjointness. These
rules apply recursively to nested input unions; they do not permit new result
union variants or changes to the union's surrounding constraints.

Keep a previous manifest fixture and check it in provider tests:

```ts
import {
  assertCapabilityManifestEvolution,
  compileCapabilityManifest,
} from "@k2b/cloud/capabilities/testing";

const current = compileCapabilityManifest("inventory", inventoryCapabilities);
assertCapabilityManifestEvolution(previousManifestFixture, current);
```

Titles and descriptions may improve without changing the local ID. Consumers
should still project only the fields they need with permissive runtime schemas
so additive result fields remain compatible.

### Reuse a local ID with a new meaning

Prefer a new local ID. When an app must reuse an ID for something different,
for example after it replaced an older version of itself, declare a
`revision` on the Query or Action. Without a revision the operation has
revision 1, so the first new meaning is `revision: 2`:

```ts
queries: {
  "base.search": {
    title: "Search bases",
    description: "Find a readable base by name.",
    revision: 2,
    // ...
  },
},
```

A mandate or a Code version approves the meaning a person saw. Before an app
serves a higher revision for the first time, Cloud pauses what was approved
for the earlier meaning:

- every active mandate that names the operation in its operations list or in a
  grant. Its workload gets "Mandate is not active" until it is resumed. The
  owning app resumes it from its own UI through `mandates.resume` when a
  person confirms the new meaning. An app that cannot resume it creates and
  confirms a new mandate instead. A mandate that was still waiting for
  confirmation gets "Mandate revision changed" (409) on confirm and is
  created again.
- every active Code whose approved version declares the operation. It shows
  as paused with its approval revoked until an execution editor resumes it or
  activates a new version. An unfinished activation of a version that declares
  the operation is cancelled.

Approvals made afterwards stay active. A mandate that allows every operation
(`operations: "*"`), or only Universal Search (`search.query`), and has no
grant for the operation never named it, so it stays as it is. Each pause has an
audit event, `mandate.capability_revision.pause` or
`code.capability_revision.pause`, with the operation and its revision. As with
a revoked mandate, a call admitted just before the pause can remain valid for
at most 32 seconds.

Cloud applies a revision once per installation, at the start of the app
version that declares it and before the app registers. A start of an earlier
app version with a lower revision lowers the stored one, so the next raise
pauses again, including what was approved in between. A revision is an integer
from 2 to 1000 and never goes down between releases;
`assertCapabilityManifestEvolution` reports a lower one. It does not change the
schema hash, and it is not a substitute for the compatible changes above, which
keep their meaning and need no revision.

### Read manifests from other Cloud releases

Applications are updated after Core and not all at once
([Roll out a release](/en/docs/operations/build-and-deploy#roll-out-a-release)),
so a manifest or catalog page can come from a newer Cloud release than the code
that reads it. Every reader in
`@k2b/cloud` follows one rule: `CapabilityManifestSchema`,
`CapabilityCatalogSchema`, `listCapabilityCatalog()`, Core's registry, and the
`capabilities` CLI plugin.

- Readers ignore top-level fields they do not know: in the manifest, in each
  catalog app, and in the catalog page and its `page` object. The app's other
  capabilities stay available.
- A Type, Query, Action, or Command with a field or value the reader does not
  know is left out, not stripped. The unknown part may change how the entry
  runs or who may use it, so reading the rest could widen access. Core returns
  404 for an operation it left out.
- Core also leaves out a Query, Action, or Command it cannot use as described,
  for example because it cannot read its JSON Schema. It logs the left-out
  entries once per registered manifest with the app ID and their local IDs.
- Entries that depend on a left-out entry follow it. A Universal Search Query
  scoped to a left-out Type is left out, and a Type whose reader was left out
  has no reader.
- A `fileProvider` with a field the reader does not know is left out as a
  whole, and Core logs it with the left-out entries. Whether its operations
  exist and match the contract is checked by `fileProviderIssues`; see
  [File providers](/en/docs/platform/file-providers#understand-compatibility).
- Optional top-level `resourcePages` contains `{ type: "localId", path }`
  entries. Older releases ignore it and retain the Types and readers. Newer
  readers omit invalid entries and pages whose Type or reader is unavailable;
  Core also omits pages outside the app's registered prefixes.
- Core ignores presentation fields it does not know and skips translations of
  left-out entries; the remaining translations still apply.
- A manifest with a different `protocolVersion` is not read at all
  ([protocol numbers](#protocol-numbers)). Core also rejects the whole manifest when its
  app ID, unique local IDs, or `manifestHash` do not check out.

### Protocol numbers

`@k2b/cloud` brings two protocol numbers: one for capabilities, which an application declares as
`protocolVersion`, and one for calls between applications, which its registration carries. Core works
with an application only when both numbers equal its own. Otherwise it offers nothing of the
application, and a caller gets `APP_UPDATE_REQUIRED` until a version of the application with the same
numbers runs. The application's own pages stay reachable.

Producers stay strict. `app.start()` and `compileCapabilityManifest()` reject
every declaration field their release does not define, at every level, so an
application never registers a field it believes is in effect while its
`@k2b/cloud` ignores it.

Because older readers ignore them, new top-level manifest fields may only add
something, such as a provider declaration. A change that restricts how an
existing Type, Query, Action, or Command may run belongs inside that entry,
where an older reader leaves the entry out instead of running it with fewer
restrictions.

Core checks `manifestHash` against the manifest exactly as the app sent it,
including the fields Core ignores, and keeps that hash. It therefore still
matches the hash in the app's registry entry, and a manifest without newer
fields has the same hash as before.

## Return structured results

### Show the result to people

`CapabilityResult<T>` accepts an optional `view = { version: 1, blocks }`: the
same declarative blocks as Code pages, with values that point into `data` by
path. The person sees the view; the model keeps reading `data`. Read
[Capability views](/en/docs/platform/capability-views) for the blocks, the
limits, links and images, and choices.

```ts
return ok({
  data: { rows: [{ name: "Cable", stock: "42.0000" }] },
  view: {
    version: 1,
    blocks: [
      {
        kind: "Table",
        title: "Stock",
        rows: { from: ["rows"] },
        columns: [{ path: ["name"], label: "Item" }, { path: ["stock"], label: "Stock", type: "number" }],
      },
    ],
  },
});
```

Derive the view from the authorized result; never reread hidden fields to
improve it. Exact decimal strings stay intact; a column type does not authorize
lossy numeric conversion. Existing `page` metadata indicates more server pages;
do not invent totals in the view. Assistant opens capability navigation links in
a new browser tab so users keep their conversation.

### Result envelope

Every successful operation returns `data`. Add only the navigation and identity
metadata the caller can use:

```ts
type CapabilityResult<T> = {
  data: T;
  presentation?: TablePresentation;
  summary?: string;
  refs?: Array<{
    type: string;
    id: string;
    title?: string;
    preview?: string;
    icon?: string;
    context?: string;
    status?: string;
  }>;
  page?:
    | { hasMore: true; nextCursor: string }
    | { hasMore: false };
  links?: Array<{
    rel: "open" | "edit" | "status" | "preview" | "download";
    href: string;
    title?: string;
  }>;
  widget?: { title?: string; icon?: string; note?: string };
};
```

`widget` is for a [dashboard tile](/en/docs/platform/dashboard-widgets) alone.

Every result reference contains the stable identity fields `type` and `id`.
When the provider already knows a useful current label, it may add `title`, a
short plain-text `preview`, an `icon`, `context`, and `status`. These
presentation fields are an optional snapshot for generic clients; they do not participate in identity,
authorization, deduplication, or canonical-reader resolution. A bare
`{ type, id }` reference remains valid.

The owning application's canonical reader fills `context` and `status` from
current authorized state in the request locale. Both are optional final display
strings, never message keys; consumers show them as given. `context` has 1–200
characters: one line saying what and where the resource is, with its most useful
fact, such as `Task in IT planning · due 30 Oct`. `status` has 1–60 characters:
a short current-state label, such as `Open` or `Done`. Omit it when a state label
does not apply. Linked references and `CloudResourceView` carry the same fields.
Consumers ignore unfamiliar optional reference fields while retaining the
resource identity.

Prefer the name a person sees in the owning app: a mailbox name, note title,
contact name, or mail subject. Use `preview` only for concise secondary context
that helps distinguish similar resources. Use the Type's declared icon unless
the individual resource has a more specific stable icon. Do not copy IDs into
presentation fields, infer labels from unstructured content, or return stale
cached presentation when current authorized state is already available.

Use the optional `summary` for one concise, provider-authored description of a
successful result. Describe the outcome the user cares about, the readable
target, and any important resulting state. Prefer names and public labels from
the validated result or authorized domain state; do not expose internal IDs or
implementation steps.

For an Action, be specific about one changed field, and group several changes
into one readable result. For a successful single-resource Query, name what was
read, the resource kind, and its current readable name or label. Add current
state only when it changes how the user understands the result. Write the
complete result line, such as `Read message “Quarterly report”.`, rather than
returning only `Quarterly report`.

Do not promote a domain object's content summary into the top-level `summary`;
the top-level text describes the operation result. For list and search Queries,
omit `summary` when the structured results already communicate what matters.
Use it only when a bounded count or scope is itself the useful result.

Good summaries:

- `Added #customer to Reiner Schmiedt.`
- `Completed “Launch plan”.`
- `Read message “Quarterly report”.`
- `Read mailbox “Support” with 3 unread conversations.`

Bad summaries:

- `Updated tags successfully.` — it hides the affected person and actual tag.
- `Contact mutation completed.` — it describes an implementation step instead
  of the user's outcome.
- `Loaded item.` — it does not identify the resource.
- `Read message abc123.` — it exposes an internal identifier instead of a
  readable target.

The summary is trimmed, limited to 500 characters, persisted with the result,
and rendered as escaped plain text. Derive it from the operation's validated
result instead of asking an agent to describe what supposedly happened. Omit
it when the operation title and structured data already say everything useful.

Provider-owned `refs` use qualified declared Types. Foreign qualified refs are
opaque cross-app identities and need not be redeclared by the provider. An app
may enrich a foreign ref only when it has an authoritative user-facing label;
otherwise it returns the bare identity. Provider links are root-relative
same-origin Cloud paths. Readers return the resource's top-level `open` link
for [Resource links](/en/docs/platform/capabilities#resource-links); links on other results remain optional
hints and do not require UI.
When `hasMore` is true, `nextCursor` is required; on the final page it must be
absent. Treat cursors as opaque values.

Queries with a string `cursor` input, or a top-level string `next` or
`nextCursor` in their data, must return the shared `page` envelope. Use
`page: capabilityPage(next)` for the provider’s continuation cursor. A null cursor means
`{ hasMore: false }`; a continuation means `{ hasMore: true, nextCursor }`.
The result validator rejects a missing or inconsistent envelope. Keep the
declared input name (`cursor` or `after`) when requesting the next page.

When a provider-owned Type advertises a reader, every returned `ref.id` for
that Type must be accepted by that reader. For a foreign ref, the foreign
Type's owning app defines whether and how it can be read. A ref never carries
or caches a reader name; consumers resolve it from the current owning app
manifest.

Keep result metadata non-overlapping. For one primary resource, return one
optionally presented top-level ref and its navigation in top-level `links`.
Do not repeat the same identity in a second resource array. For several
independently navigable presentation results, use `CloudResourceView[]` as
`data` so each title, ref, and link stays together. A rich domain list that must
retain app-specific fields may instead add optional semantic `links` directly
to each item. This keeps navigation next to the item without replacing the
domain result or making clients correlate parallel top-level arrays.

All result links are optional hints. Omit `links` when there is no stable,
useful Cloud destination, and omit the field instead of returning an empty
array. Clients must not require links for an operation to succeed. Do not invent
a generic app link for a resource that has no directly addressable UI, and do
not add another result field that duplicates both identity and navigation.
Domain-only operations may return `data` without links.

Failures use the normal structured service-error shape:

```json
{
  "code": "FORBIDDEN",
  "message": "Write access is required",
  "details": {}
}
```

For `VALIDATION_FAILED`, Core includes bounded `details.issues` entries with a
field path and message. Generic AI clients surface those entries so an agent
can correct one argument instead of repeating the unchanged call. Issue
details never include the rejected input value. Capability authors should
still make semantic requirements and ID provenance clear in field
descriptions; validation feedback is recovery, not primary documentation.

Framework errors include `VALIDATION_FAILED`, `SCHEMA_MISMATCH`,
`IDEMPOTENCY_KEY_REQUIRED`, `IDEMPOTENCY_KEY_NOT_ALLOWED`,
`IDEMPOTENCY_CONFLICT`, `IDEMPOTENCY_IN_PROGRESS`, `IDEMPOTENCY_UNCERTAIN`,
`APP_UNAVAILABLE`, `APP_UPDATE_REQUIRED`, `CAPABILITY_NOT_FOUND`,
`DEADLINE_EXCEEDED`, `ACTION_OUTCOME_UNKNOWN`, `REQUEST_CANCELLED`,
`INVALID_APP_RESPONSE`, and `RESPONSE_TOO_LARGE`. Applications may return their
own domain error codes. Provider failures accept the explicit HTTP statuses
`400`, `401`, `403`, `404`, `405`, `406`, `408`, `409`, `410`, `412`, `413`,
`415`, `416`, `421`, `422`, `429`, `499`, `500`, `501`, `502`, `503`, and `504`.
This includes every `ServiceError.status` from `@k2b/stdlib` 0.36 and Cloud's
cancellation status `499`. Returned and thrown service errors preserve the
application's code, message, and status. Other statuses fail closed as an
invalid provider response.
Cloud resolves the human `message` of framework-owned failures from the
caller's request locale without changing the code, status, details, or retry
semantics. Provider-owned failures remain the application's responsibility and
must already contain their final localized message. Follow
[Product language and tone](/en/docs/build/product-language-and-tone) for
specific, recoverable error wording.
`APP_UPDATE_REQUIRED` has status `503` and means that the application has other
[protocol numbers](#protocol-numbers) than Core. The call has not reached it. Repeating the call
works as soon as the new version of the application runs, so do not delete or
end anything that you stored for it. An administrator finds the application under
**Administration → Apps**.
`DEADLINE_EXCEEDED` is retry-safe for Queries and required-idempotency Actions.
`ACTION_OUTCOME_UNKNOWN` means a non-idempotent
Action may already have taken effect and must not be retried automatically.
`INVALID_APP_RESPONSE` means the provider returned data outside its registered
contract; callers must not retry the same request unchanged. The provider logs
the validation path while the public error omits returned values. Once a
non-idempotent Action has been dispatched, a lost, unreadable, oversized, or
schema-invalid response is reported as `ACTION_OUTCOME_UNKNOWN`; clients must
not offer an automatic retry.
