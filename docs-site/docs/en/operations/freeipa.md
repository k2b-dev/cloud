---
title: FreeIPA setup
navTitle: FreeIPA
section: Accounts & sign-in
order: 1083
description: Connect a Cloud deployment to FreeIPA identity infrastructure.
tags: [freeipa, identity, directory]
updated: 2026-12-06
---

# FreeIPA setup

Connect FreeIPA to let directory users sign in to Cloud and manage their
accounts and groups. If your organization uses only local Cloud accounts,
leave this integration disabled.

## Configure the connection

Open **Administration → Sign-in & security → FreeIPA**.
Enable the connection and set the `freeipa.*` values there. Account access and
login-page visibility are separate [Sign-in settings](/en/docs/operations/account-categories).

The connection needs:

- the FreeIPA host name without `https://`;
- a service account user;
- the service account password;
- directory group rules.

FreeIPA connection and group rules are settings only. Cloud does not read
FreeIPA or group bootstrap environment variables. For a fresh installation,
use the temporary [admin-token first access](/en/docs/operations/deployment-requirements#bring-up-a-fresh-installation),
then configure and test FreeIPA before switching to directory sign-in.

## Configure TLS

Use `freeipa.ca_cert` for a private certificate authority.

Paste one or more complete PEM certificates. Cloud validates the PEM bundle
before saving it, uses it as the trust chain, and still verifies the FreeIPA
host name. Certificate verification is explicit and is not weakened by
`NODE_TLS_REJECT_UNAUTHORIZED`.

`freeipa.allow_insecure` disables TLS verification. Use it only for local
development. A configured CA certificate takes precedence.

After saving, choose **Test connection** on the FreeIPA settings page. The test
uses only saved settings and verifies TLS, a fresh service-account login, and
FreeIPA `ping`. Save or discard pending changes before testing.

FreeIPA requests time out after 30 seconds. Cloud reports certificate,
connectivity, timeout, upstream, authentication, and invalid-response failures
separately without logging credentials, session cookies, or certificate
contents.

## Grant service-account permissions

Cloud uses JSON-RPC for:

| Area | Required operations |
| --- | --- |
| Users | add, modify, enable, disable, delete, find, show |
| Groups | add, modify, delete, find, show |
| Membership | add and remove members |
| Member managers | add and remove member managers |
| Hosts | modify, delete, find |
| Host groups | add, modify, delete, find, add members, remove members |
| Connectivity | ping |
| Account-source preview and synchronization | idrange_find, with visibility of every ID range |

For administrative directory reconciliation, also allow `stageuser_show` and
give the service account read visibility across all relevant users and groups,
including preserved and staged users and entries excluded from Cloud sync.
Cloud checks exact upstream identities before labeling a directory orphaned.
An unavailable or denied lookup stays unknown. Directory permissions that hide
entries can return a not-found result, so a restricted view cannot establish
safe absence. This visibility requirement cannot be verified by `ping` alone.
FreeIPA directory cleanup remains an explicit administrator action; see the
[identity reconciliation contract](/en/docs/reference/account-administration).

Cloud does not create hosts.

Account-source preview and synchronization always require `idrange_find`,
including installations without [local Linux identities](/en/docs/operations/linux-identities).
The preview reads ID ranges before Core can confirm the switch; a failed read
names the required operation. Run the preview as a readiness check with the
configured service account. A successful `ping` does not verify this permission
or range visibility. The range check prevents overlapping numeric IDs. The
normal sync mirrors Linux attributes without changing their directory values.

Grant only these operations. FreeIPA privilege and role names depend on the
directory configuration, so verify them in the target instance.

Users still need the relevant Cloud permissions to make directory changes;
the service account does not give them administrative access.

## Define group scope

| Setting | Meaning |
| --- | --- |
| `freeipa.groups.base_sync` | Groups whose members receive Cloud accounts |
| `freeipa.groups.base_ipa_realm` | Groups whose members become full users |
| `freeipa.admin_groups` | Groups the FreeIPA source reports as administrators |
| `freeipa.groups.excluded` | Groups omitted from mirrored memberships and hierarchy |

`base_sync` and `base_ipa_realm` are required. Cloud does not guess them.

Administrator authority is stored on the account. The source's permission to
set administrators determines whether its reports apply to that field.
See the [administrator upgrade note](/en/docs/operations/account-admin-upgrade)
before rolling out this change alongside older applications.

Excluded groups remain available while Cloud evaluates sync scope. Cloud does
not mirror those groups or their membership and hierarchy edges.

When FreeIPA may determine administrators, its full scheduled sync applies
`freeipa.admin_groups`, including excluded and nested groups. Sign-in
synchronization does not change that report. When Core owns the decision,
directory reports remain available but do not change administrator authority.

If a report would remove the last usable administrator, or the last usable
administrator without an expiry date, Core holds all affected withdrawals.
Those accounts keep administrator authority and appear in the protected-report
list with the directory observation time. A later report or another usable
administrator can release the protection. A directory lock, expiry or deletion
still takes effect; Core records a warning when no usable administrator remains.

## Manage directory groups through the FreeIPA application

Once the operator makes the FreeIPA application the account-source owner,
use `cld freeipa groups` to manage directory groups. Before that switch the
application returns `not_owner`; the existing Accounts operations remain the
writer.

Every full Cloud user may read groups, members and managers. Cloud administrators
create groups, edit descriptions, convert groups to POSIX, delete groups and
assign managers. An effective manager may add or remove members of their group,
including nested groups. A manager is a directly assigned person or a member
of an assigned manager group, also through nesting. Excluded groups grant no
manager rights. FreeIPA receives writes through the service account; Cloud
checks the person's authority before each write.

```bash
cld freeipa groups list --scope managed --json
cld freeipa groups get staff --json
cld freeipa groups create project-team --description "Project team"
cld freeipa groups update project-team --description "Delivery team"
cld freeipa groups make-posix project-team --yes
cld freeipa groups members add project-team --user ada
cld freeipa groups members remove project-team --group contractors --yes
cld freeipa groups managers add project-team --group team-leads
cld freeipa groups managers remove project-team --user ada --yes
```

Use the exact group handle or directory entry ID. List supports `--scope all`,
`managed`, `member` or `direct`, `--search` and the returned `--after` cursor.
Each listed group carries `members`, the number of people `members list`
shows by default, and `canManage`, which says whether you may change its
members. `members list --direct` shows direct users and groups; its default also includes
nested users and groups. Each nested person carries `via`: the group directly
inside this group through which the person belongs, chosen by the shortest
nesting path and then by handle; direct members carry `null`. `managers list` shows
direct assignments and includes effective managers as people in structured output.
`groups get` names the groups that directly contain the group under `parents`.

People in these responses carry `displayName` from the synchronized account.
People without a name in the synchronized account, such as people outside the
synchronized scope, have none and show their handle; the
member search also matches display names.

FreeIPA assigns POSIX group IDs. Its user private groups carry a read-only
marker and cannot be edited here.
Groups and manager rights need a complete, current synchronization; run a full
account synchronization and retry when the API reports `facts_unavailable`.

Before removing a member or deleting a group, Cloud checks every affected
account, including people who would retain membership through another path.
`remove_admin_first` names administrators whose authority must first be removed
through its owner. Changes of any size are checked this way. Adding a member
whose members not synchronized yet, expired ones included, would take the
synchronized scope above 2,000 accounts, the most one synchronization
carries, is refused with `directory_limit` before the directory write.

Deleting a group also deletes its Cloud access grants. Run
`cld freeipa groups delete project-team` to inspect the affected applications;
pass `--yes` to accept the deletion and the loss of those grants.

A successful directory write can still report
**Cloud is still applying this change (n people)**. The response and
`GET /api/freeipa/groups/:id/pending` report outstanding changes and delivery
failures, including after deletion. When concurrent changes require a fresh
directory read, delivery waits until that complete synchronization finishes.
Keep a revocation pending until the change
count reaches zero. Cloud retries outstanding changes after temporary failures
and application restarts. Resolve reported handle, email or administrator
conflicts and allow delivery to retry. A group change writes memberships only. Changes to group-derived account
scope, profile or administrator claims request a full synchronization; only
that synchronization changes those account fields or returns or deletes accounts.

Audit events use `freeipa.group.*`, including refused changes and outstanding
Cloud delivery. Changes return the configured `user.action_notice`, if any.

The API is `/api/freeipa/groups`, with detail, `members`, `managers`, `access`,
`pending` and `posix` routes; `/api/freeipa/openapi.json` describes methods and
input bounds. Hostgroup CLI commands now use `cld freeipa hostgroups …`;
`cld freeipa groups …` refers to directory groups.

## Email changes through Cloud

Cloud rejects a new account email or an actual email change if another account
already uses the normalized address, including local accounts. Case and
surrounding whitespace are ignored. The check stays in application write paths;
no new unique database constraint or startup cleanup is installed.

Existing duplicates remain valid stored identities. Saving their unchanged
address preserves its spelling, and editing other profile fields remains
possible. Explicit local-account promotion keeps its Cloud ID. Synchronization
mirrors directory data under the matching policy below; it does not apply the
new-address rejection to the directory inventory.

## Account matching and transitions

Synchronization finds the Cloud account of a directory user by the directory
entry ID, FreeIPA's unchanging `ipaUniqueID`. A renamed directory user keeps
their Cloud account. An account that has no stored entry ID yet is matched
once by username, and the next synchronization stores the entry ID. The
`ipauniqueid` attribute must be readable by the Cloud service account. If
FreeIPA returns no entry ID for an active directory user whose account already
stores one, Cloud leaves that account unchanged and applies only a FreeIPA
lock; the person cannot sign in until the attribute is readable again.

Email never selects an account. If a directory user has the same email as a
FreeIPA account of another directory user, Cloud does not link them:

- a new directory user gets no account while the other account keeps the email;
- an existing account keeps its previous email.

A username whose account stores a different entry ID is another person: that
directory user cannot sign in, and the previous account leaves synchronization
scope under the transition policy below. Group memberships follow the matched
directory user, not the username stored in Cloud. If the account cannot become a local
account because a local account already uses its email, Cloud defers that
transition and reports it; the account stays signed out. Cloud skips only the affected users,
completes the rest of the synchronization and logs each conflict in
`auth:ipa:sync`. The sync summary counts them in `directoryIdentityConflicts`
and `mailConflicts`. Resolve a conflict in FreeIPA, for example by correcting
the email; the next synchronization picks up the change.

**User Match Mode** (`freeipa.user_match_mode`) defaults to **Ignore local match**:
a directory user gets their own FreeIPA account, also if a local account has
the same email. **Propose matching local account** never links an account by
itself. If exactly one local account has the same email, Cloud logs the pair
as a proposal, counts it in `proposedLocalMigrations`, and creates no second
account for that directory user. Multiple local email matches are skipped.
This is not an email-login fallback.

To confirm a proposal, switch the local account to FreeIPA in Accounts
(`cld accounts users set-provider <user> ipa --yes`). The switch keeps the
Cloud ID and uses the local account's username. If no directory user has that
username, Cloud creates one. If a directory user with that username exists,
it must have the same email and be disabled or expired; Cloud then reactivates
it as described below. To link an existing directory user under another
username, rename it to the local account's username and disable it in FreeIPA
before you switch the account. Switch the mode back to **Ignore local match**
to give the directory user a separate account instead.

**Account Transition Policy** (`freeipa.account_transition_policy`) controls
what happens when an IPA-backed account expires or leaves synchronization scope:

| Choice | Result |
| --- | --- |
| Make local guest (default) | Retain the account as a local Guest |
| Make local (keep profile) | Retain the account and its guest/full profile |
| Make local user | Retain the account as a local full account |
| Delete account | Delete the Cloud account through its lifecycle policy |

Review the destination category's allowed-access policy before changing this.
Retaining an account does not guarantee it can sign in, and a provider transition
is not a migration of workstation file ownership.

A disabled FreeIPA account is not a transition: Cloud keeps it as a FreeIPA
account and locks it at the next synchronization. The lock ends its sessions,
paired phones and Cloud Login devices. While it holds, the account cannot sign
in, including with a passkey, and its API keys, OAuth tokens and background
authorizations stop working. This also applies when the account has expired or
left synchronization scope: Cloud applies the transition policy only after
FreeIPA enables the account again. When you enable it, the next synchronization
lifts the lock; the person signs in again, and existing passkeys and API keys
work again.

When approving a local guest's FreeIPA request, Cloud checks the existing
username before creating an account. An expired or disabled account with the
same email can be reactivated. Cloud keeps its numeric user and group IDs,
home directory and existing directory memberships, restores the configured
sync and full-user groups, and sends a temporary password through the usual
welcome notification. The audit action is `accounts.user.reactivate`.

Cloud refuses a different or missing email, a changed stored numeric user ID,
or an active account without a matching interrupted reactivation. Resolve
these conflicts by verifying the person's directory identity; do not delete
and recreate the account. FreeIPA must expose its unique entry ID for safe
retries. If approval fails after a remote change, resolve the reported error
and retry the pending request. Cloud checks the saved unique entry ID before
continuing, even if the account is already active. Access is restored after
the password and group changes. A failure while restoring access or committing
the local link attempts to restore the original expiry and disabled state.
If that compensation fails, Operations logs an access rollback failure; keep
the request pending and retry after resolving the directory error.

A missing directory account with a stored IPA numeric user ID is also refused:
Cloud does not silently replace that identity with a new numeric owner.

If the directory entry, server or email changed after an interrupted attempt,
inspect the exact user's row in `auth.ipa_reactivations`, including its saved
remote ID and original access state. Verify the old and current directory
identities and numeric owners before recovery. Prefer restoring the original
entry and matching account details. An operator may clear a stale claim only
by its exact Cloud user ID and saved remote ID, after verifying the target is
expired or disabled and its mail and numeric identity belong to that person.
Clearing a claim does not permit linking an active account or replacing a
missing numeric identity.

Reactivation preserves an account that still exists in FreeIPA. It does not
automatically restore numeric IDs lost through an earlier deletion and recreation. For an
already recreated account, the operator must verify the old and current
numeric IDs and repair filesystem ownership and ACLs on the affected storage,
or restore the original directory identity through a planned recovery. This
requires a backup and an explicit storage recovery procedure; approving the
Cloud request alone does not repair NFS ownership.

**Sync Cron** (`freeipa.sync_cron`) defaults to `*/5 * * * *`: every five minutes
in the Cloud timezone. Use Operations to inspect sync logs.

## Configure destructive-change guards

Synchronization stops without destructive changes if FreeIPA returns an
incomplete or invalid user or group list.

The sync policy has two independent limits for users and two for groups:

| Setting | Default |
| --- | ---: |
| `freeipa.sync_guard.max_user_changes` | 10 |
| `freeipa.sync_guard.max_user_change_percent` | 20 |
| `freeipa.sync_guard.max_group_deletions` | 5 |
| `freeipa.sync_guard.max_group_deletion_percent` | 20 |

User changes are the deduplicated union of accounts leaving sync scope and
full users being demoted to guests. Group changes count mirrored IPA groups
that would be deleted. Percentages use the local IPA user or group count before
the run.

A plan is rejected when either its absolute or percentage limit is exceeded.
Equality is allowed. Zero means no destructive changes; it never means
unlimited.

For an intentional large reconciliation:

1. inspect the proposed counts and percentages in `auth:ipa:sync` logs;
2. verify the FreeIPA group graph and scope settings;
3. raise both the absolute and percentage limit for the affected entity;
4. allow one successful sync;
5. restore the normal limits.

Do not raise only one limit: the other continues to protect the directory.

## Backfill account expiry dates

Open **Administration → Sign-in & security → Account operations**.
Read [Repair expiry dates](/en/docs/accounts/lifecycle#repair-expiry-dates)
before starting: maintenance can restore access for expired accounts.
It does not assign Linux identities.

## Password changes and sign-ins

Changing or resetting a FreeIPA password in Cloud ends the person's other
sign-ins, including browsers, `cld`, MCP, connected apps using OAuth, and devices
paired with the Cloud app. This applies to profile changes, administrator
resets, reset links, and expired or temporary password changes at sign-in.
People using the command line run `cld login` again afterwards.

A profile change keeps the current browser signed in with a new cookie and its
original sign-in time and expiry. Cloud Login devices stay paired; a reset link
also unpairs those devices. API keys, passkeys and background mandates stay valid.
A password changed directly in FreeIPA, outside Cloud, ends no Cloud sign-in.
No configuration change or migration is needed.

## Source ownership

Core prepares FreeIPA to move into its own application, which will write
accounts through the [account-source contract](/en/docs/platform/account-sources).
Until a later release hands the source to that application, Core's FreeIPA
sync described here stays the only writer, and nothing changes for
operators. Core then also refuses new Core accounts and groups whose name
FreeIPA reports as known. Already now, a new Core group cannot take the name
of a FreeIPA group; existing groups with the same name stay as they are.

The database enforces the handover. Once the application owns the source,
every other write of FreeIPA accounts, groups, and memberships fails, also
from a Core instance of an older release that is still running. Core's own
profile and account changes for such an account return
`ACCOUNT_SOURCE_OWNED` before they call FreeIPA, so nothing changes there
either. The handover itself waits until writes that already started have
committed.

Each change Core makes in FreeIPA, such as a profile, password, expiry,
removal, or group change, claims the accounts and groups it changes until
it has committed. Creating a FreeIPA account or promoting a local one also
claims its email address and its user name; a local account cannot take
that address in the meantime. While a change holds the claim, another change of the
same account, group or address answers `409 DIRECTORY_OPERATION_RUNNING` at once;
try again in a moment. A change that takes longer than its claim allows
answers `409 DIRECTORY_OPERATION_SUPERSEDED` and changes nothing in Cloud;
refresh and check the result. A change that got no clear answer from
FreeIPA, for example after a timeout, keeps its claim until the claim
expires, because FreeIPA may have applied it. The handover to the application refuses
while Core still has a claim on FreeIPA, also an expired one, and names
those changes.

`cld admin accounts sources operations freeipa` lists the claims with their
expiry. An expired claim usually ends when the next change of the same
account or group takes it over. To end one that nobody retries, run
`cld admin accounts sources discard freeipa <operation-id> --yes`. Discard
refuses a claim that has not expired and records
`accounts.source_operation.discard` in the audit log.

A creation or promotion whose Cloud account could not be committed undoes
its FreeIPA change: it deletes the entry it created, or takes back the
access a reused entry got. If that fails, if Cloud cannot tell whether the
commit went through, or if a newer change took the claim over first, the
FreeIPA change stays and the audit log records
`accounts.user.directory_compensation` with the user name, whether the
change created the entry (`created`) or reused an existing one (`reused`),
and the reason. Except for `superseded`, the change's own claim also stays.
What to do depends on the reason:

| Reason | What happened | What to do |
| --- | --- | --- |
| `delete_failed` | Cloud could not delete the entry it created, or no longer sent the delete because the change's time had ended. | Delete that entry in FreeIPA. |
| `access_rollback_failed` | Cloud could not restore the previous expiry or lock of a reused entry. | Restore the expiry and lock in FreeIPA, or retry the approval once the claim has expired. Never delete the entry: it is the person's existing account. |
| `release_failed` | Cloud undid the change but could not remove its claim. | Nothing in FreeIPA. |
| `outcome_unknown` | Cloud cannot tell whether the account was committed. | First check whether Cloud lists the account as a FreeIPA account. If it does, leave the entry alone. If it does not, delete a `created` entry; for a `reused` entry, restore its expiry and lock as for `access_rollback_failed`. |
| `superseded` | The account was not committed, but a newer change of the same account or address took the claim over before Cloud could undo its FreeIPA change. | First check whether Cloud now lists the account as a FreeIPA account: the newer change may have committed it. If it does, leave the entry alone. If it does not, delete a `created` entry; for a `reused` entry, restore its expiry and lock as for `access_rollback_failed`. |

Then discard a remaining claim once it has expired.

### Take over the FreeIPA accounts

The FreeIPA application takes the accounts over from Core in one step. Plan
a maintenance window: during each attempt, administrator sign-ins and
administrator changes wait for up to the attempt's budget (at most 30
seconds), and Core's FreeIPA sign-ins can answer `503` once.

The preview supports bounded directory reads beyond the normal HTTP idle
period and cancels them when the request disconnects. Once a takeover start
is accepted, the application owns that work independently of the request.
Maintenance stage “Ruhe” drains accepted takeovers and pauses new starts; a paused start
answers `503 switch_unavailable` and can be retried after resume.
Starting a takeover also bounds database acquisition and the claim transaction
to the source-call budget (five seconds). A full pool or a claim that exhausts
this budget answers `503 switch_unavailable`; retry after the database has capacity.

1. Upgrade every instance of Core and of each application to this release
   first. An instance of an earlier release does not know that the
   application owns the accounts and can still write them after the
   takeover. In `docker compose ps --format '{{.Service}} {{.Image}}'`,
   every Cloud image must show this release's tag: Core, the gateway and
   each application, whose images are named `ghcr.io/k2b-dev/cloud-…`
   unless you mirror them. PostgreSQL, NATS, Valkey, Filegate and other
   infrastructure keep their own images. In another orchestrator, check
   the same.
2. Run Core's FreeIPA sync and let directory changes in progress finish.
   `cld admin accounts sources operations freeipa` must list no claims.
   Accept or deny Core's open account requests: once FreeIPA owns the
   accounts, Core cannot decide them, so the takeover refuses while any are
   open. Core accepts a request only as a FreeIPA account. A request sent
   after the preview's check but before the attempt takes its lock is
   stored as usual, and the attempt then refuses with `pending_requests`.
   A request sent during the attempt waits for it. From the moment the
   takeover commits, Core refuses new requests with `ACCOUNT_SOURCE_OWNED`,
   and the profile no longer offers them.
3. Run `cld freeipa source preview`. It names the accounts and groups the
   takeover writes, and the time one attempt needs against the 30 seconds it
   may take. Each account and each group counts: about 1,100 accounts fit
   without groups, about 400 with 1,000 groups. A larger directory cannot be
   taken over in one attempt, and the preview says so. Above 2,000 accounts
   the preview itself refuses with `invalid_input` and names the limit.
   Check the removed accounts, deleted groups, code policy changes and
   accounts that become guests. Access and administrator changes must be
   zero; run Core's sync again if they are not. The preview also names
   Core's open account requests, which must be zero.
4. Open the confirmation link the preview printed, as an administrator in the
   browser. Compare the fingerprint with the preview's and confirm. Core
   shows the ticket once; it lasts 15 minutes. Confirming again, also after
   reloading the page, issues a new ticket and makes the earlier one invalid.
5. Run `cld freeipa source switch --yes --stdin` and paste the ticket, or pass
   it with `--ticket-file`. Never pass it as a value on the command line.
6. Follow it with `cld freeipa source switch status <id>` until it reports
   `switched` or a reason.

The run tries at most three times when another write held a lock or an
account changed after the directory was read, and then ends with
`window_not_quiet`; start it again with the same ticket while it lasts. The
ticket also stays after `invalid_input`, after `pending_requests` (decide the
open account requests in Core first) and after `account_source_unavailable`
with status 500, when Core could not run the attempt. Any other reason is
final and used up the ticket; fix the cause and confirm a new preview.
`too_large_for_one_attempt` never succeeds on a retry. When the status says
the first sync did not start, the takeover itself is done: run
`cld freeipa source switch --yes` without a ticket, which starts it. A takeover
that would exceed the destruction limits is refused with
`destruction_limit`; raise the limits for the window only when the preview
showed exactly these removals and they are intended.

To give the accounts back to Core, open
`/admin/sources/freeipa/confirm` and choose **Give back to Core**. Core's
FreeIPA sync writes them again, and open tickets end. Account requests that
wait in the application stay there until the next takeover.

### Directory size of the FreeIPA application

Once it owns the source, the FreeIPA application reads the whole directory
for each sync and sends it to Core as one snapshot. A snapshot carries at
most 4,000 names (users, preserved users, and groups together), 1,000
groups besides the excluded ones, 2,000 accounts in scope, 20,000
memberships, and 32 ID ranges. The application refuses a larger directory
while it reads it, before it holds it in memory, and also refuses any single
FreeIPA answer larger than 32 MiB, for example one group whose member list
names an oversized directory. The application also keeps every group with
its direct members and managers, also people outside the synced scope, and
refuses a directory whose groups name more than 40,000 members and managers
together. The synced scope does not lower this count; only fewer or smaller
groups do. A refused sync changes nothing in Cloud; the
run records the reason and the next scheduled run tries again. The account
limit also guards group changes: the application refuses an addition that
would take the scope above 2,000 accounts with `directory_limit`, counting
expired members too. A sync that exceeds the limit anyway, for example after
a change made in FreeIPA itself or two additions at the same moment, records
"FreeIPA has more than 2000 accounts" in its run, and group changes answer
`facts_unavailable` until a sync succeeds. Reduce the synced scope, or remove
unused groups and members from the directory, or split it.

Application code that calls FreeIPA through `freeipa.client.call` from
`@k2b/cloud/server/services` can bound an answer the same way with
`maxResponseBytes`: a longer answer is refused while it arrives and returns
an error of kind `too_large` (code 413) instead of a result. Without the
option, answers are read as before.

### Account requests in the FreeIPA application

Once it owns the source, the FreeIPA application takes account requests when
`freeipa.account_requests` is on (off by default). A signed-in person with a
Core account requests a FreeIPA account for it; the request needs a sign-in
from the last ten minutes and ends when the person signs out everywhere, is
locked, or changes the password. A person without an account gives a name and
an email and confirms the email with a link that works once, for 24 hours. An
email that already has an account gets a mail asking to sign in and request
there instead; the page never tells whether an account exists. Each client
can send 5 requests per hour, and each email gets at most 3 per day.

The request page is `/share/freeipa/request`, open with and without a
sign-in; link it where people should find it. The email's link opens
`/share/freeipa/request/confirm`, which confirms only when the person presses
its button, so a mail scanner that follows links does not use it up.

Administrators approve or decline confirmed requests under **Administration ›
FreeIPA › Account requests** (`/admin/freeipa/requests`). A person without a
Cloud account needs a username; the dialog suggests one from the email. A
declined request mails its reason to the person; without a reason no mail is
sent. An approval reserves
the username in Core and creates the FreeIPA user locked and without a
password, with the expiry from `user.account.ipa_expires_days`. The user's
description names the request. The approval adds the user to the
`base_sync` and `base_ipa_realm` groups. Then it adds the account to Cloud,
or moves the person's Core account. The welcome mail uses the
`mail.user_welcome_freeipa` template. Only after the notification service
took the mail does the approval write the temporary password, unlock the
user and complete the request. Every password an approval writes was mailed
first, so the user never opens with a password the person was not told.

An approval that fails or stops on the way leaves the request open.
Failures include a refusal from Cloud, an unavailable FreeIPA, and a mail
the notification service did not take. A refusal from Cloud keeps Cloud's
code with the request (`failureSource` in the API). The request page and the
approval dialog give their own text for `local_linux_identity` and
`account_conflict`; any other code shows the general refusal. Before the mail was taken, the user
stays locked; approving again reuses it and mails a new temporary password.
If a lock fails, the request shows `entry_unlocked`, and declining it waits
until the user is locked. An approval that stops after it unlocked the user
leaves the request in approval; approving it again locks the user, mails a
new temporary password and unlocks it. A name that another request or person
uses is reported as taken; an approval never adds such a user to groups,
unlocks it or mails its password.

While one approval or decline works on a request, others are refused.
FreeIPA steps of one approval end after three minutes. A FreeIPA write can
still land after its step stopped waiting. After an approval or decline that
ended without every FreeIPA answer, the request is `settling` for three
minutes; after one whose process stopped, for up to six minutes from its
last FreeIPA step. A write that lands even later can lock a finished account
or open one with a password from an earlier mail; check the user in
FreeIPA when an approval reported `directory_unavailable`. Approvals and
confirmations wait while `freeipa.account_requests` is off.

### Own accounts and Linux identities in the FreeIPA application

Once it owns the source, the FreeIPA application lets a person manage their
own FreeIPA account through `/api/freeipa/me`: phone and address, SSH public
keys, the password, and extending the account. It reads and writes the
FreeIPA entry with the person's username and acts only when Core binds that
entry to the signed-in account. Delegated and service credentials get
`not_freeipa`. Adding or removing an SSH key needs a browser sign-in from
the last ten minutes (`reauthenticate`); an account holds at most 100 keys of
at most 8 KiB each in UTF-8. A password change works only on the web, not in
the Cloud app on a phone. It checks the current password with FreeIPA, writes
the new one with the person's own FreeIPA session, so FreeIPA's password
policy applies, and ends every other sign-in of the account. Changes of one
account run one after the other; a change while another one runs gets
`busy`. Extending sets the expiry to the end of the day, in UTC,
`user.account.ipa_expires_days` from today, and never shortens a later
expiry. Core takes the new expiry at once; when it already holds a newer
observation, the next sync brings it. Administrators turn it off with `freeipa.self_extend` (on by
default). Every signed-in person finds the page **My FreeIPA account** at
`/app/freeipa/me`; a person without a FreeIPA account of this source sees
the way to request one there.

Each applied account sync also stores the Linux identity of every FreeIPA
user, preserved users included: UID and GID number, home directory, and login
shell. Core receives the same identity for each account in scope and the GID
number of each group it carries, as its own FreeIPA sync kept them, so Files
reads the same UIDs and GIDs for network drives after the takeover. An ID
above 2,147,483,647 reaches Core as none.

Keep Core's FreeIPA connection switched on with its settings after the
takeover, until the network drives move to the application: Files checks each
identity live against FreeIPA through it. Without it, every FreeIPA user loses
their Linux identity in Files. A Core account with a Linux identity from Core
does not move into FreeIPA: an account request or move for it is refused with
`local_linux_identity`, so its files keep their owner.

## Failure and recovery behavior

Use **Test connection** for saved connection settings and **Operations** for
filtered sync logs. Resolve certificate, credentials or group-scope errors
before retrying. Never lower TLS protection to fix a production certificate error.
See [FreeIPA recovery](/en/docs/reference/freeipa-recovery) for interrupted
jobs, dead letters and the older-job upgrade procedure.

## Verify the integration

Before enabling user traffic:

1. verify TLS and `ping`;
2. run a read-only user and group lookup;
3. confirm `base_sync` includes the intended population;
4. confirm full-user and guest classification;
5. confirm administrator group resolution;
6. test one allowed and one denied directory mutation;
7. inspect audit events;
8. test behavior while FreeIPA is unavailable.

See [Authentication](/en/docs/identity/authentication) and
[Identity and access](/en/docs/identity) for the resulting request identity.
