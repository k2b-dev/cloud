# Grids CLI

Grids keeps data in bases. A base holds tables; a table holds records. `cld grids` reads and writes the records of a
base, and who may open it, through the same permission-checked HTTP API the Grids pages use.

A base is named by its ID, a UUID; a table by its name, as its address shows it; a record by its number. Every change
names the revision it was made from, as `show` prints it. A record that changed meanwhile is refused, and the answer
carries the current record.

The old Grids, with six-character IDs, GQL, forms, documents, Apps and workflows, is gone. Its commands and API
answer `grids_v1_removed`; its bases were not carried over.

## Records

```bash
cld grids records ls <base> <table> --search "Mai" --sort -betrag --limit 20 --json
cld grids records show <base> <table> <record>
cld grids records create <base> <table> --body '{"titel":"Werkstatt Mai"}'
cld grids records update <base> <table> <record> --revision 3 --body '{"betrag":12500}'
cld grids records next-number <base> <table>
cld grids records finalize <base> <table> <record> --revision 3 --expect-number R-0042 --yes
cld grids records history <base> <table> <record> --before 9
```

- `ls` returns one page, newest first unless `--sort` says otherwise; `--json` has every field, the people named and
  the counts. The text output names the `--offset` of the next page.
- `create` and `update` take the values as a JSON object keyed by field name; the table's rules check them.
- `finalize` locks a record for good and needs `--yes`. `--expect-number` refuses when the next number is not the one
  `next-number` showed.
- `history` lists the writes of a record, newest first; `--before` continues from the cursor the previous page names.

## Access

```bash
cld grids access list <base>
cld grids access grant <base> --user ada --permission write
cld grids access set <base> --group "Buchhaltung" --permission admin
cld grids access revoke <base> --user ada --yes
cld grids access search-principals ada --kind user,group
```

- These commands change the same direct grants as the base's access dialog, through the same API, and write the same
  audit events. Read, write, and admin are Read, Write, and Manage. A base can also have a public
  grant, but only the API makes one; these commands do not offer it.
- `list` needs access of your own to the base; `grant`, `set`, and `revoke` need Manage. The last Manage grant cannot
  be revoked or lowered.
- Name a principal with exactly one of `--user`, `--group`, `--authenticated`, or `--service-account`; an exact
  name, mail address, or ID resolves it. `set` creates the grant or changes the existing one; `revoke` takes
  `--access-id` from `list` or one principal flag, and needs `--yes`.

A base can have service accounts of its own, for programs. Create them and their API keys with the plugin
`service-accounts` (`cld plugins install service-accounts`), the type `grids.base` and the ID of the base. This needs
Manage and a person: a service account cannot do it. A personal API key of somebody with Manage can list and change the
accounts and create one without a key (`add --no-key`); creating a key and deleting an account answer `403`. The
accounts do not reach the base while it is in the trash, and end when it is deleted permanently.

## Operator settings

Platform administrators read and change these through `/api/grids/admin/settings`; inspect the contract with
`cld api-docs show grids GET /admin/settings --json`.

- `grids.base_bytes` (default 1 GiB): the rsql storage a new base gets.
- `grids.retained_bytes` (default 2 GiB): the combined storage budget of backups and old generations per base. Changes apply to the next copy admission, including existing bases; retained contents are never removed to meet a lowered budget.
- `grids.max_file_size_mb`: the largest file a record may hold.
- `grids.query_pool_size`, `grids.query_concurrency`, `grids.query_queue_limit`, `grids.query_queue_timeout_ms`: the
  read-query pool of the SQL console. Changes need a restart of the Grids instances.

## Command index

```text
records ls|show|create|update|finalize|next-number|history
access list|grant|set|revoke|search-principals
```
