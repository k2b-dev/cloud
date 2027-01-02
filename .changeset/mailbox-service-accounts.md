---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

**Breaking:** The field `serviceAccountKind` of assignees is gone from the API and the capabilities of Mail. Read `type` instead, which says `service_account`.

A mailbox can have service accounts of its own. People who manage the whole mailbox create them in its settings under **Service accounts**, each with a name, a picture and a level, and with an API key if a program signs in with it. The Code of the mailbox stands in the same list and has no key. An account works on when the person who created it leaves. It manages only its own mailbox. In another mailbox that somebody shares with it, it can have at most **Edit**. On the command line, use `cld service-accounts` with `mail.mailbox <mailbox-id>`.

- **Whole mailbox or assigned conversations:** A new account has access to the whole mailbox. **Access** can limit it to the conversations that are assigned to it. The section says for each account which of the two it has. **Manage** always covers the whole mailbox and ends such a limit.
- **Deleting a mailbox:** Its service accounts end with their API keys, and restoring the mailbox does not bring them back. The question before the deletion says so. The entries of accounts from elsewhere are back after the restore. An entry that was paused stays paused.
- **Requests at the same moment:** If Cloud has to break off a change of a mailbox or of its access because of another one at the same moment, it now answers `409` in place of `500`. Try again then.
- **Paused access:** The settings, the overview of a mailbox and `GET /mailboxes/:id/access/members` show an entry that gives nothing at the moment.
- **Service accounts in lists:** Everyone to whom a conversation can be assigned is now shown as a person or as a service account, whatever sort of account it is. The search no longer calls a service account a person.

For applications: `ServiceAccounts` has three new optional props. `onChange` runs after somebody created or deleted an account or changed its name or its level, for a page that shows their access in a second place. `accessNote` says what a level covers at one account, if that differs. `onRead` runs each time the section has read accounts, so that the page can read again what `accessNote` needs.
