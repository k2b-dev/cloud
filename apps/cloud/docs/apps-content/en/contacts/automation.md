---
title: Automate Contacts
navTitle: Automation
section: Work
order: 107
description: Look up a contact, preview a vCard import, and react to changes in an address book.
tags: [contacts, automation, cli, capabilities, events, mail]
updated: 2026-12-13
---

# Automate Contacts

Use the [CLI](#automate-contacts-from-the-terminal) for scripts and
[capabilities](#call-capabilities-with-an-address-book-target) for agents and
other applications. An account needs access to the book. Credential scopes
can restrict that access.

## Automate Contacts from the terminal

Replace `work` with your signed-in [Cloud CLI](/en/docs/operations/cli-administration)
profile. If needed, install the module with `cld --profile work plugins install contacts`.
These reads use the [Workshop book](/en/apps/contacts/guide#use-contacts).

```bash
cld --profile work --json contacts ls
cld --profile work --json contacts ls Workshop --q Ada
cld --profile work --json contacts show "Workshop:Ada Lovelace"
cld --profile work --json contacts show --email ada@example.org
```

The first command lists readable books. The second returns contacts in
`data`. Follow `--page` while `pagination.has_next` is true. Add `--tag VIP`
if the book has that tag. Use `cld --profile work contacts search Ada` across books.

A book accepts its ID or exact name. A contact accepts its ID or
`<book>:<exact display name>`. Email lookup matches the whole address across
readable books, ignoring case. If several records match, the CLI reports
409 and lists candidates. Check the paths and retry with the intended ID.

With write access, replace `Cont01` with Ada's ID and check the saved job title.

```bash
cld --profile work --json contacts set Cont01 --job-title Mathematician
cld --profile work --json contacts show Cont01
```

To create a separate contact, use
`cld --profile work contacts add "Workshop:Grace Hopper" --email work=grace@example.org`.
The name after the colon becomes its label.
On update, repeated `--email`, `--phone`, and `--tag` values replace each
supplied list. Read it first. Moving Ada with
`cld --profile work contacts mv Cont01 Alumni` requires write access to the
source and destination and [removes relationships](/en/apps/contacts/guide#organize-and-share-a-book).

See `cld --profile work contacts help` for `books add`, `tags list`, `notes add`,
and `access grant`. Check `--help` and the target ID before deleting.
Deletion requires confirmation in a terminal or `--yes` in scripts.

### Preview an import

Book administrators can preview a local vCard file without creating contacts.
Replace `contacts.vcf` with your file of up to 1,000 contacts.

```bash
cld --profile work --json contacts import Workshop --from contacts.vcf --dry-run
```

Review each candidate and its match. Omit `--dry-run` to import. The CLI skips
matches by email or full name unless you pass `--include-duplicates`. If any
entry fails, the command exits with status 1. Check `created`, `skipped`, and
`failures` before retrying. For HTTP clients, see
[List contacts](/en/apps/contacts/api?op=GET+%2Fbooks%2F%7BbookId%7D%2Fcontacts)
and the [HTTP reference](/en/apps/contacts/api).

## Call capabilities with an address-book target

Use the `contacts.` prefix. Start with `book.list` for IDs and permissions.
Pass `bookId` to `contact.list` and `tag.list`. Call `contact.read` with
`{ id: contactId }` for the current book and `updatedAt`.

Every Action takes `target: { type: "contacts.book", id: bookId }` beside
`input`. For `contact.create`, put only the contact fields in `input`.
For existing contacts, supply `contactId` there. The contact, tags, and parent
must belong to the selected book. For updates, moves, and deletion, pass the
last `updatedAt` as `expectedUpdatedAt`. Read again after a conflict. Use
an idempotency key for creation, moves, and deletion.

For `contact.move`, target the source and add
`refs: { targetBookId: { type: "contacts.book", id: destinationBookId } }`.
Review and execution check write access to both books. Chat and MCP use flat
arguments for a move, `{ book, targetBookId, contactId, expectedUpdatedAt }`.
If the two books are shared with different people, the question says with whom
the contact is newly shared and with whom it is no longer shared. If it is no
longer shared with somebody, the question also names everyone it is shared with
after the move. An API key that lost its entry in its own address book still
reads that book while it is public, but no other one. If access changes for such
a key, the question says that access may change, without the name of the key. In
all these cases an agent asks, whatever is set for it.
See [Action targets](/en/docs/platform/capabilities#name-the-resource-an-operation-acts-on).

## Connect automations to an address book

Listen for `contacts.contact.created` or `contacts.contact.updated`. Events
identify the contact and book. Updates give changed field groups in `changed`
without personal values or note text. Delivery checks current read access.
Use `contact.read` to fetch details. Unchanged edits produce no event. Imports
emit one creation event per committed contact. Moves announce the destination.

For example, on creation, use `tag.change` with `contactId` and `addTagIds`
to mark a new contact for review. Repeating the change is safe. To add a note, pass
`contactId` and `content` to `note.create`. This requires a person behind the
request and an idempotency key.
Reuse that key on retry to avoid duplicate notes. Both Actions require write
access. Clients can ask once and remember approval for tags per book or notes
per contact. This approval never covers moves or deletion.
See [Contacts automation capabilities](/en/docs/reference/contacts-automation).

[Mail](/en/apps/mail/automation#configure-contact-integrations) uses
`contact.suggest` for recipients and `contact.resolve` for participants by
default. Other providers can implement the
[contact directory contract](/en/docs/platform/contact-directory).
