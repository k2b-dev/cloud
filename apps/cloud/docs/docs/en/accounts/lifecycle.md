---
title: Manage account expiry and maintenance
navTitle: Lifecycle & maintenance
section: Accounts & sign-in
order: 1087
description: Configure account lifetimes and reminders, then inspect or repair expiry dates.
tags: [accounts, administration, authentication]
updated: 2026-12-28
---

# Manage account expiry and maintenance

Set account lifetimes and expiry reminders under **Administration → Accounts &
sign-in → Registration & requests**. Review a person's expiry date and history
in **Accounts**. Use **Operations** to investigate failed maintenance or repair
expiry dates for an account category.

## Account expiry

| Setting | Default | Meaning |
| --- | --- | --- |
| `user.account.ipa_expires_days` | 365 | Lifetime for FreeIPA accounts |
| `user.account.local_user_expires_days` | 0 | Lifetime for local full accounts |
| `user.account.local_guest_expires_days` | 365 | Lifetime for local Guests |

Values are days; zero means no default expiry. Inspect the actual account date
in Accounts rather than assuming a changed default has rewritten every account.
FreeIPA synchronization also mirrors directory expiry.
The reserved local `admin` account has no expiry date. Repairing account expiry
dates skips this account. Emergency sign-in with `ADMIN_LOGIN_TOKEN` clears any
previously stored date.

An account lasts until the end of the last day that Cloud shows for it, which is
23:59:59 UTC. This applies when an administrator enters the day, when Cloud
works it out from the lifetime, when someone extends the account and when an
account changes into another kind. Two cases can end earlier on that day:

- An account whose end comes from an older Cloud version can have a time during
  the day. It keeps that time until someone extends the account or changes its
  last day or kind.
- An expiry set in FreeIPA keeps the time that FreeIPA gives.

When an account ends, Cloud deletes it only after its last day is over. The
exception is a FreeIPA account with the transition policy **Delete account**. Its
end can have a time during the day if it was set in FreeIPA itself or by an older
Cloud version. Cloud then deletes the account at that time, also during its last
day.

An expired account loses access to Cloud, including through its sessions and
personal API credentials.
For FreeIPA accounts, also review the configured
[account transition policy](/en/docs/operations/freeipa#account-matching-and-transitions).
Do not confuse an account's lifetime with **Session Expiry Hours**
(`user.session.expiry_hours`, default 8) under **Sign-in**.

## Reminders and cleanup

| Setting | Default | Meaning |
| --- | --- | --- |
| `user.account.reminder_days` | 30, 7 | Send expiry reminders this many days before the date |
| `user.account.reminder_cron` | `0 9 * * *` | Run the reminder check at 09:00 in the Cloud timezone |
| `user.account.deleted_accounts_retention_days` | 365 | Keep deleted-account history for this many days |
| `user.account.reminder_history_retention_days` | 365 | Keep reminder history for this many days |

Zero retention means keep history indefinitely, not delete it immediately.
Reminder delivery requires working email configuration.
Global cleanup scheduling uses **General** settings.

## Inspect activity

Open **Administration → Sign-in & security → Account operations**.
Its links open account lifecycle logs, FreeIPA sync logs and scheduled jobs
with the relevant filters already selected. Adjust the time window when
looking for an older run.

In **Accounts**, administrators can follow recent changes from the overview
to a person or group. Open **Activity** for the full audit log, grouped by
day. A denied or failed action shows its reason when one was recorded.
The history on a group only shows successful changes to that group. Group
managers without audit access do not see it. If the log cannot be read,
use **Retry** to load the history again without changing the account or group.

## Repair expiry dates

These actions can extend expired accounts and restore access.
They do not assign Linux identities or create home directories.

1. Review the intended account lifetime and affected category.
2. In **Operations → Repair account expiry dates**, choose FreeIPA, local full
   accounts or local Guests.
3. Read the confirmation before starting.
4. Follow the log link after the job is queued. A success toast confirms
   submission, not completion.

Maintenance fills missing or premature expiry dates. Its target is never less
than seven days from the run's calculation time, even when the configured
lifetime is zero. A later FreeIPA expiry is not shortened.
Use [Linux identity backfill](/en/docs/operations/linux-identities#backfill-existing-accounts)
for missing UID/GID attributes instead.

For interrupted FreeIPA maintenance and upgrade procedures, see
[FreeIPA recovery](/en/docs/reference/freeipa-recovery).
