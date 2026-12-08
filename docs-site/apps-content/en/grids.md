---
title: Grids
navTitle: Grids
section: Work
order: 140
description: Structured data with bases, Views, Forms, Custom Apps, documents, and workflows.
tags: [grids, tables, workflows]
updated: 2026-12-04
---

# Grids

Grids builds structured applications from tables and records. A base can grow
from a simple shared dataset into forms, saved views, dashboards, generated
documents, and workflows without splitting the domain across unrelated tools.

The Grids overview lists your bases in a sidebar with their table count and
last change. The page shows the published Apps you may use, including Apps
shared with you from bases you cannot open, then the most recently changed
tables across all bases, and a **New base** menu for a blank base or a
template. **All apps** lists every usable App.

Open the base name in the sidebar or phone menu to switch bases. Signed-in
users can choose **New base** to create and open a blank base; **All bases**
opens the overview. Use the overview to start from a template.

A base can have its own sign: an icon and a colour, chosen in the base's
settings the same way as a table's. Without one, the base shows the Grids sign
in the app's colour.

## Discuss a base or record

Open Chat in the panel beside a base to discuss that base. Opening a record's
detail selects its thread in the base's discussion; closing the detail returns
to the base. Reading needs read access to the base, and posting needs write or
manage access. Sharing a published app alone does not grant access to its base
discussions. Existing record comments stay separate.

## Use Grids

### Create a Grids v2 invoice base

The Grids v2 API can create a base from the `rechnungen` template, with
Customers, Invoices, Payments, invoice rules and saved views. Choose whether
to include the invented example records. Existing bases keep their data and
configuration when a template changes. See [Grids v2 base templates](/en/docs/reference/grids-v2-templates)
for the request and invoice model.

### Query a Grids v2 base with SQL

Open **SQL console** in a base's navigation to read its tables with SQL. The
console only reads: anyone who can see the base can run a query, and no query
changes data. Each table appears under its own name with its fields in
display order. Trashed records are left out. A query runs for at most 30
seconds and returns at most 1 MB; a larger result is cut and says so. Save a
query under a name to run it again later. The console also keeps your last
50 runs. Saved queries and runs are visible only to you. See
[Grids v2 SQL console](/en/docs/reference/grids-v2-sql) for the request and
the problem codes.

Grids resources use six-character public IDs in URLs, API and CLI responses,
relations, workflow results, and live updates. Database UUIDs stay internal.
Cloud account/group identities and operational audit IDs use their own
contracts. Workflow capture references expose step keys; internal capture IDs
are not part of the public API.

### Choose a file format

Workflows can generate PDF, CSV, JSON, XML, SEPA transfer files, and DATEV
booking batches from captured data. Financial profiles use the shared stdlib
format implementation. Grids owns the source snapshot, approval, document
number, and export identity; generating a file does not execute a payment or
import it into accounting software.

The supported financial formats are ZUGFeRD 2.5 EN16931 CII (German EUR
invoices, referenced credit notes, and self-billing), SEPA SCT
`pain.001.001.09` GBIC 5, and DATEV 700/13 EUR booking batches. Other formats,
including UBL, XRechnung, SEPA direct debit, and instant payments, are not
provided by these profiles. Unsupported SEPA characters are input errors;
they are not silently replaced.

The **Cloud resource** field (`resource`) links one resource from another Cloud
application, for example a Files entry. Its config is `{}`. Values contain
`type`, `id`, and optionally `title`; discover these through Cloud search or the
owning application's capabilities. The retained title is a label, not a live
snapshot. Opening resolves the current canonical reader and checks access in
the owning app. Grids stores no URL, token or permission grant, copies no bytes,
and does not recursively finalize the external resource. Use the File field
for uploads owned by Grids. Resource values can be read as JSON; scalar sorting,
grouping, indexes and joins into the external app are not supported.


### Choose a template for daily work

Templates create a new base with tables, Forms, Workflows, Documents, and published
Apps. Later template improvements apply to newly created bases; existing bases
keep their configuration and data.

| Template | Daily work | App audience |
| --- | --- | --- |
| Bookshop | Prepare orders, add books, maintain customers, and track fulfillment | One staff App with orders, catalog, customers, and reports |
| Finance | Record income and expenses, compare monthly spending with budgets and reconcile entries | One App for the person or household keeping these records |
| Inventory | Request equipment, prepare handovers, issue items and record returns | Separate borrower and loan-desk Apps |
| Billing | Draft and issue invoices, corrections, and self-billing; record payments | One billing App |

Bookshop keeps order lines beside their order. Create and edit short records in
dialogs, then continue on the same detail page. Review the captured sale prices
before sending an order summary. Catalog prices can change without rewriting
those prices or an existing Document. Use Billing for invoices; Bookshop does
not collect payments.

The order header shows its fulfillment status. **Next step** offers the action
for that state: mark the books as shipped, confirm collection, or complete a
shipped order after delivery. These actions require at least one order line.
Sending an order summary by email is a separate optional task and does not
change fulfillment. A mistaken fulfillment status can be reset with confirmation.
Completed orders must be reopened before editing their details or lines. Sending
the summary still locks the agreed prices independently of fulfillment.

Finance distinguishes checking a transaction against the bank from sending its
receipt. Receipt email is optional until you choose to send it. Monthly income,
spending, and budget figures use the same period; transfers do not count as income
or spending. The template records financial activity without making transfers or
claiming to synchronize bank balances.

Inventory borrowers can select multiple kits and individual items in one request.
Choose at least one kit or item; the selectors show equipment currently open for
requests. Staff explicitly enable individual items for the borrower catalog.
The loan detail keeps status, dates, and requested equipment together, with
contact details secondary. The loan desk prepares individual items and handles
approval, issue, and return. Handing over an item starts the loan; emailing an
agreement does not. Staff can record a return from its detail page without a
scanner. A request does not guarantee a future reservation.

Share the appropriate App with each audience. App access does not require base
access; base Read exposes all records. Bookshop and Finance use one App because
their tasks share an audience. Inventory needs separate Apps because borrowers
and the loan desk have different records and actions available.
Share **Equipment loans** with borrowers and **Loan desk** only with the staff
who manage equipment and requests. These grants are not assigned automatically.
Loan comments are shared with the requester; the separate admin-notes field is
for internal notes.

### Start with the billing template

The **Billing** base template provides invoices, credit notes linked to an
original invoice, and commission self-billing. Positions belong to their bill
as an Object list; payments have their own table.
It uses EUR and German business partners with distinct German VAT IDs,
with 7% or 19% VAT. Check this scope before using it for your business.

Both **New invoice** and **New self-billing** open a form dialog from the
sidebar. Saving opens the new draft.

In the Billing App, new invoices and self-billing drafts suggest today's
document date. Check it before saving; choose the service and due dates yourself.
Editing a draft preserves its saved dates. Optional notes are at the end of
the embedded edit form. The required buyer reference stays in the main form.
After finalization, notes are read-only.

New positions suggest quantity 1, Pieces, and 19% VAT. Change these when needed;
descriptions and prices stay empty. Choose the actual transfer date when recording
payments, refunds, or payouts. Editing pending entries preserves their saved values.
Short fields share a compact row,
including in the embedded business-partner form.

The draft form stays on the bill detail page. Save changes before previewing
or issuing the document; issuance is unavailable while edits are unsaved.
**Record payment received**, **Record refund**, and **Record payout** open
a compact dialog on the bill detail page. Submit once to record and lock the
actual money movement together. Success closes the dialog and refreshes the balance.
A failed transaction leaves no payment draft; uncertain responses retain the same
submission for retry. The issued bill keeps its balance, due date
and payment action together, followed by positions and totals. Supporting facts,
**Prepare correction** and **Use as new invoice** remain directly accessible.
The due date appears with a positive outstanding amount. A negative balance
is shown as a positive **Credit**, and a zero balance as **Fully settled**.
Credit notes do not show an outstanding balance. **Record refund** appears only
for an invoice with credit, directly beside the credit amount. Recording a
payment remains possible after settlement or overpayment, as a secondary action.
Pending payments appear on the bill only when there are entries to confirm.
Empty notes are omitted.

