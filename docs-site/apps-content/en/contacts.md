---
title: Contacts
navTitle: Contacts
section: Work
order: 105
description: Shared contact books with structured records, tags, notes, hierarchy, and access control.
tags: [contacts, address-books, cli]
updated: 2026-12-14
---

# Contacts

Contacts manages shared address books for people, organizations, suppliers,
customers, and other parties. Records can contain structured contact points,
addresses, work and personal data, notes, tags, and hierarchy links.

## Use Contacts

- Search across readable manual books when you know the person but not the
  owning book.
- Keep customer, supplier, team, or project contacts in separate books with
  their own access rules.
- Store emails, phone numbers, addresses, work data, personal data, and bank
  details as structured fields.
- Use tags for overlapping categories and notes for contact-specific context.
- Link members to a parent contact when the relationship is a durable
  hierarchy rather than a loose category.

The read-only system book projects contacts from the IPA directory. Manual
books contain records created and maintained by Cloud users.

Select a contact to open its page beside the list, or as a full page on a
phone. Contact points, addresses, relationships, and notes have their own
sections; less frequent details sit under **More about …**. Links, reloads,
and browser back navigation preserve the selected contact. Closing it gives
the list the full content area again. If you go back to a contact while a
search is still running, the list returns to the search saved with that
contact in your browser history.

## Discuss an address book or contact

Open Chat in the panel beside an address-book page to discuss that book.
Select a contact to open its discussion thread; close the contact to return
to the book's discussion. Reload and browser back navigation preserve the
current selection. Reading requires access to the book; posting requires
write access. Contact notes remain available separately.

## Enter addresses and plan routes

Choose **Edit** beside an address to change it within the contact workspace.
The contact list stays in place on larger screens; the form fills the workspace
on a phone. **Save** and **Cancel** return to the selected contact with the
same search and filters. Reloading opens the selected address with its saved
values; it does not preserve unsaved input.

Type at least three characters in **Street and number** for suggestions.
Choosing one fills the street, postal code, city and country. You can still
change every field or keep your own entry. When you save a changed address,
Cloud looks up its location again. A small map shows the location below the
address. Select it to open the map large; its navigation link opens your
device's maps app. Without a location, **Plan route** below the address uses
the address text.

If another person changes the contact before you save, the form retains your
input and asks you to reload. Copy any changes you want to keep before
reloading, then apply them to the current contact. When maps are unavailable,
you can still save the address and plan a route using its text.

## Understand the Contacts model

| Resource | Responsibility |
| --- | --- |
| Contact book | Permission-scoped collection of manual contacts and book-specific tags |
| Contact | Structured record for a person, organization, or other party |
| Note and tag | Book-owned context for collaboration and filtering |
| Hierarchy | Parent and member links between contacts in the same manual book |
| System book | Read-only projection of contacts from the IPA directory |

Tags and hierarchy links stay within one manual book. Moving a contact to
another book removes relationships that cannot cross that boundary.

## How Contacts fits Cloud

Contacts owns records, hierarchy, import, export, and its application API.
Cloud supplies identity and principals, resource access, resource-bound API
keys, live application discovery, and shared administration surfaces.

Cloud administrators see a book in the Contacts app only with an access grant.
**Administration → Contacts** lists every book and lets administrators change
its access.

## Related developer documentation

Developers can read
[Resource authorization](/en/docs/identity/authorization),
[Resource API keys](/en/docs/identity/resource-api-keys), and
[App capabilities](/en/docs/platform/capabilities) for the shared contracts
Contacts adopts.

## Automate Contacts from the terminal

The `cld contacts` CLI finds and changes contacts from scripts and terminal
workflows. A command that takes a contact accepts a **contact ID** such as
`Ab12Cd`, or **`<book>:<name>`** such as `"Customers:Ada Lovelace"`, where the
book is an ID or exact name and the name is the contact's exact display name.
`show --email <address>` finds the one readable contact with that email
address. Book names and display names are not unique: when a name or email
matches several resources, the command fails and lists every candidate with
its path and ID instead of guessing.

```bash
cld contacts ls
cld contacts ls Customers --q ada --tag VIP --json
cld contacts show --email ada@example.org --json
cld contacts add "Customers:Ada Lovelace" --email work=ada@example.org
cld contacts set "Customers:Ada Lovelace" --job-title Mathematician
cld contacts mv "Customers:Ada Lovelace" Alumni
cld contacts import Customers --from contacts.vcf --dry-run
```

Books, tags, notes, and access grants are command groups: `books add`,
`tags list`, `notes add`, `access grant`. `rm` and the other delete commands
ask for confirmation in a terminal and need `--yes` in scripts. Every command
prints a stable JSON shape with `--json`.

Run `cld contacts help` for the full command set and
`cld contacts <command> --help` before a mutation or destructive operation.

## Deployment requirements

See [Deployment requirements](/en/docs/operations/deployment-requirements) for
this app’s startup prerequisites, optional integrations, configuration and
functional checks.


## Compose from global search

An open contact with an email address contributes **Compose email to NAME**
to the global search, including app-scoped searches. Selecting it opens Mail
with a permission-checked recipient. Multiple addresses prompt a choice.

## Actions in Cloud search

Use **New contact** in Cloud search to open the contact form and choose a writable address book. Within an address book, it is used as the destination. The selected contact exposes editing, moving to another writable book, and composing an email when an address is available.

Available keyboard shortcuts appear next to actions.

Cmd/Ctrl+Shift+K searches all accessible contacts. Cmd/Ctrl+Alt+N creates a contact in the current writable book, or asks for a book. E edits the selected contact outside input fields. Search actions update the open palette in place. Actions for the selected object appear before page actions.

## Call capabilities with an address-book target

Every Contacts Action names a fixed `book` target. Pass the source book beside
`input` as `target: { type: "contacts.book", id: bookId }`. `contact.create`
no longer takes `bookId` in its input. Other Actions keep the contact ID in
`input`; the contact must belong to the selected book. Tags and hierarchy
links must belong to that book too. Readers and discovery Queries retain
their existing inputs.

`contact.move` also requires
`refs: { targetBookId: { type: "contacts.book", id: destinationBookId } }`.
The destination is no longer a domain input field. Review and execution
require write access to both books. Moving still removes book-scoped tags
and hierarchy links.

Chat and MCP tools keep flat arguments: `book` is the source target and
`targetBookId` is the additional destination. A move takes
`{ book, targetBookId, contactId, expectedUpdatedAt }`.

See [App capabilities](/en/docs/platform/capabilities#name-the-resource-an-operation-acts-on)
for the invocation and review contract.

## Connect automations to an address book

Automations can react to `contact.created` and `contact.updated`. Each event
identifies the contact and its book. Updates list which field groups changed,
without names, email addresses, phone numbers or note text. Read current content
through authorized capabilities; delivery checks current read access to the
book. Unchanged edits emit no update. Imports announce each committed contact;
failed entries produce no creation event.

`tag.change` and `note.create` let automations with write access change tags
and add notes. In this release, clients ask first and may remember approval
for tags in a book or notes on a contact. Adding notes requires an automation
acting for a person; retrying the same request creates no duplicate note.
Moving and deleting retain their current approval behavior. See
[Contacts automation capabilities](/en/docs/reference/contacts-automation).
