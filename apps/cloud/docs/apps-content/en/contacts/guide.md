---
title: Organize an address book in Contacts
navTitle: User guide
section: Work
order: 106
description: Add and find contacts, share a book, and use addresses, notes, and discussions.
tags: [contacts, address-books, guide, search, maps]
updated: 2027-01-02
---

# Organize an address book in Contacts

Create a practice book. You become its manager and its only member.
Adding a contact to an existing book requires **Edit** access.

## Use Contacts

1. Open **Contacts → New book**. Enter **Workshop** under **Book name**
   and choose **Create**. The new book opens.
2. Choose **New contact**. Enter **Ada** under **First Name** and **Lovelace**
   under **Last Name**. Add `ada@example.org` under **Reach**.
3. Choose **Create Contact**. Ada's details open beside the list or fill the
   screen on a phone. Check that the email address appears.
4. Choose **Close contact**, open **All contacts**, and search for
   `ada@example.org`. Open the result in **Workshop**.

Links, reloads, and browser navigation keep the selected contact. Look under
**More about Ada Lovelace** for less common details. Choose **Add to favorites**
to find Ada in **Favorites**. **Remove from favorites** keeps the contact.

## Organize and share a book

Open the settings beside **Workshop** and create a category under **Tags**.
On a contact, choose **Edit all fields** to assign tags. Under **Belongs to**,
select a parent in the same book. A contact cannot become its own ancestor.

As the book's manager, open **Access** in its settings.
Choose a person or group, select a level, and save.

- **View** covers the whole book.
- **Edit** also allows changes to contacts, tags, and notes.
- **Manage** lets you change access. Under **Import & export**, you can
  preview a vCard file, select entries, or download the book.

Before choosing **Move to another book**, check who can read the destination.
Moving requires **Edit** in both books. The contact loses its tags and links to
parents and members. Moving it back does not restore them.

## Connect a program to a book

A phone system, a website form, or a backup gets a service account with an API key of its
own. As the book's manager, open **Service accounts** in its settings and create one.
Choose the lowest level that works:

| Level | What the program can do |
| --- | --- |
| **View** | Read the contacts, tags, and notes of the book, and export single or selected contacts as vCard |
| **Edit** | Also add, change, and delete contacts and tags, and move contacts to another book where the program has **Edit** too |
| **Manage** | Also import contacts, export the whole book, change access, and rename or delete the book |

Cloud shows the key once, so store it at once. Everyone with access of their own to the book
sees which service accounts have access to it, with name and level. Only people with **Manage**
see their keys. Such an account has no favorites and writes no
notes. Both need a person, or an API key that acts for one. Deleting the book deletes its
service accounts, and their keys stop working.

You can also share a book with a service account of your own. As the book's manager, open
**Access** in its settings and select the add field. Your accounts stand there before
you type. Choose one, or choose **New service account** to create it. The account gets access when
you choose **Save**. An account that is marked **Everything you may do** on your page **Service
accounts** (`/me/service-accounts`) is not offered: it reaches what you reach.

On the [command line](/en/docs/operations/cli-administration), sign in with the `admin` scope, and
share the book with the account by its name or ID:

```bash
cld login <profile> --scope 'openid profile email offline_access read write admin'
cld account service-accounts list
cld contacts access grant Workshop --service-account "Wall screen" --permission read
```

Only you can add your account. Everybody else who manages the book sees it in the list with
your name. They can change its level to View or Edit, and can remove its entry.

This share gives the account at most `write`. It rests on the one entry through which you
managed the book when it was shared: your own, otherwise that of a group, otherwise the one for
all signed-in people. If you no longer manage the book through this entry, for example because
its level is lower now or you left the group, the share says **Paused** under **Access** and
gives the account nothing. The account can then still read the book if its access has the entry
**Public**.

A paused share counts again when you manage the book through the same entry again. If you manage
it through another one, share it with your account once more. If somebody removes the entry on
which the share rests, the share goes with it.

## Discuss an address book or contact

Open **Chat** beside the book to discuss it. Select a contact to switch to
that contact's thread. Close the contact to return to the book discussion.
**View** lets you follow a thread. Posting requires **Edit**.

Under **Notes**, choose **Add comment**. Write your note and choose
**Post comment**. Only the author can edit or delete it, within ten minutes
of posting.

## Enter addresses and plan routes

Choose **Edit** beside an address. Type at least three characters in
**Street and number** for suggestions. Choosing one fills the street, postal
code, city, and country. Change any field or keep your own entry.

**Save** and **Cancel** return to the contact with your search and filters.
Saving a changed address looks up its location again. Open the small map for
a larger view and directions. Without a location, **Plan route** uses the
address text.

## Actions in Cloud search

**Cmd/Ctrl+Shift+K** searches across readable books. **New contact**
(**Cmd/Ctrl+Alt+N**) uses the current writable book or lets you choose a
destination. With a contact selected, use **E** outside a text field to edit
it. Actions for that contact appear before page actions.

## Compose from global search

Open Ada's record and choose **Compose email to Ada Lovelace** in Cloud
search. This action appears for contacts with email addresses. If several
are available, choose one. [Mail](/en/apps/mail/guide) checks your access
and opens the composer for review.

## Fix common problems

| What you see | What to check or do |
| --- | --- |
| A contact is missing | Clear the search and tag filters. Search **All contacts** by email. Ask the book manager to check your access if the book is missing. |
| No writable contact book | Create your own book or ask for **Edit** access to the intended book. |
| Another person changed the contact | Copy your address edits before reloading. The form keeps your input after a conflict, but reload restores saved values. Reapply your edits to the current address. |
| No map or suggestions | Enter the address manually, save it, and use **Plan route**. |
| Several contacts share an email address | Check the book and organization before editing. Separate books can intentionally contain the same person. |
