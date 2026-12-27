# Combine Cloud capabilities

Discover the actual capability through the normal capability search and load its
input contract before writing code. Try a read query directly when that helps
understand its result. Never guess a capability name, input field, or result path.

For comparisons or analysis, a one-off script can call several discovered read
capabilities, normalize their results, and return a compact comparison. Inspect
pagination, identifiers, units and date ranges before joining or totaling data.
Use a fresh short script for another question; no saved app is required. A
sample is not evidence that all records were fetched. Shared writes and actions
remain real even when the script is exploratory.

One-off `code_run` modules can use the same generated SDK as lasting Code:

```ts
import { grids, sheet } from "@sdk";
export default async () => {
  const base = grids.base("00000000-0000-4000-8000-0000000000b1");
  const rows = [];
  let cursor: string | undefined;
  do {
    const { data, page } = await base.records.list({ table: "orders", limit: 200, cursor });
    if (data.tooLarge) throw new Error(`Record ${data.tooLarge} is too large to read`);
    rows.push(...data.rows);
    cursor = page?.hasMore ? page.nextCursor : undefined;
  } while (cursor);
  return sheet.toCsv(rows);
};
```

Use the discovered operation's actual result shape and pagination. This example
reads a whole table, up to 200 records per call; a page can be shorter, so only
`page.hasMore` says whether records follow. For a question about a few records,
filter or sort and read one page. SDK Queries return `{data, page?}`; pass
`page.nextCursor` as the input the Query names, usually `cursor`.
Streaming reads return `FileRef`; Actions return domain data directly.
`sheet` is the existing runtime helper. Dynamic IDs work in one-off runs.
There is no `app`, version or owner, and writes still ask as usual. Do the
read and transformation in one run; no saved resource or preflight run is needed.

Inside a script or app, call:

```ts
const result = await cloud.capabilities.run("app.capability", { /* documented input */ });
const data = result.data;
```

The name and input must match the discovered capability. The result is the
capability result envelope, including `data` and any supplied references or
files. Inspect its documented shape before chaining it into another call.
Await dependent calls in order. Catch failures when the task has a useful
recovery; do not swallow them and report success.

For normalized calls, the optional third argument to `cloud.capabilities.run`
contains `target: {type,id}`, `refs: {field: {type,id}}` and an optional
`idempotencyKey`. Use the exact discovered target and ref types. Explicit keys
are accepted only for Actions declaring required idempotency; retain the key
for the same effect on a retry. Omitting it keeps the existing per-call key.
This transport option applies to script runs; it grants no
additional permission and does not answer approval dialogs. The generated SDK
sets these coordinates from its handles.

The current user's Cloud permissions still apply. Read queries and actions
configured without approval run directly. Other actions request real user
approval through the chat or app host. An eligible action can offer “always
allow” for its defined scope. Existing remembered approvals are reused.
Scripts and apps cannot approve their own requests. While Cloud asks, an app is
greyed out and cannot be used. Declined calls reject with `denied`. Respect the decision and do not retry through
another route. A chat's allowed-tools restriction also applies to calls from
its scripts.

Failures reject the promise; the runtime removes the transport `{ok, data}`
wrapper. The returned object is the capability's own envelope (`data`, `refs`,
files when supplied), not a second transport wrapper.

Use the user's current request to decide which effects are appropriate. The
availability of a tool is not a reason to invoke unrelated actions.

When the user runs a saved resource they do not manage, every capability call
requires explicit consent, including queries and actions normally needing no
approval. The dialog identifies the resource and explains that returned data
can be stored in shared files or its database. Personal remembered approvals
do not apply, and these calls cannot create a personal always-allow rule.
Denial must leave a useful message; do not retry unchanged or bypass consent.

## Binary content

Some discovered operations return a `stream` beside `data`. This is the one
binary processing path for any app: files, invoice PDFs, audio, and imports use the same
mechanism. Never invent a download URL or put file bytes in capability JSON.

```ts
const source = await cloud.capabilities.run("example.content.read", {id: sourceId});
const file = await cloud.capabilities.streams.read(source.stream); // File
// Analyze file with the documented CSV, Excel, PDF or binary helpers.
const output = new Blob(["name,total\nAlice,42\n"], {type:"text/csv"});
const target = await cloud.capabilities.run("example.content.create", {
  path: "totals.csv", size: output.size, mediaType: output.type,
});
const receipt = await cloud.capabilities.streams.write(target.stream, output);
```

The names and fields above illustrate the flow; discover the installed app's
actual contract. Streams are tied to this run's capability calls. Preserve the
returned descriptor unchanged. Reads return a `File`; writes accept a `Blob`,
string, `ArrayBuffer` or `Uint8Array`. The payload must exactly match the approved
byte size. The runtime accepts at most 50 MiB per payload, 250 MiB of transfers
per run and 64 stream references. Do not split a larger file to bypass a limit.

After an interrupted write while the same turn is active, call
`cloud.capabilities.streams.status(target.stream)`.
A completed result is `{state:"completed", result: <capability envelope>}`;
`open` means it has not completed and `aborted` means it cannot continue.
Use `cloud.capabilities.streams.abort(target.stream)` to discard an unfinished upload.
Never blindly repeat a write or claim success from a missing response. Stream
references expire and are bound to the current conversation and foreground
turn. They stop working when that turn is canceled or ends; another turn cannot
reuse them. After a stopped turn, inspect the destination before preparing a
new write: stopping does not undo a committed file. Request a fresh read when needed. A fresh write is a new
Action and must follow the normal approval process.

Filesv2 publishes discovery/listing and cursor-based search, `content.read`,
`content.create`, folder creation, rename, move, copy, trash, and restore. Use
the root entry ref's `id` from `bases.list` as the flat `entry` target field.
Keep paths relative to that root and use exact returned entry references.
Overwriting requires current
`expectedRevision`; default to creating a new output name. Follow `next` until
null when an analysis needs every entry. Trash remains recoverable; no permanent
delete capability is exposed.


For a file download, Filesv2 also provides an on-demand
`content.download` lease. Keep resource refs in lists and request the URL only
when selected; follow [Filesv2 downloads](files.md#list-filesv2-files-and-download-one)
for expiry, permissions and error recovery.
