---
title: Work with Grids bases
navTitle: User guide
section: Work
order: 141
description: Create a sample base, share tables, save records, and recover changes safely.
tags: [grids, guide, records, tables]
updated: 2027-01-01
---

# Work with Grids bases

Create a practice base and change a sample company. You become the manager of
bases you create. Existing bases need **Edit** access for record changes and
**Manage** for table configuration.

## Start a base

1. Open **Grids → New base** and enter **Sales practice** under **Name**.
2. Choose **Contacts and deals**, leave **With sample data** selected, and
   choose **Create**.
3. The template opens **Automations** with its inactive Code. Leave it inactive
   for now and open **Companies** from the base's navigation.
4. Open **North Studio**, change **Name** to **North Studio trial**, and
   choose **Save**.
5. Return to Companies and find **North Studio trial**. Reload to confirm the
   saved name remains. Change it back and save to undo your trial edit.

To start without sample records, clear **With sample data** before creating.
Choose **Empty base** for a blank start, then **New table**, enter its name,
and choose **Create**. Add fields under **Configure table → Fields** before
entering records. A table's **+** button uses its record name, such as **Company**.

The base home lists its tables, counts, recent changes, and records waiting to
be finalized. Change the base's name, icon, and colour under **Settings → General**.

**Recently changed** shows who changed which record and when. A change links
to the record unless it was a deletion. Open a record to see its most recent
changes. If there are more, use the count beside **History** to open the
complete list. Scroll to load older changes. Deleted accounts appear under a
generic label.

The field settings show schema changes by version. A version with a backup
offers a restore action. In the SQL console, choosing a past run loads the
query into the editor. Run it explicitly to get fresh results.

## Give people access

Open the base's **Settings → Access → Edit access**. Add the person, group, or
account and save. Whoever has access can read every table; a filtered view does
not restrict that access. To show people only their own records, such as their
bookings, use a [Code page](/en/docs/platform/code-files-and-pages).

| Access | What it permits |
| --- | --- |
| **View** (`read`) | Read records, use views, and query the SQL console |
| **Edit** (`write`) | Also create, change, finalize, and reverse records, and manage personal views |
| **Manage** (`admin`) | Also configure tables and fields, manage access, and delete the base |

