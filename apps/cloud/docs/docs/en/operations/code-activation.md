---
title: Code activation recovery
navTitle: Code activation recovery
section: Operations
order: 1255
description: Upgrade and recover Code activation while preserving normal shares and version entries.
tags: [code, operations, recovery]
updated: 2027-01-01
---

# Code activation recovery

Core runs activation and old-version drain workers in its normal lifecycle.
Activation checks the owner, version approval and the executing account’s read
access at every declared event place, then switches the active version and its
version entry atomically. It never creates or repairs target grants. Target managers use the normal share dialog to grant the Code
service account View or Edit by its exact handle.

## Pause automations while keeping pages reachable

Deploy matching Core and Cloud library versions together. A manual pause now
stops schedules and event runs while the active version's pages and routes
remain reachable. Route runs retain capability and database reads and writes,
subject to the same current policy, version approval, mandate and resource
access checks. No setting or manual operator action is needed for this
change; existing manual pauses use the same behavior after the upgrade.
Startup also replaces the queue wakeup function, so queued page requests wake
when capacity becomes available. Policy updates include manually paused Code;
a policy pause replaces the manual pause and closes its pages until the current
policy and approval checks pass again.

Policy pauses and revoked active versions still stop all execution, including
pages. Use **Pause automations** / **Automationen pausieren** for an automation
pause. Revoking the active version's approval also closes its pages.
Revocation is permanent; recovery requires a new version.

**Resume automations** / **Automationen fortsetzen** rechecks the active
version and creates fresh event subscriptions. Events from the pause are not
replayed. Pending newer versions remain pending.

## Revoke a version's approval

Upgrade **all Core replicas** to the new version and apply its additive
migrations before invoking `core.code.version.revoke`.
The migrations preserve revocation evidence and link saved-version preview jobs to the
version they execute. No new service, credential or setting is required.

Revoking the active version pauses the Code with `pause_reason='revoked'` and
cancels its event subscriptions. Revoking an inactive version preserves the
Code's current state and subscriptions. Both fence the revoked version's runs
and preview jobs and request cancellation of its unfinished activations. Pages
refuse a revoked version independently of pause state. Cancellation reaches
runners through their existing heartbeat and lease mechanism; completed
external effects are not undone. Draft tests on unsaved source use fake data
and remain available for preparing a replacement.