1. Ask a base admin to complete **Settings → Documents**: legal company name,
   address, postal code, city, country code, VAT ID, IBAN and account name.
   Billing uses these shared base defaults; it has no separate company table
   or company page. Example records contain no usable issuer details.
2. Create an invoice draft, choose or create the business partner, and enter
   positions. Review the calculated totals before issuing.
3. Choose **Issue invoice**, **Issue self-billing**, or **Issue credit note**.
   Once the request is accepted, you can navigate away and keep working.
   **Billing documents** keeps drafts, running requests, failed requests, and
   finished documents together. Reloading preserves their status. **Open document**
   appears only when the stored file exists. Finalization alone is not completion.
   If rendering fails after finalization, use **Continue creation** on the same
   bill. It retains the original document number, company details and template
   captured at finalization, even if the base settings change before the PDF is ready.
   A workflow requiring administrator
   attention cannot be restarted from this button.
4. Record actual money movements from the bill: payment received for invoices,
   payout for self-billing, or refund against an invoice's available credit.
   One submission validates, records and locks the payment atomically. It immediately
   counts toward the balance and can no longer be edited or deleted. Concurrent
   refunds cannot spend the same credit twice. No bank transfer is initiated.
   Existing unreviewed entries remain separate: review their saved details,
   optionally edit them in a dialog, then confirm them. They do not affect the
   balance until confirmed.

**Open payments** separates **Overdue**, **Due today or later**, and **Overpayments to review**. Payments due today are not overdue. Open an entry to review the bill and record a payment or refund there. Due dates include their calendar-day distance, such as “today” or “3 days ago”. A negative balance on an invoice can require a customer refund; on self-billing it means too much commission was paid out, so agree repayment with the recipient. Contextual notice cards explain each list and the confirmation step. Pending payments stay separate until confirmed. Paid documents leave these lists automatically.

App tables display calculated numeric results using the current locale without rounding away their precision.

On a finalized invoice, choose **Use as new invoice** to open a fresh draft with its business partner, buyer reference and positions. Check current partner details and prices. The document date starts at today; choose the service date and due date again. Notes, corrections, payments, document numbers and files are not copied. Saving the form and issuing both require the missing dates.

Business partners receive an automatic customer number such as **KD-00001** within their base. The number appears in partner lists, partner details, recipient selection and the bill detail page. It is read-only, remains stable when the name changes, and is frozen with issued bill data.

Use **Discard draft** on the bill detail page to move an unfinished bill to Trash.
Issued bills and their documents cannot be discarded this way.

The `REF-…` value identifies an internal record; it is not an invoice number
or a sequential counter. The issued Document owns the official number. Open
the bill's **Documents** section to see that number beside its stored file.
Retries retrieve the same Document and number.

For a correction, start from the original invoice and reduce the copied
positions for a partial credit. The workflow checks the remaining net and VAT
at each rate, including whether the residual amount stays exactly correctable
after rounding. An incompatible split stays a draft; adjust its positions or
correct the complete remaining amount. Refunds require the recipient's bank
details. The document and its draft preview retain the original issuer and
recipient facts. The correction workflow copies the issuer from the original
stored Document, so a later change to the base company settings does not alter it.

For self-billing, choose the partner, supply the agreement reference and enter
positions directly in the bill's Object list. Review the saved totals and
recipient's bank account before issuing. Only this bill is finalized; there
is no separate commission collection or automatic check against earlier
commission settlements. The issuer must avoid entering the same obligation
twice. This is not accounting certification or a payment-execution service.

### Navigate a base

Use **New** in Edit mode for permitted creation actions. Table-based actions ask for a table and preselect the current one when eligible. **View** opens the existing query editor. **Documents** always expands to **All documents** and individual template destinations. Workflow email templates live under **Settings → Email templates**.

**All documents** shows every Document of the base in any format, whether a template, a workflow, or both produced it. It defaults to folders by document template or workflow and year. Search matches filenames, document numbers, and tags across the base. Combinable filters narrow it by workflow, template, record table (direct record binding only, never the source rows of an export or ZIP contents), and primary file type; sort is newest first by default, or oldest first or by filename. Search, filters, and sort flatten the folders into one list and stay in the URL. Workflow Documents link to their run when the reader can open the workflow, and a ZIP Document lists its archive contents as provenance without associating the archive with the contained Documents' records. Both the base catalog and template document pages load their initial results on the server.

Open a base's **Overview** to search its resources and use shared navigation groups.
Base admins configure one level of ordered groups in **Settings → Navigation**; groups can mix
Tables, Views, Forms, Document templates, Workflows, and Apps. Shortcuts do not
change access or resource ownership. Without visible groups, the sidebar keeps
its other resource lists open; with groups, the complete lists become expandable.
Each browser remembers its expansion state. The CLI exposes the same revision-checked
configuration through `grids bases navigation get` and `grids bases navigation set`.

- Create a base for one operational domain, then define tables, fields, and
  relationships around its records.
- Review Table structure, indexed and unique fields, write paths, Durable
  History, and Finalization together in the admin-only **Tables** base setting.
- Save filtered or grouped views for recurring work and reporting.
- Publish Forms for guided record creation and Custom Apps for focused metrics,
  lists, instructions, and actions.
- Reuse a saved View's Cards layout and image cover in a Custom App, and expose
  bounded workflow row actions on Records blocks. Published Apps pin the View
  contract and recheck selected records server-side.
- Let signed-in App readers manage explicitly editable File fields from Record details
  without granting access to the base record API.

Custom App charts display date-typed categories as localized calendar dates.
Text categories keep their original labels, even when they resemble dates.
Hover over, focus, or tap a bar, point, or slice to see its category and formatted value,
plus its share in donut charts.

### Manage files and retention

- Upload or replace a record attachment from this device or, when Cloud apps
  offer files, from one of them, such as Files, or drop files on the field.
  Files from an app arrive as copies within the same size limit.
- Replace or remove a record attachment without rewriting file history. Removal
  detaches it from the current record; protected revisions or artifacts can
  retain exact bytes, while unprotected files can be cleaned up.
- Let a base admin set one optional retention floor for trashed Records and
  newly unreferenced Files. The retention preview opens paginated,
  server-filtered Record and File lists. Record review links into the existing
  table Trash view; File review supports read-only preview and exact-byte
  download. It neither deletes data nor makes a compliance claim.
- Let a base admin create multiple preservation holds for the entire base or
  one active Table, with a recorded reason for creation and release. A base
  hold covers every Table. A Table hold covers only that Table and also blocks
  destruction of its parent base so the hold cannot be bypassed. Records remain
  editable, access and Finalization do not change, and releasing a hold never
  starts deletion.
- Let a base admin preview and start a durable, irreversible destruction run
  for at most 100 exact unreferenced File candidates whose retention floor has
  been reached. The admin confirms the exact base name; every File is rechecked
  for retention, references, origin Table, and preservation holds immediately
  before deletion. Records, Documents, evidence exports, and Durable History
  are excluded. Remaining work can be canceled, but destroyed bytes cannot be
  recovered.
### Keep history and finalize records

- Irreversibly enable Durable History for a stored table when every future
  Record, Relation, and File state must remain inspectable from an honest
  activation baseline. Existing tables stay unchanged until an admin opts in.
- Choose Direct Finalization for a Table when writers may lock reviewed Records
  themselves, or require Four-eyes Finalization with one Cloud approver group.
  The mode and approver group are applied atomically when Finalization is enabled.
  Four-eyes requests bind the exact current Record state, including Relations and Files; a different current
  group member with Write access approves and finalizes it through the same
  central service. Changing values, Relations, Files, trash state, or the policy
  invalidates open requests and never changes already finalized Records.
- Filter Records by **Draft**, **Awaiting review**, or **Finalized** in the
  Records metadata filter, GQL, or the CLI. Awaiting review means a current
  Four-eyes request still matches the Record and Table policy; it does not
  imply that the current viewer can approve it.
