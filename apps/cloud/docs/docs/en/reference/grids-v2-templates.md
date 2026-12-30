---
title: Grids v2 base templates
navTitle: Grids base templates
section: Reference
order: 551
description: Create a Grids v2 base from a typed template, with optional example records.
tags: [grids, templates]
updated: 2026-12-30
---

# Grids v2 base templates

`POST /api/grids/bases` creates either a blank base or a base from a
template. The caller needs a credential that may write and becomes the new
base's manager. A resource-bound key cannot create another base.

```json
{
  "name": "Workshop invoices",
  "template": "rechnungen",
  "examples": true
}
```

Omit `template` for a blank base. `examples` defaults to `false` and is ignored
without a template. Unknown or unavailable templates return 400 before a base
is created. The response is the ordinary base response, including its tables
and the caller's permission.

The base becomes visible when installation is complete. A failed installation
returns 503 and removes its unpublished base. If the account may no longer
create bases when installation is published, the call returns 403 and removes
the base. Template changes apply to new bases; existing bases keep their
configuration and records.

Grids errors mapped to the generic 503 response emit one `grids:v2-create`
warning for operators with the base ID, stable error code and cause, and
the phase: `initialization` (namespace and schema), `template_installation`
or `publication`. Known storage causes such as `rsql_timeout` remain visible;
other failures use their Grids code. Free-form error messages, base names and
record contents are excluded from this warning.

## Invoice template

The first template, `rechnungen`, provides Customers, Invoices, Payments and Dunning status.
Labels and rule messages use the request locale, with English as the fallback;
field and table identifiers remain stable. The base gets the receipt icon in
blue. Managers can change its name, icon, colour, fields and rules as usual.

An invoice has embedded line items with exact net calculations, VAT and gross
amounts, a payment total, an outstanding amount, dates, attachments and an
optional reference to the invoice it reverses. Finalization checks that gross
equals net plus VAT, assigns a consecutive `RE-` number and locks the invoice.
The due date cannot be before the invoice date. Corrections use the normal
reversal action. The prepared Code calculates VAT and gross amounts from the
line items. It does not generate PDF or electronic invoices.

The template stores an All invoices table view and a Due dates calendar view,
with the calendar date taken from the due-date field. With or without examples,
creation also saves a checked, inactive Code version with an invoice list, a
preparation page and an automation for saved invoices. It leaves issued invoices
alone and skips writes when the amounts already match.
The Code pages' text and euro formatting use the template's installation locale
(German or English). That locale travels with the source in the base archive.

**Overdue invoices** lists issued invoices whose due date is before today and
whose outstanding amount is positive. Paid invoices, drafts, invoices without a
due date and originals with a finalized reversal are omitted. Days overdue are
calendar days in the visitor's time zone, including across daylight-saving changes.
The dunning page formats its dates in the visitor's locale.
Maintain the dunning level and next action in Grids' **Dunning status** table;
its unique invoice reference allows one status per invoice without unlocking the
issued invoice. Without a recorded next action, the page suggests checking
payment and deciding what to do. It sends nothing and never advances a level.

Each page reads at most 50 invoices and two related pages of at most 50 rows.
Use the page navigation for further invoices. An incomplete related page shows
a retry state rather than incomplete dunning information. Visitors need Read
access to the base as well as membership in the configured audience. Existing
bases and saved Code are not updated automatically with the new table or page.

After creation, **Automations** opens in the base. Before using its Code:

1. Configure the allowed groups in the Code source (`allowedGroupIds`). The
   supplied empty list denies access to every visitor.
2. Grant the Code account **Edit** on the base through its access dialog.
3. Review the saved version, obtain any approval required by Cloud policy and
   switch it on through the shared Code page.

Code prepares the amounts; a person reviews and finalizes each invoice in Grids.
In a chat, finalization still requires confirmation. Unattended Code cannot do it.
The template supplies no company details or access grants.