To recover, submit and activate a new version with any approval required by
the current policy. Do not remove revocation evidence or resume the old
version. See [Code versions and approval](/en/docs/platform/code-versions#revoke-an-approved-version).

## Recover review chat work

Deploy matching Core and Cloud library versions together. Core's additive
migration creates the durable review chat work and outbox tables. Its normal
lifecycle runs decision, activation and automatic revision dispatchers; no new
service, setting or credential is required.

Decision activity waits for a free chat. Automatic revision also waits for
queued messages and uses the original author's AI quota. Lost management or
chat ownership suppresses delivery; replacement, withdrawal, lost access,
missing chat, quota or unavailable AI leaves a visible revision reason. A
restart reconciles already admitted turns instead of starting a second one.
Read the canonical version review to diagnose queued, stopped, skipped or
submitted work. Do not recreate an intent or delete its receipt to retry it;
the person can continue manually.

## Upgrade the access model

Deploy the matching Core, shared Cloud library and capability providers together.
Remove Code rights adapters from provider declarations; keep `access.readable`
and the `code.owners` and `code.pages` contract where the app owns Code.
Third-party apps accept service accounts through ordinary sharing without any
Code declaration. Follow the
[normal grant transaction and lock order](/en/docs/identity/authorization#retain-manager-authority-while-changing-a-grant).
No new service, setting or credential is needed.
Files machine storage offers **Add service account** through the shared lookup;
application-entry access keeps its existing account choices.

The migration preserves ordinary shares and built-in adapter-created shares used by
the active version or by queued/running work, including their exact permission
levels and application junctions. These shares already use normal tables, so
they need no regrant or inferred replacement. Target managers can edit or
remove them through ordinary sharing after the upgrade. Legacy adapter shares
with no active or draining version finish their existing compensation before
the journal is retired. No share is reconstructed from journal metadata.
Shares retained for draining work also become ordinary account shares: they
remain after those runs finish, until a target manager removes them. Target
managers should review their Code service-account shares after the upgrade,
including access used only by superseded versions.
The migration removes target planning, replay and notification metadata; those
records can no longer create or restore access. It also cancels unfinished
legacy activations once. Their previous active version remains unchanged.
Start a fresh activation when ready. Later startup migrations leave new pending
activations intact.

For a third-party provider, verify that its old adapter wrote the same
permission rows its normal share service reads. If it used a separate store,
that provider must migrate its authoritative permissions to normal sharing
before removing the adapter. Core's target journal cannot reconstruct them.

New Code version entries belong to app `runner` and have `policy IS NULL`.
Existing `core`-owned mandates retain their policies until a new version is
explicitly activated. Do not clear those restrictions during an upgrade.
Mail rules are retired;
mailbox Code needs its own reviewed version and current grants.

The Cloud administrator's Code policy decides for each actual call which
classifications need an approved version; an approval grants no target access.
The migration visibly pauses active versions whose checked manifest contains
`ask_*` rows. Their Code page shows the policy pause and the affected rows.
It also sets historical asking-action defaults and group overrides to **Never**;
existing approvals cannot override this restriction.

Replace asking Actions with silent Actions that allow routines, then submit and activate the replacement version
through the normal Code flow. Obtain Cloud-admin approval if the replacement
requires it. Changing the policy or approving the old version cannot resume its
asking Actions. Versions without asking rows keep running.

Actions that ask a person first (the `ask_*` rows) never run for Code in this
release, even with an approved version or the **Open** preset: the bridge
refuses them with `code_unattended_forbidden`, and sends with
`code_sends_not_yet`. Tell Code authors to use silent Actions.

This migration drops the legacy activation target journal. Roll back only to
an implementation that understands normal sharing, nullable Code policies and
the narrowed owner projection. An older activation worker requires its old
schema and is not a compatible application-only rollback. Keep a database
backup under the installation's normal backup policy and prefer rolling
forward. Never replay old activation plans to reconstruct rights.

## Recover an unfinished activation

Use the [activation status routes](/en/docs/platform/code-activation) with the
original process ID. `waiting` means that switching on takes longer than usual
and Core tries again by itself. If an owner or another dependency is
unavailable, restore it or cancel the attempt.

If a resource owns the Code, Core asks its application whether the person who
started the activation manages it. While the application is not running, the
activation waits. If it was removed from the application list, the activation
stops instead. Core does not ask when a Cloud administrator started the
activation.

Whoever started it, an activation also waits while nobody can say whether the
executing account may read a place whose events start the Code. It stops if the
application answers that the account may not read the place, if it has no check
for it, or if it was removed from the application list. A clear no stops the
activation at once, also while another application does not answer.

`failed` means that Core switched nothing on. The Code page and the CLI show the
reason. If the person who started it was locked, reached their end date or lost
Manage, another person who may activate the Code starts a new activation. If
only the sign-in ended, the same person signs in again and starts a new one.
See [Activate a Code version](/en/docs/platform/code-activation) for the reasons.
A failed or cancelled attempt leaves the previous version and all normal shares
unchanged.

`code.activations` is the durable journal. `code.activation_outbox` records
pending work with `attempts`, `last_error`, `next_attempt_at` and
`claimed_until`. Activation and drain use separate ordered streams. Restarting
Core resumes work; do not delete outbox rows to clear a failure.

Old version entries remain while that version has queued or running runs.
After those runs end, cleanup revokes the old entries. It does not remove target
shares or require a target provider to answer. Pausing Code retains shares.
Owner deletion disables the account and revokes entries before cleanup deletes
the account; existing foreign keys remove its normal shares. See
[Code lifecycle](/en/docs/platform/code-lifecycle).

## Recover a refused target call

A target's 403 or 404 is recorded at the run. Inspect the Code page and the
target's own share dialog and history. A Cloud administrator's version approval
grants no target access. A target manager must explicitly restore a removed
share; restarting, retrying or reactivating Code cannot restore it.

Sharing waits up to five seconds for settings or directory writes and table
maintenance, within the existing request budget. Short maintenance completes
without a retry. If that wait expires, or a concurrent identity change holds
the account row, sharing returns HTTP 409 with `retryable: true`. Retry the
complete share operation after the conflict finishes. Every operation rechecks
the current manager's authority after waiting. Administration repairs recheck
live Cloud-admin authority, including supported delegated credentials; an app
session does not supply that authority.

Code service accounts receive View or Edit through a direct share. They can also
read what is public, but never change it through a public share. They never
receive Manage, and shares with groups or all signed-in people give them nothing.

## Version card snapshots

Upgrade Core and consumers together when adopting `core.code.version.cards`.
Core installs targeted `codeId` hints on the existing AI live channel; no new
service, environment variable or operator setting is required. Older hints
without the ID still cause a covering read. The Query is read-only and leaves
activation Actions and their durable identities unchanged.

Version-card snapshots project chat origins to their display fields; internal
card anchors are omitted. A failed card read keeps its retry action and emits
`Code version cards could not be loaded` in the server log or browser console.
Diagnostics contain a stable failure reason, capability error status and code,
or schema issue codes. They omit payloads, Code and version IDs, and raw error
messages. Missing results and continuations without progress also emit a
diagnostic. A failed server snapshot gets one browser read on mount; another
failure leaves the retry action available.

Core reports a version-card output contract failure as HTTP 500 and logs the
Query name and schema issue paths without values. Invalid query input remains
HTTP 400.

The shared Cloud library now accepts capability manifests up to 400 KiB,
previously 384 KiB. The capability registry itself stays at 512 KiB per record;
its configuration and existing Sync resources do not change. The full Core
presentation catalog plus the maximum 80-byte app ID adds 68,743 bytes around
the manifest: a 409,600-byte manifest occupies 478,343 bytes in that record,
leaving 45,945 bytes below the registry limit. Deploy matching Cloud library
consumers before relying on a manifest above the previous limit; older
application runtimes still reject it at startup. Invocation and island budgets
are unchanged.

The public version-card Query now returns `remaining` when the 256 KiB result
budget or the single owner-reader child Query is used. Consumers must continue
those references with a fresh invocation rather than repeating the original
batch. An unavailable read is `failed`, not a permission denial. The maximum
of 50 requested receipts and the platform's transport and child-query limits
are unchanged.
A consumed or unavailable child-Query exchange lease now returns
`APP_UNAVAILABLE` (HTTP 503), so callers distinguish a missing dependency
budget from missing resource rights. The one-Query, one-hop budget is unchanged.
