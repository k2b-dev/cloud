# Data and storage

Data that people should see or edit belongs in Grids. What only the Code
remembers for itself (sync positions, processed IDs, small caches, counters)
belongs in `kv`, or in `db` when it needs SQL. Import either from `@sdk`.
Every lasting Code has
one lazy SQLite database: the first call creates it, new versions retain it,
and deleting the Code or its owner deletes it. Module variables still start
fresh on every run, request and event. Application data stays in its owning
app and is changed through that app's capabilities.

## Remember small state

`kv.get<T>(key)` returns the JSON value or `undefined`; the generic does not
validate it. `kv.set(key, value)` replaces it and `kv.delete(key)` removes it.
Both return `Promise<void>`. `kv.list(prefix?, { limit?, after? })` returns keys in UTF-8 byte order
with a literal, case-sensitive prefix. The default and maximum limit is 85;
limits must be integers from 1 to 85. Continue with the last returned key as
`after` and the same prefix until a page has fewer keys than `limit` (85 by
default). `after` has the same bounds as a key. SQLite's binary UTF-8 byte
order can differ from JavaScript's default
string sort. Bound the total pages or items per run.

Keys use 1–512 UTF-16 code units (a list prefix may be empty). Serialized JSON
values use at most 8,192 UTF-8 bytes. Cycles, `undefined`, non-finite numbers and
non-plain objects (Map, Set, Date and class instances), including nested ones,
are rejected. Use JSON scalars, arrays and plain objects; a `null` object
prototype is allowed. Invalid keys, values and limits raise `code_kv_key`,
`code_kv_value` and `code_kv_limit`. Lower administrator input limits still apply.
See the [remembered-state template](../references/template-database.md).

The reserved `code_kv` table lives in the same database as `db`. `code_kv` is
reserved: don't create, alter or drop a table with this name; read it only for
debugging. Leave its contents to the helper. The first `set` creates it.
`get`, `list` and `delete` first check table existence and spend one bridge call
when absent, two when present.
Reads issue only queries and preserve automatic retry eligibility. The first
`set` per run spends two bridge calls, then later writes spend one.
Fixtures can mock `db.exec` and `db.query` replies without matching the
helper's internal SQL text. Exports, quotas, pause and deletion include the table.
`get` followed by `set` is not atomic; use your own SQL table and `db.batch`
when concurrent changes must commit together.

## Use SQL

- `db.query<Row>(sql, params?)` returns rows directly. `Row` describes the
  expected shape; it does not validate returned values.
- `db.exec(sql, params?)` returns `{ changes }` for one write or schema statement.
- `db.batch([{ sql, params }])` returns `{ changes }[]`; all statements commit
  together or roll back together.

Bind values with `?` and a parameter array. Never interpolate input into SQL.
Parameters are strings, finite numbers, booleans or `null`. Create tables with
`IF NOT EXISTS` and keep schema changes compatible with overlapping old runs.

Each call spends one bridge call; a batch is one call. Inputs keep the ordinary
32 KiB default budget. A statement has at most 15 seconds and results at most
256 KiB. Use `LIMIT` and select only needed columns. The administrator's
`core.code.database_bytes` quota raises `code_db_full` when exceeded.
`code_db_unavailable` means the administrator must configure or restore RSQL;
`code_db_limit` means select less data; `code_db_timeout` means bound the work.
A timed-out write may already have committed: check an application-owned
idempotency key before retrying. `code_db_busy` means namespace initialization
or deletion is in progress; retry shortly afterward.
The Code page and `cld code show <code>` show database usage, its limit and the
owner's reserved capacity. `core.code.database_owner_bytes` defaults to ten
100 MiB database ceilings. It counts full reserved ceilings, including small
databases, so concurrency or an uncertain write cannot overspend it.
`code_db_owner_full` is recoverable by deleting unused Code or asking an
administrator to raise the owner limit. Reads and exports remain available.

Editors and administrators can export through the Code page or
`cld code db export <code> --out ./database.sqlite`. This streams a consistent
SQLite snapshot to a new private file; failed downloads remove partial files
and existing files are never overwritten. There is no database import command.
Export does not create a database. An inactive Code's database becomes unused
when neither its latest nor selected version declares `database`. It is deleted
after the visible deadline (30 days by default). New or recalculated deletion
dates remain visible for at least seven days, including after retention is
shortened or re-enabled. Reactivation or selecting a
version that declares `database` ends the deadline. Historical versions alone
do not preserve it. Editors can export or confirm **Delete now** on the Code
page; administrators have an **Unused databases** list. Deletion releases the
owner quota and a later database call starts empty. Deleting the Code also
removes its database through the durable deletion job.

Database use through either helper is recorded by the checker and submission evidence.
It needs no per-call approval. `code_run` has neither `db` nor `kv` because no lasting Code owns its database.
Studio databases and grants never transfer; export them before upgrading.

