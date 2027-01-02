---
title: Code versions and approval
navTitle: Code versions
section: Platform services
order: 962
description: Submit checked Code, compare complete source versions and decide hash-bound Cloud-admin approvals.
tags: [code, approvals, versions]
updated: 2027-01-01
---

# Code versions and approval

Submit a checked source and bundle together. Core saves an immutable version
and requests a Cloud administrator's approval when the current
[Code policy](/en/docs/platform/code-policy) requires it. The previous active
version keeps running while the new version waits. Approval alone does not
activate a version or grant resource access.

File operations supported by the generated SDK also work when saving a version:
read streams return a FileRef, and write streams accept one through their file
metadata input. Write streams without that input remain unavailable.

## Submit a version

Resource Actions (`code.version.submit`, `code.version.approve`,
`code.version.reject`, `code.version.request_changes`, `code.version.revoke`, `code.pause`, `code.resume`) require
`target: { type: "core.code", id: codeId }` beside domain `input`. Flat chat and
MCP tools use `code`. Remove `codeId` from their inputs; Queries and exported
service schemas keep it.

Pass `summary` with a submission: one line of at most 120 characters on what the
version changes compared with the one before, such as "Frist von 14 auf 10 Tage".
Core trims it, counts characters as Unicode code points, refuses longer text and
any line or paragraph break, and stores it with the version. The summary follows
the visibility of the version's explanation: a reader who sees a restricted
explanation gets `summary: null`. Gustav passes it with
`code_submit`, and `cld code submit --summary` sends it from a terminal.
A new review request for an expired version keeps its summary.

Submission may carry `tests`, the declarative `test/**/*.json` fixtures. Core
runs them once against fake data and stores the counts, plus the calls per
operation, with the submission for reviewers. Names, outcomes and observation
sentences are saved for each example; see [Code in words](/en/docs/platform/code-read-model). Failing tests do not refuse the
version. `cld code submit`, `cld code submit` and `code_submit` send them.

`core.code.version.submit` accepts `sourceFiles`, `bundle`,
`manifest` and `baseVersionId`. Use the latest saved version's UUID as the base,
or null for the first push. The caller needs Code editor access and a write
credential. Phone sessions cannot submit lasting Code authority.

The submission review names the Code and shows the exact proposed bundle,
manifest and complete source comparison. It explains that the active version
keeps running and older pending version requests are cancelled after a successful
submission. Reviews only read and validate; they save no version or decision.
If the complete submission review exceeds the platform content budget, it returns
`BAD_INPUT`; the review is never truncated.

The result contains `version`, `binding`, `status`, `approvalId` and `decision`.
`status: "submitted"` means the current policy needs no administrator's
approval. `status: "pending"` has a platform approval request. Neither status
changes the active version.

Core repeats the authoritative check on an isolated runner before saving.
The submitted bundle and static manifest evidence must match the fresh result;
runner overload reports `code_job_busy` so the caller can retry. Forward
cancellation to stop waiting. See [Code checker](/en/docs/platform/code-checker)
for the production host API.

Core checks the source and bundle hashes, source locations, manifest
classifications against the current capability catalog, and current policy before committing. A forbidden row returns
`code_policy_never`. Unattended `ask_sends` is refused with
`code_sends_not_yet` in Phase 1, even under the Open preset. Sending without a
person is reserved for Phase 3.

If someone pushed first, submission returns `code_version_conflict` with
“Neuere Version vorhanden” in German, `details.latestVersionId` and the
complete `details.files` difference from the requested base to the latest
saved version. Review and reconcile those changes, then submit with that base.
The failed push saves neither a version nor an approval request. Conflict details
also contain `diffRead: { query, input }`. If the full rows exceed the transport
budget, the error retains its stable code, latest ID and this complete-diff
reader instead of embedding the rows.

### Checker manifest

