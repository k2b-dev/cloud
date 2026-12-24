---
title: Application databases
navTitle: Application databases
section: Platform services
order: 537
description: Use the installation's shared RSQL connection for app-owned SQLite databases.
tags: [storage, sqlite, rsql, services]
updated: 2026-12-04
---

# Application databases

Use `connectRsql()` from `@k2b/cloud/services/rsql` after `app.start()`
when an application needs an isolated SQLite database per object. The operator
connects one private RSQL server for the installation. Applications keep their
ordinary durable domain state in Postgres; RSQL supplies object databases such
as a Grids base or a Code database.

```ts
import { connectRsql, rsqlFailure } from "@k2b/cloud/services/rsql";

// Create once after app.start(), with budgets from this application's public limits.
const connection = connectRsql({
  statementMs: limits.statementMs,
  resultBytes: limits.resultBytes,
  exportMs: limits.exportMs,
});

// In each authorized request, forward its cancellation or deadline.
const database = await connection.database(base.id, { signal: request.signal });
const created = await database.create(limits.databaseBytes, limits.statementMs);
const failure = rsqlFailure(created);
if (failure === "retryable") throw new Error("Database temporarily unavailable. Retry provisioning shortly.");
if (!created.ok && failure !== "exists") throw new Error("Database provisioning failed.");
const configured = await database.configure(limits.databaseBytes, limits.statementMs);
if (!configured.ok) throw new Error("Database configuration failed.");
const result = await database.query.run({ sql: "SELECT ? AS value", params: ["bound"] });
if (!result.ok) throw new Error("Database query failed.");
```

The object key is an application-owned identifier, never an upstream namespace
path supplied by a user. The platform derives a stable, 64-character physical
name with an app-specific prefix. The same app and object open the same database
across versions. Another app using that key gets a different database. Passing
another app's physical namespace as an object key also selects a different
database. Applications still authorize their objects before every operation.

The handle is reusable across requests. Each `database()` call follows the
shared settings cache and its invalidation; the transport is reused while the
connection settings stay the same. Known placements are cached per process in a
256-entry least recently used cache. Eviction or a different requested server
URL reloads placement from Postgres; `remove()` clears that process's cached
placement. Repeated access to a cached placement performs no Postgres statements.

`database()` resolves placement without creating a database. Its `signal` also
cancels the Postgres statements behind placement: the lookup and the removal of
a placement after `remove()`. `create()` commits
placement before contacting RSQL, so retry after a lost response addresses the
same database. For namespace lifecycle operations (create, duplicate, import
and delete), use `rsqlFailure(result)` to distinguish an existing database
(`"exists"`) from temporary contention or timeouts (`"retryable"`); success and
other failures return `null`. Only 409 with `error: "conflict"` and message
`"namespace already exists"` means the database already exists. A 409 alone
does not prove successful provisioning. For these lifecycle operations, retry
namespace reservations, `database_busy` and `sql_timeout` failures shortly afterward. If an import's
target was recreated during upload, retry the upload. A timeout can leave a
write's outcome unknown; check that outcome before retrying the write.
This classifier is not a query retry policy. A query that exceeds its deadline
can need a cheaper query or a larger configured budget; repeating it unchanged
does not resolve that limit.
Use `configure(bytes, timeoutMs, options?)` to enforce the current quota before execution.
Quotas must be positive safe integers. Query timeouts must fit the connection's
statement deadline. Namespaces use WAL, foreign keys and a busy timeout of at
most five seconds. Removing an absent database returns RSQL's 404 result with
`error: "namespace_not_found"` and also clears its placement. Only that explicit
absence result counts as already removed. Other failures, including endpoint
404 responses, retain placement for recovery and must not complete deletion jobs.

For databases whose contents will be erased under a retention policy, pass
`{ ftsSecureDelete: true }` as the third argument to `create(bytes, timeoutMs,
options)`. This enables RSQL's FTS overwriting before the first full-text index
write. Creation checks the server's confirmation and throws `RsqlCapabilityError`
with code `rsql_fts_unsupported` if protection was requested but not confirmed.
`configure(bytes, timeoutMs, options?)` reads and preserves the namespace's current
FTS policy when the third argument is omitted or null. This read followed by an
update is not atomic; pass `{ ftsSecureDelete: true }` explicitly for protected
databases, including quota changes. If RSQL rejects the read, configuration
returns that failure without an update. A transport timeout or unreachable
server rejects with `RsqlTransportError`. Pass `{ ftsSecureDelete: false }` to
choose an unprotected policy explicitly. Creation defaults to
false. Enabling protection later does not erase previous FTS residue. Invalid
configuration arguments reject the returned promise with `TypeError`.