If Code cannot be saved, the base and its records remain available. **Automations**
offers **Install Code** until a version is saved. The notice describes stored
source neutrally, including source from imported or restored archives. Retrying identical
source returns the saved version; it never replaces different saved source.
Creation and Code installation share the server's request budget, leaving the
ordinary response budget for the created base. When no installation time
remains, the base opens with the same retry notice. Templates without Code
skip this work.

Base export includes the original template source. After importing, open
**Automations** and install it for the new base. It binds to that base through
the SDK's `owner`; accounts, grants, approvals and activation do not transfer.
Later changes to the Code are separate from the original template
source: use the Code source download to preserve those edits.

With `examples: true`, it adds three invented customers, four draft invoices
and two payments. Their dates are fixed examples, not current deadlines.
Example email addresses use `example.invalid`. Examples follow the same
formula, reference, rule and audit paths as ordinary records; the creator is
recorded as their actor. They can be edited or removed like other drafts.

## Receipt capture template

`belege` creates Receipts with a required attachment, date, supplier, receipt
number, EUR gross amount, VAT lines, category and approver. A supplier and receipt
number together must be unique. VAT lines add the entered net and VAT amounts;
their sum must match the receipt's gross amount at finalization. Drafts may have
incomplete VAT lines. VAT amounts are entered explicitly.
Finalization requires an approver, assigns an internal `BE-` number and locks the
receipt. The supplier's receipt number remains separate from that internal number.
Anyone allowed to edit the receipt can name themselves as its approver.

The saved views are receipt tiles and a receipt table. Tiles show image attachments
as pictures; PDFs show a file icon. The base has an emerald paperclip sign.
Optional examples contain three draft receipts with
fixed December 2026 dates and one small illustrative PDF, stored in the base through
ordinary file writes. The PDF is marked as an example and is not a real receipt.
The template also installs inactive Code for a receipt list and DATEV export.
The pages and run titles follow the installation language (German or English).
The manager configures the page audience, grants the Code account **Read** access
to the base, approves the version and activates it. No rights or approval are
granted by installing the template.

A person finalizes the receipt in Grids before exporting it. Each file contains one receipt.
The manager can prefill consultant, client, fiscal-year start and account length
in the Code before activation. The export asks for
the consultant and client numbers, fiscal-year start, account length and document
number, plus an account, counteraccount and optional four-digit tax key for each
VAT line. It never guesses accounting mappings. Each nonzero VAT line becomes a
gross-amount posting; negative amounts use the credit direction. The receipt date
is the posting period. The file uses DATEV 700/13 in EUR with batch finalization
off. It contains no receipt attachments. Check the file with your accountant
before import; the page does not remember downloads or prevent duplicate imports.

Exports support up to 50 VAT lines per receipt so the accounting form fits Code's
8 KiB text-body limit and 128 KiB page limit. Larger receipts remain in Grids and
show an explanation instead of a partial export. Invalid accounting input keeps
the form values for correction; a changed receipt requires checking the form again.
Camera and AI capture are not included. The template creates no automation.

## Contacts and deals template

`crm` creates Companies, Contacts, Deals and Activities. Contact email addresses
are unique when supplied. Deals link to a company and optional contact and keep
a phase, EUR value, probability in percent, weighted value and closing date.
Probability must be between 0 and 100 percent, inclusive. The weighted value is
the value multiplied by the probability divided by 100, rounded to cents.
Activities may link to deals or contacts and have a date and time.

The saved views are a deal board grouped by phase, an activity calendar and a
deal table. The board sums weighted values per phase. The base has an orange
users sign. Optional examples contain two companies, two contacts, three
deals and two activities, using fixed December 2026 dates and invented addresses
at `example.invalid`. An inactive **Pipeline report** Code page is installed; no automation is created.

