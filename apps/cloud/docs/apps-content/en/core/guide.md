---
title: Manage your Cloud account
navTitle: User guide
section: Platform
order: 301
description: Check your identity, review sign-ins and find out why a notification did not arrive.
tags: [core, guide, accounts, notifications, administration]
updated: 2026-12-31
---

# Manage your Cloud account

## Use Core

1. Sign in to your Cloud and open `/me`. **Profile** shows your name and
   username. You can copy the username from the heading.
2. Check **Account facts** for your account type and any extra roles, such
   as **Admin**. **Account valid until** shows an expiry date or **No expiry**.
3. Check **Groups** on the same page. It lists every group you belong to,
   directly or through another group. If an app is missing, give your
   administrator the username and the group you expected to see.

Use **Edit profile** when available to change your name. Other Cloud users
can see your profile details.

## Find a setting

Choose **Find a setting** in the navigation of your account; on a phone, use
the search button at the top. The Cloud search opens with the filter **My
account** and lists every setting you have, each with the page it is on. Type a
word such as "dark" or "quiet", and open the result: the page opens at that
setting.

You can do the same from any page. Open the Cloud search and type `#profile`
and a space, then your word. Without the filter, matching settings stand below
the results of your apps, and they appear once all apps have answered. To
remove the filter, select its **×** or press Backspace in the empty field.

The list holds only what your account has. For example, your password is there
only with a FreeIPA account.

## Find your sign-in method

Local **Guest** and **Login** accounts use an email link. Your organization
may use its own name for **Login**. For **FreeIPA**, use your directory
credentials. You can also use a passkey or a sign-in app already linked to
your account.

- If the account type is missing, try your invitation link. An administrator
  can hide an option on the sign-in page while still allowing access.
- If you cannot reach your paired phone, choose **Use an email link instead**
  or **Use your FreeIPA password instead** when offered. For a forgotten
  password, use **Forgot your password?** if available.
- If your account is about to expire, use **Extend account** when offered. It
  shows the new last day before you agree. Your organization decides how long
  an extension lasts.
  Otherwise, contact your administrator before the date shown.

## Review devices and recent sign-ins

Open **Sign-in and devices** (`/me/security`) to review passkeys, paired
devices, and personal API keys. **Paired devices** lists authenticators such
as [Cloud Login](/en/apps/cloud-login). Phones running the Cloud app have
separate sessions. See [Pair and manage devices](/en/docs/accounts/devices).

**Browsers** lists where you signed in during the last 90 days, not what is open
right now. This browser comes first. Each entry shows the browser, the system,
the approximate place, the first and the latest sign-in, and how you signed in.
Cloud leaves out what it does not know. Another browser has the mark **New**
for seven days. Only you can see this list.

If you do not recognize an entry, choose **Sign out everywhere else**. It signs out your
other browsers, the command line, and connected programs. Phones with the Cloud
app must be paired again. This browser, your passkeys, phones with Cloud Login,
and your API keys stay, so also remove passkeys and keys you do not
recognize. If it did not work or the connection broke off, Cloud says so and you
can try again. The list stays the same, because it shows past sign-ins.

To add a passkey or create an API key, use a browser and sign in again if
prompted. Before removing a sign-in method, make sure another one works.
Apps that use a revoked API key immediately lose access through that key.

Choose what a new API key may do. **Everything you may do** reads and changes
data in your name, in every app; a few steps, such as creating another key,
still need you in the browser. **AI models only** asks the AI and sees none of
your data.

**Connect a tool** asks what you work with: the terminal, Codex, or Claude Code.
It then shows the two commands for it. **Another tool, or with an API key** shows
the address for other tools and the commands that use a key.

Open **Activity** and choose **History**. It lists sign-ins and account
changes by day. Choose a row to see its details. Widen the time range to
**Last 90 days** if an older event is missing. A number such as **2 denied**
beside the filters counts the whole time range. Press it to see only those
entries, and press it again to see everything. The search covers the page you
see; **Older** and **Newer** lead to the others. To review a request that is
waiting for your decision, choose **Approvals**.

## Find a missing notification

1. Open **Activity → Notifications**. Press the number of failed ones beside
   the filters, or filter by status. Choose a row to see the reason. This list
   shows delivery details only. Open the source app for the message.
2. Under **Notifications**, find the app and check the channels for that
   type of notification. Changes save immediately. Required channels stay on.
3. For desktop alerts, check **Browser notifications** in the affected
   browser. If permission is blocked, allow notifications for your Cloud
   in the browser settings. Reload **Notifications** and choose **Enable**.
4. Check **Do not disturb** and **Quiet hours**. They can hold back browser
   alerts while activity and unread counts keep updating.

## Refresh cached administration data

Administrators can open `/admin` to change [account policies](/en/docs/operations/account-categories)
under **Sign-in & security → Sign-in** or publish a notice under **Announcements**.
An announcement opens once as a window. A banner stands at the top until a person
closes it. Both reach signed-in people in the browser, once for each browser. The
mobile app shows neither. Without a start it shows at once, and its end must lie
after its start.

If a saved change is missing, reload the page first. For an announcement or
banner, check publication and expiry times and whether the reader
already saw or dismissed it. Cloud checks these on each request. Saving
clears the shared announcement cache. If that fails during a Valkey outage,
the change is still saved and the old copy expires within five minutes.

To refresh just the affected data for everyone, use the matching control.

| Administration page | Action |
| --- | --- |
| **Announcements** | **… → Clear announcement cache** |
| **Base settings → General** | **Clear settings cache** |
| **Apps → Navigation** | **… → Clear cache for all users** for app bar shortcuts |

When Cloud confirms the change, reload the page. These controls leave stored data,
sessions, signing keys, permissions, rate limits, and other caches intact.