After the application authorizes and commits an erasure, call
`database.purge()` to finish RSQL's storage cleanup, including its WAL
checkpoint. This keeps the database and its remaining rows. It uses the same
app-bound placement, allowlist, statement deadline and cancellation signal as
queries. Check the result before marking an erasure complete: retry
`database_busy` or `sql_timeout`; `fts_purge_disabled` and `fts_residue` refuse
completion. Only a 404 with `error: "namespace_not_found"` identifies an absent
target. Other 404 responses, including an unsupported purge endpoint, do not
confirm completion and must be treated as unavailable.
A successful SQL deletion alone does not establish that storage
cleanup finished. Imported FTS segments have unverified protection history,
including segments exported from RSQL, and can return `fts_residue` even in
an opted-in target. RSQL 1.3.0 or later is required.

`database.import(readableStream)` replaces an existing database of the calling
application with a SQLite file. The application authorizes the operation and
validates its file before importing into a private candidate object. Publish
that candidate only after all domain checks pass. Import never accepts a
physical namespace or creates a missing database.

The upload streams with backpressure and stops when the SQLite bytes exceed
the target's current storage quota. A zero or unlimited quota is refused.
Import uses the connection's `exportMs` deadline and the signal passed to
`database()`. Cancellation stops the upload; after an uncertain response, read
the candidate before retrying. Successful imports retain the target's RSQL
configuration. Check `rsqlFailure()` before retrying upstream lifecycle errors.

Transport failures throw `RsqlTransportError`: `rsql_limit` when the upload
exceeds the target quota or a response exceeds `resultBytes`, `rsql_timeout`
when the deadline expires, and `rsql_unavailable` for an unreachable server,
cancellation or an invalid success response. A zero or unlimited target quota
throws `TypeError`. Ordinary upstream failures return `{ ok: false, status,
error }`, including `413 import_too_large` when RSQL's `max-import-bytes`
server limit is lower than the target quota. A non-JSON upstream error uses
`error: "unknown_error"` in that result.

`connection.objects(prefix, { after, limit })` lists this application's object
keys that start with `prefix`, one page at a time. The listing reads placement,
not RSQL, so it costs one Postgres statement and contacts no RSQL server.

- The prefix is literal text: `%`, `_` and other characters have no wildcard
  meaning. An empty prefix throws a `TypeError`.
- Keys come in byte order of their UTF-8 text, the same under every database
  collation. Pass the last key of a page as `after` to read the next page; an
  empty page ends the listing.
- `limit` defaults to 100 and is clamped to 1 through 1000.
- `signal` cancels the listing, also while it waits for a connection or a lock.
- Placement exists from the start of `create()`, or of `duplicate()` for its
  target, until a successful `remove()`.
  The listing therefore also names an object whose creation was interrupted or
  whose removal failed, so a cleanup that removes every listed object leaves no
  database behind.
- A failed placement read throws `RsqlTransportError` with `rsql_unavailable`.

The returned database exposes the RSQL namespace's `query`, `tables`, `table`,
`changelog` and `overview` APIs. Methods return `RsqlResult<T>`; check
`ok` and handle stable upstream codes. `overview.get()` supplies object-scoped
storage and health. `export()` returns an unconsumed SQLite `Response`;
stream it with the application's export byte budget and cancel it when the
consumer stops. Do not buffer a complete database or retry a write blindly.

The platform pins every outbound address to the operator's allowlist, refuses
redirects, bounds JSON responses before parsing, and enforces transport
deadlines and cancellation through body consumption. Successful exports and
CSV streams use the export deadline and remain streaming. Transport failures
throw `RsqlTransportError` with `rsql_unavailable`, `rsql_timeout` or
`rsql_limit`. Missing or unreadable connection settings fail closed.

The RSQL token has server-wide access. Keep it and the server on trusted
infrastructure. This API scopes application use; it does not sandbox a malicious
application with direct infrastructure credentials. Never forward credentials,
namespace administration or this server API to browsers, Code or the runner.
The handle keeps credentials private. When an adapter must pin the connection
across admission and execution, use `await connection.snapshot()`. This returns
only `serverUrl` and the same app-scoped `database(objectId, { signal })` API;
retain it for that operation and use a fresh snapshot for the next admission.

See [the operator setup and upgrade note](/en/docs/operations/runtime-configuration#shared-application-databases)
for connection settings and existing Code databases.
