# Grids CLI

Grids keeps data in bases. A base holds tables; a table holds records. `cld grids` reads and writes the records of a
base through the same permission-checked HTTP API the Grids pages use.

A base is named by its ID, a UUID; a table by its name, as its address shows it; a record by its number. Every change
names the revision it was made from, as `show` prints it. A record that changed meanwhile is refused, and the answer
carries the current record.

The old Grids, with six-character IDs, GQL, forms, documents, Apps and workflows, is gone. Its commands and API
answer `grids_v1_removed`; its bases were not carried over.

## Records

```bash
cld grids v2 records ls <base> <table> --search "Mai" --sort -betrag --limit 20 --json
cld grids v2 records show <base> <table> <record>
cld grids v2 records create <base> <table> --body '{"titel":"Werkstatt Mai"}'
cld grids v2 records update <base> <table> <record> --revision 3 --body '{"betrag":12500}'
cld grids v2 records next-number <base> <table>
cld grids v2 records finalize <base> <table> <record> --revision 3 --expect-number R-0042 --yes
cld grids v2 records history <base> <table> <record> --before 9
```

- `ls` returns one page, newest first unless `--sort` says otherwise; `--json` has every field, the people named and
  the counts. The text output names the `--offset` of the next page.
- `create` and `update` take the values as a JSON object keyed by field name; the table's rules check them.
- `finalize` locks a record for good and needs `--yes`. `--expect-number` refuses when the next number is not the one
  `next-number` showed.
- `history` lists the writes of a record, newest first; `--before` continues from the cursor the previous page names.

## Operator settings

Platform administrators read and change these through `/api/grids/admin/settings`; inspect the contract with
`cld api-docs show grids GET /admin/settings --json`.

- `grids.v2_base_bytes` (default 1 GiB): the rsql storage a new base gets.
- `grids.max_file_size_mb`: the largest file a record may hold.
- `grids.query_pool_size`, `grids.query_concurrency`, `grids.query_queue_limit`, `grids.query_queue_timeout_ms`: the
  read-query pool of the SQL console. Changes need a restart of the Grids instances.
- `grids.workflow_concurrency`: belonged to the old Grids' workflows and has no effect.

## Command index

```text
v2 records ls|show|create|update|finalize|next-number|history
```
