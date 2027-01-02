---
title: Code SDK
navTitle: Code SDK
section: Platform services
order: 680
description: Build checked TSX pages, serve routes and call application operations through a generated typed Code SDK.
tags: [code, capabilities, sdk, handles]
updated: 2026-12-29
---

# Code SDK

Code imports its installation's generated SDK as `@sdk`. Handles select the
resource an operation acts on. The available factories, methods, inputs and
results come from [application capability manifests](/en/docs/platform/capabilities).
Third-party applications use the same path as built-in applications.

Gustav's `code_sdk` index shows each method's policy classification. Inference
calls (`core.ai.generate` and `core.ai.decide`) use `ai`; `core.ai.chat.send` uses
`ai_chat_you`, subject to the executed model and whole-turn budget checks,
including inference Queries. Reading a stored chat run uses `read`; delivering
a chat message retains its Action policy. The index, checker and runtime use
the same inference classification.

Read `code_sdk({codeId})` for the method index, then request the declarations
for the apps you use. The index omits descriptions to leave room for new
capabilities. Use `code_sdk({codeId, apps: ["mail"], descriptions: true})`
to read only the selected apps' method and event descriptions, then omit
`descriptions` to read their declarations. Both calls accept at most two apps;
`descriptions: true` without `apps` is rejected. Chat declarations omit spacing
around type punctuation while preserving types, string literals and field
documentation. List Queries need their declared receiver too:
`spaces.task.list({ spaceId, limit: 50, cursor })` and `spaces.event.list(...)`
are app-level paginated Queries. Task changes use the Space handle, for
example `spaces.space(spaceId).task.update(...)`; that handle has no
`task.list` method. Read list results from `data` and continue with
`page.nextCursor` in a [bounded loop](#read-query-results-and-follow-cursors).

SDK generation rejects invalid app IDs, capability paths, target types and event
names with a validation error. App IDs use the capability app-ID grammar; local
names and ref target types use `CapabilityLocalIdSchema`. Ref field names remain
literal property keys of 1–100 characters, including spaces and punctuation.
Fix the application declaration and refresh its manifest before pulling the SDK again.
Existing method names, input fields and error codes remain supported.

`secrets.NAME` supplies a secret marker and `http.fetch` dispatches a bounded public HTTPS request.
The checker collects exact origins into `manifest.internet`; declare dynamic destinations
and redirect origins with a literal `http.allow(["https://api.example.com"])` list.
Read [Code secrets](/en/docs/platform/code-secrets) for approved destinations and result encoding.

The SDK registers routes and schedules. Core owns hosting, scheduling,
authorization and execution.

SDK property segments use camelCase: `spaces.space(id).task.setCompleted`,
`grids.base(id).records.list`, and `mail.mailbox(id).mailingList`.
Snake_case segments from Pulse and Venue follow the same rule. Capability
and event IDs keep their original spelling. Files imports as `files`;
its app and event IDs stay `filesv2` and `filesv2.*`. The Chat application
imports as `_chat`, for example `_chat.message.post({ conversation, body,
idempotencyKey })`; capability IDs remain `chat.*`. The reserved `chat` export
addresses the bound Gustav chat in personal Code through `chat.send`.

Application authors may set `sdkExportName` in `defineCapabilities()` to
choose a module export. The optional manifest field accepts a JavaScript
identifier starting with a lowercase letter. Reserved names, duplicate
exports and segments that produce the same camelCase path are rejected during
application registration, before its capability manifest is published. A
rejected registration leaves the previously accepted app manifest available
while earlier replicas still run and renew its registration.
SDK generation repeats this validation.
The checker and runtime share these generated paths.

SDK declarations keep operation titles on their input aliases without repeating
those titles on result aliases. The chat generates declarations only for the
selected apps; `codeSdkExportName` from `@k2b/cloud/code` resolves default export
names with the same reserved-name rules as the generator. Custom
`sdkExportName` values take precedence.

`http.fetch()` returns `status`, `headers`, `bodyBase64`, `text()` and `json()`.
Use `await response.text()` for UTF-8 or `await response.json()` for JSON;
`bodyBase64` preserves binary bytes. Invalid JSON rejects `json()`.
Schedules require a unique stable `name`; keep it when reordering registrations.

## Standard library

Code can import `@k2b/stdlib` and `@k2b/stdlib/finance` alongside `@sdk`
and its own source files. Use the root's `money` namespace for exact amounts
and `einvoice` from the finance entry for invoice XML:

```ts
import { app } from "@sdk";
import { money } from "@k2b/stdlib";
import { einvoice } from "@k2b/stdlib/finance";

app.get("/tax", c => c.json({
  tax: money.taxFromNet(money.fromMinor(10000, "EUR"), {
    percent: "19", rounding: "half-up",
  }),
  invoice: einvoice.calculate([{
    id: "1", name: "Service", quantity: "1", unitCode: "C62",
    unitPrice: "100.00", taxRate: "19",
  }]),
}));
export default app;
```

The platform supplies the library, its types and its optional peers from the
runner image's locked dependencies. Authors cannot select another version or
install packages. Checking embeds the imported entry in the version's
bundle; those bytes count toward the existing bundle limit. Running that
version does not fetch packages. Pure calculations add no capability permission
and do not bypass the permissions on SDK calls.

The finance entry counts as a whole even when you use only `einvoice.calculate`.
On 2026-12-20 it contributed 889,801 bytes (about 869 KiB), including the
incoming UBL reader and `pdf-lib` through the dynamic `einvoice.parsePdf` import.
To read an XRechnung 3.0 UBL invoice, use `einvoice.parseXml(xml, { mode: "incoming" })`.
For `format === "ubl-en16931"`, `pdfAttachments` contains the sender's embedded
PDFs. Treat the bytes and filenames as untrusted input.

Other stdlib entries, including `/finance/validate`, `/pdf`, `/browser`,
`/solid` and `/bun`, are rejected with `code_import_forbidden`. Dynamic imports also
remain unavailable. `sdk pull` refreshes `@sdk`; it does not install stdlib
declarations in the local project. Local editors need separate package
resolution. The server check always uses the platform's library types and
version.

## Report run progress

Use `logger` from `@k2b/cloud/code` for run-local messages and steps.
`logger.step("Read document", { icon: "file-text" })` returns a handle with
`start()`, `succeed(message?)`, `fail(reason)` and `skip(reason)`. Declare steps
at the beginning of the handler; they appear pending until started.
`logger.info`, `warn` and `error` add ordinary log entries. Output is visible
only to authorized Code editors. See [Report steps with logger](/en/docs/platform/code-runs#report-steps-with-logger)
for the example, lifecycle, text limits and secret handling.

## HTTP form bodies

`http.fetch` accepts a string `body`. For a URL-encoded form, use the
standard `URLSearchParams` API and pass `.toString()`; set the content type
explicitly:

```ts
import { app, http } from "@sdk";

app.schedule({ cron: "0 8 * * *", name: "form-post" }, async () => {
  const response = await http.fetch("https://api.example.com/items", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ title: "A+B & Grüße" }).toString(),
  });
  if (response.status !== 200) throw new Error(`Form service answered ${response.status}`);
});
export default app;
```

This preserves literal plus signs, ampersands, spaces and Unicode. A
hand-built `title=A+B` instead decodes as `A B`. Incoming page handlers read
forms with `await c.req.formData()` and return a page made with `html`,
`c.json()` or `c.text()`; there is no `form()` response helper. In a [test
fixture](/en/docs/platform/test-code), put the serialized string in
`input.body` and set `input.contentType`; JSON cannot execute the expression.

## Mail invoices to an app

See [Mail invoices to an app](/en/docs/platform/code-files-and-pages#mail-invoices-to-an-app).

## Generate a file

See [Generate a file](/en/docs/platform/code-files-and-pages#generate-a-file).
For a large CSV or text file, see [Write a large file in pieces](/en/docs/platform/code-files-and-pages#write-a-large-file-in-pieces).

## Pass a Gustav chat attachment to an app

See [Pass a Gustav chat attachment to an app](/en/docs/platform/code-files-and-pages#pass-a-gustav-chat-attachment-to-an-app).

### Save in Files or attach to a Mail draft

See [Save in Files or attach to a Mail draft](/en/docs/platform/code-files-and-pages#save-in-files-or-attach-to-a-mail-draft).

## Return a page

See [Return a page](/en/docs/platform/code-files-and-pages#return-a-page).

### The frame

See [The frame](/en/docs/platform/code-files-and-pages#the-frame).

### Plain web code in the frame

See [Plain web code in the frame](/en/docs/platform/code-files-and-pages#plain-web-code-in-the-frame).

### The kit

See [The kit](/en/docs/platform/code-files-and-pages#the-kit).

### Where a page appears

See [Where a page appears](/en/docs/platform/code-files-and-pages#where-a-page-appears).

## Who may see what a page read

A route reads with the Code's rights, but Cloud delivers its answer only to a
visitor who may read every resource the route read. Cloud collects these reads
from the run itself, also for IDs the route chose at runtime:

- the target and each ref of a Query that succeeded;
- a resource that an app-wide Query names in its input: the `id` of a type's
  reader such as `pulse.base.read`, and fields the app declares as
  `inputRefs`, such as `baseId` of `pulse.sql.run`.

Before the answer leaves, Cloud asks each type's reader with the visitor's own
access. If one says no, the visitor gets the shared **No access** page and a
script gets `403 { "code": "code_page_access_denied" }`. If a reader does not
answer, the visitor gets the error page with **Try again** and a script gets
`503 { "code": "code_page_access_unavailable" }`. The page never names the
resource. Actions are writes and stay outside the check, so a form may still
write to a resource that its visitors cannot read.

On a member route, Cloud checks only these named resources. Data that a Query
reads without a target, ref or type reader stays the handler's job: lists and
searches, app-wide reads such as a message body by its ID, and data the Code
stored earlier in its own database. Check `c.user` as shown above, and prefer
an app's target form where it offers one.

`{ audience: "owner-data" }` on a route turns the check off on purpose:
everyone who opens the route sees what the Code read with its owner's rights.
The manifest records it with the `owner_data` policy classification, which
needs administrator approval by default; the administrators see it in the
approval review.
A public route has no visitor who could read anything, so a public route that
calls any app Query, a list or search included, needs `owner-data`. So does a
public route that reads the Code's own database, because the database outlives
versions and may hold app data copied earlier; the Code's own files and AI calls
without a resource do not count. A Code version that has a database and a public
route without `owner-data` does not pass the check. An app can keep its data off public routes
entirely with `code.publicRoutes: false`; the checker then refuses such a
version, and Cloud refuses the answer. Pulse does this.

```ts
// Every signed-in member sees this report, including people without access to the base.
app.get("/report", () => report(), { audience: "owner-data" });
```

## Call operations on a handle

For a provider that declares a `workshop` Type and an `item.create` Action
with `target: "workshop"` and `idempotency: "required"`:

```ts
import { app, owner, work_shop } from "@sdk";

const destination = work_shop.workshop("workshop-finance");

app.schedule({ cron: "0 8 * * 1", name: "weekly-review" }, async () => {
  await destination.item.create({
    title: "Weekly review",
    idempotencyKey: "weekly-review:2026-11-02",
  });
});

export default app;
```

Without `sdkExportName`, `work_shop` is the export for app ID `work-shop`. Hyphens become
underscores; reserved export names receive an underscore prefix, such as
`default` → `_default`. The generation manifest records the mapping.

A handle offers only operations whose `target` is its Type. An operation
without a target belongs directly to `work_shop`, such as
`work_shop.catalog.list({})`. Method paths preserve the
operation's local ID: `item.create` becomes `.item.create(...)`. A callable
method can also have child methods, such as `.keep(...)` and `.keep.release(...)`.
A resource factory can share a namespace with app methods: `customers.customer(id)`
returns a handle while `customers.customer.search(...)` calls an app Query.
The callable node carries both contracts. Generation rejects an app method whose
full path equals a factory and top-level `id` or `type` paths. A resource Type
named `app` keeps its typed `.app(id)` factory beside direct app methods.
The zero-argument `.app()` factory is removed.
Use string literals for element access, such as `core["ai"].generate(...)`;
computed keys are rejected. Keep app namespace aliases as inferred constants,
such as `const ai = core.ai;` then `await ai.generate(...)`. Resource handles and
factories can also use inferred `const` aliases. Pass handles as declared refs
into SDK calls. SDK values cannot be structurally erased through unions, type
annotations, casts or helper arguments; pass data to a helper and call the SDK
inside it. Methods themselves must stay attached to their namespace.
`owner` is the fixed resource or application handle supplied when generating
resource-owned Code. A handle grants no access: the dispatcher and the owning
application check permissions on every call.

All Code modes accept string IDs, including values from Query results and
dynamic templates. Literal IDs remain visible in checker review evidence;
dynamic ones retain only their Type there. The target checks the account's
current rights at execution. A handle or setting that names a target grants
no access.

## Omit empty inputs and reuse named types

When an operation requires no input fields, additional targets or retry key,
call it without an argument: `spaces.space.list()`. Passing `{}` remains valid.
Required fields, refs and `idempotencyKey` still require an input object.

Each operation exports types named after its application and local path, such
as `Mail_Message_ReadInput` and `Mail_Message_ReadData`. Import them from `@sdk`
for helper parameters. Their concise JSDoc describes the operation and its fields.
Repeated schemas are declared once and referenced across operations. Nested
structures can share a declaration even when their field descriptions differ;
shared shapes keep the first concise set of field descriptions. Operation root
types retain their own field documentation.
Names retain the app and path boundaries, independently of catalog order.
Hyphens and underscores in IDs are encoded as `$h` and `$u`.
The numbered `InputN` and `DataN` declarations remain compatibility aliases;
prefer the named types because numbers depend on the selected catalog.

Every Universal Search Query shares three declared types instead of its own copy:
`CodeSearchResults` for its hits, `CodeSearchLookupInput` for a search Query
that answers lookups (`refs`), and `CodeSearchInput`, the same input without
`refs`, for every other search Query. The input type of a search Query
therefore tells whether it can describe known resources.

## Read query results and follow cursors

Queries returning domain data resolve to `CodeQueryResult<T>`, with typed
`data` and optional `page` from the capability result envelope:

```ts
type CodeQueryResult<T> = {
  data: T;
  page?: { hasMore: true; nextCursor: string } | { hasMore: false };
};
```

Use `const { data, page } = await handle.list(input)`. This applies to all
Queries returning domain data, including reads and AI calls. Streaming reads
return their existing `FileRef`; Actions return their domain data directly.
Existing Code that reads Query fields directly must read them from `data` and
pull the current SDK before checking and publishing again.

For a paginated Query, pass `page.nextCursor` unchanged as the next input's
`cursor`. Stop when `page` is absent or `page.hasMore` is false. Choose an
explicit page or item budget for the task; each page consumes one ordinary
capability call from the existing per-run limit. Reaching that limit fails
with `code_call_limit`; pagination never resets it.

For example, this helper reads at most three pages from a fictional workshop
provider's `stock.list` Query:

<!-- code-query-pagination -->
```ts
import { work_shop } from "@sdk";

export default async function readStock() {
  const workshop = work_shop.workshop("workshop-finance");
  let cursor: string | undefined;
  const rows = [];
  for (let pageNumber = 0; pageNumber < 3; pageNumber++) {
    const { data, page } = await workshop.stock.list({ cursor });
    rows.push(...data.rows);
    if (!page?.hasMore) return { rows, complete: true };
    cursor = page.nextCursor;
  }
  return { rows, complete: false, cursor };
}
```

`complete: false` lets the caller distinguish a deliberately capped read from
an exhausted list. The same envelope applies to built-in Queries such as
`mail.conversation.list` and `spaces.task.list`; their generated inputs and
domain data retain each provider's own schema.

## Read a whole Grids table

`records.list` returns up to 200 records per call. This script reads a table
to its end:

```ts
import { app, grids } from "@sdk";

const base = grids.base("00000000-0000-4000-8000-0000000000b1");

app.schedule({ cron: "0 6 * * 1", timeZone: "Europe/Berlin", name: "count-orders", title: "Count orders" }, async () => {
  const rows = [];
  let cursor: string | undefined;
  do {
    const { data, page } = await base.records.list({ table: "orders", limit: 200, cursor });
    if (data.tooLarge) throw new Error(`Record ${data.tooLarge} is too large to read`);
    rows.push(...data.rows);
    cursor = page?.hasMore ? page.nextCursor : undefined;
  } while (cursor);
  console.log(`Read ${rows.length} orders`);
});
export default app;
```

A page ends early when 200 records would be larger than a result may be, so
follow `page.hasMore` and not the number of rows. `data.tooLarge` holds the ID
of a record that is too large on its own; the next page goes on behind it.
Records that others create, change, or delete meanwhile do not make another
one appear twice or go missing. See
[Read a whole Grids table](/en/apps/grids/automation#read-a-whole-grids-table)
for sorting, filters, and records that move while the script reads.

## Supply additional targets and retry keys

If an Action declares `refs: { destination: "workshop" }`, pass another
workshop handle as `destination`. A plain ID or `{ type, id }` object does not
satisfy the handle type.

```ts
await owner.item.move({
  itemId: "item-in-owner",
  destination: work_shop.workshop("workshop-finance"),
});
```

The SDK removes ref fields from domain input and writes their coordinates into
`call.refs`. It similarly lifts an Action's `idempotencyKey` into
`metadata.idempotencyKey`. The key is required when the Action declares
`idempotency: "required"`. Actions with `idempotency: "none"` reject a key,
matching the dispatcher contract. Choose a stable key from
the business operation, such as a message ID and revision. Keys are trimmed,
contain 1–200 visible ASCII characters, and cannot contain spaces. Repeating a key
has the platform's existing idempotency retention of at least 24 hours.
All Actions, including chat delivery and chat turns, use the same scope:
acting user or service account, capability and key, across runs. Personal Codes of one owner share this scope; prefix keys with the Code or business process and the intended occurrence.

Methods resolve the operation's domain `data`, typed from `dataSchema`.
Bridge refusals reject the promise; catch a failure only when the Code can
recover. Read streams return opaque `FileRef` values; write streams need a `file` input.
Other write streams, Actions marked `code: false`, and app-only Queries are
absent from the SDK.

## Choose the execution mode

| Mode | Handle IDs | `app` | `owner` |
| --- | --- | --- | --- |
| `resource` | Dynamic strings allowed | Available | Required fixed resource or app |
| `personal` | Dynamic strings allowed | Available | Absent |
| `code_run` | Dynamic strings allowed | Absent | Absent |

`code_run` uses the same operation signatures for one chat execution. It has
no schedule registrations, version or owner. The chat execution path still
asks for writing Actions as required by the normal approval policy.

## Handle SDK errors

SDK calls reject with `CodeError`, imported from `@sdk`. `KnownCodeErrorCode`
lists platform codes; `CodeErrorCode` also accepts application-defined strings.
Error strings keep their existing values. The checker still reports
`code_code_false` and additionally supplies `aliases: ["code_false"]`.
Checker messages follow the request locale (English fallback); codes do not.
An unknown operation includes an “exists under `<path>`” hint when that
operation is available at another SDK path.

`CodeError` extends `Error`
and exposes `{ code, status, message, details }`. Compare lowercase snake_case
`code`, rather than parsing `message`. A target's 403 and 404 remain distinct
in `status`; local validation uses 400 and unavailable transports use 503.
`details` is null or safe structured metadata, such as an undeclared origin.

## Schedule a recurring local time

For a recurring local time, declare the cron expression and an IANA time zone
on the first argument. Keep the declaration at module level and use constants,
including imported `as const` objects:

```ts
app.schedule({ cron: "0 9 * * 1", timeZone: "Europe/Berlin", name: "weekly-report" }, async () => {
  // Runs at 09:00 in Berlin, including after a daylight-saving change.
});
```

Use one schedule object: `{ cron | at, timeZone?, name, title? }`. Without
`timeZone`, Core uses the Cloud instance's default time zone (`app.timezone`,
configured in Administration). Put `name` and `title` in this same object. A local minute skipped by the spring clock
change does not run, and a repeated autumn minute runs once, at its first
occurrence. The checked manifest retains the declared `timeZone`.

The handler receives `{ runId, scheduledAt, input }`. `runId` identifies the
same durable run on retries. `scheduledAt` is the original tick's ISO instant,
retained when explicitly rerunning a failed tick,
or `null` for a manual start. `input` is the manual `core.code.run` input,
or `null` for a tick. Use `scheduledAt` in occurrence keys so a delayed retry
keeps the original identity; use `runId` for a distinct effect per manual run.

## Run once at a chosen time

Pass an absolute date-time and an IANA time zone instead of a cron string:

```ts
app.schedule({ at: "2026-12-01T09:15:30+01:00", timeZone: "Europe/Berlin", name: "summary-once", title: "Send summary" },
  sendSummary);
```

The declared fields must be constants. `at` includes seconds and `Z` or a numeric UTC offset and
selects the exact instant; optional `timeZone` controls its displayed local
time and otherwise inherits `app.timezone`. The handler registers when the module
loads and runs only when Core admits the due entrypoint. A changed date needs
a new checked version and activation. Keep the name to retain the automation's
identity. Manual starts remain available independently of its scheduled run.

Core admits a due one-time schedule on its next recovery pass, normally within
five seconds. It can recover it after downtime for seven days. Older dates do
not run automatically. The run has the same retry and approval rules as a cron tick. If its previous
run is queued or running, the one-time date stays pending until that run ends
or the recovery window expires. A consumed date does not run again after a restart or version
activation. The automation list shows its `at`, `timeZone`, and a null
`nextRunAt` once consumed or expired.

## Start a new Gustav chat

Use `core.ai.chat.create({ title, idempotencyKey })` to create an empty
personal chat. The title contains 1–120 characters and remains unchanged by
the first message and automatic enrichment. Titles made only of controls or
invisible format characters are rejected; direction controls are removed and
emoji joiners are preserved.
The result is `{ chat: { type: "core.ai.chat", id }, open }`.

```ts
const created = await core.ai.chat.create({
  title: "Weekly briefing",
  idempotencyKey: "weekly-briefing-chat",
});
await core.ai.chat(created.chat.id).send({
  text: "Prepare my weekly briefing in this chat.",
  idempotencyKey: "weekly-briefing:first-message",
});
```

Creating a chat uses `silent_you`; it does not run a model or consume an AI
turn. `send` is a separate Action with its own key and AI admission. The same
creation key and input recover the original active chat for the same person,
including across different Codes. Gustav derives its key from the conversation
and tool call, so it deduplicates only approval or replay of that same tool call.
Changed input returns `IDEMPOTENCY_CONFLICT`. An archived or deleted result
returns `chat_unavailable`; replay never creates a replacement. Use a new key
when the person intends another chat.

When passed as an `ai.generate` tool, creation lets the model choose titles and
create chats within the run’s existing call and tool-round limits. Supply the
Action directly in Code when its title and creation key must stay fixed.

Creation uses the same source-authority and chain checks as `send`: unrestricted
person sessions, person-initiated Gustav turns and personal Code are allowed.
App sessions and tool-limited source chats return `source_restricted`. A turn
started by Code or another chat cannot create a chat (`chat_chain_forbidden`).
Service accounts cannot create personal chats. Gustav asks the person the first
time and can remember their choice through the normal `silent_you` approval.

## Write to your Gustav chat

When Gustav uses `ai.chat.send` from one chat to another, Cloud adds a completion
activity to the source chat after the target turn ends. It distinguishes success,
failure and cancellation and links to the result. The activity starts no new
turn; it is not another message sent through the SDK. Personal Code keeps reading
its send receipt through `ai.chat.read` to inspect progress and the answer.

Personal Code can write to its currently bound chat with `chat.send`. Code
created through `code_init` starts bound to the chat where Gustav created it. In
a chat of a shared agent it starts without a chat, because Code writes only into
chats of agents that belong to its person alone:

```ts
import { app, chat } from "@sdk";

app.schedule({ cron: "0 9 * * 1", name: "morning-briefing" }, async ({ runId }) => {
  await chat.send({
    text: "Prepare my morning briefing using these facts.",
    context: "Fictional source data",
    idempotencyKey: `morning-briefing:${runId}`,
  });
});
export default app;
```

`chat.send` has exactly the same input and result as `core.ai.chat(id).send`.
The `chat` export is available only for personal Code, when the live catalog
offers `core.ai.chat.send`; resource Code and one-off `code_run` do not export it.
The binding is read at each call, so choosing another chat needs no source
change, new version or administrator approval. The chat's model and
files determine the resulting turn. Admission checks the binding revision again
under the Code row lock. A changed revision returns `chat_busy` (409) before
queuing; retry with the same idempotency key to use the current binding.
Already queued messages keep their target.
The binding is a default destination; explicit chat handles remain available.
Saved Code calls Send directly with fixed instructions; it cannot pass
`chat.send` to `ai.generate` or `ai.decide` as a model-controlled tool.

Only the personal owner may change the binding; a shared Code editor cannot.
Read its revision and state through
[`code.chat_binding.read`](/en/docs/platform/code-data-model#choose-a-personal-codes-chat).
`chat_unbound` means that no chat is bound. `chat_unavailable` means that the
bound chat was archived or deleted, or is no longer the owner's active chat.
Both return HTTP 409 during bound-chat resolution, before queuing a message.
Choose another own active chat or restore the
archived chat. When the running version, or the newest version before activation,
uses `chat.send`, a missing, archived or deleted bound chat supplies the
`chat_missing` attention reason and a recoverable notice on the Code page and in
Waiting for you. This also applies before the first binding. Code that does not
use `chat.send` needs no bound chat.
Explicit chat handles return `NOT_FOUND` (404) for missing, archived or foreign
chats, keeping those targets hidden. For a chat of a shared agent that the person
may open, they return `chat_of_shared_agent` (403). If a resolved bound chat
becomes unavailable during preparation, the subsequent chat lookup also returns `NOT_FOUND`.

The checker records `chat.send` as `core.ai.chat.send` with dynamic target
`{ type: "core.ai.chat", id: null }`; normal policy, authority and chain checks
still apply. At runtime, `chat` is an ordinary chat handle whose fixed ID is
`CODE_BOUND_CHAT_ID` (`"bound-chat"`, exported by `@k2b/cloud/code`). Send resolves
the current binding for a personal Code run; the bridge uses its normal call
shape. Explicit use of this reserved ID also counts as a dynamic target. For fake test fixtures, match
`target: { type: "core.ai.chat", id: "bound-chat" }`; no real chat is looked up
during testing.

Use `core.ai.chat(chatId).send` to write one exact message to an owned active
chat. Gustav answers using the person's current model grants, tools and approval
rules. Discover the actual chat ID and generated handle first:

```ts
import { app, core } from "@sdk";

app.schedule({ cron: "0 9 * * 1", timeZone: "Europe/Berlin", name: "morning-review" }, async ({ runId, scheduledAt }) => {
  const sent = await core.ai.chat("Chat23").send({
    text: "Review my open work and prepare a short plan in this chat.",
    idempotencyKey: `morning-review:${scheduledAt ?? runId}`,
  });
  console.log(sent.id, sent.status);
});
export default app;
```

`Chat23` is fictional. `text` contains 1–10,000 characters after trimming;
optional `context` contains at most 10,000 characters of untrusted source data.
Keep instructions in `text` and changing facts in `context`. Saved Code must
supply the input object directly at the call site. Its `text` must be a string
literal or a const string initialized from fixed literals, including named imports of
const strings. Event fields, query results, model output, mutable strings and
dynamic templates are rejected with `code_chat_text_fixed`, even when a type
assertion claims they are literals. Put those values in `context`. One-shot
`code_run` calls are exempt from this static rule. Saved Code also cannot
bind Send as a model tool, since the model would choose the instruction. For a prepared
number, ask Gustav to confirm the supplied data in one sentence, without a new
calculation. Every send can start an AI turn and incur its normal costs.

The Action returns `{ id, chatId, status, reason, origin }` promptly. Status is
`queued`, `running`, `waiting`, `done`, `failed` or `cancelled`. A busy chat keeps
the message in its existing queue, without consuming the person's draft. Read
one later snapshot with `core.ai.chat.read({ id: "Chat23", message: sent.id })`;
the Query returns `{ data: { chat, view, messages, message } }`. Here `message.origin`
can be missing: it is there only when the reader may also read the chat that the
message came from. Check it before you use it. The canonical
reader's `view` supplies the authorized title and permission. An automatic budget
stop remains in `messages` with `safetyStop.reason` (`model_calls`, `input_tokens`, `output_tokens` or `repeated_error`)
and a localized notice in `text`. This also covers Code-authoring stops and
keeps every returned message text nonempty. Finish the Code run
when a person must answer; do not poll for approval.

One required key identifies the intended message across Code runs for the same
account and operation. Repeating it recovers the accepted message; the dispatcher
may replay its admission response. Use `ai.chat.read` for current state. Changing
text or context under that key returns `idempotency_conflict`. The accepted
receipt keeps its original destination after a chat-binding change, queue
removal, or a later budget refusal. A new destination needs a new key.

Sends from Code and from other chats have 32 pending places per chat, separate from
the person's composer queue. Each source Code or source chat can occupy one
place in a destination chat. Further sends return `chat_busy`; use a later
scheduled run to try again. Cloud rechecks ownership, source authority, enabled
Code and allowances when the message starts. A failure at this point is final
for that message, releases its place, and lets the next queued message start.
Re-enabling Code does not restart failed messages. The person may remove a
waiting automation message, but cannot edit or retry it.

An unrestricted signed-in person, a person-initiated Gustav turn and personal
Code may send to that person's active chat. Personal Code only reaches chats of
agents that belong to the person alone, and a shared agent's chat returns
`chat_of_shared_agent`. App sessions and source chats with
an `allowedTools` ceiling return `source_restricted`. Service accounts and other
people's chats are refused. A turn initiated by Code or another chat cannot send
again (`chat_chain_forbidden`). Retry, resume and queue promotion preserve the
original initiator; missing trigger information never grants chaining authority.

Only `ai.generate`, `ai.decide` and `ai.chat.send` count as Code AI operations.
`send` qualifies for automatic `ai_chat_you` only with a positive reference price
and a known context window. Zero-priced and unpriced models stop with
`host_rejected` and a localized explanation naming the automation and model.
An administrator can configure the model's reference price.
See [Code policy](/en/docs/platform/code-policy#ai-in-a-personal-chat).
Chat reads use `read`. Each provider request checks the remaining Code and
owner allowances. The technical limits per turn are 192,000 input tokens,
12 model calls and 12,000 output tokens, including compaction. The Code
mandate never passes to the target chat's tools.

## Name an automation

Give a schedule a stable name for manual execution and an optional readable
title in the schedule options object:

```ts
app.schedule({ cron: "0 8 * * 1", name: "weekly-review",
  title: "Weekly review",
}, weeklyReview);
```

`title` is optional. It is trimmed, must contain 1–200 characters, and must be
one line of plain text without HTML markup or control/format characters.
Cloud displays it as escaped text. Declare a constant title; imported options
need literal types, for example `as const`. The title appears wherever people
see the automation; without one, Cloud names it by what starts it (an event
and its place, a page's method and path, or a schedule's time) and otherwise
shows its identifier. Changing a title
creates a new checked version with the usual review and activation rules.
Titles need not be unique; the stable name identifies the automation.

Names contain letters,
digits, dots, underscores or hyphens, start with a letter or digit, and must be
unique in the module. Keep the name across versions to identify the same task.

## React to resource events

Personal, resource-owned and app-owned Code can react to a declared automation
event at a place its executing account can read. Pass a handle from the flat
SDK to select the place:

```ts
import { app, spaces, notebooks } from "@sdk";

app.on(spaces.space("Spc001"), "spaces.item.due", async event => {
  // Read the task through spaces.item.read({ id: event.subject.id }).
});
app.on(notebooks.notebook("Ntb001"), "notebooks.note.created", async event => {
  // event.place is the notebook; event.subject is the new note.
});
export default app;
```

Use event names offered by the generated SDK. The event must declare the
handle's type as its place. Event names and place IDs must be constants at
module level. One handler per event and place is allowed; combine rules for
that pair inside its handler. The same event may have handlers at several
places. Events without a place and declarations with `automation: false`
cannot start Code.

Without a handle, `app.on(event, handler)` still uses the resource that owns
this Code. For example, mailbox Code can keep
`app.on("mail.message.received", handler)` unchanged. Personal Code has no
implicit place and must supply a handle.

Give an event automation a short display title with a literal options object
before its handler. Both forms support it:

```ts
app.on("grids.record.saved", { title: "Calculate VAT" }, async event => {
  // Prepare amounts when an invoice record was saved.
});
app.on(spaces.space("Spc001"), "spaces.item.due", { title: "Prepare reminders" }, async event => {
  // Read the due item.
});
```

The title is checked as plain text, at most 200 characters. It does not change
the event, its resource, grants or stable entrypoint. Localize the title when
generating a template source.

The handler receives the typed reference envelope: `id`, `type`, `version`,
`source`, `time`, `subject`, `place`, optional `cause`, and `data`. The type of an
event whose application declares a [group](/en/docs/platform/app-events#say-what-belongs-together)
also has an optional `group`. An event from before that declaration arrives
without one. A group does not decide whether or in which order a handler runs. Data stays
reference-only; the event grants no access. Actual SDK calls still check their
current target permissions. Share each event place
with the executing account before activation. Personal Code uses its owner's
account, including its current source-app access; resource-owned and app-owned
Code use their dedicated Code account.
Activation refuses a place the account cannot read. Cloud checks again before
every run, including catch-up, retries and deliberate reruns. A withdrawn
share prevents the next run; Runs shows that the account can no longer read
the event place, with retry available after access is restored.

Checking records each exact place, event and version in the immutable manifest
shown in the version approval. The checked bundle and Core refuse an event
from any other place. Activation installs these subscriptions with the
approved version's execution mandate. Own-place entrypoints retain
`event:<event-type>@<version>`; foreign-place entrypoints use a checked `:place:<index>` suffix.
Read the event metadata for the exact place; the name stays within the Runner
entrypoint budget even when the place has a long identifier. Runs for one Code and place execute in order without overlapping,
even across different event types. Existing run, backlog and capability
budgets apply; `core.code.event_backlog` also bounds registrations per Code.
See [Code runs](/en/docs/platform/code-runs#understand-event-deliveries) for
pause, replay, deduplication and queue behavior.

For an incoming-mail pattern, ordered helper functions, catch-up and real-message
preview, see [Mail automations with Code](/en/docs/platform/mail-code-automations).

## Serve routes

Resource-, app-owned and personal Code can register routes. Register routes at
module scope with literal paths. Core hosts the active, approved version at
`/code/<code-id>/…`:

```ts
import { app } from "@sdk";

app.get("/hello/:name", c => c.json({
  hello: c.req.param("name"),
  visitor: c.user?.id,
}));
app.get("/health", { public: true, title: "Service status" }, c => c.text("Ready"));
app.post("/save", async c => {
  const allowedUserIds = ["u_example"];
  if (!c.user || !allowedUserIds.includes(c.user.id))
    return c.json({ error: "forbidden" }, 403);
  const input = await c.req.json();
  // Validate input and perform any authorized SDK calls here.
  return c.redirect("/hello/saved");
});
```

Route handlers and middleware receive `c.locale` (the resolved BCP 47 request
locale) and `c.timeZone` (the resolved IANA visitor zone). Core uses the same
request preferences and installation defaults as other Cloud pages. For example,
format with `new Intl.DateTimeFormat(c.locale, { timeZone: c.timeZone })`, and
use the named zone when interpreting local date inputs. These values are
presentation metadata on public and member routes, not authority. Core forwards
neither cookies nor incoming headers to Code. Older queued requests without
this metadata use `en` and `UTC`; existing saved bundles keep their behavior
until a new version uses these fields.

`get`, `post`, `put`, `delete` and `all` accept a handler and optional
`{ public: true | false, layout: "plain", scripts: true, title: "Page name" }`; `scripts` lets the
route's pages run their own JavaScript and needs the `page_scripts` policy row
([Code policy](/en/docs/platform/code-policy#pages-with-their-own-scripts)); `layout` is described in
[Where a page appears](#where-a-page-appears). Paths contain literal segments and named parameters
such as `:id`; declarations match in order. A literal segment may hold dots,
such as `/export.csv`, but is never `.` or `..`. `HEAD` uses the GET handler.
Handlers return a page (`` html`…` ``), `c.html(page, status?)`, `c.json(value, status?)`,
`c.text(text, status?)`, `c.file(body, { name, type? })` or
`c.redirect(path, status?)`. Redirects stay inside this Code's namespace;
`/next` resolves to `/code/<code-id>/next`. Code cannot return arbitrary headers
or cookies. Routes support `app.get(path, options, handler)` (and the same
order for `post`, `put`, `delete` and `all`) so the handler stays last.
`app.get(path, handler, options)` remains a compatibility overload.

Pages default to status 200. `` c.html(html`…`, 500) `` returns a recovery page
with an error status; it preserves HTML escaping and leaves the original page
unchanged. The status must be an integer in 200–299 or 400–599, excluding
204 and 205, which cannot carry an HTML body. A 3xx page without a Location
header cannot redirect; use `c.redirect` instead. Invalid values throw
`code_invalid_response`.

A returned status of 500 or higher counts as a failed run, including JSON and
text responses. A returned 4xx counts as a successful run: it is an expected
refusal. The route's existing page data-access checks still apply before Cloud
delivers the response. These requests are never automatically retried.
When the data owner is unavailable, Cloud's own 503 page may appear instead
of the Code's recovery page.

An optional `title` names a page in the Code page list and its owner's
navigation for member GET pages only (including `app.all` routes that serve
GET). POST, public and parameterised routes are never listed. A route's title
also names its runs. Give viewing routes page names and routes that change data
action names, such as `app.post(path, { title: "Record return" }, handler)`.
It must be constant plain text of 1–200 characters after trimming,
without markup, control, formatting or line-separator characters, just like a
schedule title. Choose the title in the Code's language. Without a title, the
root keeps the translated “Home page” label and other pages use their path.
The title is checked version metadata; it changes no route, permission or
approval requirement. The HTML `<title>` still names the opened page's header
and browser tab.

At runtime, an invalid route title reports `code_sdk_invalid_route_title`;
the static checker reports `code_static_title` before saving the version.

`c.file` accepts text, a `Uint8Array`, an `ArrayBuffer`, a
`ReadableStream<string | Uint8Array>`, or a synchronous/asynchronous iterable
of text and byte chunks. Yield rows as they become available and keep source
queries paginated. Cloud applies backpressure and does not collect the file.
The operator's `core.code.file_bytes` and `core.code.wall_clock_ms` bound the
download; a limit, source failure or cancellation fails the transfer visibly
in the browser. A file is always an attachment, including when its media type
is HTML. There is no page download API: use a link to an own route.

For DATEV CSV, import `datevCsv`, `DatevCsvHeader` and `DatevPosting` from `@sdk`.
`const csv = datevCsv(header)` returns `csv.header` (BOM, batch header and
column names) and `csv.row(posting)` (one CRLF-terminated row). Both use the
stdlib DATEV 700/13 EUR serializer. Supply validated accounting data; the row
formatter refuses invalid fixed-cent amounts, directions, dates outside the
period and accounts longer than the configured length plus one. Yield the
header, then one formatted row at a time through `c.file`.

`c.req` provides `path`, `method`, `raw`, `param(name)`, `query(name)`, `json()`,
`text()` and `formData()`. `c.req.path` is the Code-relative path decoded once
per segment, the same path used to select middleware. Static route segments
must match their declared spelling exactly. Named parameters accept encoded
data; `c.req.param(name)` returns that segment decoded once. Encoded separators
and dot segments are refused. `c.req.raw` retains a URL-encoded pathname.
Core forwards only the request data and normalized content type, never
incoming request headers, browser cookies or credentials.

Non-public routes open for every signed-in member of the Cloud, for personal,
resource and app Code alike. Guest accounts get 403 `code_members_only`
before the Code runs. A manual automation pause keeps routes reachable under
the same checks. A person who opens a refused, missing or policy-paused page in
the browser sees the Cloud's "not available" page instead of a code, the same
one in every case; scripts and the page's own requests keep the JSON codes.
These routes run with the Code account's authority; personal Code uses its
owner's mandate. Check `c.user` before reading private data or performing
effects. For an owner-only page, compare `c.user.id` to the
intended person's ID in shared middleware or in every protected handler.

Routes require a signed-in member's session by default; guests are refused.
Check `c.user` in the handler when access depends on the visitor:

```ts
type CodeUser = {
  id: string;
  username: string;
  groupIds: string[];
  groupNames: string[];
  kind: "user" | "guest";
  name: string;
};
```

`id` is the Cloud user ID, `username` is its login handle, `groupIds` and
`groupNames` are the effective groups' IDs and names respectively. `kind` is
the account profile, always `"user"` on a page that is not public, and `name`
is the display name.
Service accounts cannot visit private pages and are never
projected into `c.user`.

Public routes never see who is signed in. To recognise visitors, leave out
`public`; then a signed-in member may request the page. The handler may restrict
its audience, and the visitor still needs Read access to the named resources
queried by the page unless it declares `owner-data`.

The Code overview, Routes and Rights tabs state that member routes require
sign-in, exclude guests and Code may restrict access; GET routes without
`owner-data` also note that data requires Read access. Other routes do not
claim this data condition: withholding a response does not prevent an effect.

Public routes also require the `public_routes` policy classification and version-bound
administrator approval by default. Existing policy tables initially forbid this new
classification until an operator chooses its rule. Public routes require the literal `{ public: true }` in the checked
version and always receive `c.user === null`, including for signed-in visitors.
There is no platform audience or implicit access to underlying resources.
SDK calls retain the Code's execution principal and its existing grants;
the visitor's grants never become data authority.

Signed-in page requests share a limit of 20 requests per minute per visitor,
across Code pages. Public routes retain their per-IP and per-Code limits.

Non-public POST, PUT, PATCH and DELETE routes need a session-bound CSRF token.
Read `X-Code-CSRF` from a preceding GET response and send it as the same header,
retaining the session cookie. URL-encoded forms may submit it as `_csrf`; Core
removes that field before dispatch. A token from another session or another
Code is refused. Public routes never use a session, CSRF token or binding
cookie; public forms work without a token.

Requests share runner slots and Code concurrency limits. Their eight-second
budget includes queueing; busy admission returns 503 and a deadline returns
504. Mutations are never automatically retried. JSON, plain text and
URL-encoded bodies are supported, up to 8 KiB (4 KiB for public routes).
Non-file responses are at most 128 KiB. Streamed files retain the runner slot
until completion and use the operator's file-byte and wall-clock limits.
Public requests share a 20-per-minute limit per
client network and per Code. The Code page lists route entrypoints and their
last results; request runs appear in Runs with their timing and capability
calls. Visitor input and response payloads are transient.

Eligible event payloads come from event schemas; events with
`automation: false` are absent. `nav`, `webhook` and `fetch` are not app
methods; the typechecker rejects them.

## Middleware and request variables

`app.use(async (c, next) => …)` runs before all HTTP routes registered after
it. `app.use("/private", …)` applies to `/private` and its child paths, but not
`/privately`. Write the optional prefix as a string literal of path segments;
path variables and casts are rejected. Use `/` or omit it for all paths. Several middleware functions run in
registration order. Code after `await next()` runs in reverse order as the
handler returns. Return a context Response to stop, or call `next()` once.
Use `return next()` when no work follows it. Catch errors around `await next()`
to return your own failure response. Check access before calling `next()`:
work already started downstream is allowed to finish. Without a Response or
a call to `next()`, the request fails with `code_invalid_response`.

Declare request variables once with the generic on `use`, and capture its
returned app for the later registrations:

```ts
import { app } from "@sdk";
type Variables = { kunde: { id: string }; requestLabel: string };
const routes = app.use<Variables>(async (c, next) => {
  c.set("kunde", { id: c.req.query("kunde") ?? "default" });
  c.set("requestLabel", "Account");
  return next();
});
routes.get("/account", c => c.json({
  customerId: c.get("kunde").id,
  label: c.get("requestLabel"),
}));
export default routes;
```

`c.set` accepts only declared keys and their value types; `c.get` returns
the declared value type. Values live for one request, including while it
awaits SDK calls. They are never copied to the next request. Initialize a
variable before reading it; if it may be missing, include `undefined` in
its declared type. A prefix-scoped initializer must cover every route that
reads its variables. `app` and the returned `routes` register on the same
app; the return carries the variable types for subsequent handlers.

Middleware runs on matching public routes too; `c.user` remains `null`.
[Access checks](#check-access) shows how to keep public paths reachable.
SDK calls in middleware use the same Code account, approval and declared-set
checks as calls in handlers. Register `use` at module scope, as a statement
or as the initializer of a `const` binding. Schedules and events do not run
HTTP middleware.

## Check access

Every non-public route admits every signed-in member; guests are refused.
Check access in each protected handler before reading data or performing effects.
Shared checks may use `app.use()` before the routes they protect. Prefer handler
checks to exceptions based on path prefixes, especially when public and private
routes share a Code. SDK calls use the Code account's grants, including
shares given to resource Code's service account. The visitor's permissions
do not limit those calls. Public routes have `c.user === null`.

`code_check` warns, without blocking the version, about two cases:

- `code_route_unchecked`: a non-public route whose handler and matching
  `app.use()` before it never read `c.user`. Every member can open it, and it
  runs with the owner's rights.
- `code_route_before_middleware`: a non-public route registered before an
  `app.use()` whose prefix matches it. That middleware never runs for it.

Only a read of `c.user` in the handler itself, or in middleware registered
before it whose prefix covers the whole route, counts. A check in a helper or
callback function is not recognized, and middleware in another module counts
only while no module uses a top-level `await`.

When several private handlers share a rule, scope it with `app.use("/private", …)`
before their registrations. Declared middleware prefixes share the routing
contract; avoid hand-written `c.req.path` checks that exempt public paths.
Returning a Response stops before the handler; `return next()` continues.
This check also covers later POST, PUT, DELETE and ALL routes under the prefix:

```ts
import { app } from "@sdk";
const allowedUserIds = ["u_example"];
app.use("/private", async (c, next) => {
  if (!c.user || !allowedUserIds.includes(c.user.id))
    return c.json({ error: "forbidden" }, 403);
  return next();
});
app.get("/private/account", c => c.json({ allowed: true }));
app.get("/public/status", c => c.text("Ready"), { public: true });
export default app;
```

Without a prefix, middleware runs on **every** later HTTP route, including
public routes. Scope access rules with a private prefix instead of exempting
public paths. Public
routes still run through matching middleware with `c.user === null`, even
when the visitor is signed in. Registration order matters: earlier routes,
schedules and event handlers are unaffected. Middleware changes neither the
execution owner nor approval requirements; its own SDK calls are checked
and must belong to the version's declared capability set.

Use one explicit field per identifier. `id` is the immutable Cloud user ID;
`username` is the short login handle. `groupIds` and `groupNames` contain the
effective Cloud group IDs and names. IPA groups have Cloud UUIDs assigned on
sync and their IPA group names. Names may change and may coincide with IDs or
usernames. Prefer IDs when the rule must survive a rename. There is no mixed
user/group or ID/name lookup. Group names can repeat across identity providers; a name check admits all matching groups. Prefer `groupIds` for an unambiguous group authorization rule.

A fixed list of user IDs:

```ts
import { app } from "@sdk";
const allowedUserIds = ["u_example"];
app.get("/", c => {
  if (!c.user || !allowedUserIds.includes(c.user.id))
    return c.json({ error: "forbidden" }, 403);
  return c.json({ allowed: true });
});
export default app;
```

A fixed list of login handles, compared only to `username`:

```ts
import { app } from "@sdk";
const allowedUsernames = ["alex"];
app.get("/", c => {
  if (!c.user || !allowedUsernames.includes(c.user.username))
    return c.json({ error: "forbidden" }, 403);
  return c.json({ allowed: true });
});
export default app;
```

A group name, or independently a group ID. Each route below defines its own
rule; the routes do not combine user and group identifiers:

```ts
import { app } from "@sdk";
const allowedGroupNames = ["support"];
const allowedGroupIds = ["00000000-0000-4000-8000-0000000000aa"];
app.get("/by-group-name", c => {
  if (!c.user || !c.user.groupNames.some(name => allowedGroupNames.includes(name)))
    return c.json({ error: "forbidden" }, 403);
  return c.json({ allowed: true });
});
app.get("/by-group-id", c => {
  if (!c.user || !c.user.groupIds.some(id => allowedGroupIds.includes(id)))
    return c.json({ error: "forbidden" }, 403);
  return c.json({ allowed: true });
});
export default app;
```

A Grids allowlist can hold separate text fields for a user ID, username,
group ID and group name. Look up the real base ID, table name and field
names in Grids before writing the call. Give the Code account read access to
this base; allow only trusted editors to change the allowlist. Each non-empty
field below grants access through its matching identity field. Keep this
allowlist within one complete page (at most 50 records); a longer list
refuses access, and a failed call ends the request with an error. The
example base ID and names are fictional.

```ts
import { app, grids } from "@sdk";
const allowlist = grids.base("00000000-0000-4000-8000-0000000000b1");
app.get("/", async c => {
  const user = c.user;
  if (!user) return c.json({ error: "forbidden" }, 403);
  const { data: result } = await allowlist.records.list({ table: "allowlist", limit: 50 });
  if (result.matching > result.rows.length)
    return c.json({ error: "forbidden" }, 403);
  const allowed = result.rows.some(row => {
    const { uid, username, group_id: groupId, group_name: groupName } = row;
    return (typeof uid === "string" && uid !== "" && uid === user.id)
      || (typeof username === "string" && username !== "" && username === user.username)
      || (typeof groupId === "string" && groupId !== "" && user.groupIds.includes(groupId))
      || (typeof groupName === "string" && groupName !== "" && user.groupNames.includes(groupName));
  });
  if (!allowed) return c.json({ error: "forbidden" }, 403);
  return c.json({ allowed: true });
});
export default app;
```

## Generate and host an SDK

Platform tools import `generateCodeSdk` from `@k2b/cloud/code`:

```ts
import { generateCodeSdk } from "@k2b/cloud/code";

const sdk = generateCodeSdk(manifests, {
  mode: "resource",
  owner: { kind: "resource", ref: { type: "work-shop.workshop", id: "workshop-owner" } },
});
```

Supply the current validated `CapabilityManifest[]`. Write `sdk.declarations`
as `sdk.d.ts`, `sdk.runtime` as `sdk.js`, and resolve `@sdk` to that pair in
the checker and bundler. Both generated files are standalone. JSON Schema
shapes become structural TypeScript; constraints such as string lengths
remain validated by the dispatcher. Local schema references are supported;
unresolved or external references fail generation.

`GeneratedCodeSdk` contains a version-1 `CodeSdkManifest` with:

- `apps`: module export names and originating manifest hashes;
- `handles`: target Types, factory property paths and app export names;
- `operations`: qualified IDs, method paths, targets, refs, input/data schemas,
  schema hashes and idempotency policy;
- `omitted`: excluded operation IDs, targets, mapped method paths and reasons,
  so the checker can explain unavailable camelCase calls;
- `events` and `appMethods`: eligible events and supported app registration methods;
- `mode` and optional `owner`: the execution mode and fixed owner.

The checker uses these paths with the user's source to resolve handle literals and
permissions. This generation manifest is not a checked version manifest or
an authorization grant.

The runtime exports an internal `__codeSdk` control object for the trusted
host. Import the SDK and bind it once **before evaluating the user module**
with `__codeSdk.bind(cloud)`, where `cloud` satisfies
`CodeSdkBridge`. Each method calls `cloud.call(capability, invocation)`.
`CodeSdkInvocation` separates the canonical `NormalizedCapabilityCall` in
`call` from transport metadata in `metadata`; hash only `call` with
`capabilityCallDigest`. The bridge resolves domain data and throws on refusal,
matching the runner's `cloud.call(operation, input)` seam. It attaches run
identity and credentials outside the sandbox. The checker must reserve
`__codeSdk` for the host and reject imports of it from user code; hiding it
from declarations alone does not enforce that rule.

`__codeSdk.entries()` returns schedule and route descriptors. Schedules carry `kind`, `cron`, optional `at` and `timeZone`, and
an `entrypoint` equal to the required schedule name, plus `title` when declared.
Reordering registrations preserves each schedule’s identity across versions.
Registration does not execute callbacks. The checker must import Code once
to collect its registrations. Core uses those descriptors to schedule work;
the trusted bundle wrapper invokes
`__codeSdk.run(entrypoint, context)` for the selected callback. The one-shot host binds
the bridge and executes its Code directly instead.

`CodeSdkOptions`, `CodeSdkOwner`, `CodeSdkOperation`, `CodeSdkHandle`,
`CodeSdkInvocation`, `CodeSdkCallMetadata`, and `CodeSdkBridge` are exported with doc comments for checker, test-kit,
CLI and chat consumers. The SDK imports no database, broker, storage or
credential clients.

The [Code checker](/en/docs/platform/code-checker) consumes this generation
manifest to produce the immutable `CodeVersionManifest`, source locations,
permission changes, and the runner's ESM bundle.

## Key-value

Data that people should see or edit belongs in Grids. State that only the Code
remembers for itself, such as sync positions, processed IDs, small caches and
counters, belongs in `kv`, or in `db` when it needs SQL.

```ts
import { app, kv } from "@sdk";

app.schedule({ cron: "0 8 * * *", name: "remember-run" }, async () => {
  const previous = await kv.get<string>("last-run");
  console.log({ previous });
  await kv.set("last-run", new Date().toISOString());
});
export default app;
```

| Method | Result |
| --- | --- |
| `kv.get<T>(key)` | The JSON value, or `undefined` for a missing key; `T` describes the expected value without validating it |
| `kv.set(key, value)` | Stores or replaces a JSON value; returns `Promise<void>` |
| `kv.delete(key)` | Removes a key, including when already absent; returns `Promise<void>` |
| `kv.list(prefix?, { limit?, after? })` | Keys in UTF-8 byte order with a literal, case-sensitive prefix; omitted prefix matches all keys |

Keys are nonempty strings of at most 512 UTF-16 code units, the same string
budget as a Cloud resource ID. A list prefix may be empty. Serialized JSON
values use at most 8,192 UTF-8 bytes, one quarter of Code's 32 KiB maximum
call input budget, leaving space for JSON escaping, SQL and the key. Cycles,
`undefined`, non-finite numbers and non-plain objects (Map, Set, Date and class
instances) are rejected, including when nested. Use JSON scalars, arrays and
objects whose prototype is `Object.prototype` or `null`. Lists default to at most 85
keys and accept integer limits from 1 to 85. This cap fits the database's
256 KiB result budget even with maximum-length, JSON-escaped keys. To continue,
pass the last returned key as `after` with the same prefix; stop when a page
has fewer keys than `limit` (85 by default). `after` has the same bounds as a
key. Ordering is SQLite's binary UTF-8 byte order, which can differ from
JavaScript's default string sort.
Bound the total pages or items per run, just as for application Queries.
Invalid keys, values and limits raise `CodeError` with `code_kv_key`,
`code_kv_value` and `code_kv_limit` respectively.

The first `kv.set` lazily creates the reserved table `code_kv` in this Code's existing
database. `code_kv` is reserved: don't create, alter or drop a table with this
name; read it only for debugging. Do not change its contents through SQL.
It shares `db`'s storage quota, version lifetime, pause behavior, deletion and
SQLite exports.
`get`, `list` and `delete` first check whether the table exists: they use one
database bridge call when absent and two when present. Missing values and
tables return `undefined` or an empty list; deleting an absent table does nothing.
Reads only issue queries, so a run that only reads `kv` keeps its ordinary
automatic retry eligibility. The first `set` per run uses two bridge calls,
then one for each later `set`. Lower administrator call-input limits
still apply. Reads are separate from writes: `get` followed by `set` is not
atomic. Use `db.batch` with your own table for atomic SQL changes. Temporary
`code_run` projects have neither `kv` nor `db`.

## Database

Every lasting Code, personal or resource-owned, has its own SQLite database.
Import `db` or `kv` from `@sdk`. Cloud creates the database on its first call; checking,
submitting and opening the Code page do not create it. Data survives new Code
versions. Deleting the Code, or deleting its owner, also deletes its database.
Code pages and `cld code show <code>` show storage used, the current limit and
the owner's reserved capacity. Editors and administrators can export a SQLite
snapshot from the page or with `cld code db export <code> --out <file>`.
Pausing a Code preserves its data, including data used by historical versions.
See [Code storage](/en/docs/operations/code-storage) for lifecycle and exports.

```ts
import { app, db } from "@sdk";

app.schedule({ cron: "0 8 * * *", name: "daily-count" }, async () => {
  await db.exec("CREATE TABLE IF NOT EXISTS counts (day TEXT PRIMARY KEY, total INTEGER NOT NULL)");
  await db.batch([
    { sql: "INSERT INTO counts(day, total) VALUES (?, ?) ON CONFLICT(day) DO UPDATE SET total = total + excluded.total", params: [new Date().toISOString().slice(0, 10), 1] },
  ]);
  const rows = await db.query<{ day: string; total: number }>(
    "SELECT day, total FROM counts ORDER BY day DESC LIMIT ?", [7],
  );
  console.log(rows);
});
export default app;
```

| Method | Result |
| --- | --- |
| `db.query<Row>(sql, params?)` | Rows directly as `Row[]`; the generic describes the expected rows and does not validate them |
| `db.exec(sql, params?)` | `{ changes: number }` for one write or schema statement |
| `db.batch([{ sql, params }])` | `{ changes: number }[]` in statement order; all statements commit together or roll back |

Use `?` placeholders and bound parameters for values. Parameters accept strings,
finite numbers, booleans and `null`; they cannot substitute table or column names.
Never concatenate outside input into SQL. `query` accepts read statements only.
Keep database schema changes compatible with any overlapping older runs.

Each call, including one batch, spends one run bridge call. The existing call
input budget bounds SQL and parameters; each statement has a maximum of 15 seconds,
within the remaining run deadline. Results are limited to 256 KiB, so select only
the columns and rows you need. RSQL also enforces statement and storage limits.
`core.code.database_bytes` sets the database quota. A write over the quota raises
`CodeError` with `code_db_full`; a result over the response budget raises
`code_db_limit`, and a statement timeout raises `code_db_timeout`. The owner-wide
`core.code.database_owner_bytes` limit reserves each database's full ceiling
before provisioning or quota increases. Its default is ten times the default
per-Code allowance (1,000 MiB). `code_db_owner_full` means the owner has no
remaining capacity: delete unused Code or ask an administrator to raise the
owner limit. Existing reads and SQLite exports remain available. A timeout or
lost connection can leave a write outcome unknown: check an application-owned
idempotency key before retrying. Concurrent namespace initialization or deletion
can return `code_db_busy` (503); retry shortly afterward.

An administrator must configure the RSQL URL, secret token and allowed targets
under **Administration → Code → Limits**. Without a working configuration, `db`
raises `code_db_unavailable` (503) with a message to contact an administrator.
Code that does not call `db` continues to run. DB use appears in the checked
manifest and submission evidence. It has no per-call capability approval.

One-off chat `code_run` cannot import `db`: it has no lasting Code to own a
database. The checker explains this with `code_db_temporary`. Studio databases
and their grants are removed during upgrade; no data transfers to Code. Export
Studio data before upgrading, as described in [Upgrade to Code](/en/docs/operations/upgrade-to-code).

## One-off chat runs

Gustav's one-off `code_run` compiler supplies the same `generateCodeSdk` output
with `mode: "code_run"` and executes it in the Code runner's isolated workerd
runtime. It binds normalized targets, refs and idempotency metadata to the
current person's Assistant turn, preserving capability access checks and
approvals. It does not create a lasting Code, version or version mandate.
The host admits only operations and target/ref Types from the authorized
catalog captured for that run. Calls outside it fail with
`code_capability_undeclared`; actual Actions still follow the turn's approval
flow. This also applies to raw `cloud.capabilities.run` calls.
SDK Queries return `{data, page?}`; read fields from `data` and follow the
returned cursor when `page.hasMore`. Streaming reads return `FileRef`, and
Actions return domain data directly. The older `cloud.capabilities.run` keeps
returning its capability envelope. This mode has no `app` or `owner`,
and accepts dynamic IDs. The host also exports its existing `cloud.sheet`
helpers as `sheet` from `@sdk`. Other package imports remain unavailable;
chat runs do not have the [stdlib entries](#standard-library).
`http` and `secrets` use the person's existing chat HTTP approvals and secret
bindings. Secret values remain in the Assistant host. Files, views, progress,
logs, return values and script errors keep their chat result format.

Pass a streaming read's `FileRef` to the `file` argument of a file-input write
Action in the same run. The host transfers the bytes and returns the completed
Action data. A destination may choose its own upload name. Files above the
destination's declared byte limit are refused before preparation or approval.
Each reference can be used for one write attempt. The usual Action review and
approval still apply. File bytes stay outside the script bridge.
One-off runs allow 50 MiB per file and 250 MiB of
stream transfers in total, counting both the read and the upload. After an
interrupted write, inspect its status before attempting another import.

One-off runs share runner capacity and use its fixed wall-clock, memory and
bridge budgets; see [One-off chat jobs](/en/docs/platform/code-runs#one-off-chat-jobs).
Scheduled chat routines are retired. Rebuild timed work as reviewed personal
Code with `app.schedule` and `core.ai.chat(chatId).send`.
Routine grants do not transfer. Studio RSQL `database` grants are unavailable in
runner `code_run`. Chat accepts inline `code` and optional `inputPaths` only;
saved script `id`, published `version`, and Studio `resourceId` contexts are
rejected. App KV/files storage is also unavailable; use chat files.
Use an application's permission-aware capabilities for application data.
Lasting Code has its own lazy database; Studio data and grants never transfer.

See [Gustav Code tools](/en/docs/platform/gustav-code-tools) for a one-call CSV
example and the lasting-Code workflow.

The existing `cloud.capabilities.run(name, input, options?)` also accepts explicit
normalized `target`, `refs` and `idempotencyKey` in its optional third argument.
A key is allowed only for an Action declaring required idempotency; retain it
for retries of the same effect. Omitting it preserves the existing per-call
key. Scripts keep the same permissions and approvals.


## Mail triage: category first

See [Mail triage: category first](/en/docs/platform/code-ai-examples#mail-triage-category-first).

## Generate text and extract fields

See [Generate text and extract fields](/en/docs/platform/code-ai-examples#generate-text-and-extract-fields).

## Run a model loop with SDK tools and files

See [Run a model loop with SDK tools and files](/en/docs/platform/code-ai-examples#run-a-model-loop-with-sdk-tools-and-files).

## Webhooks without signature verification

See [Webhooks without signature verification](/en/docs/platform/code-ai-examples#webhooks-without-signature-verification).