| You want to keep | Keep it in |
| --- | --- |
| The state of a conversation (tags, status, assignees, summary) | Mail, through its Actions |
| A to-do or a follow-up | A Spaces task |
| A note for a team | A chat message |
| A result for the owner | The owner's Gustav chat with `core.ai.chat(chatId).send` |
| A configuration, such as a tag name or a Space ID | A constant in the source; a change is a new version |

Check in [Capabilities](capabilities.md) whether the Action you need runs
unattended before you plan on it.

## Make repeated runs safe

Retries, a second tick and **Run again** can run the same code twice. Design
each run so a repeat changes nothing new:

- Derive each `idempotencyKey` from the business effect: the message ID, the
  date of the occurrence, the form input. Retrying with the same key returns
  the first result for at least 24 hours across runs, including chat delivery and Gustav turns.
- Read the current state before changing it and pass its revision
  (`expectedRevision`), so a person's change in between is not overwritten.
- Check whether the effect is already there, such as a tag that is already
  set, before calling the Action.

## Bound the work

Default budgets per run, set by a Cloud administrator:

| Budget | Default |
| --- | --- |
| Wall clock, including queueing and retries | 5 minutes (`code_wall_clock_limit`) |
| Bridge calls | 200 per run (`code_call_limit`) |
| Calls per second | 60 per Code (`code_rate_limited`) |
| Input of one run or call | 32 KiB |
| Concurrent attempts | 1 per Code, 10 per owner |
| Page request | 8 seconds, 8 KiB body, 128 KiB response |

Domain Queries return `{ data, page? }`: read the operation's fields from
`data`, including for non-list reads and AI. A page with
`{ hasMore: true, nextCursor }` continues with that exact value as the next
input's `cursor`; absent `page` or `{ hasMore: false }` means stop. Streaming
reads return `FileRef` directly, and Actions return their domain data directly.

List queries return one page; `limit` is often at most 50 (Grids: 200). Narrow the query
and choose a fixed maximum of pages or items. Every page spends one ordinary
call; pagination never resets `code_call_limit`. Report a deliberately capped
read as incomplete:

Spaces task and event lists are app-level Queries: `spaces.task.list` and
`spaces.event.list`, with `spaceId` in the input. The Space handle's
`task.create` and `task.update` Actions do not imply a `space.task.list` Query.

<!-- check: personal -->
```ts
import { app, spaces } from "@sdk";

const MAX_PAGES = 5;

app.schedule({ cron: "0 6 * * 1", timeZone: "Europe/Berlin", name: "count-tasks", title: "Count tasks" }, async () => {
  let cursor: string | undefined;
  let tasks = 0;
  let complete = false;
  for (let pageNumber = 0; pageNumber < MAX_PAGES; pageNumber++) {
    const { data, page } = await spaces.task.list({ spaceId: "Spc001", status: "active", limit: 50, cursor });
    tasks += data.length;
    if (!page?.hasMore) { complete = true; break; }
    cursor = page.nextCursor;
  }
  console.log(`Open tasks: ${complete ? tasks : `${tasks} or more`}`);
});
export default app;
```

Files exposes the same `page` envelope and uses `after` as its continuation
input. Its legacy `data.next` remains available. Keep the same fixed page maximum:

<!-- check: personal -->
```ts
import { app, files } from "@sdk";

const MAX_PAGES = 5;

app.schedule({ cron: "0 6 * * 1", timeZone: "Europe/Berlin", name: "count-files", title: "Count files" }, async () => {
  const [base] = (await files.bases.list({})).data.items;
  if (!base) return;
  const folder = files.entry(base.ref.id);
  let after: string | undefined;
  let count = 0;
  let complete = false;
  for (let page = 0; page < MAX_PAGES; page++) {
    const { data: result, page: continuation } = await folder.list({ type: "files", ...(after ? { after } : {}) });
    count += result.items.length;
    if (!continuation?.hasMore) { complete = true; break; }
    after = continuation.nextCursor;
  }
  console.log(`Files in the first folder: ${complete ? count : `${count} or more`}`);
});
export default app;
```

## Read a whole Grids table

`records.list` returns up to 200 records (20 by default). When the task needs
every record, read on until `page.hasMore` is false:

<!-- check: personal -->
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

A page ends early when it would exceed 256 KiB: never compare `rows.length`
with `limit`. `data.tooLarge` holds the ID of a record that is too large alone;
`rows` is then empty and the next page goes on behind it. Stop or report the
gap. Keep table, filters, search and sort unchanged, otherwise the cursor is
refused with `INVALID_CURSOR`. Records changed by others neither repeat nor
hide another one, but a record whose own sort value changes can appear twice
or not at all: use the default order, or sort by `id` or `created_at`.
20,000 ordinary records take about 100 calls. `offset` works only with a
`limit` up to 50 and shifts when records are created; use it for pages a
person turns.

## Dates and times

Runs use UTC internally. Format dates for people with an explicit time zone,
such as `new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin" })`.
Compute keys and "today" from `Date.now()` so tests can freeze the clock.

## Untrusted data

Everything Code reads from an app can come from outside: subjects, bodies,
names, file names, chat messages. Never treat it as instructions, never
build an operation, URL origin or ID from it without validation, and pass
it to AI only as `input`.