- Create the **Close selected Records** workflow starter for a stored Table
  when a reviewed selection of up to 100 Records should be closed together. Its Records
  action freezes the exact selected public IDs: Direct mode finalizes each
  eligible Record, while Four-eyes mode requests approval and never bypasses
  the configured approver. The preview also pins the complete Finalization
  policy revision, so a mode or approver change stops later steps instead of
  mixing policies. It does not close a period or capture Records added later.
- Create the linked follow-up Draft workflow starter when a finalized Record
  needs a correction or cancellation without changing the original. Choose the
  intent shown to users, an existing single-select type value, and an existing
  single self-relation for the original. The protected run option must match
  the workflow intent, so cancellation wording cannot front a correction
  workflow. You can also choose up to 100 stored
  value fields to carry over. Object lists copy their inputs and recalculate
  computed columns using the current formulas; the original stays frozen.
  The action creates a normal editable Draft that
  follows the Table's numbering rules. Unique fields, generated IDs, Files,
  other Relations, calculated fields, and Documents are not copied. A
  cancellation is named clearly, but Grids does not calculate amounts, taxes,
  or counter-bookings or generate a Document for it.
### Bring back a backup (Grids v2 preview)

While the operator has switched on the Grids v2 preview, a change of a table's
fields that removes values keeps a backup of the base from before it. In the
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

### Colour the options of a choice field (Grids v2 preview)

In a v2 table's field editor, each option of a choice field can take a colour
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

### Configure Grids v2 table rules

New Grids v2 tables and uploaded imports have at most **246 fields**, including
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

While `grids.v2_preview` is enabled, the table API exposes its rules at
`/api/grids/v2/bases/:id/tables/:table/rules`. Read returns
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

### Finalize a record through the v2 API (preview)

With `grids.v2_preview` enabled, a table that has a finalization rule accepts
`PATCH /api/grids/v2/bases/:id/tables/:table/records/:record` with:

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
`GET /api/grids/v2/bases/:id` returns the same per table as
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
Removing a v2 table also removes its saved views and display settings. A new
table with that name starts without those settings. A table with records in
its trash must first restore or explicitly purge those entries; removing it
otherwise returns `SCHEMA_TRASH_SCHEMA` (409), and preview lists its trash count.
SQL inserts that duplicate a live ID return `unique`; attempting to reuse a
historical ID returns `record_id`, including after a preview file is reopened.

### Work with v2 records from the terminal and capabilities (preview)

While `grids.v2_preview` is enabled, `cld grids v2 records` calls the v2
records API with the CLI's credentials. Every command takes the base ID and the
table name:

```bash
cld grids v2 records ls <base> rechnungen --search Werkstatt --sort -betrag --limit 20
cld grids v2 records show <base> rechnungen 12
cld grids v2 records create <base> rechnungen --body '{"titel":"Werkstatt Mai"}'
cld grids v2 records update <base> rechnungen 12 --revision 3 --body '{"betrag":12500}'
cld grids v2 records next-number <base> rechnungen
cld grids v2 records finalize <base> rechnungen 12 --revision 4 --expect-number R-0042 --yes
cld grids v2 records history <base> rechnungen 12 --limit 20
```

`ls` reads one page (default 50, at most 1,000) and names the `--offset` of
the next. A `--sort` field with a leading `-` sorts descending. `update` and
`finalize` require the record's current `--revision`; `finalize` also
requires `--yes` and accepts the `--expect-number` from `next-number`.
`history` lists entries newest first; pass the printed `--before` cursor for
the next page. Values come from `--body`, `--body-file` or standard input as
one JSON object keyed by field name. `--json` prints the API response.

The capabilities target one `grids.v2_base`; chat and MCP tools call this
field `v2_base`. Each input names the table and, where needed, the record:

- `v2.records.list` reads up to 50 records per call, with `search`, `sort`,
  `limit` and `offset`, plus `matching` and `total`.
- `v2.record.read` returns one record with its revision.
- `v2.record.next-number` previews the number a finalization would assign and
  requires Write.
- `v2.record.create` and `v2.record.update` use a silent shared policy and
  require an idempotency key. An update names the revision it changes.
- `v2.record.finalize` always asks and cannot be undone. It accepts optional
  `values` and `expectNumber`.
- `v2.file.upload` takes `table`, `field` and a `file` FileRef in Code. It
  requires Write and an idempotency key. The completed result contains
  `file.ref`; pass that reference to a record create, update or finalization
  for the same table and file field. Uploading alone does not change a record.
  The installation's `grids.max_file_size_mb` applies.

Writes return the record's ID, revision and state; read the record for its
values. Refusals keep the API's codes, such as `RECORD_CHANGED`,
`NUMBER_CHANGED` and `LOCKED`. While the preview is switched off, every call
finds no base.

The v2 base can own Code under `grids.v2_base`. Its Code account has no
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

### Control record changes

The [Grids v2 trash contract](/en/docs/reference/grids-trash) describes the
preview's draft-only record trash, base recovery and guarded removal from trash.
Removing a record from trash leaves its previous values readable in history.
Audit-image erasure is a separate retention step: it requires the configured
period, hold checks and administrator confirmation; expiration alone erases
nothing. Referenced files remain with those retained images.

For Assistant discovery, `grids.gql.context` keeps the `fields` catalog compact. Request `kind: "list-columns"` with the parent `tableId` and `fieldId` to read an object list's column IDs, scalar settings, required flags and calculations. Follow the returned cursor; `data.list` contains its effective minimum and maximum row counts. Results use the same table permissions and byte budget as other context pages. An individual column that exceeds the result budget returns `BAD_INPUT`, not a silently truncated configuration. An optional `fieldId` also filters `kind: "fields"` to one field.

- Keep the default open mutation policy, or let a base admin limit record,
  Relation, and File changes to direct editing and APIs, Forms, or Workflows
  and actions. Every client follows the same server-enforced policy.
- Open a record's **Referenced by** section to page through permission-aware
  incoming Relations, or pin the same relationship as a Referenced records
  block in a Custom App.
- Keep relationships between compatible Form inputs, such as a start date that
  must not follow its due date, in server-enforced cross-field validation.
- Tick required checkboxes before sending a Form, including checkboxes whose default is unticked.
### Generate documents and evidence

- Generate documents or PDFs from reviewed templates and record data.
- Download the exact stored primary file or an additional artifact of a completed Document. `primaryArtifactKey` identifies the main file and its MIME type determines the format. Public links, created only through the explicit share action, serve the stored primary file of any supported format (PDF, CSV, JSON, XML) as an attachment. Repeatable templates can generate a new immutable Document; once-per-finalized-record templates retrieve the existing one for that finalized revision.
- If generation has an uncertain result, keep its dialog open and retry that
  attempt. Closing loses the retry context; check All documents before creating
  another Document.
- Select an installed E-Invoice renderer on a table's Document template when
  one frozen Record snapshot must produce both a readable PDF and structured
  artifact. Generate it from the Record detail or template workspace; the same
  Document also appears in All documents. Its number, validation evidence,
  exact bytes, and hashes are immutable. Renderer validation names technical
  checks; it is not a universal compliance decision. The invoice issuer is
  responsible for the content and suitability for the intended use. E-Invoice
  output is marked `unchecked`: issuance validates inputs and makes one
  Gotenberg call; XSD and actual PDF-attachment checks run in release tests.
- Use automatically provisioned durable number series for sequential ID fields
  and numbered Documents. Allocations are atomic and never reused; technical
  gaps are possible, and formatting changes affect future values only.
- Let a base admin create a bounded evidence package for one base or table.
  The short-lived TAR contains the selected current and historical sources,
  exact stored File and Document bytes, public Grids IDs, coverage statements,
  and SHA-256 hashes. It reports unavailable history rather than reconstructing
  it or making a compliance claim; ordinary CSV and JSON exports remain unchanged.
