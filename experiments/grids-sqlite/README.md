# Grids on SQLite: technology proof

Experiment for issue #4790. Not part of any package; not on `main`.

One "invoices" base (customer, invoice with embedded line items) whose rules
live inside the SQLite file: STRICT columns, CHECK, UNIQUE, deferred foreign
keys, and triggers generated from Grids metadata. Grids itself only computes
formulas exactly on write and opens an actor context per transaction.

| File | Role |
| --- | --- |
| `model.ts` | Field types, table rules, the invoices schema |
| `formula.ts` | Exact formula kernel (rationals on `bigint`, one rounding per target field) |
| `ddl.ts` | DDL and triggers from metadata; `grids_*` tables inside the base |
| `grids.ts` | Write path, finalise/reverse, row rule, schema change with dry run, export/import |
| `exec.ts` | One seam, two hosts: `bun:sqlite` in process and rsql over HTTP |
| `proof.test.ts` | One test per rule |
| `property.test.ts` | Random invoices against `@k2b/stdlib` `einvoice.calculate` |
| `sums.test.ts` | Summe über Verweis kept by delta triggers; formulas compiled to integer SQL checks |
| `recipe-issue-invoice.ts`, `recipe.test.ts` | Code-page recipe: e-invoice and PDF attached and finalised in one update |
| `automation-vat.ts`, `automation.test.ts` | Base automation "USt berechnen": fills USt and Brutto on save; paused, the page still issues |
| `bench.ts` | 100k invoices, 1M payments, lists up to 500 lines; latency over rsql (`--help`) |

## USt and Brutto on a draft

Grids has no VAT feature. USt and Brutto are plain money fields, filled by
the base Code with `@k2b/stdlib`'s per-rate calculation:

- The automation "USt berechnen" runs when an invoice is saved. Its own write
  is a save too; that run finds nothing to change, so the loop ends. Every run
  reads the current record, so a late run's values are fixed by the next one.
- `update` writes only the patched fields and what they compute, so the
  automation never overwrites lines someone changed in the meantime.
- The rule `gross = net + VAT` holds for final records. A draft may lag
  behind its lines until the next run; finalising checks it strictly.
- If the automation is paused, a new draft shows "–", and an edited draft
  keeps its last values. "Rechnung ausstellen" always recomputes.

## Run

```sh
bun test experiments/grids-sqlite
```

The same suite runs against rsql when `GRIDS_PROOF_RSQL_URL` is set. Stock
rsql 1.1 rejects triggers, FTS5 tables, `ADD COLUMN` on STRICT tables and
every `DROP COLUMN`; build the spike from `k2b-dev/rsql` branch
`exp/grids-sqlite-proof` first:

```sh
go build -o rsql-spike ./cmd/rsql
./rsql-spike serve --listen=127.0.0.1:18793 --api-token=proof-token --data-dir=./data
GRIDS_PROOF_RSQL_URL=http://127.0.0.1:18793 bun test experiments/grids-sqlite
```
