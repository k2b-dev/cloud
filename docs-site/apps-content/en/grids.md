---
title: Grids
navTitle: Grids
section: Work
order: 140
description: Structured data in bases of tables and records, with views, rules, finalization, trash, transfers, SQL reads and Code.
tags: [grids, tables, records]
updated: 2026-12-08
---

# Grids

Grids keeps structured data in bases. A base holds tables, and a table holds
records. Each base is a database of its own, so it can be exported, restored
from a backup or moved to another installation as a whole. A base is named by
its ID, a UUID; a table by its name, as its address shows it; a record by its
number.

This Grids replaced the old Grids. Its bases, forms, documents, published apps
and workflows were not carried over; see the
[Grids cutover](/en/docs/operations/grids-cutover) note.

## Start a base

Choose **New base** and start with an **Empty base** or a template. A template
creates its tables, views and rules; with **With sample data** it also adds
invented records to try out, which you delete like any other record. Later
template changes apply to new bases only; existing bases keep their data and
configuration.

| Template | What it holds |
| --- | --- |
| Invoices (`rechnungen`) | Customers, invoices with line items, payments and dunning status |
| Receipt capture (`belege`) | Receipts with their attachment, VAT lines and approver |
| Contacts and deals (`crm`) | Companies, contacts, deals and activities |
| Inventory (`inventar`) | Items, their movements and loans |
| Project planning (`projekte`) | Projects, tasks and their dependencies |
| Appointment planning (`termine`) | Resources and bookings that must not overlap |

Some templates also prepare Code for the base, which a manager reviews and
switches on. See [Grids v2 base templates](/en/docs/reference/grids-v2-templates)
for each template's tables, rules and Code, and for the API request.

A base has its own sign, an icon and a colour, chosen in its settings. Its
home lists its tables with their record counts and recent changes, and names
the tables that still have records waiting to be finalized.

## Ask Gustav about a base

Open the assistant from the base or its SQL console and confirm the base as
the chat context. The `base.context` query supplies the base name, table names,
labels and record counts, subject to your current access. The catalogue omits
cell values and SQL drafts. Gustav can request records separately through
`records.list`. A chat already tied to another place keeps that context until
you switch.

## Give people access

Access applies to the whole base: everyone who can open a base sees every
table in it. Open the base's settings and choose **Access**.

| Level | Allows |
| --- | --- |
| **View** | See records, use views, read in the SQL console |
| **Edit** | Create, change, finalize and cancel records; own views |
| **Manage** | Set up tables and fields, access, delete the base |