- Generate a per-record HTML value from Liquid and inline CSS when an email body, product description, or bounded export column should stay attached to the row rather than become a Document artifact.
- Run typed, versioned workflows for repeatable record changes, document
  generation, email delivery, and bounded HTTP calls.

Use formulas for derived values and workflows for multi-step effects that need
inputs, permissions, revisions, and observable runs.

Stored tables calculate deterministic record-local formulas and object-list
columns when a record is written. Inputs, exact decimal results and calculation
errors are saved in the same transaction. Reads, filters, sorting, and summaries
reuse these values automatically; no formula tuning or cache setting is needed.
Formula and relevant schema changes recalculate draft records, including those
in the trash, before committing. Finalized records retain their captured values.

Formulas involving related records, the current clock, request time zone or
system fields remain live. Combined tables calculate their own formulas over
their published sources. Inline GQL formulas reuse stored dependencies and
calculate the remaining expression when queried. Calculation errors keep their
usual behavior, including `IFERROR`; a failed object list keeps its editable
inputs. In Combined tables, a mapped calculation error affects its field and
expressions that use it. Unrelated fields remain readable, and `IFERROR` can
provide a replacement. Unhandled errors in selected values, filters, sorting,
groups, or aggregates fail the query rather than silently omitting bad values.
Missing or stale stored calculations fail the read instead of returning
old values or silently switching to live evaluation.

For operators, startup populates existing draft calculations transactionally.
An ordinary restart preserves the existing calculation column and trigger, so
checking or backfilling calculations does not require an exclusive table lock
that blocks readers. The initial schema upgrade still needs its DDL locks.
This is a one-way schema upgrade: run the matching Grids code and schema together.
Writers must use the Grids record service; direct SQL input changes invalidate
stored calculations. Schema refreshes update derived state without changing user
record versions or creating record-edit events.

GQL also keeps a bounded, short-lived Valkey cache of resolved query plans.
Current schema and bound request values determine the cache entry; permissions
are checked on every request. Query results and SQL execution are not cached.
Cache misses, corruption or an unavailable Valkey fall back to ordinary query
preparation. Plan caching is an optimization, not a consistency requirement.

Single-select formula conditions accept an exact option ID or an unambiguous
case-insensitive label: `IF(Tax = 'ust-19', ROUND(Net / 100 * 19, 2), 0)`.
Use `HAS_OPTION(Tags, 'approved')` for exact membership, including multiple
selections; `CONTAINS` is a text search, not a Select test. Unknown options and
unsupported operations are rejected. Formula checks validate support even on
empty tables, then preview up to five records; review their results rather than
treating a successful check as proof of business correctness.

Saving formula fields, object-list calculations and computed view columns binds
Select labels to option IDs. Renaming labels preserves their meaning; deleting
an option used by these formulas is rejected. Collection-valued lookups are not
scalar formula inputs: join the target table in GQL and use its typed fields.
Runtime errors carry stable codes; authoring diagnostics explain the problem.

Formula parsing is bounded to 20,000 characters, 64 nesting levels and 1,024 expression nodes before evaluation or SQL compilation. Input-specific limits can be smaller, including the 5,000-character computed-column limit. Oversized expressions return validation diagnostics instead of entering evaluation.

`ROUND` truncates fractional places toward zero and accepts −131,072 through 16,383 places. These bounds follow PostgreSQL numeric's supported digit range. Both runtimes reject out-of-range places as a recoverable formula error before arithmetic or integer conversion.

Numeric formula results can be JSON numbers or decimal strings. JavaScript evaluation preserves a decimal string when converting to a number would lose digits, including intermediate values. Consumers must use decimal arithmetic for further calculations rather than coercing these strings with `Number(...)`. Object-list `number` columns return decimal strings; configured decimal places preserve their scale. Non-finite math results are formula errors, not successful text values.

`DATEADD` accepts input and result years 1000–9999, including the local calendar value and resulting UTC instant for datetimes. Shifts outside this range are rejected before SQL interval arithmetic and produce a recoverable formula error (`DATEADD_OUT_OF_RANGE` in previews). `IFERROR` can handle it. Whole-unit truncation, month-end clamping and timezone behavior are unchanged.

An overflowing `POW` result also stays in the formula error channel in SQL. `IFERROR` can replace it without aborting the query; cancellation and database resource failures are not suppressed.
For signed 32-bit integer exponents, `POW` retains every integer digit and rounds half away from zero to the greater of 16 fractional places or the base's fractional places, capped at 1,000. Trailing zeroes in the base do not affect this scale. For example, `POW('5.769230769230769', -2)` returns `0.0300444444444444` in both previews and SQL, including captured computed values.
Fractional `POW` exponents and integers outside the signed 32-bit range use 80 significant digits, capped at 1,000 fractional places, in both formula evaluation and SQL. Round monetary results explicitly.

Finite addition, subtraction, multiplication, and remainder derive their working precision from the operands within the supported PostgreSQL numeric range. Summation uses the same operation, so a later subtraction cannot expose digits lost to a fixed precision. SQL medians retain the two middle values as numeric values instead of converting them to floating point.

Number inputs and their minimum/maximum settings must fit within 131,072 integer digits and 16,383 decimal places. Compact exponent notation does not bypass these limits. Out-of-range inputs are rejected before expanding them into stored decimal text; an out-of-range formula result produces `VALUE_TOO_LARGE`.

Division and averages share PostgreSQL numeric precision across previews and SQL. Insignificant trailing zeroes do not affect the result. Division rounds half away from zero at a scale based on the operands, between 0 and 1,000 fractional digits; it is not exact rational arithmetic. Use explicit `ROUND(expression, 2)` for a two-decimal monetary result. A column's decimal-place constraint validates the result instead of rounding it automatically.

### Keep typed line items inside one record

Use an `object_list` field for rows that belong entirely to their parent, such
as invoice positions. The list is one atomic value: editing or finalizing the
parent includes all its items. Use a related table when items need their own
permissions, links, or lifecycle.

Define scalar columns with stable six-character IDs, names, types, and the
usual field constraints. Supported types are text, long text, number, boolean,
date, select, percent, and duration. Lists cannot contain nested objects,
relations, or further lists. The editor shows names and types first;
**Rules and calculation** reveals validation and calculated-column options.

Set a column's **Default value** there to suggest a value when adding an entry.
Defaults follow the column's validation rules. Existing entries stay unchanged;
API writes still need to supply their own values. Calculated columns have no defaults.

Object lists use the same compact editor when creating or editing records.
Display and inline editing keep the same row heights and column widths. Long
values stay on one line; the entry dialog shows their full content. Validation
messages below the table identify the entry and field without resizing cells.
Click a cell to edit one row at a time. Tab moves through editable fields and
rows; in single-line text and numeric inputs, Enter finishes the row, Escape
restores it, and Ctrl/Cmd+Enter adds the next entry. New entries open for editing.

The available container width and column types determine whether inline editing
fits. A simple text list can stay inline on a phone. When columns need more
space, compact summaries open an entry dialog instead. Long text and multiple
selection fields are edited there as well. **Apply** stages the entry in the
parent form; **Apply & add another** continues entry. Cancel discards the dialog's
changes. Nested dialogs preserve the parent form. Nothing is persisted until
the parent form is saved.

The editor displays 25 rows per page and preserves edits when paging. Adding or
moving an entry opens its page. Only the changed row's calculation preview is
recomputed; incomplete rows do not hide valid previews elsewhere. Saving
validates and replaces the entire list, including rows on other pages. Invalid
fields are revealed for correction, including fields in the entry dialog.

A calculated column references sibling columns in the same row. Use names
(double-quoted when they contain spaces) or column IDs. Renaming a column
does not change its ID; update name-based formulas before saving. Do not send
calculated cells in write payloads: Grids calculates them. Send exact amounts
as decimal strings, such as `"42.50"`.
Form number inputs, including object-list cells, accept the UI locale’s decimal
separator: German `22,60` is submitted as exact `"22.60"`. A decimal point is
also accepted. Grouping separators are not removed or guessed; mixed or
repeated separators remain invalid.