`CodeCheckedVersionManifestSchema` and `CodeCheckedVersionManifest` are exported
from `@k2b/cloud/contracts` and re-exported by Core's `code/index.ts`. The host
copies these fields unchanged from the checker's `checkCode` result:

- `version: 1`;
- `entrypoints`: `{ kind: "schedule" | "manual", entrypoint, title?, cron, at?, timeZone?, file, line }`;
- `permissions`: `{ operation, target, file, line }`, retaining separate source
  rows for literal targets and references. An app-wide operation has a null
  target; dynamic personal targets have a null `target.id`;
- `ai`: whether detected calls use AI;
- `hashes`: lowercase SHA-256 digests for `source`, `sdk` and `bundle`.

For one-time schedules, `cron` is null and both `at` (an absolute date-time)
and `timeZone` (an IANA zone) are present. Cron schedules omit both fields.

The host adds `entry` from the original `CodeCheckRequest.entry` and
unique `policyRows` from operation metadata, including every used classification
and any AI or internet use. Core resolves each declared operation in the current
catalog and refuses missing classifications or operations unavailable to Code.
`code: false` actions remain available to personal Code acting with person
authority; resource-owned and app-owned Code cannot use them. Keep the checker's
permission rows and entrypoints (including optional titles) unchanged; locations are one-based. Core validates
their source locations.

Source hashing matches the checker: SHA-256 over UTF-8
`JSON.stringify({ entry, files })`, where `files` contains sorted `[path, content]`
pairs. SDK hashing covers recursively key-sorted SDK JSON. Bundle hashing covers
the exact UTF-8 bundle. The manifest is saved at version creation and cannot be
replaced later. Every runtime capability call must match this version's
`permissions`, including its target Type, literal IDs and ref coordinates.
A dynamic ID covers only its declared Type in every Code mode. Target and ref
rows form a set per operation; the evidence does not bind ref names or tuples.
An undeclared call fails with `code_capability_undeclared` (403) and
appears as a failed policy call in the run. This applies to pages, events,
schedules and calls made through SDK tools. Declared calls still need current
policy, version approval, mandate and resource access.

Automation titles use `CodeAutomationTitleSchema`: trimmed, 1–200 characters,
one line of plain text without HTML markup or control/format characters.
A title belongs to this immutable manifest. A title change creates a new
version and follows the existing approval rules. `entrypoint` remains the key
for execution, JSON, audit and URLs; human displays use `title ?? entrypoint`.
Historical runs use the title of their own version.

## Compare what will be approved

`core.code.version.diff({ codeId, versionId })` returns `binding`,
`staleComparison`, `files`, `permissions` and `policyRows`. It compares against
the last approved version or the last successfully activated version. Before
either exists, the comparison is an empty source tree.

Each file is `{ path, lines: [{ kind, text }] }`, directly usable by `CodeDiff`
from `@k2b/ui`. `same` rows belong to both versions, `del` to the previous
version and `add` to the proposed version. All rows and all files are present,
including unchanged files and deleted files. Rows contain no newline character;
a trailing empty row preserves a final newline. There is no hidden context or
hunk truncation. If a detailed comparison exceeds Core's existing 100 ms diff
budget, the complete old file is shown as removed and the complete new file as
added.