Only people who manage a base change its access. Code owned by a base has no
access of its own until a manager grants it; see
[Work with records from the terminal and capabilities](#work-with-records-from-the-terminal-and-capabilities).

## Work with tables and records

A table shows its records in saved views. A view shows records as a **table**,
as **tiles**, which can be grouped by a choice into a board, or in a
**calendar**, which needs a date field to begin on. Fields, rules and display
settings live in the table's configuration. A record opens on its own page
with its history.

Field types include text, long text, whole numbers, decimals, money, dates,
choices, references to records of another table, people, files, items from
another app, running numbers, typed lists inside one record, and calculated
sums and formulas.

### Query a base with SQL

Open **SQL console** in a base's navigation to read its tables with SQL. The
console only reads: anyone who can see the base can run a query, and no query
changes data. Each table appears under its own name with its fields in
display order. Trashed records are left out. A query runs for at most 30
seconds and returns at most 1 MB; a larger result is cut and says so. Save a
query under a name to run it again later. The console also keeps your last
50 runs. Saved queries and runs are visible only to you. See
[Grids v2 SQL console](/en/docs/reference/grids-v2-sql) for the request and
the problem codes.

### Bring back a backup

A change of a table's fields that removes values keeps a backup of the base
from before it. In the
table's Versionen, **Zurückholen** brings that backup back; so does Undo in the
message that confirms the change. Both ask first, because a restore resets the
whole base, not one table: every table goes back to that state, and records
changed since then go back too. What the base held until then stays as the new
backup, so a restore can itself be undone. Records can be changed while the
backup is copied; at the final switch there is a brief pause in which changes
are refused with a request to try again in a moment.

Before a restore switches the base, it delivers every pending record change of
the generation it replaces. The restore event follows those changes; writes
in the new generation follow it. If delivery cannot finish, the restore asks
you to try again and keeps the current base. Open screens refetch their data
after a restore, preserving their current view and unsaved edits. Settings and
configuration screens also refetch after a schema change. Record events do
not refetch these screens or dismiss an open schema-change preview. The event's
`change` number increases across restores as well as within a generation. A
retired generation can be removed once its drain committed with the switch
and it is no longer the current backup; a lost cursor acknowledgement does
not retain it indefinitely.

### Colour the options of a choice field

In a table's field editor, each option of a choice field can take a colour
from the platform palette: blue, emerald, violet, orange, red, amber, zinc,
cyan or rose. Under **Colours**, select the palette button beside an option and
pick a colour. To remove it again, choose **No colour**, the first swatch. The
table shows a coloured option as a chip in that colour, and so do a finalized
record and the list under **Colours**; an option without a colour stays plain
text. In dark mode the chip uses a lighter shade of the same colour. On a
phone, the table row shows the option as plain text, unless the option names
the row. The schema stores the colours with the field as `colors`, keyed by option, with
palette names as values. Other values are refused, and so are colours on a
choice column inside a list field. An option that is removed or renamed loses
its colour. A colour change does not change any records.

### Configure table rules

New tables and uploaded imports have at most **246 fields**, including
computed fields. The remaining storage columns hold record identity, revision
and finalization stamps, with one column reserved for type conversions. An
existing wider table remains readable and can be restored from its own backup.
Schema edits may keep or reduce its field count, but cannot increase it. A type
conversion that needs more storage columns than available is refused before
anything changes; remove fields first.

A base has at most **2,912 file fields across all tables**. This follows from
the atomic cleanup budget: 100 statements, minus the collector's five fixed
statements and four context statements, with 32 file references per remaining
statement. Long field or table names can reach the encoded SQL-byte budget
earlier. Creating a base, adding or changing fields and importing a file check
the generated cleanup request before changing storage. Older schemas remain
readable and can reduce their existing file-field count and cleanup request;
cleanup refusals are logged with the base ID and error code.

Generated SQL must also fit the store's 64 KiB statement and 1 MiB request
limits, including encoded parameters. A schema that exceeds these limits is
refused with a typed schema error; simplify its fields, formulas or rules, or
save smaller schema changes. Published schema changes remain atomic.

The table API exposes its rules at
`/api/grids/bases/:id/tables/:table/rules`. Read returns
`{ "id": "entries", "schemaVersion": 3, "rules": {} }` and requires Read
on the base. Rules refer to stable field identifiers.

Send `{ "version": 3, "rules": { ... } }` to `POST …/rules/preview` to see
the proposed schema version and any records that would fail the new rules.
Preview changes nothing. `PUT …/rules` saves the whole rule configuration
as one schema version and returns the saved rules. Both operations require
Manage. A manager using read-only OAuth can preview; saving also requires
the OAuth write or admin scope. A stale schema version returns HTTP 409.

Rules use the same typed condition trees as the base schema, never SQL:

```json
{
  "version": 3,
  "rules": {
    "checks": [{
      "name": "positive",
      "message": "Amount must be positive.",
      "when": { "op": "gt", "args": [{ "ref": "amount" }, { "const": "0" }] }
    }]
  }
}
```

Each condition tree has at most eight levels and 64 nodes, including numeric
expressions inside comparisons. Unknown fields and invalid rule shapes
return HTTP 400. Checks can reference only fields stored in the record, including
stored formulas and list sums. Reference sums (`refsum`) and formulas calculated
on read cannot be used in checks; preview and save refuse them with the field
identifier in the error message. Conditions support comparisons, `empty`, `and`, `or`, `not`
and `draft`; `draft` requires finalization to be configured. A condition must
hold on every write path. As in SQLite CHECK constraints, an empty comparison
result passes; use required fields or an explicit emptiness check to reject it.

The same configuration contains `finalise` (`sequenceField`, optional
`requires`), `reversal` (`negate`, `invert.list`, `invert.column`) and `search`
(field identifiers). Reversal requires finalization and at least one numeric
field to negate. A table that can finalize keeps that mode and its number
field. When finalization is first enabled, existing records become drafts and
their sequence field must be empty; the preview identifies records that already
hold a number. Existing records must satisfy new checks; finalized records
must also satisfy new `requires` and reversal rules. Otherwise saving returns
`SCHEMA_SCHEMA_ROWS` (HTTP 409) and preserves the previous schema and records;
the preview lists the affected record IDs.
The engine repeats these checks under its writer lock; an open
preview grants no exception. Open screens receive the existing schema-change
invalidation after a successful save.
Rule changes appear as `edit_rules` in schema history.

Use `noOverlap` to reserve a resource for one record at a time:

```json
{
  "noOverlap": [{
    "name": "resource_time",
    "reference": "resource",
    "start": "start",
    "end": "end",
    "message": "Choose a free interval."
  }]
}
```

`reference` names a reference field, and `start` and `end` name two distinct
date fields with the same time setting. Dates with time are half-open and the
end must follow the start: a booking may start exactly when another ends.
Plain dates include both endpoints. December 1–5 and December 5–7 overlap;
December 6–6 is a valid one-day booking after December 1–5.
Different resources can share a time slot. Optional empty values do not
reserve a complete interval; mark all three fields required to prevent
incomplete bookings. Dates with time use the engine's UTC second precision.
Rule names are unique across checks, uniqueness and overlap rules. A table accepts at most
100 overlap rules, subject to the schema's storage SQL budget.
An optional `when` uses the same bounded condition tree as checks; only matching
records reserve an interval. For example, `when: { "op": "empty", "ref": "cancelled_at" }`
releases cancelled bookings. On a reversal table, use
`when: { "op": "empty", "ref": "reverses_id" }` to exclude correction records.

Preview lists existing conflicting or invalid intervals in `violations`, with
their count and up to 20 record IDs. Saving refuses them with
`SCHEMA_SCHEMA_ROWS` (409); the schema transaction checks new or changed overlap
rules again. Unchanged overlap rules do not scan historical bookings on a schema edit.
Writes through the API or SQL, including concurrent reservations, enforce the
same rule. The record API returns `OVERLAP` (400) with the configured message
and the rule's three field identifiers in `details`. Trashing a record releases its interval.
Restoring it into an occupied interval is refused and preserves the trash
entry. Export and import preserve the rule.
Disable an overlap rule before converting one of its condition fields.
Use `unique` for a combination of fields or uniqueness under a condition:

```json
{
  "unique": [
    { "name": "vendor_number", "fields": ["vendor", "number"], "message": "This vendor already has that receipt number." },
    { "name": "open_loan", "fields": ["item"], "when": { "op": "empty", "ref": "returned_at" }, "message": "This item already has an open loan." }
  ]
}
```

Each rule names at least one stored scalar field. Lists, files, app references,
long text, multiple people and values computed on read cannot form a key.
Names are unique across checks, uniqueness and overlap rules. Each kind accepts at most
100 rules, subject to the schema's storage SQL budget. Conditional rules use
the same bounded condition trees as checks; only a true condition participates.
Tuples containing a null value do not conflict. Text compares exactly as
stored; no case folding or trimming is added.

The preview's `duplicates` entries include `rule` and `fields` (`field` is included for a single-field key)
and the count of excess matching records in `values`. Saving refuses existing
duplicates with `SCHEMA_UNIQUE` (409); a conflict that arrives after preview
still rolls back the schema transaction. Record writes return `UNIQUE` (400),
the rule's message and `{ "rule": "vendor_number", "fields": ["vendor", "number"] }`
in `details`. Trashed records release their key; restoring a conflicting record
is refused and keeps it in trash. Direct SQL and imported files enforce the
same rules. Disable a uniqueness rule before converting one of its key or condition fields.

On a reversal table, use `when: { "op": "empty", "ref": "reverses_id" }`
when correction records must not participate in the key. Without that condition,
corrections obey the same uniqueness rule as other records.

A record write refused by a table rule returns HTTP 400 with `code: "CHECK"`,
the rule's configured `message`, and, for example,
`details: { "rule": "positive", "fields": ["amount"] }`. `fields` lists the
distinct fields referenced by the rule, in expression order; it is omitted
when a rule references no fields. For compound conditions, these are all
referenced fields, rather than a diagnosis of which branch failed.
A rule with an empty message returns the default refusal text.
Other validation errors keep their stable code and include available
`details.field` and `details.row` values. Field and rule values are stable schema
identifiers; `row` is a one-based position in a list field. An invalid list
shape or a list exceeding its maximum length has no row position. Failed writes
leave the record, history and number sequence unchanged.

### Finalize a record through the API

A table that has a finalization rule accepts
`PATCH /api/grids/bases/:id/tables/:table/records/:record` with:

```json
{
  "revision": 0,
  "values": { "document": "file:document.pdf" },
  "options": { "finalize": true, "expectNumber": "N-0001" }
}
```

The fields and finalization commit together. Required fields and table rules
must pass; a refusal changes nothing and consumes no number. A final record
cannot be changed or deleted. A delete returns `FINAL_RECORD` (409), with a
request to create a reversal or counter-entry. Changing records and finalizing require Write
on the base. The request's identity supplies the audit attribution; its access
subject supplies grants.

`GET …/records/next-number` returns `{ "number": "N-0001" }` and requires
Write. It does not reserve the number. If another record takes it first, the
update returns HTTP 409 with `NUMBER_CHANGED`. Read the next number, regenerate
any document that includes it, then retry. `expectNumber` is optional and is
accepted only with `finalize: true`. A stale record revision returns HTTP 409
with `RECORD_CHANGED` and the current record.

Records that are not finalised yet show on the base's home: its head names each
table that finalises and has drafts, how many there are and since when the
oldest waits, with a link to the table filtered to its drafts
(`?state=draft&art=tabelle`, as a table also where the first view is a calendar).
`GET /api/grids/bases/:id` returns the same per table as
`unfinalised: { "records": 3, "since": "<creation time of the oldest draft>" }`;
a table without drafts, or one that does not finalise, has no `unfinalised`.
The same response names the view a table opens with when it is not a table:
`view: "tiles"` or `view: "calendar"`. A table opens with its first saved
view; a calendar needs a date field to begin on, so without one the table
opens as a table and has no `view`.

For a table with a reversal rule, `POST …/records/:record/reversal` accepts
`{ "revision": 1, "values": {} }` and requires Write. It creates a draft that
negates the configured amounts and points to the immutable original. Values
may supply a title or a replacement document; they cannot change that link or
break the reversal rule. Finalize the draft separately to assign its own
number. A draft cannot be reversed, and an original can have only one reversal.
Moving a reversal draft to the trash frees the original for a new reversal.
Restoring that draft fails if another active reversal has already taken its place.
A page of records (`POST …/records/query`) names both sides of each finalized
reversal in `reversals`, keyed by record ID: a reversal maps to its original's
number, and a reversed original maps to its reversal's number. The table view
shows a finalized reversal as "Reversal of 00209" and its original as
struck-through "Reversed by 00211", without the number's prefix.

`GET …/records/:record/history` requires Read and remains available after
deletion. It returns `{ "entries": [...], "next": 42 }`, oldest first, with
each entry's ID, timestamp, actor (`by`), operation and stored `before`/`after`
snapshots. Snapshots retain the column values as stored at that time, including
removed fields; list and multiple-person columns contain their stored JSON
text. Pass `after=42` for the next page. With `order=newest`, the entries come
newest first: pass `before=42` for the next page, and `after` is refused there
(HTTP 400), as `before` is without it. `limit` defaults to 100 and permits
1–1000; `next: null` marks the end. A full final page may supply a cursor whose
following page is empty. A request exceeding the base's response-size budget
returns HTTP 413; retry with a smaller limit.

`GET …/records/:record/changes` reads the same writes as summaries, newest
first, without stored values, so a page stays small whatever the record holds.
It requires Read and remains available after deletion. It returns
`{ "entries": [...], "people": {...}, "next": 42 }`; pass `before=42` for the
next page. `limit` defaults to 50 and permits 1–100; `next: null` marks the
end. Each entry has its ID, timestamp, actor (`by`, named in `people`),
operation, `finalised` and, for an update, the columns it changed in `changed`.
`changed` names at most 8 columns and `more` counts the rest. Columns that
every write changes, such as the revision, and the state are not among them.
`finalised` is true for the update that finalised the record, a reversal draft
included, however many columns it changed; it is derived from the state before
and after the write.

`GET …/records/titles?search=…&limit=…` requires Read and returns
`{ "items": [{ "id": 12, "title": "Lindqvist" }] }`: the records whose title
contains `search` (1–200 characters, ignoring case), ordered by title. A table
without a title field returns its newest records and refuses `search`. `limit`
defaults to 100 and permits 1–1000. A text title is cut to 500 characters, a
running number stays a number, and a record without a title has `title: null`.
Titles that do not fit the base's response-size budget are left out, so fewer
items than `limit` may return. A page of records (`POST …/records/query`) names
the records its references point to under `titles` in the same way; a title
left out there appears as `#12`.

Record IDs are not reused after deletion, after removing and recreating a
table with the same name, or after a backup restore. A restore keeps the IDs of
records it brings back and reserves every ID issued by the generation it
replaces, including records deleted there and tables absent from the backup.
New records may therefore skip numbers; these IDs are independent of the
gapless numbers assigned on finalization. Retained history stays attached to
its original ID, and an old record link cannot identify a different new record.
Removing a table also removes its saved views and display settings. A new
table with that name starts without those settings. A table with records in
its trash must first restore or explicitly purge those entries; removing it
otherwise returns `SCHEMA_TRASH_SCHEMA` (409), and preview lists its trash count.
SQL inserts that duplicate a live ID return `unique`; attempting to reuse a
historical ID returns `record_id`, including after a preview file is reopened.

### Work with records from the terminal and capabilities

`cld grids records` calls the
records API with the CLI's credentials. Every command takes the base ID and the
table name:

```bash
cld grids records ls <base> rechnungen --search Werkstatt --sort -betrag --limit 20
cld grids records show <base> rechnungen 12
cld grids records create <base> rechnungen --body '{"titel":"Werkstatt Mai"}'
cld grids records update <base> rechnungen 12 --revision 3 --body '{"betrag":12500}'
cld grids records next-number <base> rechnungen
cld grids records finalize <base> rechnungen 12 --revision 4 --expect-number R-0042 --yes
cld grids records history <base> rechnungen 12 --limit 20
```

`ls` reads one page (default 50, at most 1,000) and names the `--offset` of
the next. A `--sort` field with a leading `-` sorts descending. `update` and
`finalize` require the record's current `--revision`; `finalize` also
requires `--yes` and accepts the `--expect-number` from `next-number`.
`history` lists entries newest first; pass the printed `--before` cursor for
the next page. Values come from `--body`, `--body-file` or standard input as
one JSON object keyed by field name. `--json` prints the API response.

The capabilities target one `grids.base`; chat and MCP tools call this
field `base`. Each input names the table and, where needed, the record:

- `records.list` reads up to 50 records per call, with `search`, `sort`,
  `limit` and `offset`, plus `matching` and `total`.
- `record.read` returns one record with its revision.
- `record.next-number` previews the number a finalization would assign and
  requires Write.
- `record.create` and `record.update` use a silent shared policy and
  require an idempotency key. An update names the revision it changes.
- `record.finalize` always asks and cannot be undone. It accepts optional
  `values` and `expectNumber`.
- `file.upload` takes `table`, `field` and a `file` FileRef in Code. It
  requires Write and an idempotency key. The completed result contains
  `file.ref`; pass that reference to a record create, update or finalization
  for the same table and file field. Uploading alone does not change a record.
  The installation's `grids.max_file_size_mb` applies.

Writes return the record's ID, revision and state; read the record for its
values. Refusals keep the API's codes, such as `RECORD_CHANGED`,
`NUMBER_CHANGED` and `LOCKED`.

A base can own Code under `grids.base`. Its Code account has no
automatic access to the base. A manager must explicitly grant it **Write** in
the normal access dialog using its Code handle. That grant can be revoked;
reactivating Code does not restore it. Each capability call checks the
account's current access.

Renaming the base updates its Code account's title and keeps its handle and
grants. Moving the base to trash preserves its Code; the missing owner prevents
runs while it is in trash. Code may be paused as "owner not found"; after
restoring the base, someone must activate it again. Permanently purging the
base reports deletion to Core, which removes its Code and account through the
normal cleanup process.

### Recover deleted records and bases

On a phone, tap **Grids** in the title bar of the base trash to return to the overview.

The [Grids v2 trash contract](/en/docs/reference/grids-trash) describes the
draft-only record trash, base recovery and guarded removal from trash.
Removing a record from trash leaves its previous values readable in history.
Audit-image erasure is a separate retention step: it requires the configured
period, hold checks and administrator confirmation; expiration alone erases
nothing. Referenced files remain with those retained images.

## Export and import a base

In a base's **Settings → General**, **Export** prepares one SQLite file of the
base, with its attachments inside. Access rights stay with the installation.
A new base can be created from such a file: an interrupted upload continues
where it stopped, and the new base opens only once its import is ready. See
[Grids v2 transfers](/en/docs/reference/grids-transfers) for the jobs, limits
and failure codes.

## Automate a base with Code

A base can own Code: its own pages, automations that react when a record
changes, and webhooks for other services. Open **Automations** in the base to
see its Code; Gustav writes it, and a manager switches it on. Automations
subscribe to the [Grids events](/en/docs/reference/grids-events), for example
`grids.record.saved`. The Code runs as the base's Code account, which
needs explicit access as described above. See
[Code](/en/docs/platform/code-sdk) for the SDK.

Open a page under **Pages** to keep the base and its tables in view.
Bookmark the Grids address to return to the same page. **Open separately**
opens the original Code address in a new tab. Grids checks base access and
matches the address against the pages Core lists for you. Core serves the
active version and checks each request. Try the
[delivery form](/en/docs/platform/code-files-and-pages#try-the-delivery-form)
in a test base.

## Settings and deployment

Platform administrators change the Grids settings in the Cloud administration
or with `cld admin settings list --app grids`:

| Setting | Meaning |
| --- | --- |
| `grids.base_bytes` | Storage a new base gets, by default 1 GiB. Existing bases keep their budget. |
| `grids.max_file_size_mb` | The largest file a record may hold. |
| `grids.query_pool_size`, `grids.query_concurrency`, `grids.query_queue_limit`, `grids.query_queue_timeout_ms` | The read-query capacity of the SQL console. Restart every Grids instance after a change. |

Grids stores each base on RSQL; the SQL console needs RSQL 1.4.0 or later. See
[Deployment requirements](/en/docs/operations/deployment-requirements) for
startup prerequisites, configuration and functional checks, and
[Operate Grids v2 trash](/en/docs/operations/grids-trash) and
[Budget Grids v2 attachment storage](/en/docs/operations/grids-base-files) for
storage planning.

## Related reference

- [Grids v2 SQL console](/en/docs/reference/grids-v2-sql)
- [Grids v2 trash contract](/en/docs/reference/grids-trash)
- [Grids v2 retention](/en/docs/reference/grids-retention)
- [Grids v2 base files](/en/docs/reference/grids-base-files)
- [Grids table incarnations](/en/docs/reference/grids-table-incarnations)
- [Grids events](/en/docs/reference/grids-events)