Configure the report’s group, grant the Code account Read access to the base,
approve and activate explicitly. The group starts empty. Visitors also need Read
access to the base: the report shows the shared pipeline. It reads at most 50
deals per request, sorted by closing date, with a phase filter and paging. The
matching count covers all matching deals; values, weighted values and phase
summaries cover only the current page, including won and lost deals. Weighted
values use recorded probabilities and are not a forecast. The page changes no
records and sends nothing. Edit deals and activities in Grids. Installation and
archive import activate no Code and grant no access.

## Inventory template

`inventar` creates Items, Movements and Loans. Items have a name, optional photo,
category and location. Movements record an item, date, old and new locations,
an optional person and a note. They record location changes; the item's current
location is edited separately.

A loan links an item with an optional person, required start and end dates,
and a return date. The end cannot precede the start; a same-day loan is allowed.
Only one loan with an empty return date may exist per item, regardless of its
planned dates. Entering a return date releases the item for another open loan.

The saved views are item tiles configured for photos, an item table and a loan
calendar. Loan entries are named by their number; the item appears beneath it.
The base gets an amber archive sign. Optional examples contain three
items, two movements and three loans with fixed December 2026 dates, including
one returned loan. Example photos and people are left empty.

With or without examples, creation saves an inactive Code project with two pages:
**My loans** lists only the visiting borrower's loans and lets them borrow an
available item for themselves. **Return desk** shows open loans and records
returns. The Code page rejects a return date before the loan starts.
Returns check the displayed revision; a changed loan must be reviewed
again. Borrow and return requests use explicit idempotency keys, and an item
cannot have two open loans. The pages preserve entered dates after a known
rejection and explain how to recover. They use the installation locale.

Set `borrowerGroupIds` and `deskGroupIds` separately in the Code source before
activation. Both are empty initially and admit nobody. Grant the Code account
**Edit** on the base, obtain the required approval and activate it through the
existing **Automations** page. An audience group does not grant the Code access
to the base. Source export/import and installation retry follow the same
contract as the invoice template. This project has no background automation.

The borrower page explicitly shares Code-read data only with the configured
borrower group, showing each person's own loans without requiring base access.
This owner-data audience requires administrator approval. Return-desk visitors
also need Read access to the base. Existing projects keep their stored source
until a manager submits and approves an updated version.

The public `grids.records.list` capability accepts the record page's bounded
`filters` before counting and applying `offset`/`limit`: membership (`in`,
including `null`), text (`contains`) and inclusive ranges (`min`/`max`). It takes
at most 20 filters and 200 membership values per filter. A page with `offset`
has at most 50 rows; a
[page with a cursor](/en/apps/grids/automation#read-a-whole-grids-table) has up
to 200. Its result includes `titles[field][recordId]` for references already
resolved by the record page, alongside the existing people map. The inventory
pages use these titles without per-row queries. These are additions to the
Grids record capability contract; existing list inputs remain valid.

## Project planning template

`projekte` creates Projects, Tasks and Dependencies. Tasks reference a project
and have a status, optional start and due dates, and an assignee. A supplied due
date cannot precede the start date. Dependencies link a predecessor task to a
successor task. A task cannot depend on itself; longer cycles are not checked.

Tasks open as a board grouped by status, a calendar of due dates, or a table.
Tasks with a due date appear in the calendar even without a start date.
Moving a board card changes its status through ordinary record
writes. The base has a violet folder sign. Optional examples contain one office
move project, four tasks and three dependencies with fixed December 2026 dates.
With or without examples, creation saves an inactive **Project timeline** Code
page. Its manager configures a group, grants the Code account Read access to
the base, approves and activates it explicitly. The group starts empty, and
visitors also need Read access to the base. The page shows the whole selected
project; it does not share owner data with visitors who cannot read the base.

Choose a project to see its tasks on a common time axis, their status, assignee
and dependency sentences, also shown at the dependent task. The grid uses days,
weeks or months according to the actual track width.
Only day mode shades weekends; today stays marked in every mode, in the
visitor’s time zone when it is in range. On a phone it shows fewer labels.
Status words remain visible alongside muted,
primary or outline bars. Each project, task and dependency list reads at most
50 rows per page and has paging. The axis covers the dated tasks on the current
page; tasks without both dates remain listed. Dependencies refer to successors
on that task page, and can name predecessors on other pages. It does not
calculate a critical path, check cycles or reschedule tasks. Make changes in
Grids. No background automation is included. Export and re-import preserve the
stored source but grant no access and activate no Code.

## Appointment planning template

`termine` creates Resources and Bookings. A resource has a name and optional
description. A booking has a required resource, start and end with time, a
purpose, a type and an optional person. Types are Meeting, Workshop, Maintenance
and External, with their own option colors. The no-overlap rule requires the end
to be after the start and rejects overlapping bookings for the same resource.
A booking may begin at the preceding booking's end. Different resources can
be booked at the same time.

The saved views are a weekly booking calendar and a booking table. Calendar
entries use the purpose as their title, show the resource beneath it, and take
their color and legend from the type. The table includes the Type column and
sorts bookings by start, earliest first.
The base has a cyan calendar sign. Optional examples contain a meeting room,
workroom, van and projector, with ten bookings from Monday to Friday of the
creation week, between 08:00 and 17:00 in the creator's time zone (the application
time zone when none is supplied). Each booking's day is resolved separately,
including its daylight saving offset. This is the week the calendar opens,
also when the base is created on a weekend. At most two examples run at once.
Example people are empty. Installed dates do not move on later visits.
With or without examples, creation saves an inactive **My bookings** Code page.
It lists only the signed-in visitor's bookings and lets them reserve a resource
for themselves. The handler sets the person; a form cannot assign somebody else.
Grids checks overlaps when saving, including concurrent requests. An identical
submission can be replayed without creating another booking. The page shows
validation and overlap errors beside the form and keeps its input.