Everyone with access of their own can read this list. If a service account
belongs to a person, managers also see that person's name. Only managers change
access. When a manager selects the add field, their own service accounts stand
there before they type. Grant another manager before removing the last one.
Base-owned Code gets no access automatically; see
[Code account access](/en/apps/grids/automation#automate-a-base-with-code).

The list marks an entry as **Paused** while it gives no access. A service account of a
person is paused, for example, while that person's own entry no longer allows
**Manage**, even if they still manage the base through a group. Only the person who
owns such an account can add it.

## Give a program access to a base

A scale, a script, or an import gets a service account that belongs to the base. It
keeps working when the person who created it leaves.

1. As a manager of the base, open **Settings → Access → Service accounts**.
2. Choose **New service account**, give it a name, and choose the lowest level that
   works.
3. Copy the API key and store it in the program. Grids shows the key only once.

The section shows each account with its level and, if it has an API key, the end of the
key and its last use. If the base has Code, its account is in the same list, and you can
only read it there.

The account uses views, search, queries, and records of this base as its level allows.
It can also read and change other bases that somebody shares with it, for example to
copy records, with at most **Edit**. It cannot create a base. With **Manage**, it can
also change the tables and the access of its own base, but not its service accounts.

While the base is in the trash, its accounts do not reach it. They work again after
somebody restores it. Deleting the base permanently ends its accounts and their API
keys everywhere. An imported file or a template brings no account of another base. Code
from a template gets a new account at the new base.

On the command line, use
[`cld service-accounts`](/en/docs/identity/resource-api-keys) with the type
`grids.base` and the ID of the base. With your personal API key you can list and change
the accounts and create one without a key (`add --no-key`). To create an API key or
delete an account, sign in yourself. A sign-in with scopes never gets more than they
allow.

## Work with tables and records

Open a table and choose one of its saved views. **Table** compares fields,
**Tiles** can group records by a choice field into a board, and **Calendar**
needs a configured start-date field. A table opens with its first saved view;
without a calendar start field it opens as a table instead.

Search and filters narrow the records. **Reset filters** clears them. Open a
record to edit its fields or read **History**. A record's previous values stay
in history after deletion, subject to the separate retention process.

Fields include text, numbers, money, dates, choices, people, files, references
to other tables or apps, typed lists, running numbers, and calculated values.
Required fields and table rules apply when saving; a refused save changes
nothing and consumes no finalization number.

### Write a long note

A **Long text** field shows formatted Markdown. Click a word or move to the
field with Tab to edit it. Use Enter for another line. On a narrow screen,
scroll the formatting bar sideways to reach all its tools.

Short notes use only the space they need. Longer notes scroll inside the
field. Escape returns to the formatted text and keeps your draft. Choose
**Save** or **Discard** on the record to finish.

### Finalize and correct a record

Finalization is permanent. Review the record and attachments before choosing
**Finalise** and confirming. Anyone with **Edit** can finalize a record, also
one they created. Grids does not ask a second person to confirm. The record
receives the next number and becomes locked. You cannot edit or delete it
afterward. In a table configured for reversals, create a reversal draft and
finalize that separately; otherwise create a counter-entry. The original
remains in history.

The base home links to unfinished drafts in tables that finalize. Follow that
link to finish the waiting records. Finalized reversals identify their original,
and reversed originals identify their reversal.

If the table has search fields, enter a term and press **Enter** to search
all records you can read. The active tab shows the number of matches. The
address keeps the search, filters, order and grouping. Switching to tiles or
a calendar clears the text search. Changing the search or filters clears the
selection. Sorting and grouping keep it.

Use **Columns** to hide or show fields. Drag a divider or move it with the
arrow keys to change a column's width. This browser remembers your changes
for this table. Another table with the same name starts with its own layout.

### Edit a cell

With edit access, choose the pencil to change text, a number, a choice, a
yes or no answer or a date directly in the table. On a phone, use the pencil
on the row and choose the field. Money keeps its exact cents. An empty
optional amount and zero are different values. Open the record to edit a
reference, a file or a date with a time.

Saving checks the revision from when you opened the editor. If someone
else changed the record, copy the draft if you need it, discard it and open
the current value. If the connection breaks during a save, check the record
again before entering the change. Final records, calculated values and
running numbers stay read-only.

## Query a base with SQL

Open **SQL console** in the base navigation. View access is enough: queries
only read data and omit trashed records. The column on the right lists every
table with its fields and their types, in display order. Use **Table or field**
to find one, open a table by its row, and choose a name to insert it at the
caret. A search shows the matching fields under each table, the first five when
there are many. On a phone, the table button in the header shows this column in
place of the editor.

Run a small query, for example on the CRM template:

```sql
SELECT * FROM firmen LIMIT 10
```

The result shows up to ten companies without changing them. Queries run for at
most 30 seconds and return at most 1 MB; truncated results say so. If you edit
the query, its last result stays and is marked **before the change**. An error
has the same mark if you edited the query while it ran. Save a query under a
name to reuse it. Saved queries and your last 50 runs are private to you.
Opening one asks first if it would replace text that you have neither run nor
saved. See [SQL limits and failure codes](/en/docs/reference/grids-v2-sql).

## Bring back a backup

A schema change that removes values keeps a backup from before the change.
Under the table's **Versions**, choose **Restore**, or use Undo in the change
confirmation. You need **Manage** access.

Read the confirmation: restoring resets the **whole base**, including other
tables and records changed since that backup. The replaced state becomes the
new backup, so a restore can itself be undone. Writes pause briefly at the
final switch; retry afterward. Open screens reload data while retaining the
current view and unfinished edits. Compare those edits before saving them.

A preservation hold or pending destruction can block restoration. After content
has been permanently destroyed, restoring a backup stays unavailable for that base.
Reloading does not remove that restriction. Ask the base manager about the
[retention contract](/en/docs/reference/grids-retention).

## Colour the options of a choice field

With Manage access, open the field under **Configure table → Fields**.
Under **Colours**, choose the palette button beside an option and select a
colour. Choose **No colour** to remove it. Save the schema change.

Coloured options appear as chips; options without a colour remain text.
Phones can show plain text in table rows. Removing or renaming an option
removes its colour. Colours do not change records and are unavailable on choice
columns inside a list field.

## Configure table rules

With Manage access, open **Configure table → Rules**. Use required fields and
checks for valid values, unique keys for duplicate prevention, and overlap rules
for reservations. Preview the change and correct the reported records before
saving. A preview grants no exception to the rules when you save.

Enabling finalization turns existing records into drafts; its number field
must be empty. Finalized records must also fit changed finalization and reversal
rules. Schema changes that conflict with existing records are refused and leave
the previous configuration intact. See [rule operations and limits](/en/apps/grids/automation#rule-operations-and-limits).

## Recover deleted records and bases

Deleting a draft moves it to the base's trash. Restore it before an administrator
permanently removes it. A conflicting unique key, booking interval, or reversal
can prevent restoration; resolve the active conflict before trying again.
A finalized record cannot go to trash.

Deleting a base moves it with its tables and records to the installation's trash.
An administrator can restore it, subject to retention and holds. Permanent
removal from trash also ends the [service accounts of the base](#give-a-program-access-to-a-base).
It is separate from erasing historical values. Expiration alone
erases nothing. See [Grids trash](/en/docs/reference/grids-trash).

## Export and import a base

In **Settings → General**, choose **Export**. Wait until it is ready, then choose
**Download**. The SQLite file includes tables, schema, history, views, number
sequences, and attachments. Access rights stay with the installation. Keep the
file secure: it contains more than the records visible in your current view.

To create a base from a file, choose **From a file** in the new-base dialog.
Choose your exported file and follow the upload and checks. An interrupted
upload resumes; choose the same file again if asked. The base opens when all
checks finish, and you manage the new base. Imported Code still needs its own
grants, review, and activation. See [transfers](/en/docs/reference/grids-transfers)
for limits and recovery codes.

## Fix common problems

| What you see | What to check or do |
| --- | --- |
| A base is missing or changes are unavailable | Ask a manager to check your View/Edit access. Fields and sharing require Manage. |
| Creation outcome is unknown | Choose **Look again**. Do not start a second create until Grids has checked whether the first base exists. |
| No records match | Choose **Reset filters** and check whether you opened the expected table and view. |
| A required value or rule fails | Follow the marked field or rule message, correct the draft, and save again. No number was consumed. |
| Someone changed this record | Preserve your intended edits, reload the current record, compare, and save against it. |
| The table's fields changed | Reload the configuration and repeat the change against the current version. |
| Live updates stopped | Choose **Follow again**, then check the current record before editing. |
| The base is being restored | Retry after the brief switch. A failed restore leaves the current base in place. |
| An upload or export exceeds storage | Ask an administrator to check the file-size, base, and transfer budgets. Repeating the same upload does not increase them. |
| Import stopped | Follow the shown **Try again** or **Choose file** action. If checks say the file is invalid, use a fresh Grids export. |