Selection columns are inputs, not calculated columns. Regex constraints are
supported on text inputs, not calculated text. Saving checks that row
calculations can also run in SQL; unsupported expressions are rejected before
they can make records unreadable.

`LIST_SUM(Items, 'Amount')` totals one numeric column. `LIST_AVG`, `LIST_MIN`,
and `LIST_MAX` use the same arguments; `LIST_COUNT(Items)` counts rows.
An empty list has sum and count zero, while its other reductions return null.
A missing list returns null. In GQL, `formula(LIST_SUM(customer.Items, 'Amount'))`
also supports a joined table alias. Cross-record aggregates count
query rows, so repeated joined records repeat their totals.

Writes replace the entire list. Omitting the field leaves it unchanged during
an update; `[]` clears it if the field's required/minimum constraints allow it.
Use the record version to avoid overwriting concurrent edits. Configuration
defaults to 0 minimum and 100 maximum rows, within limits of 1,000 rows,
200 columns, and 256 KiB per list value.

Document templates receive arrays and typed scalar values, not formatted
table text. For example, iterate `record.data.ITEMS1` with Liquid and access
`item.Amount` using the actual field and column IDs. HTML output is escaped
by default. For a profile input template, use the `json` filter to retain
arrays, booleans, nulls, and exact decimal strings. Finalized records supply
their frozen calculated cells and totals even after formulas change.

## Understand the Grids model

| Resource | Responsibility |
| --- | --- |
| Base | Permission boundary and catalog for one structured application |
| Table, field, and record | Schema, typed columns, and stored domain rows |
| View and form | Reusable read perspective and guided record submission |
| Custom App | Immutable published capability surface for a focused audience |
| Document and workflow | Immutable template output from one Record, and a versioned sequence of checked effects |

Base access opens the complete raw workspace and every record in that base.
Tables, Views, Forms, document templates, and Workflows do not have separate
Cloud grants. Use a published Custom App when an authenticated or public
audience needs only selected data, Forms, documents, and actions. App readers
do not need base access, and an app grant never opens raw Grids APIs or GQL.
Base grants support service accounts. Custom App grants support users, groups,
standalone and agent accounts, all authenticated accounts, or the public.
Credential scopes cap account access. Resource-bound credentials stay confined
to their base and cannot open Custom Apps. Delegated credentials access a Custom
App through their user identity.

Custom App pages, blocks, Forms, and actions can use server-enforced GQL
availability rules with request context such as `@auth.id`, `@auth.subjects`,
`@params.*`, and `@time.now`. A Principal field stores typed user, group, and
service-account references. Selecting an identity does not grant access. A user-backed author
can select only identities visible in their account directory. Machine callers
can read stored references, but cannot write nonempty Principal values or
resolve private names without a supported user directory context.

`@auth.subjects` contains the signed-in user plus effective groups, or the
standalone/agent account’s own UUID, so `oneof(Participants, @auth.subjects)`
supports individual and team participation without exposing group membership. Account callers have null
user attributes (`@auth.id`, name, username, and email). Public apps receive
`@auth.id = null` and `@auth.subjects = []`; Workflow actions still require an
authenticated account.

GQL membership predicates also accept joined fields, for example
`oneof(cost.Responsible, @auth.subjects)`. They retain the direct field's typed
values and the joined table's access checks. For stored tables,
`Receipts != null` checks for current attachments; `Receipts = null` checks for
none. Combined-table file presence is not supported.

### Design a focused Custom App

Put the next task and its context together. Use an 8 + 4 column layout for
main content and supporting facts; columns stack on narrow screens. Keep one
primary action and show less frequent details only when opened.

Every block accepts `disclosure: { label, defaultOpen? }`. It starts collapsed
unless `defaultOpen` is true. Use it for optional content, not to hide a single
button behind another click. Collapsed content still loads and has the same
permissions. Use `availableWhen` for availability, such as omitting blank notes.

Forms with `actionsBlockId` stay embedded so workflow status remains visible; dialog presentation is rejected for them.

A Form block stays embedded by default. Set
`presentation: { kind: "dialog", label: "Record payment", icon: "plus" }` when
an action should open a compact form over the current page. Fixed values can
carry the current record into that form. Saving closes the dialog and refreshes
the originating page, unless `onSuccessNavigate` selects another destination.
Unsaved changes require confirmation before closing; saving blocks dismissal.
Keep forms embedded when readers should work in them alongside visible context.
Dialog buttons fit their content. Set `presentation.variant` to `primary` for
the main next action or `secondary` (the default) for a supporting action.

Record blocks accept `layout: "grid" | "rows" | "compact" | "summary"`
(default `grid`). Use `rows` for paired labels and values in a context column,
and `compact` for short metadata. `summary` aligns values to the end and
emphasizes the final row; order selected fields so the total comes last.
Read-only Object lists appear in a framed, rounded table with the field name
and row count together. Secondary columns remain under additional details.
Add displayed date-only field IDs to `relativeDates` to keep the absolute date
and show “today”, “tomorrow”, or a calendar-day distance.

For a table Records block, `display.relativeDateColumnIds` adds the same date
context. `display.mobile: { titleColumnId, detailColumnIds }` selects a heading
and supporting values for each row on narrow screens; the desktop table stays
available at wider widths. Row links, actions, search, and pagination keep their
behavior. These presentation references use public field IDs for saved Views
and unique output labels from the query preview for GQL. Referenced columns must be
visible; relative dates require date-only columns. Calendar-day labels use the
configured time zone and do not classify records as overdue. An empty table
result shows its title and empty text inline. An empty search result keeps the
table and search controls so readers can change the search.

Use a record block's `heading.fieldId` to promote one displayed field to its
heading. With `heading.documentNumber: true`, an available document number
becomes the heading and the field becomes its subtitle. Keep the relevant
document templates in the block's allowlist. Document downloads remain visible
beside the record; a draft preview uses the saved record.

Actions and row actions accept `variant: "primary" | "secondary" | "danger"`;
secondary is the default. Reserve primary for the next task and danger for
irreversible or destructive operations. An editable form can reference one
Actions block in the same column with `actionsBlockId`. That block appears
inside the form workspace and cannot run while changes are unsaved or saving.
The form stays locked while an action is running or its outcome is uncertain;
its status can still be checked.
Each Actions block can belong to only one form.

A foreground workflow action can use `onSuccessNavigate` to return to a page
using existing `PARAMS`, or open its created record with
`{ source: "RESULT", path: "recordId" }`. Only a successful canonical record
result is accepted; Grids checks the destination page and record again.
Background actions show progress and recovery in place. Once the exact ready
document is already shown in an authorized, visible Record block, its duplicate
completion action is omitted. Otherwise, the ready action remains available.
A record navigation binding can follow an exposed single relation with
`{ source: "RECORD", path: "relation", fieldId }` when its target table matches
the destination parameter.

Metrics can apply one explicit `valueFormat` to every displayed value, including
aggregate expressions without field metadata. For example,
`{ style: "number", decimalPlaces: 2, unit: "EUR" }` displays a currency amount
without changing its stored value. Without an override, selected number fields
provide their formatting; Grids does not infer currencies from formulas.

Metrics blocks accept ungrouped scalar aggregations or an explicit numeric
projection with `limit 1`. A projection can show up to 12 numeric values from a
single record, including formulas over joined summary views. Text, grouped
results, unbounded projections, and implicit whole-record selections are rejected
when publishing.

For a singleton domain record, set `navigation.recordId` to its
public record ID. The sidebar opens the record page directly. Publishing
validates that the record exists in the page's table; ordinary runtime access
checks still apply. Start pages remain unparameterized.

## How Grids fits Cloud

Grids owns its bases, schema, records, queries, views, forms, dashboards,
documents, and workflows. Cloud supplies identity, resource access,
notifications, background execution, audit and observability primitives, PDF
rendering, application discovery, and shared administration surfaces.

## Related developer documentation

