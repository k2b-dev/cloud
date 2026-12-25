---
title: Structured logging
navTitle: Logging
section: Platform services
order: 520
description: Write structured application logs with safe metadata.
tags: [logging, observability, operations]
updated: 2026-12-25
---

# Structured logging

Logs explain what happened. Add the IDs needed to investigate it.

Cloud writes each event to the process console. It also stores a structured
copy for the operations interface.

## Create a logger

```ts
import { logger } from "@k2b/cloud/services";

const log = logger("inventory:stock");

log.info("Stock adjusted", {
  itemId,
  warehouseId,
  delta,
});
```

A logger exposes `debug`, `info`, `warn`, and `error`. Pass a short message
first. Pass structured metadata second.

Name sources as `app` or `app:area`. A stable source lets operators filter
events without parsing messages:

```ts
const importLog = logger("inventory:import");
const stockLog = logger("inventory:stock");
```

## Choose a level

| Level | Use it when |
| --- | --- |
| `debug` | The detail is useful during diagnosis but noisy during normal operation |
| `info` | A meaningful operation completed or changed state |
| `warn` | Work continued, but an expected dependency or invariant degraded |
| `error` | The operation failed and needs investigation or recovery |

Do not log the same failure at every layer. Log it where you can add useful
context.

## Add safe metadata

Prefer IDs, counts, durations, and state names. Pass a caught error itself:

```ts
try {
  await reserveStock(itemId, quantity);
} catch (error) {
  log.error("Stock reservation failed", {
    itemId,
    quantity,
    error,
  });
  throw error;
}
```

Cloud redacts metadata keys containing terms such as `password`,
`secret`, `token`, `cookie`, `authorization`, `apiKey`, `privateKey`, or
`session`.

Credentials shaped as `cl_` plus 43 base64url characters are also redacted
inside log messages, metadata values and keys, and trace text and metadata.
This covers URLs containing a one-time token under any query parameter name.

HTTP request logs record the matched route template, such as
`/api/inventory/items/:id`. When no route pattern answered, they record the
redacted pathname.

To put a path in your own log, pass it through `redactSensitivePath(pathname)`
from `@k2b/cloud/services`. It takes a pathname, not a full URL, and:

- drops queries and fragments;
- replaces everything below `/share/<app>/`, `/api/mail/public-attachments/`,
  and `/app/mail/a/` with `:token`, whatever the token looks like;
- always replaces segments containing a `cl_` one-time token with `:token`,
  including URL-encoded path segments and tokens that look like readable slugs;
- elsewhere replaces UUIDs with `:id` and credential-shaped segments with
  `:token`: at least 16 letters, digits, `-`, or `_` that do not read like a
  lowercase word slug, also next to a dot as in `<token>.ics`.

Outside the share and mail prefixes this is a shape check, so readable slugs and
filenames stay. Do not log transport error messages; they can contain the full
request URL.

Do not log request bodies, credentials, or personal records. Redaction is only
a safety net.

Metadata must be JSON-serializable, apart from errors. Do not pass circular
objects, `BigInt` values, or request objects.

## Log an error

Pass the error itself, not its message. The log stores the message of an
ordinary error. For a database error, it stores an object with these fields when
PostgreSQL supplies them:

| Field | Content |
| --- | --- |
| `code` | The SQLSTATE, such as `23505` |
| `message` | PostgreSQL's message, or the name of the condition when the message can quote a value |
| `severity`, `routine` | How PostgreSQL rated the error, and which of its functions reported it |
| `schema`, `table`, `column`, `constraint` | What the statement ran into |

The values of the row do not reach the log this way. PostgreSQL's `detail`, `hint`, and
`where` quote them, so Cloud leaves these fields out. Some messages quote a value
as well: a wrong UUID is stored as `invalid_text_representation` with the code
`22P02`. The text of a `RAISE EXCEPTION` becomes the name of its condition too,
because a trigger can write anything into it.

The same applies to an error that has a database error as its `cause`, at any
depth. The log then holds the fields of the database error, and not the message of
the error around it.

When you need text that only operators read, such as the reason of a dead letter,
use `errorText(error)` from `@k2b/cloud/services`. It returns one line:

```text
duplicate key value violates unique constraint "items_sku_key" (23505, table inventory.items, constraint items_sku_key)
```

`errorStack(error)` returns the stack with that line in place of the message.

Cloud applies the same rule to [traces](/en/docs/platform/tracing), to the dead
letters and stored errors of [jobs](/en/docs/automation/jobs-and-queues), and to
an error that you pass to `console.error()`, `warn()`, `log()`, `info()`, or
`debug()`. A route without an error handler prints its error this way, so it needs
no code for this, unless it answers with a stream.
A message that you put into text yourself, such as `` `Failed: ${error.message}` ``,
is out of Cloud's reach. When you wrap an error in one of your own, pass it on as
the cause: `new ImportError("Import failed", { cause: error })`.

The trace of a failed Sync pump is an exception. It holds the message of the error
as it is, so it can quote a value and does not name the code. The pump keeps the
same text in its state, where people can read it. Inside `pull` and `dispatch`,
catch a database error, pass it to `logger()`, and throw an error with a message of your own.

### Know what the process still prints

Some errors never pass through Cloud. The runtime prints them by itself, with
every field of the database error and the values of the row:

- **A streamed answer that fails while it runs,** such as an export. This happens
  when the process runs in development mode, with `NODE_ENV=development`. In
  production mode, which the Cloud images use, the runtime prints nothing at all.
- **An error thrown outside a promise,** such as in a timer, that ends the process.

An error inside a printed array, or deeper than one level inside an object, keeps
its values too. So does one that another thread or process prints. Therefore, do
not treat the output of a container as free of personal data.

When a route answers with a stream, catch the error, pass it to `logger()`, and
then end the stream with it. Otherwise nobody learns in production why the answer
broke off.

### Keep the text for people apart

A failure text that a person or an API client reads, such as the last error of an
import, is not the place for codes and table names. Store the text that your
application words for people, and write a log entry beside it.

`databaseFailure(error)` returns `{ error }` for a database error, and nothing for
any other failure. Use it when the entry must not repeat other messages, such as
the answer of a mail server that names a recipient:

```ts
log.warn("Import failed", { importId, code, ...databaseFailure(error) });
```

## Log delivery

Logging is fire-and-forget:

- the console receives the event immediately;
- the database insert runs asynchronously;
- a persistence failure is reported to the process console;
- the application operation is not failed because log storage is unavailable.

Logs are not a business record. Store important domain events in the domain
database or a durable workflow.

The broader `logging` service exported from `/services` supports Cloud's admin
and operations surfaces. Application code should normally depend only on
`logger()`.

To log failed HTTP requests, add `middleware.logger()`. See
[Request middleware](/en/docs/server/middleware#log-policy-and-server-responses).

Use [Tracing](/en/docs/platform/tracing) when several events belong to one
operation. Use [Audit events](/en/docs/platform/audit-events) when a record must
show who performed a security-relevant action.

### Read large histories

Log lists and grouped counts default to the last 24 hours; pass `sinceHours`
to select another period. Source selectors show sources active in the last 24 hours.
`logging.summary().total` is a PostgreSQL row estimate. Other summary fields
retain their 24-hour meaning. Operator reads use a five-second query budget.
