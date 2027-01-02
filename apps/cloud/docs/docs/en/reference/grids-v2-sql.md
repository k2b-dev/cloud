---
title: Grids v2 SQL console
navTitle: Grids SQL console
section: Reference
order: 550
description: Run read-only SQL over the read views of a Grids v2 base, and keep runs and saved queries per person.
tags: [grids, sql, sqlite, query]
updated: 2027-01-01
---

# Grids v2 SQL console

Use `/api/grids/bases/:id/sql` to read a Grids v2 base with one SQLite
`SELECT`, `WITH` or `VALUES` statement. These routes require authentication
and Read access to the base. Without access, every route returns 404, once
[the sign-in may do what is asked](/en/docs/reference/grids-trash#why-a-route-answers-403-or-404).

Public Read is enough to run a query. The list of runs and everything about
saved queries need more; see [Runs and saved queries](#runs-and-saved-queries).

## Run a query

Send `POST /api/grids/bases/:id/sql` with the text:

```json
{ "sql": "SELECT number, paid_total FROM invoice WHERE paid_total > 0 ORDER BY number" }
```

The answer is an outcome, also when the query does not run:

```json
{
  "outcome": "rows",
  "columns": [
    { "name": "number", "type": "TEXT" },
    { "name": "paid_total", "type": "INTEGER", "scale": 2, "currency": "EUR" }
  ],
  "rows": [["R-2026-001", 200000]],
  "bytes": 26,
  "ms": 12,
  "truncated": null
}
```

- `columns` keeps the order of the statement, also for an empty result.
  Two result columns with the same name both arrive; SQLite names the second
  one `name:1`.
- `type` is the storage class of the first value that has one, or `null`.
- A column with the name of a decimal, money or sum field of a table the
  query reads carries its `scale` and `currency`. Values are stored integers,
  as in the record API.
- `truncated` is `"bytes"` when the rows would pass 1 MiB and `"time"` when
  30 seconds passed. The rows before that point are complete and in order.

A query that cannot run answers `{ "outcome": "error", "problem": … }`:

| `code` | Meaning |
| --- | --- |
| `empty`, `too_long` | No statement, or the statement with the read views in front passes 64 KiB. A text over 16 KiB of UTF-8 answers 400. |
| `read_only` | The statement does not start with `SELECT`, `WITH` or `VALUES`, or SQLite refuses it as a write. |
| `one_statement` | A second statement follows a `;`. |
| `internal` | The query reads something besides the read views: trash, history, search indexes, SQLite's own tables or virtual tables, the `main.`/`temp.` schemas, or a function that reaches outside the base. |
| `unknown_table`, `unknown_column`, `unknown_function`, `ambiguous_column` | SQLite does not know the name, or it is ambiguous. |
| `syntax` | SQLite cannot read the text. |
| `row_too_large` | One row alone passes the response budget. |
| `timeout` | The first page did not arrive within 30 seconds. |
| `too_complex` | Compiling the query passes one of SQLite's bounds, or the time or memory of the check. |
| `sql` | Any other SQLite error, with its message in `detail`. |

`line` and `column` (both from 1) point into the submitted text when the place
is known. `suggestion` names the closest table or column, at most two edits
away.

## Read views

Each table of the base reads as a view under its own name. It lists `id`, the
fields in the table's order, `state`, `finalised_at` and `finalised_by` for a
table with finalization, and the stamps `created_at`, `created_by`,
`updated_at`, `updated_by` and `revision`. Sums over references and formulas
over them read as their current values. Records in the trash are not in the
views.

A table of the query's own `WITH` clause keeps its name and hides the view of
the same name. Comments and a closing `;` are allowed.

## Limits and load

- Before the base sees a query, SQLite compiles it, without running it, in a
  separate process with only empty stand-ins for the read views. That check
  decides what the query reads, however a name is written. It ends after 3
  seconds or 64 MiB of memory with `too_complex`.
- A run ends after 30 seconds and returns at most 1 MiB of rows.
- rsql answers pages of up to 2,000 rows. A page over a response budget,
  rsql's own included, is read again in halves.
- A token that may only read can run queries.
- When the caller disconnects, the run stops and is not kept.
- Runs share the Grids query admission. When it is full, the route answers
  503; try again later.

## Runs and saved queries

Runs and saved queries belong to the person who made them, per base. The browser of
a person and all their personal API keys share one list, also after a key has ended.
An account with rights of its own, such as one of the organization, has its own list. All of this is stored in Grids' Postgres
database, not in the base. Deleting the base deletes it.

These routes need Read through an entry of the base that is not the public one: for
the person, for one of their groups, for the account, or for all signed-in
people. [Which shares count](/en/docs/identity/service-accounts#which-shares-count)
says which of them an account gets. Without such an entry they return 404. So at a base
that is only shared publicly, a query such as `SELECT 42` runs and answers 200, but the
list of runs answers 404. Grids still keeps the runs of that caller, and the list shows
them as soon as there is such an entry.

With such an entry, a sign-in that only reads can list runs and saved queries. To
save, change or delete a query, the sign-in also has to allow writing; otherwise
it gets 403, and [this check comes first](/en/docs/reference/grids-trash#why-a-route-answers-403-or-404).

- `GET …/sql/runs` lists the caller's last 50 runs, newest first, with a
  summary: rows, bytes and time, or the error `code` and `line`.
- `GET …/sql/saved` lists the caller's saved queries, the last changed first.
- Both lists answer `{ "items", "total", "next" }`: whole entries up to
  128 KiB of JSON, at least one. When `next` is a number, `?after=<next>`
  reads the following page.
- `POST …/sql/saved` with `{ "name", "sql", "rows"? }` saves one. A person
  keeps at most 100 per base; one more answers 409, also when two saves arrive
  at the same time.
- `PATCH …/sql/saved/:saved` renames one, replaces its text or its row count.
- `DELETE …/sql/saved/:saved` forgets one.

Names have 1 to 120 characters; texts have 1 byte to 16 KiB of UTF-8. A run of
an empty text or one over that limit is not kept. A saved query of
another person counts as one that does not exist.

## Requirements

The console needs rsql 1.4.0 or newer, which names a result's columns in
statement order.
