---
title: Upgrade account administrator authority
navTitle: Administrator upgrade
section: Operations
order: 1261
description: Preserve administrator access while rolling out account administrator fields.
tags: [operations, accounts, migrations, freeipa]
updated: 2026-12-03
---

# Upgrade account administrator authority

Upgrade Core first, then the applications. Core records administrator authority
on each account and preserves the exact existing administrator population,
including locked and expired accounts whose separate access restrictions still
apply. An unreadable FreeIPA administrator-group setting stops the upgrade;
restore a readable setting before restarting Core. An existing `cloud:admin`
group or membership also stops the upgrade; resolve the name conflict first.
The schema step commits before this check: if the population step fails, Core
does not start, new readers retain Core administrators but see no FreeIPA
administrators, and older readers retain their previous directory population.

The existing FreeIPA administrator-group mapping moves to
`freeipa.admin_groups`. Leave `freeipa.groups.admin` at its reserved
`cloud:admin` value: older applications use that compatibility projection.
Older versions cannot overwrite or reset it. They also cannot delete the new
source mapping through legacy-setting cleanup.

During the initial rollout, older readers follow directory membership and newer
readers follow the account field; with the default five-minute sync schedule,
they converge within 11 minutes 30 seconds (300 seconds of shared cache, up to
30 seconds for an in-flight settings load, 60 seconds of process cache and 300
seconds until the next sync), plus the duration of a successful sync, except
where the last-administrator safeguard retains a withdrawal.

Manual FreeIPA administrator changes and source-ownership changes are blocked
for six minutes after the migration. Source reports continue during that wait.
A delayed, older report cannot restore authority removed by a newer report.
Equal observation times also leave the stored report unchanged. Source reports
cannot remove the last usable administrator without an expiry date while only
temporary administrators remain. All affected withdrawals stay protected and
are listed with their latest source observation; Core does not select a survivor.
Use Operations to verify that synchronization succeeds; a failed sync or a
longer configured schedule extends the convergence window.

Cloud refuses manual changes that would remove the last usable administrator
or the last usable administrator with no expiry date. An administrator counts
only while active, not expired and able to sign in through an enabled account
category and a configured sign-in method. The emergency account does not count.
The reserved local `admin` account cannot receive email sign-in links, so its
address never counts as a sign-in method, even without the emergency marker.
Use `ADMIN_LOGIN_TOKEN` for emergency sign-in. This account has no expiry date;
token sign-in clears any previously stored expiry before creating the session.
Passkeys, Cloud Login and mobile app pairing are unavailable for this reserved
account. API keys, OAuth authorizations and personal background mandates are
unavailable too. Existing personal mandates no longer authorize requests. Existing API
keys and OAuth access or refresh tokens no longer authorize requests. API keys
remain listed for removal. Use an ordinary administrator account for `cld login`
and integrations. SSH keys belong only to FreeIPA accounts; the reserved local
account cannot configure them. A FreeIPA account named `admin` keeps its normal
credential methods.
Previously stored passkeys and paired devices no longer authorize
sign-ins or renew sessions; they remain listed for removal. The account can
remove its Cloud Login devices directly after a recent token sign-in.
Existing sessions without a recorded token sign-in end on their next validation.
This includes older token sessions whose sign-in method was not recorded:
sign in again with `ADMIN_LOGIN_TOKEN` after the update.
Existing OAuth sign-ins for this account also end once during the update.
App-PWA devices paired from a session without recorded token sign-in no longer work.
After all replicas have been updated, use **Sign out everywhere** once for the
reserved local `admin` account. Then sign in again with `ADMIN_LOGIN_TOKEN` and
pair affected App-PWA devices again.
Directory locks and expiry, and signing out everywhere, still take effect; the
audit records when no usable administrator remains.

Passkeys count as a sign-in method only for their registered RP hostname. Core
marks existing passkeys with the current `app.url` hostname during the upgrade
and revisits unmarked keys from older registration processes at each start.
Do not change the hostname in the same deployment as this upgrade. Core keeps
the upgrade's known hostname and labels legacy keys only while it still matches
the current host; keys with uncertain origins stay unknown.
When the hostname changes or is first configured, unmarked keys become unknown;
keys subsequently written by older processes also remain unknown. They do not
count as a usable administrator sign-in method. Register a passkey on the new
hostname to use it there. Changing that hostname requires another working
sign-in method; keys for the previous hostname do not protect a later removal
of the replacement method.

Before switching a Core account to FreeIPA, or deleting, returning or removing
realm or synchronization-scope membership from a FreeIPA administrator, remove
its administrator authority through its current owner. Cloud checks this before
contacting the directory. A grant made while the directory operation runs cannot
reverse that operation; the audit records a resulting
loss of the last usable administrator.

Deleting a directory group checks its nested members too. If the local group
mirror cannot establish the administrators' scope or be verified against the
last complete sync, Cloud refuses the change with `ADMIN_SCOPE_UNCERTAIN`.
Refresh the complete mirror, including groups needed to establish scope, then
retry. Changes to the realm and synchronization-scope settings follow the same
rule: first remove administrator authority from every affected usable account,
even when another administrator or another scope path remains. Otherwise the
change returns `ADMIN_REMOVE_FIRST` and names the affected accounts.

After the upgrade, `ADMIN_SCOPE_UNCERTAIN` blocks directory group removals
and deletions while usable FreeIPA administrators exist, even for apparently
unrelated groups, until a full sync commits its `groupSnapshotAt` evidence.
A disabled or failing sync leaves that block in place until a successful full
sync supplies the evidence. A complete sync cannot resolve a missing scope
path when an administrator's only path passes through a group in
`freeipa.groups.excluded`: the block persists while that
path stays excluded. Include the groups needed to establish scope in the
mirror and run a full sync, or remove administrator authority through its
owner before changing directory scope.

While FreeIPA determines administrators, changing `freeipa.admin_groups`
requires the same recent browser sign-in and confirmed preview as changing
ownership. The sign-in settings show this mapping read-only with a note that
the administrator source manages it. An empty administrator-group list is
always refused. Re-enabling the source previews and applies the current
mapping, even if it changed while Core managed administrator authority.

Expiry cleanup skips accounts renewed before its directory deletion starts.
Once that deletion succeeds, Cloud commits the deletion or return even if a
renewal ran during the call, so the account cannot retain authority through a
directory identity that no longer exists.

Rolling back applications retains the account fields and compatibility
projection. Older applications keep the last stored administrator population.
Returning authority to directory-group reads requires a separate, verified
comparison of both populations; do not reset the compatibility setting.

## Recover after lockout

1. Sign in at `/auth/login?method=admin` using the operator's
   `ADMIN_LOGIN_TOKEN`. This emergency account does not count as a usable
   administrator.
2. Create a Core account with administrator authority and a working sign-in
   method, such as an email address for login links. Verify that sign-in works.
3. If FreeIPA determines administrators, turn off its **May determine
   administrators** switch to return control of the fields to Core. Use a
   recent direct browser sign-in; the six-minute upgrade wait still applies.
4. Read `noneLeft` and `protectedReports` from
   `GET /api/admin/core/settings/account-sources`, or inspect
   `cld admin accounts sources list --json`. Resolve held directory withdrawals
   through their source and verify that a usable administrator remains.
