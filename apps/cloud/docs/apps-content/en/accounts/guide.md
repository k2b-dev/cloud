---
title: Check groups and manage accounts
navTitle: User guide
section: Platform
order: 311
description: Find the source of group access, change membership, and resolve account requests and duplicate addresses.
tags: [accounts, groups, access, guide]
updated: 2026-12-24
---

# Check groups and manage accounts

## Use Accounts

With a full account, you can check your groups without changing anyone's access.

1. Open **Accounts → Groups**. Unless you are an administrator, Accounts opens
   here automatically.
2. Set **Groups** to **mine**. The list shows the groups you belong to.
3. Open a group. Check **Members** for direct members and **Managers** to see
   whom to ask for a change.

If the list is empty, clear the search and any provider filter, then choose
**all**. Finding a group there does not make you a member. Personal Linux
groups stay out of the list.

## Change group membership

Group managers and administrators can change direct membership. Check the
group name and provider first. A new member can gain access to resources
shared with the group and its parent groups.

1. Open **Members → Add member**, search for the person, and select them.
   Local groups can also include active service accounts of the organization.
2. Choose **Add**. Check the member list for the new entry. To see service
   accounts, choose **Show → Service accounts**.
3. To undo the change, remove the direct member from the same group.

If someone still has access, turn on **Show → Indirect members**. They may
belong to a nested group or have a separate grant in the app. Administrators
can trace nested groups in **Relations**.

If a group says **Read-only**, set the **Groups** filter to **managed by me**
to check your responsibilities. FreeIPA groups also require an enabled
directory connection. Only administrators can change **Managers**, even if
you see **Add manager**.

## Create users and groups

Administrators can start from **New user** or **Groups → New group**.

- For a person, choose **Guest**, **Login** (your installation may rename it),
  or **FreeIPA**. The form selects the only available type automatically.
  Review administrator access for a local Login account and the welcome email
  before choosing **Create account**.
- For a pending FreeIPA request, open **Requests** and select the request.
  Check the details the form fills in. Only FreeIPA accounts can fulfill
  requests. Creating the account completes the request. You can also
  deny it. Turning off new requests leaves existing ones available for review.
- For a group, choose the provider when available. Check the normalized name
  and the POSIX option before choosing **Create group**.

If saving fails, correct the entries in the open form and try again. **Cancel**
asks before discarding edits.

After a change, you may see [follow-up instructions](/en/docs/accounts/change-notices).
Administrators configure them under **Sign-in & security → Registration**.
Only the person making the change sees them.

### Help someone sign in

Local users with email can request a sign-in link on the login page. FreeIPA
users receive a temporary password in the welcome email and must change it at
first password sign-in. If welcome mail is off, follow the instructions on
the result page. For FreeIPA, the original password is hidden, so an
administrator must reset it to provide a new one.

If your installation [allows local accounts without email](/en/docs/accounts/registration#allow-local-accounts-without-email),
you can leave the address blank for a new Login account. Use **Login token**
on the account for the first sign-in. The token works once for that person.
A paired sign-in app or a passkey works without email. **Notify** and switching
to FreeIPA require an address.

## Review duplicate email addresses

Administrators can open the **Accounts** list and choose **Duplicate email**.
Compare the accounts under each address. Open each record and check its UID,
groups, expiry, and **Last sign-in**. For FreeIPA, **Last Kerberos login**
comes from the directory and can include activity outside Cloud. **Never or
not tracked** does not prove the account was unused.

Before deleting anything, check who owns the data and which permissions they
still need. Deleting a FreeIPA account also deletes the user in FreeIPA.
Nothing transfers to the other account. You cannot delete your own account.
Confirm each deletion separately and reopen **Duplicate email** to check
which addresses still appear.

## Email addresses and existing duplicates

If Cloud rejects an address as already in use, search the full **Accounts**
list by email. A single existing account will not appear in **Duplicate email**.
Cloud ignores case and surrounding spaces across both providers. It stores
new addresses in lowercase without those spaces.

Existing accounts keep their IDs and original email spelling when you edit
other fields or submit the same address. Cloud does not merge them. See
[how FreeIPA promotion works](/en/apps/accounts/automation#handle-an-email-conflict)
before creating a FreeIPA account for someone who already has a local account.

## Review access and activity

Administrators can search **Accounts** by UID, name, or email. Open the
person or service account to check its **API keys**. Verify the owner
and the exact key before revoking it. Clients using that key will lose access.

Open **Activity** to review the **Audit log**, **Notifications**, **Reminders**,
or **Deleted accounts**. The audit log counts the newest 50,000 entries
that match, including hidden automatic ones. If there may be more, a count ends
with a plus sign, such as **5,000+**. Choose a shorter time range for an exact
count. For expired accounts, use **Expired** in the account
list. For UID, primary GID, home directory, and shell, see
[Linux identities](/en/docs/operations/linux-identities). Administrators can
set defaults and fill in missing local values in Administration. FreeIPA
manages its own values. These attributes alone do not enable computer login.