The page shares Code-read data only with its configured group, showing each
person's own bookings without requiring access to the base. This uses the
explicit owner-data audience and requires administrator approval. Before
enabling it, the manager configures the group in its source, grants the Code
account **Edit** access to the base, obtains approval and activates the version.
The audience starts empty. Times default to the creator's or the Cloud's zone;
the manager can change the IANA zone in the source. The page names its configured
zone for both input and display. Ambiguous
or nonexistent daylight saving times are refused. Each resource or personal
booking list reads at most 50 rows, with paging. Bookings sort by start and
resources by name. Other bookings are managed in
Grids; this page offers no edit, cancellation, anonymous access or background
automation. Source export/import and installation retry use the same contract
as the invoice template. Import creates no active Code or grant.

## Declare and describe a template

The application owns the typed TypeScript declarations in
`apps/cloud/services/grids/src/v2/templates/`: schema, table display settings, saved views
and optional examples and Code source. Optional `code: { entry, files }` stores
portable source in the base archive. Grids asks the platform to save its first
checked version after publishing the base and manager grant. This step never
grants target access or switches Code on. Example references name an earlier example key; the
installer resolves the actual record ID. Optional `exampleFiles` declare named
file bytes; an example's `{ file: key }` value attaches one to a file field.
For timed dates, `{ day: 0, time: "09:00" }` means Monday at 09:00 in the
creation week and time zone; the installer resolves it to a stored UTC instant.
The installer stores these files only when examples are requested. A template
installs without example records by default. Each template's acceptance suite
exercises Memory and rsql, its rules, single-query table pages and export/import.

`summaries.ts` exports `TemplateId`, `TemplateSummary` and
`templateSummaries(locale)`. The browser-safe module offers only implemented
templates and describes their localized tables, views, rules, available
example counts and sign. It imports no engine, database or example rows.
Server-side installation is exported separately by `index.ts`.

The invoice project includes a localized README summary and a checked display
title for its VAT automation. Its trigger uses the translated Grids event
catalog. The README and title travel with the source in a base archive.
The README supplies a labelled fallback description when there is no generated
explanation. Incomplete invoice drafts are skipped until their line items are complete.
