---
title: Grids v2 SQL console
navTitle: Grids SQL console
section: Reference
order: 546
description: Run read-only SQL over the read views of a Grids v2 base, and keep runs and saved queries per person.
tags: [grids, sql, sqlite, query]
updated: 2026-12-05
---

# Grids v2 SQL console

Use `/api/grids/v2/bases/:id/sql` to read a Grids v2 base with one SQLite
`SELECT`, `WITH` or `VALUES` statement. These routes require authentication,
Read access to the base and the `grids.v2_preview` switch. Without access, or
with the switch off, every route returns 404.

## Run a query

Send `POST /api/grids/v2/bases/:id/sql` with the text:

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
| `empty`, `too_long` | No statement, or more than 16 KiB of text. |
| `read_only` | The statement does not start with `SELECT`, `WITH` or `VALUES`, or SQLite refuses it as a write. |
| `one_statement` | A second statement follows a `;`. |
| `internal` | The text names trash, history, search indexes, SQLite's own tables or `main.`/`temp.` schemas. |
| `unknown_table`, `unknown_column`, `unknown_function`, `ambiguous_column` | SQLite does not know the name, or it is ambiguous. |
| `syntax` | SQLite cannot read the text. |
| `row_too_large` | One row alone passes the response budget. |
| `timeout` | The first page did not arrive within 30 seconds. |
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

- A run ends after 30 seconds and returns at most 1 MiB of rows.
- rsql answers pages of up to 2,000 rows. A page over the response budget is
  read again in halves.
- Runs share the Grids query admission. When it is full, the route answers
  503; try again later.

## Runs and saved queries

Runs and saved queries belong to the person who made them, per base. They are
stored in Grids' Postgres database, not in the base. Deleting the base
deletes them.

- `GET …/sql/runs` lists the caller's last 50 runs, newest first, with a
  summary: rows, bytes and time, or the error `code` and `line`.
- `GET …/sql/saved` lists the caller's saved queries, the last changed first.
- `POST …/sql/saved` with `{ "name", "sql", "rows"? }` saves one. A person
  keeps at most 100 per base; one more answers 409.
- `PATCH …/sql/saved/:saved` renames one, replaces its text or its row count.
- `DELETE …/sql/saved/:saved` forgets one.

Names have 1 to 120 characters; texts have 1 byte to 16 KiB. Saved queries of
another person answer 404.

## Requirements

The console needs rsql 1.4.0 or newer, which names a result's columns in
statement order.
