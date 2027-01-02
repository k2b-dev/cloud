---
title: Contacts
navTitle: Contacts
section: Work
order: 105
description: Keep people and organizations in address books and choose who can see or change their details.
tags: [contacts, address-books, tags, notes]
updated: 2026-12-31
---

# Contacts

Keep suppliers in one book and customers in another if different people need
access. Everyone who can read a book can see its contacts and their notes.

Start with the [user guide](/en/apps/contacts/guide#use-contacts) to create a
book and find your first contact. Use [Automation](/en/apps/contacts/automation)
for scripts, imports, and events, or the [HTTP reference](/en/apps/contacts/api)
for request details.

## Understand the Contacts model

| Use | For |
| --- | --- |
| Address book | One set of access rules and tags |
| Contact | A person or organization with email, phone, postal, work, personal, and bank details |
| Tag | A category such as **Supplier** that can overlap with others |
| Parent contact | A relationship such as an employee belonging to a company |
| Note | Context that stays with the contact |

Each contact belongs to one book. The same person in two books has two
independent records. Moving a contact removes its tags and hierarchy links.

## How Contacts fits Cloud

[Mail](/en/apps/mail) uses Contacts by default for recipient suggestions and
conversation participants. In Chat, you can
[discuss a book or contact](/en/apps/contacts/guide#discuss-an-address-book-or-contact).
Contacts no longer shows the former read-only IPA system book.

Cloud administrators need a grant to open a book in Contacts. Under
**Administration → Contacts**, they can search all books by name or
description. The totals cover all matching books. Use the shield on a row
to review its permissions. Choose **Save** to apply changes.

## Related developer documentation

See [resource authorization](/en/docs/identity/authorization),
[service accounts of an object](/en/docs/identity/resource-api-keys), and
[Contacts automation capabilities](/en/docs/reference/contacts-automation).

## Deployment requirements

Operators can find prerequisites, integrations, and functional checks in
[Deployment requirements](/en/docs/operations/deployment-requirements).
