---
title: Accounts and sign-in
navTitle: Overview
section: Accounts & sign-in
order: 1080
description: Choose account types, configure sign-in and manage account lifecycle.
tags: [accounts, administration, authentication]
updated: 2026-11-03
---

# Accounts and sign-in

An account determines who someone is and what they can access. A sign-in method
determines how they prove it is their account: an email link, FreeIPA credentials,
a passkey or approval in a paired app. An email link can be requested with the
account's email address or its username; it is always sent to the stored email
address. The login page shows the same confirmation whether or not the account
exists or has an email address. If no message arrives, contact an administrator.
The password reset for FreeIPA accounts answers the same way. While the database
or notification store is overloaded, Cloud drops such requests with a warning in
the logs instead of queueing them without limit; the confirmation stays the same.

Configure installation-wide policy in **Administration → Sign-in & security**.
Create and manage individual users, groups and requests in **Accounts**.
People manage their own devices in **My account → Sign-in and devices**.

Use the avatar menu to open **Profile settings** or **Sign out**. Signing out
ends the current browser session.

Choose **Deutsch** or **English** beside the legal links on sign-in and
recovery pages. The choice also applies after sign-in and is saved in this browser.

## My account

Open **Profile settings** from your avatar menu. Use the search button in the
sidebar to find a setting by name or by topic. While approvals wait for you,
their number stands beside **Activity** on every page. It follows your own
decisions at once, and decisions from another tab or device within about a
minute.

- **Profile** (`/me`) shows your picture, your names and details, groups, and
  the first two requests awaiting review. Change your picture here. If your account uses FreeIPA,
  edits to your name and contact details go to FreeIPA while the connection
  is enabled. You can still change your picture when it is disabled.
- **Sign-in and devices** (`/me/security`) lists sign-in methods, paired
  devices and recent sign-ins. FreeIPA users can also manage their password
  and SSH keys here when available.
- **Notifications** (`/me/notifications`) lets you search by topic, filter
  by app, choose channels and set quiet hours in your time zone.
- **Activity** (`/me/activity`) opens on pending approvals. Choose **History**
  to review sign-ins and account changes, or **Notifications** to review
  deliveries. Search covers the current page. Select a row to see details.
