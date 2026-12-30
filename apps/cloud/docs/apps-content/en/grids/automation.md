---
title: Automate Grids
navTitle: Automation
section: Work
order: 142
description: Use supplied Code, record CLI commands, capabilities, and resource events with explicit base access.
tags: [grids, automation, code, cli, capabilities]
updated: 2026-12-30
---

# Automate Grids

Use the CLI for individual record operations and feat/code for repeatable work.
Calls use the same access, validation, revision checks, and finalization locks
as the browser. The [HTTP reference](/en/apps/grids/api) owns request schemas.

## Automate a base with Code

A base can own pages, event handlers, schedules, and webhooks. Open **Automations**
in the base. Gustav can write the Code; a manager reviews and switches it on.
Use the [feat/code walkthrough](/en/code/first-code) for the development cycle
and [control and security](/en/code/control) for approvals and execution accounts.
Grids has no comments and no form builder. Use Code for a public form or a PDF.

### Try the invoice template's automation

Create a new base from **Invoices**, leaving **With sample data** selected, to
try the supplied Code on invented records. The template includes an invoice
preparation page and a handler for saved invoices that calculates VAT and gross
totals. It also lists
overdue invoices and their dunning status; it does not send reminders or advance
that status automatically. A person reviews and finalizes each invoice in Grids.

1. Open the practice base's **Automations**. If source has not yet been saved,
   choose **Install Code**. A failed installation leaves the base and records
   available; retry after reading the notice.
2. Review the source and configure its page audience before activation.
   Download or pull the project and run `code check` and `code test` with mocked
   replies as described below, before allowing real record changes.
3. Copy the Code account's handle from its Code page. Under the base's
   **Settings → Access → Edit access**, grant that exact account **Edit**.
4. Review the version, obtain any required administrator approval, and choose
   **Switch on**. Installation and approval alone do not start it.
5. Change a sample invoice draft's line items and save. Inspect the Code's
   **Runs**, then reopen the invoice: VAT and gross totals should reflect its
   lines. The invoice remains a draft until a person finalizes it.

