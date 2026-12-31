---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

A mailbox can have service accounts of its own. People who manage the whole mailbox create them in its settings under **Service accounts**, each with a name, a picture, a level and an API key. The Code of the mailbox stands in the same list. An account works on when the person who created it leaves. It can read or change other mailboxes that somebody shares with it, and it manages only its own mailbox. On the command line, use `cld service-accounts` with `mail.mailbox <mailbox-id>`.

- **Whole mailbox or assigned conversations:** A new account has access to the whole mailbox. **Access** can limit it to the conversations that are assigned to it. The section says for each account which of the two it has. **Manage** always covers the whole mailbox and ends such a limit.
- **Deleting a mailbox:** Its service accounts end with their API keys, and restoring the mailbox does not bring them back. The question before the deletion says so. Accounts from elsewhere keep their entry and work again after the restore.
- **Requests at the same moment:** A change of a mailbox or of its access that meets another one now answers `409` in place of `500`. Try again then.
- **Paused access:** The settings, the overview of a mailbox and `GET /mailboxes/:id/access/members` show an entry that gives nothing at the moment.
- **Service accounts in lists:** Everyone to whom a conversation can be assigned is now shown as a person or as a service account, whatever sort of account it is. The field `serviceAccountKind` of assignees is gone from the API and the capabilities of Mail; `type` says `service_account`. The search no longer calls a service account a person.

For applications: `ServiceAccounts` has two new optional props. `onChange` runs after somebody created, changed or deleted an account, for a page that shows their access in a second place. `accessNote` says what a level covers at one account, if that differs.