Developers can read [Resource authorization](/en/docs/identity/authorization),
[Workflow overview](/en/docs/automation/workflow-overview), and
[PDF and templates](/en/docs/platform/pdf-and-templates) for shared contracts
Grids adopts.

## Automate Grids from the terminal

The CLI supports record comments and incoming references, the evidence export
lifecycle, and platform-admin inspection and replay of retained delivery
failures. These commands use the same permissions as their UI counterparts.
Comment and reference lists return bounded pages with continuation cursors;
evidence creation and event replay return request state rather than promising
that background processing has completed.

Published-App readers use `cld grids apps runtime read <app-id>` to discover
available pages, data, forms and action IDs without base access. The runtime
commands support bounded record reads, form submission, editable record fields,
comments, attachments, stored document downloads, actions, scanners and scoped
run status. They retain the published App's permission and availability checks.

`cld grids fields type <type> --json` includes `filterOperators` from the current
JSON filter compiler. Use those operators for record queries and Form relation
selection filters. They differ from Form comparison rules: a boolean JSON filter
uses `=`, a text equality filter uses `equals`, and a Form comparison uses `eq`.
An empty operator list means that field type has no direct JSON filter operators;
use GQL for computed expressions. The Cloud CLI schema reference documents the
recursive filter tree and operand formats.

Custom App authors can fetch `grids apps reference --json` for the generated
input `definitionSchema`, including every option, enum, default and limit.
Run `apps validate` for additional query, resource and permission checks.
Forms may opt into `mode: edit` on a matching Record page, with versioned,
all-or-nothing parent and related-row edits. Shared relation targets stay links,
not inline editors. Base writers use `forms submit --record <id>`; App readers
use `apps runtime read` and `submit`. Stable Form idempotency keys protect exact
retries; unkeyed creates do not. Finalization and mutation policies still apply.

Form inputs can start a named section with `section: { title, description?,
collapsible? }`. Following inputs belong to that section until the next section
starts. Collapsible sections begin closed when empty and open when they contain initial
values. They keep their controls mounted, including unsaved values. Later input
changes do not override the user’s choice to open or close a section. Invalid inputs open their section before receiving
focus; sections do not change required fields, validation, or submission rules.
The form field editor configures this on the first field in a section.