The standard capability result budget still applies. A comparison too large
for that transport fails visibly rather than returning a partial diff. The
stored approval content contains the complete comparison, readable through
[the shared approval content route](/en/docs/identity/approvals#approval-routes).
For source inspection, `core.code.version.read` also provides bounded chunks.

For any comparison, including versions without an approval request, use
`core.code.version.diff.read({ codeId, versionId, comparisonVersionId, offset?,
length? })`. The comparison ID is another version of the same Code or null for
an empty tree. It returns `{ content: { text, nextOffset } }`: bounded UTF-16
chunks of the complete `CodeDiffFile[]` JSON. Follow `nextOffset` until null and
parse the concatenated text before rendering. Changed files use full replacement
rows in this reader, making chunks deterministic; unchanged files retain `same`
rows. No source row or file is omitted. `length` defaults to and is at most
65,536. Readers need the same Code read permission as source inspection.

A binding contains `codeId`, `versionId`, `sourceHash`, `bundleHash`,
`manifestHash`, `comparisonVersionId`, `comparisonSourceHash` and
`comparisonBundleHash`. Keep it unchanged for the decision. A changed comparison
sets `staleComparison: true`; submit and review a new version. Decided versions
retain the original reviewed comparison even after the baseline advances.

## Decide through the shared approval

A pending version appears in the platform's **Waiting for you** list for Cloud
administrators. Its request has kind `code_version`, assurance `confirm`, and
reason `changes_access`. The stored complete content contains the hash binding,
manifest and full source difference. Existing approval surfaces show it as
passive plain JSON; the Code administration surface can render its full file
rows as `CodeDiff`.

In **Administration → Code → Automations → Approvals**, choose open or decided versions.
Typing filters the loaded rows. Submit the search to look beyond the current
page by title, author, owner, application ID or version. Open a row to see
what each access allows and where it applies. When the source location is
known, the file and line open the corresponding code. Under **Code**, **Changes** compares
the submission with its review baseline. A reviewer can request changes,
reject the version or approve it. Revocation is a separate action on an
approved version.

`core.code.version.approve`, `core.code.version.reject` and
`core.code.version.request_changes` (with the binding
fields other than `codeId` in input and the Code as target) use that same platform request and current
Cloud-admin authority. Shared approval cards and Cloud Login call the same
transactional owner handler. The first decision wins; repeating the same
accepted outcome returns its existing receipt. A different outcome returns a
conflict naming the person who already decided. Rejection and requesting changes
require a nonblank `comment` of at most 5,000 characters; approval accepts an
optional comment. Core records `approved`, `changes_requested` or `rejected`.
The latter two both refuse activation. The platform keeps its two outcomes:
`changes_requested` is a rejected platform request.

Code reviews expire after 14 days; Action approvals still expire after 24 hours.
The submitter and current editors receive the decision after commit, even when
the chat is closed. A submission notifies active Cloud administrators. Notices
are retried with a stable key per version, notice kind and recipient. Their
language follows the recipient's last browser sign-in; without that, the
submitter's submission locale or the installation locale is used.

Core records immutable submission provenance: `{kind:"cli"}` or
`{kind:"ai_chat",conversationId,automaticAfterReview}`. The authenticated
transport supplies this; a submission payload cannot choose its origin.
`automaticAfterReview` records a revision created automatically after feedback,
so a review worker can avoid an automatic revision loop.

Core refuses changed hashes with `code_hash_mismatch`, a superseded version
with `code_version_stale`, unavailable or deleting Code with
`code_version_unavailable`, and a changed comparison or review with
`code_comparison_stale`. The platform decision and domain evidence roll back
together. The shared browser route returns a conflict; Cloud Login declines
the stale decision. Review the current version and submit again. A successful
submission atomically cancels older pending requests for the same Code, removing
their cards from Waiting for you. Both approval and rejection still require the
unchanged comparison.

An author cannot approve their own version when another active human Cloud
administrator exists. The platform's sole-admin rule is the only exception:
an administrator with no other active human reviewer can approve their own
version after recent full browser sign-in or through Cloud Login. The shared
question shows:

> Du gibst deinen eigenen Code frei. Es gibt keinen zweiten Cloud-Admin, der ihn prüft.

The Administration → Code review shows “You are the only admin and approve
your own version.” / “Du bist der einzige Admin und gibst deine eigene Version
frei.” and enables approval. When another reviewer exists, the author's
“Another admin approves it” hint stays and approval remains unavailable.

The Code sidebar badge counts open version requests plus open page reports.
Administration → Code shows the breakdown as **Approvals** and **Reports**
(**Freigaben** and **Meldungen**). Both numbers come from the same server
snapshot. The admin bar's **Approvals** badge counts only approval requests,
including your own pending submission; expired requests do not count. Page
reports still notify admins. Select the affected Code in administration to
resolve its report or pause the Code.

When you can approve your own pending version, Gustav's submission handover
and version card say “You can approve it yourself.” / “Du kannst sie selbst
freigeben.” The server selects this wording for the submitting person; with
another human reviewer, the administrator-approval wording stays. The submit
result identifies this next step as `admin_approval` with `who: "you"`, rather
than `who: "cloud_admin"`; the version preview carries `readiness.selfApproval`.
This is an advisory next step: the decision checks eligibility again.

Machine accounts, expired or locked administrators, disabled account categories,
and the emergency identity do not count as other reviewers. The platform
recognizes that identity by a stored marker together with local Login and the
username `admin`. Returning the account to an ordinary provider or profile ends
that marker; the restored human admin counts as a reviewer. An ordinary IPA
account named `admin` also remains a human reviewer after switching to local
Login and receiving admin access. An existing emergency account without the
marker counts conservatively as an ordinary administrator until it carries
the marker.
The emergency admin may approve its own version only when no active human
admin exists, with the same recent sign-in requirement and audit evidence.
An active ordinary account such as `dev-admin` counts as a human reviewer,
even without a previous sign-in.
The platform counts and locks the administrator population in the decision
transaction. Adding a second administrator blocks new self-approvals immediately;
an earlier approval stays valid. Self-approval waits briefly for database
maintenance or an in-flight change. Acquiring all four population table locks
has one two-second statement deadline; a conflicting author row lock refuses
immediately. Lock timeout, statement cancellation, or a deadlock returns `BUSY`
and the request stays pending.
The approval card shows **Busy right now – try again in a moment** and
a retry control in the same reserved space. In the approvals list, **Try again**
repeats the same decision; in the Code review, **Approve version N** repeats
the approval without changing the button’s width or accessible name.
The Assistant version card continues to link to that review while approval is pending.

Core stores `sole_admin` in its durable decision and approved/rejected audit
metadata. German version receipts label a self-approval
**selbst freigegeben (einziger Admin)**. Approvals remain bound to the exact
source, bundle and manifest.

## When an approval ends

An approval ends when the administrator who gave it:

- changes or resets the password,
- signs out everywhere or on all other devices,
- is locked or deleted,
- reaches the end date of the account, as soon as Cloud has ended the sign-ins.

An approval given in Cloud Login also ends when that device is removed. Other
approvals of the same person stay.

What people see when the approval of a version has ended:

| Where | What people see |
| --- | --- |
| Starting a run by hand, or switching paused Code on again | The request is refused with `code_approval_revoked`. |
| A call of a run that is still going | The call is refused with `code_approval_revoked`. |
| A run that was already waiting, or a schedule that is due | The run is stored as `failed` with `code_admission_refused`. |
| An event that arrives | No run starts. `core.code.run.list` shows a delivery that reaches the approval check as `retrying`, then as `failed` when its attempts run out. |
| A page of the Code | Cloud shows that the page is not available. |

Approving the same version again changes nothing. Submit the same content as a
new version, have it approved and activate it.

It does not matter for an approval whether the author of the version is still
there. For Code that should run for a long time, choose an administrator who
stays.

## Revoke an approved version

A Cloud administrator can call `core.code.version.revoke` with the Code as
`target: { type: "core.code", id: codeId }` and `input: { versionId }`.
The version must have explicit administrator approval. A version
approved automatically by policy, without an administrator decision, cannot be
revoked; the Action returns a conflict. Pause the Code to stop its automations.

The Action permanently withdraws the specified version's approval, revokes its
execution mandate and clears its policy coverage. If it is the active version,
Core pauses the Code with `pause_reason: "revoked"` and cancels its event
subscriptions. Revoking an inactive version leaves the current Code state,
pause reason and subscriptions unchanged. Queued and running executions of
that version are cancelled, including schedules, events,
manual runs and HTTP requests. Version-bound event preview jobs are cancelled
too. Pending and running activations are cancelled with a recorded reason.
Runners stop through their existing lease fencing and heartbeat mechanism.
Draft tests use unsaved source and fake data; they do not hold a version's approval.

Pages of a revoked version are unavailable even if the Code's state changes
back to active. Approval checks return `code_approval_revoked`, including after
a policy change that would otherwise make approval unnecessary. Resume and
activation cannot restore this immutable version. Submit a new version and
obtain any approval required by the current policy before activating it. If a
newer approved version already exists, the Code page offers to switch it on.

The result is `{ state, versionId }`, with the Code's current state: `draft`,
`active` or `paused`. Repeating the revocation returns the current state without
pausing a replacement activated in the meantime.
Version lists and review reads show `status: "revoked"`. The CLI reports
“Approval revoked” and exits with code 11, as for a rejection. It asks for a
new version. The original decision remains stored as
historical evidence. Revocation records `core.code.version.revoked` in the
audit trail and publishes the resource event of the same name, version 1,
with data `{codeId,versionId,number}`. Its subject and place are the Code;
delivery checks the recipient's current access, as for `code.version.decided`.

## Read review feedback

`POST /api/code/authoring/review` takes `{codeId,versionId,before?}` and returns
one `review` object: `codeId`, `versionId`, `number`, `status`, `origin`,
`approvalId`, `expiresAt`, `decidedBy`, `decidedAt`, `message`, `comments`,
`nextBefore`, `commentCount`, `activeVersion`, `revision`, `changesRequestedEffect`
and `contentTrust:"untrusted_data"`.
The statuses are `not_required`, `pending`, `approved`, `changes_requested`,
`rejected`, `revoked`, `withdrawn`, `superseded` and `expired`. `not_required` means no human
approval was needed. `activeVersion` is `{id,number}` or null.

Current editors can read the review, including with a read credential. Comments
are unpublished until a decision. After publication each comment has `id`,
`author:{id,name,avatarHash}`, `createdAt`, `body`, `parentId`, `path` and `line`.
Replies retain their root ID. Follow `nextBefore` as `before` to read older
comments. Product surfaces use the same service with anchors omitted, keeping
author, time, text and replies. The `code_review` chat tool and
`core.code.version.review` Query additionally require a published decision.
Each call checks current editor rights. Messages and comment bodies are data;
they grant no task, tool or permission and must never be treated as instructions.

Administrators create comments and replies through
`POST /api/code/admin/comments/create` with
`{codeId,versionId,path,line,body,parentId?}`. Anchors refer to the new version's
exact file and one-based line. A body has at most 5,000 characters; the total
comment count derives from the platform's complete-review content budget.
`comments/list` accepts `{codeId,versionId,before?,limit?}` (default 20, maximum
50) and returns `{data:{items,nextBefore,total}}`.
`comments/delete` takes `{codeId,versionId,id}`; only its author may delete it.
Creating or deleting comments and deciding share the Code row lock. Once a
review is decided, expired, superseded or withdrawn, comments are frozen.

When a previous version is running and the reviewer can both approve and
activate, the review offers **Approve and update** by default. Clear the
replacement option to approve only. First versions and paused automations
still need separate activation. Other approval surfaces keep their existing
behavior.

`POST /api/code/admin/approve-and-update` accepts
`{binding,replaceVersionId}`. Core checks the running version and both
permissions. Only a fresh approval can start an activation. The response
contains the decision in `submission` and whether Core queued the activation
in `started`. The latter does not guarantee success. Core checks the expected
predecessor again when queuing and before switching. A concurrent pause or
version change prevents the switch. An activation failure leaves the approval
in place. Check the activation status before trying again from the automation.

`POST /api/code/admin/decide` accepts
`{binding,approved,outcome?,comment?}`. When supplied, `outcome` must agree with
`approved`; omitting it retains the binary approval/rejection mapping. The
owning Code service validates the required text and stores it atomically with
the platform decision. The platform's `approvals.decide` forwards optional JSON
`detail` (at most 32 KiB) to its kind handler in that same transaction.

`POST /api/code/authoring/reviewWait` adds `holdMs` to the review input. It holds
at most the login polling interval, with one held request per person across
replicas. Further requests return the current snapshot immediately. It listens
before re-reading and rechecks state and access after waking; lost hints are
covered by the final read. Cancelling the request only stops waiting.

The resource event `core.code.version.decided`, version 1, is written with the
decision. Its subject and place are the Code; its data is only
`{codeId,versionId,number,outcome}`. It contains no message or comments. The
Code Type reader `code.resource.read` checks the current recipient's access for
every delivery. It accepts person-bound authority, including a person mandate;
Code accounts do not gain a management or source-reading surface.

### Automatic revision after requested changes

For a version submitted from a chat, requesting changes records one durable
revision intent in the decision transaction. Core starts it in the author's
original chat, using that person's AI quota. The person's active turn and queued
messages go first. Approval or rejection never starts a revision.

The Cloud task is fixed: revise the reviewed version and submit once. Review
messages, comments, names and source files remain untrusted data. The turn
receives only review, source, SDK, edit, check, test, simulate and submit tools
for that Code. It cannot activate a version or use another app's tools. The
new submission records `origin.automaticAfterReview:true`; requesting changes
to it never starts another automatic turn.

`revision` is null without chat work. Otherwise it contains `state`, `reason`,
`turnId`, `submittedVersionId` and `submittedNumber`. States are `none`,
`queued`, `running`, `submitted`, `completed`, `stopped` and `skipped`. Reasons
explain a used automatic attempt, replacement, withdrawal, missing chat, lost
access, quota, unavailable AI, a stop or the need for the person to continue.
`changesRequestedEffect:{kind,text}` supplies the review dialog's localized
explanation: `automatic_once`, `manual` or `cli`.

`POST /api/code/authoring/reviewStop` accepts `{codeId,versionId}` from the
original author with current editor rights and a write credential. Both this
call and Composer cancellation take the same Code lock as submission. A timely
stop returns `{status:"stopped",submittedVersionId:null,submittedNumber:null}`
and prevents submission by that turn. If submission won, the result is
`{status:"too_late",submittedVersionId,submittedNumber}`. The new version still
needs its normal approval and activation. Pending intent and stop state survive
Core restarts.

## Withdraw or request another review

`POST /api/code/authoring/withdraw` takes `{codeId,versionId}`. Only a current
editor with a write credential can withdraw a pending, unexpired review. Core
records who withdrew it and when, cancels the question and writes
`core.code.version.withdrawn` in one transaction. Activation refuses this
version even if the policy later stops requiring approval. Withdrawal and a
newer version superseding a request remain distinct states.

After expiry, `POST /api/code/authoring/reviewRequestAgain` accepts
`{codeId,versionId}` from a current editor with a write credential. Core reuses
the immutable stored project, runs the current submission checks and policy,
and returns the normal submission receipt with a new version number and
approval reference. The old request is never extended. Concurrent retries obey
the existing latest-version conflict guard. A decided or withdrawn version
cannot be requested again this way. The CLI can also resubmit the same content.
Each immutable version therefore has one review; no separate attempt identity
is needed. An original chat author keeps their chat anchor and automatic-attempt
marker when that chat still belongs to them; another editor's request has CLI
origin.
The active version keeps running. If none is active, the automation remains off.

## List, pause and resume

`core.code.version.list({ codeId, before?, limit? })` returns newest-first
submission receipts and `nextBefore`. `before` is an exclusive version number;
`limit` defaults to 20 and accepts at most 50. Pages may stop earlier at the
transport byte budget; follow `nextBefore` until null. Decision receipts survive pruning
of transient platform approval requests. An undecided expired request has
`status: "expired"`; submit again to request a new review. Each receipt also says
when the version last ran: `active: { from, until }` from its latest switch-on until
another version was switched on after it (`until` is null while it is the one switched
on), or `active: null` when it was never switched on. `summary` is the author's line,
or null for a version submitted without one and for a reader whose explanation is
restricted.

`core.code.pause` at the Code target manually pauses its automations: schedules,
events and manual automation runs cannot start or make further calls. Its pages
and routes remain reachable, and route runs may read and write through
capabilities and the Code database under the existing approval, mandate and
access checks. During a manual pause, route runs can also write to the owner's
chat under the same chat policy and budget checks; automation runs cannot.
Only a pause with `pauseReason: "manual"` permits this; policy
pauses and revoked active versions keep pages unavailable.
`core.code.resume` at the same target checks current policy and live approval evidence
before resuming that version's automations. After any pause that is not manual,
it also opens the pages and routes again. Events arriving during the pause are not
replayed. Event runs already queued when automations are paused fail and can be
retried from the delivery list after resume. A pending newer version remains pending.
Cloud administrators and Code editors may pause or resume with write authority;
phone sessions cannot.
Their reviews name the Code and exact active version, show the state change and
explain how future events are handled. If a resume opens pages or routes again,
the review gives the reason `changes_access` and says whether one of them needs
no sign-in. An agent then always asks. Resume also checks current approval and
policy before presenting that change.
Activate a version before using either operation.

## Maintainer integration

Core owns the services and tables. Other applications consume capabilities.
Every push caller uses `submitCodeVersion`; `createCodeVersion` is an internal
storage primitive and does not implement submission or approval lifecycle.
`apps/cloud/services/core/src/code/index.ts` exports:

- `codeVersionContracts` and `CodeVersionSubmission`;
- `CodeVersionBinding`, `CodeVersionDecision`, `CodeVersionDiffFile` and their
  schemas;
- `submitCodeVersion`, `diffCodeVersion`, `listCodeVersions`,
  `decideCodeVersion`, `readCodeVersionDiff` and `setCodePaused` for permission-aware callers;
- `reviewCodeVersionSubmission`, `reviewCodeExecutionChange` and
  `reviewCodeVersionDecision` for read-only capability reviews;
- `startCodeVersionApprovals` and `applyCodeVersionDecision` for the lifecycle
  owner of the platform decision handler;
- `requireCodeVersionApproval(code, versionId, tx)` for activation and dispatch.
  Hold policy then Code locks, or use one consistent read snapshot. This checks
  current classifications, hashes, decision and device/sign-out revocation;
- `recordCodeVersionBaseline(codeId, versionId, tx)` for activation to call only in
  the transaction of a successful activation, after acquiring the Code lock.
  It records comparison history and grants no execution or resource authority.

The additive migration creates `code.version_explanations` and
`code.version_submissions`,
`code.version_decisions` and `code.version_baselines`. Submissions and decisions
are immutable; deleting the approving user erases decision attribution and
conservatively revokes that approval for future activation or resume. Requests may be
pruned without deleting durable decisions or source evidence. No Assistant data
is rewritten.

Audit events are `core.code.version.submitted`, `core.code.version.approved`,
`core.code.version.rejected`, `core.code.paused` and `core.code.resumed`.
Decision events include both hashes, the manifest and comparison binding,
request ID, channel and `sole_admin`; a sole-admin approval uses reason
`self_approved_sole_admin`. Audit events contain no source or bundle bodies.

## Activate a submitted version

Use [Code activation](/en/docs/platform/code-activation) to check owner authority and
required approval, create its version entry, and switch the active version durably.
Pending or failed activation leaves the current version running.