- **Service accounts** (`/me/service-accounts`) holds the accounts of the
  programs that work for you, each with its API key. See
  [Let a program work for you](#let-a-program-work-for-you).

Under **Profile → Screen**, choose the browser's appearance and when to hide
your screen. Hiding the screen keeps you signed in. On a shared computer, turn
on **Shared computer** to sign out automatically after the displayed period
of inactivity.

## Let a program work for you

A form on your website, a backup or a script signs in to Cloud with a service
account. Under **My account → Service accounts** you create one, and there you
later see until when its key works and when it was last used.

1. Choose **New service account** and enter a name. Select the picture to change
   the robot or upload a photo.
2. Choose what the account may do. You cannot change this later:
   - **Only where I add it:** the account starts empty. It reaches only what you
     add it to, and what is public.
   - **Everything I may do:** the account sees and changes the same as you,
     everywhere. Choose this only for a program you trust.
3. Keep **Create an API key** checked and choose how long the key is valid: 15 minutes,
   1 hour, 30 days, 90 days, 1 year, until a day, or no end. The dialog starts with 90 days.
   A key until a day works through that day in your time zone. The time counts from the
   moment you create the key, and for a key that ends within a day Cloud shows the time of
   day.
4. Choose **Create**. If you signed in more than ten minutes ago, Cloud asks you
   to sign in again. What you entered is still there afterwards, also when you
   cancel.
5. Copy the key into your program. Cloud shows it only once. If you lose it,
   replace it.
6. If you chose **Only where I add it**, open what the program needs and add the account
   under **Access**, as you add a person. You need **Manage** there. In a Space, a notebook,
   a Grids base, a mailbox, a venue and a Skill, select the add field: your accounts stand
   there before you type, and **New service account** creates one on the spot. Only
   **Save** gives the account access.

What the account does appears in histories with your name and its own, such as
"Anna Berger via Backup".

Select an account in the list to change it:

- **Replace** gives the account a new key. The old one stops working at once, and
  the account keeps its access.
- **Delete** next to the key removes only the key. Nobody can sign in with the
  account until you create a new one.
- **Delete service account** removes the account with its key and all its access.

In all three cases, an email that a program scheduled with the old key is not sent.
When it is due, it goes back to your drafts. Look for scheduled emails first.

If an account is marked **Disabled**, an administrator stopped it. Only an
administrator can enable it again. You can still delete it.

To connect the command line, Codex or Claude Code, you do not need a service
account. Choose **Connect a tool** under **Sign-in and devices**.

## Before your first use

After signing in, review and accept this Cloud's terms and acknowledge its
privacy policy. This is required once, regardless of whether you sign in with
an email link, FreeIPA, a passkey or a paired app. Until you confirm, you cannot
open applications or use the new session for API access. You can cancel and
sign out instead. Later sign-ins continue directly to your destination.

When the terms or the privacy policy change after you agreed, your next browser
sign-in asks again. The page names the day you agreed and shows each changed
document with the day it changed and, if the operator wrote one, what is new.
You confirm only the changed documents. Browsers that are already signed in keep
working until they sign in again, and confirming in one browser also continues
your other sign-ins that are waiting. A paired phone app keeps working.

Operators configure the documents under **Administration → Base settings → Legal** (`/admin/base/legal`). Configure
them before inviting users. Existing sessions remain valid after an upgrade;
accounts without a recorded acceptance are asked at their next sign-in.

Every saved change to a document's text, address or source asks everyone again
at their next sign-in, also a fixed typo. Write what changed in **Terms of
Service changes** or **Privacy Policy changes**, one point per line. People see
the note only when it was saved after they last agreed, so update it with each
change. The account keeps only its latest acceptance; each acceptance is also an
`auth.legal.accept` event in the audit log and stays there as long as the audit
log keeps its events.

Guest accounts cannot use Spaces, Grids, Contacts, Mail, Pulse, or Venue,
including their APIs and CLI commands, even with an object grant. Public links
and independent object keys keep their own authentication. See the
[upgrade check for operators](/en/docs/operations/app-access-upgrade#check-guest-access-before-upgrading).

## Start with your scenario

- **Cloud-managed accounts only:** allow Login, give it your company label, and
  disable Guest and FreeIPA in [Account types](/en/docs/operations/account-categories).
- **Invited guests:** allow Guest, leave self-registration off, and optionally
  hide Guest from the general login page.
- **Existing FreeIPA directory:** [connect FreeIPA](/en/docs/operations/freeipa),
  review group scope and keep its account category allowed.
- **Use an authenticator app:** [configure app sign-in](/en/docs/accounts/app-sign-in),
  then pair a device. This works for eligible local and FreeIPA accounts.

## Choose a task

| Task | Guide |
| --- | --- |
| Choose allowed accounts and visible login entries | [Account types and sign-in](/en/docs/operations/account-categories) |
| Allow registration or FreeIPA requests | [Registration & requests](/en/docs/accounts/registration) |
| Connect a directory and control synchronization | [FreeIPA](/en/docs/operations/freeipa) |
| Configure the authenticator website | [App sign-in](/en/docs/accounts/app-sign-in) |
| Pair, rename or revoke a device | [Devices](/en/docs/accounts/devices) |
| Assign UID/GID, home and shell | [Linux identities](/en/docs/operations/linux-identities) |
| Configure expiry, reminders or run maintenance | [Account lifecycle](/en/docs/accounts/lifecycle) |
| Show manual follow-up instructions | [Notices after changes](/en/docs/accounts/change-notices) |
| Point help links at your own documentation | [Documentation website](/en/docs/accounts/documentation) |

Linux identities add UID/GID, home and shell attributes to accounts. Assigning
them does not enable computer login, sudo or shared storage.

## Accounts without email

When [allowed](/en/docs/accounts/registration#allow-local-accounts-without-email),
a local full account can exist without an email address. The person signs in with:

- a paired app, entering the account's username;
- a passkey added after a first sign-in;
- a one-time login token that an administrator creates in **Accounts**. It
  works once and expires after five minutes.

For the first sign-in, create a login token, or pair the first device from the
account's page with **Pair sign-in app** when administrator-assisted pairing is
allowed. The person cannot request email sign-in links and receives no welcome
email, expiry reminder, email notification or device-pairing email. Pairings
remain in the audit log. The person revokes a paired device under
**My account → Sign-in and devices**, and an administrator can revoke it under
**Sign-in devices** on the account's page. If they lose their only device,
revoke it there and create a login token so they can sign in and pair a new one.

Connected apps get no `email` claim for these accounts; see
[OAuth](/en/docs/identity/oauth). [Proxy Auth](/en/apps/proxy-auth) sends an
empty `X-Forwarded-Email` header. Services that identify people by email need
another identifier, such as the OAuth `sub` or the `X-Forwarded-User` username.

Application authors should use [Identity and access](/en/docs/identity).
Authenticator authors should use the [App approval API](/en/docs/operations/app-approval).

## Sign-in links from an administrator

An administrator can mail a local account a one-time sign-in link. It works
once and expires after five minutes. Cloud sends at most 3 links per account
and 30 per administrator in five minutes. The window is the link's lifetime:
an account gets its link and two more while a mail is slow, and one
administrator can onboard a team in one sitting. A further request gets
`429 TOO_MANY_REQUESTS`, mails nobody and appears in the audit log as failed.
Wait for the stated minutes, or create a login token instead. The limits are
not configurable. The count lives in Valkey and fails closed: when Valkey
cannot count a link, Cloud sends none and creates no token. The request gets
`503 UNAVAILABLE` and appears in the audit log as failed.