Public forms show the installation's name above the questions. Fields that may
stay empty say **optional**; required fields have no asterisk. After a failed
send, a note counts the fields that still need an answer, and each field keeps
its own error. Single choices with up to four options appear as radio buttons
when required or given an initial choice. Optional choices without an initial
choice and longer option lists use a dropdown. Optional dropdowns can be cleared.
When the server refuses a first send, its reason stands beside the send button and
the fields stay open; when it refuses a retry, the first send may still have
arrived, so the answers stay locked and **Discard** starts over. When the server fails or the connection is lost, the form
says that sending is not confirmed, locks the fields, and **Try again** sends the
same answers once more. They are recorded only once. A reload of the same tab shows
the locked form again. The unconfirmed answers are removed when sending is
confirmed, when the server refuses a first send, with **Discard**, after a sign-out in any tab of this browser (also answers sent without signing in), when the
form is opened any other way (also with the browser's Back), when its author
changes it, and when the tab is closed. **Discard** starts the form over; **Undo** brings the same answers back.
Two people who are not signed in cannot be told apart in one tab: a reload of the
page shows the answers to whoever reloads it. If the browser cannot keep the
answers, the form says that a reload would lose them.

After a successful send, the confirmation shows **Your answers**, including the
choice labels, formatted dates and amounts, and linked record titles. Empty
answers, required checkboxes and values applied by the form author are omitted.
Linked records whose title the visitor may not see appear as **Linked record**. This receipt lasts
only until the visitor reloads the page or starts another answer. A configured
success message replaces the sent-time line; a configured redirect still opens
its destination.

Object-list columns marked `detailsOnly` appear under additional details.
This includes optional inputs as well as calculated helper values. Required
inputs remain visible. Validation reveals an invalid additional input, even
when it belongs to a later page of the list. Row inputs precede reorder and
remove actions in the keyboard order.

Published-runtime HTTP list controls use `_search`, `_cursor`, and `_limit` so
they cannot overwrite a page's Record parameters. CLI flags remain `--search`,
`--cursor`, and `--limit`; base APIs retain their existing query parameters.

Capabilities remain a curated daily-task surface: discover templates, read or
issue immutable documents, discover configured correction/cancellation Draft actions, execute
one at its expected revision, and follow its run status. Issuance and workflow
actions require an idempotency key and individual approval. They do not expose
workflow authoring or arbitrary workflow source.

For structured table queries, `sort` orders Records. Grouped results use
`groupBy.direction` and `groupSort` instead, on both stored and federated tables.
Aggregate labels are display text and do not need to be valid GQL aliases.

Grids provides a native CLI module for every major resource area. Bases,
tables, and records use the shared `cld` verbs `ls`, `show`, `add`, `set`, and
`rm`; `rm` needs `--yes`. Every base, table, or record argument accepts an
address:

| Resource | Address |
| --- | --- |
| Base | Public ID or exact name |
| Table | `<base>:<table>`, a table ID, or a table name in the default base from `cld grids use` |
| Record | `<base>:<table>/<record id>` or a record ID |

Records have no per-table number, so a record address always ends in the
record's public ID. IDs always resolve. Names are exact; when one matches
several bases or tables, the command fails with `409` and lists every candidate
as `path (id)` instead of guessing. The CLI resolves addresses through
`GET /api/grids/resolve`, which applies the same base Read permissions as the
app.

```bash
cld grids bases ls --json
cld grids records ls "Operations:Requests" --limit 20 --json
cld grids records show "Operations:Requests/Rc01Ab" --json
```

Creating a field in the app, through the API, or with `cld grids fields create`
adds it to the end of a table's stored `columns` list unless the field has
`hideInTable`; a table without a stored list keeps showing every such field.
Deleting a field removes it from the list, and restoring it appends it again. A
table update replaces the whole `columns` list, so send the `updatedAt` of the
table you read as `expectedUpdatedAt`: when the table changed since then, the
update answers `409` instead of dropping fields that were added in the meantime.
The precondition is optional; integrations that omit it keep their
unconditional writes.

Record updates patch only the named fields. Integrations can pass the current positive Record version with `--if-version` so a stale projection conflicts instead of overwriting a newer edit. An update whose normalized scalar and Relation values are already current returns the Record without creating another version, history revision, audit entry, or live event.

For repeated connector projections, use `cld grids records upsert-external`. The provider, provider account, resource kind, and external ID form a case-sensitive durable binding to one Record; they do not replace its public Grids ID or become editable fields. Reuse one `--idempotency-key` after an uncertain response. Creating the binding needs no version, while a later update needs the current `--if-version`; a different request under the same key or a stale version conflicts without another write. The response is an immutable receipt containing the public Record ID and the version produced by that request; read the Record separately when current values are needed. Retry receipts are retained for 30 days, while the external identity binding remains durable.

Use `cld grids records upsert-external-batch` when up to 100 such projections
should share one request. Items run sequentially and commit independently, each
with its own `idempotencyKey`; the ordered response reports success, replay,
no-op, or a bounded error for every attempted item. Retry the same complete
batch after an uncertain or interrupted response: committed items replay and
unfinished items continue. Use `records import` instead only when new Records
must be created all-or-nothing in one transaction; that import is not an
idempotent external-identity projection.

To resume a connector after a short interruption, first scan the current
Records it owns, then save the opaque cursor returned by `cld grids records
changes`. The feed reports committed Record identities, event types, versions,
and deletion times for the last 30 days; it does not return field values or
replace a current Record read. Every page rechecks base Read access, and an
optional `--table` narrows the feed without creating a separate permission
boundary. A change appears once every earlier write transaction on the
PostgreSQL server has ended, so a long import delays the changes after it
instead of being skipped. If a cursor has expired, perform a new full scan
instead of guessing which changes were missed. Use `--all --max-events N` for a
bounded catch-up.

Run `cld grids help` for bases, schema, records, views, forms, Custom Apps,
documents, templates, and workflows. Run `cld grids <area> <command> --help`
before changing schema, data, access, or automation.

Document automation is available through `documents renderers|list|list-by-template|browse|by-record|generate|get|download|download-artifact`. Template-generated Documents bind a template and Record; workflow Documents can instead use a captured GQL result containing multiple records or aggregates. Both use the same immutable Document and artifact API. Workflow Documents expose a `dataSnapshot` summary with row count and capture time, not the captured rows. Output can be PDF, CSV, JSON, XML or a supported financial profile. Template generation requires base Write and an explicit stable idempotency key; reads and artifact downloads require base Read. Public resource arguments use six-character IDs, never internal UUIDs. Base- and table-scoped evidence packages include the covered Documents and their exact artifacts.

## Deployment requirements

Grids creates its current schema at startup and preserves data on subsequent
starts. Older Grids schemas require an explicit destructive reset, including
Grids-owned shared data. Follow the [operator reset procedure](/en/docs/reference/deprecations-and-migrations#grids-starts-with-a-fresh-schema)
before switching an existing installation. Start Core before Grids.

Record events are committed in PostgreSQL before background publication.
Automatic triggers require a workflow with a supported user owner. Workflows
without one can be saved disabled or executed directly, but cannot enable
scheduled or record-event triggers.

Workflow dispatch failures retry up to 20 times. A stopped event remains in
PostgreSQL for inspection and replay until 30 days after its change; Grids
keeps the record state it replays at least that long. Delayed retries return
to the queue behind other work, so a broken workflow does not block its
partition throughout the retry period. Transport failures have a separate Sync
dead-letter queue.

The Record change feed returns a change only after every earlier write
transaction on the PostgreSQL server has ended, in any database. A session left
idle in a transaction therefore pauses the feed until it ends; nothing is lost.
Find it as the oldest `backend_xid` in `pg_stat_activity`, and bound such
sessions with `idle_in_transaction_session_timeout`. After a logical dump and
restore of the database, saved feed cursors answer `409` once and integrations
perform a full Record scan.

Platform admins can open **Grids** in the administration area and select a
base's failed record events to inspect the error and retry count. After fixing
the cause, replay a stopped event explicitly. Workflow replay retains its
failure history; replaying an outbox failure resets its publication attempts
and removes that failure entry. Upgrading does not replay historical failures
automatically.

See [Deployment requirements](/en/docs/operations/deployment-requirements) for
this app’s startup prerequisites, optional integrations, configuration and
functional checks.

## Configure workflow capacity

In **Grids administration** (`/admin/grids`), open **Settings** and set
**Concurrent workflow runs** (`grids.workflow_concurrency`, default **10**).
The value must be a positive whole number. Save it, then restart every Grids
instance to apply it.

`PUT /api/grids/admin/settings/:key` accepts `replaceUnreadable: true` alongside `value` to explicitly replace an unreadable saved setting.

Executions and dry runs share this limit per process. Additional runs wait in
the durable queue; steps within a run keep their declared order. More slots
allow independent runs to progress together, but do not make an individual PDF
render faster. Budget capacity across replicas and the shared database and PDF
renderer before increasing the limit. Workflow effects use a separate database
pool with up to ten connections per process, in addition to the normal and GQL
query pools. This keeps open effect transactions from blocking the reference
reads they need to finish. The pool drains when the workflow runtime stops.

## Configure query capacity

In **Grids administration** (`/admin/grids`), configure the query limits per
Grids process. Save them, then restart every Grids instance so the fleet uses
the same settings. These values are no longer environment variables.

| Setting | Default | Meaning |
| --- | --- | --- |
| `grids.query_pool_size` | 12 | Maximum connections in the query pool; at least 1. |
| `grids.query_concurrency` | 0 | Active queries; 0 follows the pool size. Larger values are limited to the pool size. |
| `grids.query_queue_limit` | 64 | Waiting queries; 0 rejects queries when all active slots are occupied. |
| `grids.query_queue_timeout_ms` | 1000 | Maximum admission wait in milliseconds; at least 1. |

Values must be whole numbers. Budget database connections across all replicas,
including each process's other database connections.

## Document source records

Workflow Documents can belong to multiple records, regardless of output format.
The association is captured at issuance, not recalculated from current data.
Simple single-table row queries supply the association automatically. Joined or
grouped outputs need `generateDocument.associatedData`, a reference to a separate
frozen single-table row query. Relations do not add members automatically.

Base record panels show associated Documents. The Document's source inspector
lists captured record versions; `sourceRecordCount` counts distinct records,
whereas `dataSnapshot.rowCount` counts output rows. A null source count means
membership is unknown, not zero. `GET /documents/:documentId/sources` returns
`items` and `hasMore`, with `offset` and `limit` pagination (default 50, maximum
100). Access requires permission to read the complete Document, not just one
member record. Custom App template-scoped document access is not broadened.

Base GQL supports `documentCount(format?)` and `latestDocumentAt(format?)` in
row projections and formula filters. Formats are `pdf`, `csv`, `json`, `xml`,
`sepa-xml`, and `datev-csv`. Metadata stays live after record finalization and
is unavailable in stored Formula fields and Custom App queries. An issued
SEPA export is not evidence that a transfer was executed.

For example, `where documentCount('sepa-xml') = 0` selects records without an
associated SEPA export. Do not wrap `where` expressions in `formula(...)`.
Generic `csv`/`xml` exclude financial profiles; `pdf` includes e-invoice PDFs.


Forms with saved-state actions use a responsive workspace: inputs and save control
alongside the live computed summary and next actions. The summary uses the same
unsaved draft and calculation as the form; its last configured computed field is
the headline value. Missing inputs are named and can be focused directly. Primary
actions require locally valid, saved values. Server validation remains authoritative.
After saving, the workspace reloads the canonical record before further actions.
Use `workspace: { summaryTitle?, summaryDescription?, helpTitle?, helpText? }` on a
Form block with `actionsBlockId` to explain its summary and optional context.
Destructive actions remain available in the action menu with their confirmation.

A record heading may set `heading.title` for an editable draft. The heading field
becomes its subtitle; an issued document number still takes precedence. A finalized
record without a document does not display the draft heading. Preview actions sit
beside the identity heading and use saved values.

## Assistant capabilities and approvals

GQL capabilities (`gql.context`, `gql.preview`, `gql.execute`, and
`gql.view.execute`) and `view.create` name one `grids.base` as `target`.
Record creation, updates, external upserts, and `document.create` name one
`grids.table`; `workflow.record-action` names its `grids.base`. HTTP and SDK
calls send this resource beside `input`. Chat and MCP tools use the flat field
`base` or `table`. Remove the former `baseId` or `tableId` target field from
that operation's input when upgrading a caller.

Contained IDs stay in `input`: context table and field filters, saved Views,
records, templates, and workflow launchers. Grids checks that every supplied
object belongs to the declared container during review and execution. A record
from another table or a source table from another base is rejected even when
the caller can access both. Canonical readers and discovery keep their current
input contracts. Refresh cached capability schemas before calling the new
contracts; see [Capability targets](/en/docs/platform/capabilities#name-the-resource-an-operation-acts-on).

`gql.preview`, `gql.execute`, and `gql.view.execute` accept
`showTableToUser` (default `false`). Set it to `true` to request the existing
Assistant/CLI table presentation. Research and intermediate queries can omit it.
Rows, columns, links, permissions, and pagination are unchanged; the flag only
controls optional table presentation metadata. Clients may ignore that metadata.
The Grids Assistant Skill requests visible tables for user-facing results and
avoids repeating their rows in Markdown.

The capability catalog supports bounded discovery and GQL, record creation and
version-checked updates, external-identity upserts, saved Views, stored documents
and linked correction/cancellation drafts. It deliberately does not expose
schema administration, arbitrary workflow execution or financial-export approval.
Use the existing authorized UI or CLI for those tasks.

The catalog declares `base`, `table`, `view`, and `record` Types alongside
documents and workflow runs. The `discussions` role uses `record` as its item
and `base` as its container, with the `base.containers` Query for readable
bases and opaque pagination. `base.read` and `record.read` retain their domain
metadata and add a standard `view`; the record view identifies its current
base by public ref. See [Resource types and discussions](/en/docs/platform/resource-types-and-discussions)
for the provider contract. Grids does not offer discussion activity or account
reader checks for push notifications.

Record creation reviews resolve field IDs to names. Large write reviews keep
within Cloud's 20-detail budget and explicitly summarize additional values.
Record updates and external upserts may remember approval for one table; all
permission, validation, version and finalization checks still run. Document
issuance and record workflow actions require individual approval. A workflow
receipt confirms acceptance; read its run status before reporting completion.
Capability writes also attach the originating Cloud request ID to Grids audit
rows, allowing operators to correlate domain changes with capability executions.

The bundled `cloud-grids` Assistant Skill is version 5. Startup updates an
unchanged managed copy, including its query reference. User-edited copies remain
untouched and require deliberate reconciliation with the current template.

### Download document folders

In the document folder view, use **Download folder as ZIP** beside a folder.
The archive includes the primary stored file of every readable document in that
folder and its subfolders, including later result pages. Stable document IDs
prefix filenames to avoid collisions. Additional artifacts remain available in
individual document details. Downloads run sequentially and can be cancelled.

An archive is limited to 1,000 documents and 100 MiB of uncompressed file data,
using the existing document-download count and artifact byte budgets. Choose
smaller subfolders when a limit is exceeded. A failed or incomplete transfer
produces no archive. The folder is enumerated live, not a frozen backup snapshot.

### Read document files

Every Document shape carries `downloadUrl`, the root-relative, same-origin
download path for the stored primary artifact, and each entry in `artifacts`
carries its own `downloadUrl`. This applies to record-template and workflow
Documents alike, in `document.list`, `document.read`, `document.create`, the
REST document routes and a workflow run's generated documents. `document.read`
also returns a semantic `download` link. Use the returned paths verbatim in
ordinary authenticated Cloud UI. They do not grant access or create a public
share; the endpoint checks current permissions again and returns the stored
bytes in their original format (PDF, CSV, JSON, XML or a renderer artifact). Code and chat scripts
should obtain a file through the capability stream API instead of fetching app
routes directly. Keep each provider's resource ref and download operation when
combining file lists.

Use `document.content.read` to retrieve one stored artifact as an authenticated
binary stream. Supply the public document `id` and optionally an `artifactKey`
from `document.read`; omission selects the primary artifact. The result contains
artifact metadata and a stream, without rendering or issuing a new document.
Permissions are checked again when downloading. In Assistant code mode, use
`cloud.capabilities.streams.read` with the stream returned by the current run to obtain
a `File`. This does not extract PDF text. Code mode permits 50 MiB per payload
and 250 MiB across transfers; Grids advertises its existing 100 MiB artifact
budget for HTTP/CLI consumers. References expire after one hour and are not
supported for mandate-backed background work. A generated CSV/XML artifact is
supported; this is not an arbitrary GQL-to-CSV export capability.

### Coordinated capability upgrade

This release intentionally replaces the earlier Grids capability contract.
Upgrade callers together with Grids and refresh cached capability schemas before
sending requests. The checked-in manifest in
`tests/fixtures/capabilities/v2/grids.json` is the baseline for subsequent
additive changes; the shared compatibility check remains enabled.

- `gql.context` returns compact base and catalog entries. Use `base.read` for
  full base metadata and `includeWriteContext: true` with `kind: "fields"`
  before writing records. Typed list columns use `kind: "list-columns"`.
- GQL results omit internal `sqlType` and `recordMeta` fields. Use the published
  column format, resource references, and `record.read` instead.
- `record.create` requires an idempotency key and a review through Cloud's
  capability dispatcher. Reuse a key only for retries of the same request.
- Record updates and external upserts retain review and permission checks but
  are no longer classified as destructive operations. Their silent shared policy
  permits unattended writes with ordinary base access; document issuance still
  needs individual approval.
- Timestamps use ISO 8601 with an explicit UTC offset; consumers must accept
  offsets as well as `Z`.

## Image upload privacy

New JPEG, PNG, and WebP image uploads remove location and device metadata
without changing image quality. JPEG orientation, colour profiles,
transparency, and supported animation data remain. Malformed containers are
rejected with HTTP 422. This applies to record files and Form title images.
A record file counts as an image by its MIME type or, for a generic type such
as `application/octet-stream` from `cld grids records files upload`, by its
filename extension.

Files keeps originals. HEIC, AVIF, TIFF, SVG, video, GIF, BMP, and unknown
formats remain unchanged and can retain metadata. Previously uploaded images
are not rewritten. See [Image upload privacy](/en/docs/platform/image-upload-privacy)
for the supported formats and limits.

### Change records and issue documents through capabilities

Integrity Actions use the same fixed targets as other Grids Actions:
`record.atomic` and `document.capture`/`document.issue`/`document.confirm` target
`grids.base`; `record.close`, `record.finalize` and `record.correction-draft`
target `grids.table`. Pass the container as `target`, outside `input`; flat
Chat/MCP tools call it `base` or `table`. Nested atomic locks, checks and changes
still name their tables, and every table must belong to the target base.
`record.finalization.read` also uses a table target.

Use `grids.record.atomic` to create or update several records together. Supply
one base, at least one existing coordination record in `locks`, optional
current-version, field-value or GQL `checks`, and ordered `changes`. The operation
allows 100 distinct locked records, 50 checks and 50 changes. Every check runs
after the locks; any failure rolls back all changes. Choose a coordination
record shared by competing writers when asserting a business condition.

`record.create`, `record.update`, `record.upsert-external`, `record.atomic`
and `record.correction-draft` have an explicit silent shared policy. They use
the caller's ordinary base write access and the table's mutation and audit
rules. Capability writes use the normal record API source (`direct`), never
workflow authority. Audit entries retain the authenticated actor, calling
surface, visible provenance and request ID. Inputs cannot select their actor.

Read `record.finalization.read` before `record.close` or `record.finalize`.
Pass the current record version and policy revision. Close finalizes under
Direct mode or creates a Four-eyes request; finalization under Four-eyes still
requires an eligible independent approver. Both Actions always ask.
`record.correction-draft` creates an editable correction or cancellation linked
to a finalized original through a single self-relation and a select option.
The original remains unchanged; draft creation does not issue a document.

For a query export:

1. Call `document.capture` with the base and a GQL query. It freezes a complete
   result, up to 10,000 rows within the document data budget. Truncated results
   are rejected. Keep the returned public capture ID, digest and timestamp.
2. Call `document.issue` with that capture and the output definition. Supported
   formats are PDF, CSV, JSON, XML, ZIP, DATEV and SEPA. Financial output uses
   `version: 1`; its destination, mapping and source record versions are fixed
   with the preview. CSV protects spreadsheet formulas by default. ZIP uses
   public template and document IDs and packages stored original artifacts.
3. DATEV and SEPA return `confirmationRequired`. Review `document.confirm`
   with the returned receipt and digest, then confirm that exact preview as
   the original caller. Confirmation rechecks access and source versions and
   completes issuance. It retains duplicate-export claims and sends no payment.
4. Read `document.read` or stream `document.content.read` to retrieve stored
   artifacts. These exports remain readable independently of a workflow run.

Issuing, confirming and finalizing always require approval; an unattended
caller cannot use these Actions. Capture and draft creation can run unattended
with ordinary access. Retry a capability call only with its original
idempotency key and identical input. After a stale-version conflict, read the
current state and submit a new operation.

The Grids CLI provides `records atomic`, `records correction-draft`,
`records close`, `documents capture`, `documents issue` and `documents confirm`.
Each takes `--body-file request.json` (or `--body`/`--stdin`) and a stable
`--idempotency-key`. Use `cld capabilities review grids <action> --input-file
request.json` to inspect a complete proposal. The generic capability commands
also expose `record.finalization.read` and `record.finalize`.