Pause the Code to stop new runs before changing it. The [template reference](/en/docs/reference/grids-v2-templates#invoice-template)
explains the supplied fields, rules, and pages. Imported bases retain original
template source, but accounts, grants, approvals, and activation do not transfer.
Later changes to the Code need their own source download.

### Check and test before activation

Replace `work` with your configured [Cloud CLI profile](/en/docs/operations/cli-administration).
Use the Code ID from the Code page and a fresh output directory:

```bash
cld --profile work plugins install code
cld --profile work code pull <Code-ID> --out ./invoice-practice
```

In that project directory, refresh the SDK and check the declared operations:

```bash
cld --profile work code sdk pull
cld --profile work code check
cld --profile work code test
```

Before testing changes, add fixtures with a fixed clock, seed, invented records,
and mocked replies for every call. Include a draft invoice and an already
finalized invoice. Check that the draft receives only its calculated fields,
and the finalized record remains untouched. `code test` uses mocks, never live
Grids records; a missing mock fails. See [Test Code](/en/docs/platform/test-code)
for fixture syntax. A test command without useful fixtures does not prove the
handler's behavior. Submit and activate only after reviewing the calls and results.

### Give Code explicit access

Code owned by a base runs as its dedicated account. It starts without access.
Grant View for reads or Edit for writes by its exact handle; Code accounts
cannot receive Manage or inherit group access. If a base is public, Code can
read it without a share, but never change it. Revocation applies on
subsequent checks. Reactivation does not restore a grant.

Renaming the base updates its Code account's title, keeping handle and grants.
Trashing the base preserves Code but prevents runs; it may pause as **owner not
found**. After restoring, activate it again. Permanently purging the base removes
its Code and account through Core's cleanup.

## Work with records from the terminal and capabilities

Install the Grids plugin once. Use a practice base first. Replace `<base>` with
its UUID; table names are stored identifiers, not translated labels.
For example, the CRM template's **Companies** table is `firmen` even in the
English interface. The commands below use the practice base from the user guide.

```bash
cld --profile work plugins install grids
cld --profile work grids records ls <base> firmen --limit 20 --json
cld --profile work grids records show <base> firmen 12 --json
cld --profile work grids records create <base> firmen --body '{"name":"Workshop trial"}'
cld --profile work grids records update <base> firmen 12 --revision 3 --body '{"name":"Workshop revised"}'
cld --profile work grids records history <base> firmen 12 --limit 20
```

Use a real record ID and its current revision from `show`; `12` and `3` are
examples. Creation prints the new ID. Read it again and open it in Grids to
confirm the values. Values come from `--body`, `--body-file`, or standard input
as one JSON object keyed by field name. Required fields and rules still apply.

`ls` reads one page, default 50 and maximum 1,000. Use the printed `--offset`
for the next page. Prefix a `--sort` field with `-` to sort descending. `history` reads newest
first and prints a `--before` cursor for the next page. Record IDs stay reserved
through deletion, table recreation, and backup restoration; gaps are normal.
They are separate from finalization numbers.

### Call record capabilities

Capabilities target `grids.base`; Chat and MCP call that field `base`.
Every call names its stored table and, where needed, record ID.

| Operation | Behavior |
| --- | --- |
| `records.list` | Up to 200 records, 20 by default, with search, filters, sorting, a cursor to [read on](#read-a-whole-grids-table), and matching/total counts |
| `record.read` | Current values and revision |
| `record.next-number` | Preview a finalization number; needs Edit, reserves nothing |
| `record.create`, `record.update` | Shared silent Actions with required stable retry keys; updates name the revision |
| `record.finalize` | In a chat, always asks for confirmation; Code cannot run it unattended |
| `file.upload` | Upload a Code FileRef with Edit and a retry key; returns `file.ref` for a later record write |

Uploading a file alone changes no record. Use its reference only in the same
table and file field. The `grids.max_file_size_mb` setting applies.
Writes return ID, revision, and state; read again for values.

| Refusal | Recovery |
| --- | --- |
| `RECORD_CHANGED` (409) | Read the current record, reconcile the intended fields, then retry with its revision. |
| `NUMBER_CHANGED` (409) | Preview again, regenerate any document containing that number, then finalize. |
| `LOCKED` / `FINAL_RECORD` | The record is final. Create a reversal or counter-entry. |
| `CHECK`, `UNIQUE`, `OVERLAP` | Read the configured rule message and details, then correct the draft. |

### Read a whole Grids table

Ask for up to 200 records and pass `page.nextCursor` as the next call's
`cursor` until `page.hasMore` is false:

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

The cursor marks the place of the last record read. While the script reads:

- Records that others create, change, or delete do not make it read another
  record twice or miss one.
- A new record is read when its place lies behind the cursor. With the default
  order, newest first, it lies in front and is not read.
- A record whose own value in the sort field changes moves to a new place. It
  can then be read twice, or not at all. Sort by a field that does not change,
  such as `id` or `created_at`, or use the default order.
- `filters` and `search` apply to each page as it is read, so a record that
  starts or stops matching is read as it is at that moment.

A page can hold fewer records than `limit`, because a result holds at most
256 KiB, with the names and titles that come with the records. Only
`page.hasMore` says whether records follow. A record that is too large for a
result on its own is not returned: `data.rows` is empty, `data.tooLarge` holds
its ID, and `page.nextCursor` goes on behind it. The example stops there; skip
the record only when the task allows a gap.

Keep the table, `filters`, `search`, and `sort` the same from page to page. A
cursor of another list, or a changed one, is refused with `INVALID_CURSOR`.
The `limit` may change. `matching` and `total` are counted for the first page
and stay the same on the pages after it. A text is ordered by its first 200
characters, and records equal in them by ID.

A table with 20,000 records of ordinary size takes about 100 of the 200 calls a
run may make by default. The default order, `id`, and `updated_at` find each
page directly. Other sort fields and filters go through the table for every
page, which takes longer in a large table.

`offset` still skips a number of records, with a `limit` of at most 50. Its
pages shift when a record is created or deleted, so use it only for pages that
a person turns. Such a page is never shortened: when it is too large, the call
fails with `RESPONSE_TOO_LARGE`, and you ask for fewer records or use a
`limit` above 50 and the cursor.

Bound pagination to the run budget and label partial results. Reuse an
idempotency key only for a retry of the same Action and input. Read current
state after an uncertain result before starting a different change.

## Finalize a record through the API

Finalization permanently locks a record and consumes its next number. It needs
Edit access and the current revision. Field changes and finalization commit
together; a refusal changes nothing and consumes no number. Use the
[record update operation](/en/apps/grids/api) for the request schema.

The CLI makes the irreversible step explicit:

Use an **Invoices** base for this example, with a complete draft invoice.
The CRM practice table above does not have finalization rules.

```bash
cld --profile work grids records next-number <base> rechnungen
cld --profile work grids records finalize <base> rechnungen 12 --revision 4 --expect-number RE-00005 --yes
```

Replace ID, revision, and number with current values. `next-number` reserves
nothing. `expectNumber` is optional and accepted only for finalization.
`NUMBER_CHANGED` means another record received the proposed number first.

A reversal creates a new draft pointing to an immutable original and negates
the configured values. Finalize it separately to assign its own number.
A draft cannot be reversed; only one active reversal per original is allowed.
Trashing a reversal draft frees the original, and restoring it fails if another
active reversal exists. See the [reversal operation](/en/apps/grids/api).

## Rule operations and limits

Rule reads require View; preview and save require Manage. Preview changes
nothing. A read-only OAuth scope can preview, but saving also requires the
write or admin scope. Send the current schema version; stale versions fail with 409.
Saving replaces the whole rule configuration as one version, recorded as
`edit_rules` in schema history. See [rule operations](/en/apps/grids/api).

| Rule | Use it for |
| --- | --- |
| `checks` | Conditions that must hold on every write |
| `unique` | One field or a field combination, optionally under `when` |
| `noOverlap` | Non-overlapping intervals for a resource |
| `finalise` | A sequence field and optional requirements for final records |
| `reversal` | Numeric amounts or list values negated by a correction |
| `search` | Stored fields included in search |

Rules name stable field identifiers. Conditions are typed trees, with at most
eight levels and 64 nodes, not SQL. Checks can use stored formulas and list
sums; formulas evaluated on read and reference sums cannot participate.
Empty comparisons pass, as in SQLite checks: use required fields or an explicit
emptiness condition when empty values must fail. `draft` needs finalization.

Unique keys use stored scalar values, compare text exactly, and ignore tuples
with a null value. Lists, files, app references, long text, multiple people, and
computed-on-read values cannot form a key. Conditional rules apply only when
`when` is true. On reversal tables, exclude correction rows explicitly if they
must not participate. Trashing releases keys and intervals; conflicting restores
are refused and remain in trash. Disable a rule before converting one of its
key or condition fields.

Rule names are unique across checks, uniqueness, and overlap rules. Each kind
allows at most 100 rules within the storage SQL budget. Preview reports affected
records; saving repeats checks against current data. Existing failures return
`SCHEMA_SCHEMA_ROWS`, `SCHEMA_UNIQUE`, or the corresponding overlap refusal
without changing the previous schema. Record failures include stable rule and
field identifiers; list validation can include a 1-based row position.

A new table or import allows at most **246 fields**, including computed fields.
Older wider tables remain readable and may keep or reduce that count. A base
allows at most **2,912 file fields** across tables; long identifiers can hit the
SQL-byte budget sooner. Generated statements and requests must fit the
store's 64 KiB and 1 MiB limits. A refusal occurs before storage changes:
simplify fields, formulas, or rules, or use smaller schema changes.

Removing a table also removes its saved views and display settings. Restore or
purge its trashed records first (`SCHEMA_TRASH_SCHEMA`). A new table with the
same name starts with new settings and does not reuse historical record IDs.
See [table identity](/en/docs/reference/grids-table-incarnations).

## Connect automations to a base

| Event | When it occurs |
| --- | --- |
| `grids.record.saved` | A record is created, changed, or restored from trash |
| `grids.record.finalized` | A record becomes final, after its saved event |
| `grids.record.deleted` | A record enters or leaves trash, or is removed from it |
| `grids.base.restored` | A backup becomes the current base; reload it |
| `grids.base.trash_changed` | The whole base enters/leaves trash or permanent removal starts/finishes |

Events use the base as both subject and place. Read the record with
`event.data.table` and `event.data.record`; `event.subject.id` is the base ID.
Events contain no field values. Delivery requires current base read access and
can repeat; deduplicate by event ID. The current record may be newer than the
event's revision.

An unchanged draft update creates no revision, history entry, or event.
A handler should avoid writing when its desired values already match, as the
invoice template does. Restore drains earlier changes before its restore event;
new-generation writes follow. See [Grids events](/en/docs/reference/grids-events)
and [Code event handlers](/en/docs/platform/code-sdk#react-to-resource-events)
for ordering, retries, and activation cutoffs.
