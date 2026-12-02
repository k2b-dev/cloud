---
title: Code policy
navTitle: Code policy
section: Platform services
order: 569
description: Set classification rules for Code, preview affected versions and understand policy pauses.
tags: [code, administration, policy, permissions]
updated: 2026-11-15
---

# Code policy

Cloud administrators control whether Code classifications run automatically,
need a Cloud administrator's version approval, or never run. A policy never
grants access to an application or resource. Activation and every capability
call must still satisfy their own access checks.

## Choose a table

The values are `automatic` (**Automatisch**), `admin` (**Admin gibt frei**) and
`never` (**Nie**). Core starts with the **Admin** preset:

| Classification | Row | Admin preset |
| --- | --- | --- |
| Queries | `read` | Automatic |
| Silent Actions for the person | `silent_you` | Automatic |
| Silent draft Actions | `silent_draft` | Automatic |
| Silent Actions visible to others | `silent_shared` | Admin approval |
| Sends | `ask_sends` | Never |
| Deletes | `ask_deletes` | Never |
| Cannot undo | `ask_cannot_undo` | Never |
| Involves people | `ask_involves_people` | Never |
| Changes access | `ask_changes_access` | Never |
| Keeps working | `ask_keeps_working` | Never |
| Sensitive | `ask_sensitive` | Never |
| App asks | `ask_app_asks` | Never |
| AI use | `ai` | Admin approval |
| Bounded AI in the person’s own chat | `ai_chat_you` | Automatic |
| External requests and public endpoints | `internet` | Admin approval |
| Pages reachable without sign-in | `public_routes` | Admin approval |
| Pages that show the owner's data to every member | `owner_data` | Admin approval |
| Pages that run their own scripts | `page_scripts` | Admin approval |

**Off** (`off`, **Aus**) sets every row to `never`. **Open** (`open`, **Offen**)
sets every eligible row to `automatic`. Applying a preset replaces group overrides too.
Editing individual rows produces a `custom` table.

Every `ask_*` row is fixed at **Never**, including group overrides. The editor
shows “In diesem Release läuft das nicht unbeaufsichtigt.” instead of a choice.
Stored `automatic` or `admin` values for these rows normalize to `never` during
migration and whenever the table is read or saved. Other rows retain their
values. **Open** also leaves asking rows at `never`. Existing active versions
that declare an asking row are visibly paused by migration. A normalization
records a new policy revision and timestamp, with no human updater. Submitting or
activating such a version returns `code_unattended_forbidden`; sending keeps
`code_sends_not_yet`. No administrator approval can remove this release limit.
Remove the asking calls and switch on a new version to resume.

The classification follows the declared Action policy; an Action without one
uses `ask_app_asks`. Separate execution restrictions still apply. In particular,
the Open preset does not enable unattended sending in Phase 1 or allow an
Action that declares `code: false`.

## AI in a personal chat

The checker, submitted manifest and SDK index classify `core.ai.chat.send` as
`ai_chat_you`. `core.ai.generate` and `core.ai.decide` use `ai`; chat reads use
`read`, and creating a chat uses `silent_you`.

The chat worker rechecks the current policy and the **executed model** before
inference. Only a positive input or output reference price qualifies for
`ai_chat_you`. A missing price or two zero prices stop the turn before version
approval: without a positive reference price, Code cannot enforce its daily
budget. The chat reports `host_rejected` with a localized reason naming the
automation and model. An administrator can configure the model's reference
price; ordinary AI approval does not bypass this requirement. Model names and
requested model classes grant no exception.

The model's **Prices** section explains this restriction for missing and zero
prices. The chat directs the person to ask an administrator to enter the price
in model management. Administrators also receive a link there; other viewers
see the explanation without the administration link.

A priced turn must have a known context window. At start, Cloud atomically
reserves the turn's maximum against both the Code and owner's remaining daily
allowance, using the executed profile's prices: 192,000 input tokens plus one
32,000-token call for the last round's estimation margin, and 12,000 output
tokens. Each call may return at most 4,096 output tokens, and reasoning tokens
share that ceiling. Compaction and attributed tool inference share the same
call allocation and reservation. Nested inference may use only the reserved
model and output ceiling; another model fails before dispatch. If the full
maximum does not fit, the turn fails before inference. The person's configured
AI allowance also applies. The default daily limit of 1 USD per Code and per
owner is hard: at 2.50/10 USD per million tokens a turn reserves 0.68 USD, so a
second turn still starts after a typical briefing that cost 0.28 USD.

Worker retries and approval resumptions reuse the reservation. A changed price,
profile or output ceiling stops a resumed turn instead of enlarging its budget.
At terminal completion, Cloud books measured cost and releases the remainder
on the original admission day. Unknown or estimated priced usage retains the reservation.
A sweep recovers missed finalization after a worker crash. Deleting a chat,
Code or run does not restore a day's spend.

Existing installations receive `ai_chat_you` with their existing default `ai`
requirement: `admin` stays `admin`, `never` stays `never`, and `automatic` stays
`automatic`. Group overrides requiring approval or forbidding AI are copied to
the new row. The off preset remains forbidden. Existing `ai_chat_you` rules are
preserved on restart. Operators can then edit the row through the normal policy
settings.

## Pages with the owner's data

A route with `{ audience: "owner-data" }` shows what the Code read with its
owner's rights to every member who opens it. A version with such a route
carries `owner_data`; a public one carries `public_routes` as well. The
Admin preset requires approval, Open runs it automatically and Off forbids it.
Existing installations receive `owner_data` from their stored preset: Off
stays `never`, Open becomes `automatic`, and Admin or a custom table becomes
`admin`. Existing `owner_data` rules are preserved on restart.

## Pages with their own scripts

A route with `{ scripts: true }` lets its pages run their own JavaScript in
the sealed frame. A version with such a route carries `page_scripts`.
Approved scripts can send data out: browsers do not yet enforce the frame's
`webrtc 'block'`, so a script may reach another server through a peer
connection, even though Cloud removes peer connections and nested frames before
the page's scripts run. Requests through Cloud still reach only the Code's own
routes, as the viewer. The Admin preset requires approval, Open runs it
automatically and Off forbids it.
Without the row, the page is HTML and CSS: links and forms work, its scripts and
event handlers do not run. Existing installations receive `page_scripts` from
their stored preset as for `owner_data`. A page with approved scripts says
**Own scripts** in its label outside the frame.

## Resolve groups

Personal Code uses its owner's current memberships, including local parent
groups. For each row, Core applies these rules in order:

1. A default of `never` vetoes every group override.
2. Any applicable group value of `never` vetoes all other rules.
3. A subgroup's explicit rule replaces its ancestor's rule.
4. Unrelated groups, groups in a cycle and groups from different providers are
   peers. The stricter value wins: `never`, then `admin`, then `automatic`.
5. Without a group rule, use the default.

Specificity follows ancestry, rather than the number of levels in a tree.
Ancestry stays inside one identity provider. FreeIPA effective memberships are
resolved by name against current group UUIDs. Policy deliberately treats FreeIPA groups as peers, even when identity data
contains IPA hierarchy edges. They have the same policy rank as local groups.
Only accounts whose current provider is FreeIPA receive FreeIPA group rules.
Retained IPA memberships do not apply after an account switches to local.

Resource and application Code use the default rows. Their version author's
applicable `never` rules also veto execution. Other author group overrides do
not replace the default. A group's automatic rule therefore cannot loosen the
installation policy for shared resource Code. If the author is deleted, its
attribution becomes null and policy uses the default without author group
rules. Resource Code continues under its own identity, as required by its
owner lifecycle.

## Read, preview and save

These capabilities use the standard Core capability transport:

| Capability | Who | Input and result |
| --- | --- | --- |
| `core.code.policy.read` | People | `{}` returns `{ policy }`; ordinary people receive defaults and their applicable group rules, Cloud administrators receive the whole table |
| `core.code.policy.effective` | People; administrators for other views | Optional `owner` and resource/app `authorId`; returns `{ revision, rows }` with each resolved value, source and group UUIDs |
| `core.code.policy.preview` | Cloud administrators | `revision`, complete `definition`, optional `cursor`, `limit`; returns the exact `total` pause count, an `items` page and `nextCursor` |
| `core.code.policy.update` | Cloud administration authority | `revision` and complete `definition`; returns `{ policy, pauseJobId }` |

A policy contains `revision`, `definition`, `updatedBy` and `updatedAt`.
A definition contains `preset` and `rules`; each rule is
`{ groupId: string | null, row, value }`. A null group is the default. Supply
exactly one default for every row. Omit a group row to inherit; duplicate rules
and unknown groups are rejected. Stored historical preset values remain readable if a later release changes
a preset. An absent stored default resolves to `never`; administrators can
repair it by saving a complete replacement. Reads never rewrite a stored table.

The complete table accepts at most 200 rules
so it fits the capability input budget.

Read the latest revision, preview the complete proposed table, then update
with that revision. A stale preview or save returns `CONFLICT`; reread and
review the draft against the new table. A failed save leaves both the policy
and pause queue unchanged. Phone sessions and credentials without full Cloud
administration authority cannot update policy. The update Action requires
review and cannot be called by Code.

Preview checks active versions against their used rows and existing approval
coverage. It counts only rows that become stricter and either become `never`
or require an approval the version lacks. A looser table pauses nothing.
`total` counts every affected active Code in one database snapshot; `items` returns
at most `limit` affected Codes (default 20, maximum 50). `nextCursor` is the
last returned affected Code when another affected item remains. Follow it
until null. The scan retains only one candidate batch, the result page and at
most 50 membership snapshots.

## Recognize a policy pause

A policy pause stops all execution, including pages and routes. It differs
from a manual automation pause, which keeps pages reachable under the same
approval and access checks. See [pause and resume](/en/docs/platform/code-versions#list-pause-and-resume).

Saving atomically commits the new table, its revision and a durable pause
job. Core scans at most 50 active versions per transaction, including versions
whose automations were manually paused. A policy pause replaces a manual pause
and closes the pages as well. It records
`state: "paused"`, `pauseReason: "policy_changed"`, `pauseRows` and
`pausePolicyRevision` on affected Code. The existing Code read and list Queries
include those fields. A used row of `never` pauses even an approved version;
a newly required admin approval preserves versions already covered for that row.

The worker rereads the current policy, active version and approval coverage.
If a newer policy or version permits the Code, a pending older job does not
pause it. A failed batch remains in the outbox with retry information and
retries with backoff. Relaxing a table does not resume paused Code. Activation
and resume must recheck the current policy and approval.

The pause worker makes the restriction visible. The dispatcher must enforce
the current policy on every call, including before the worker reaches a Code.
An already accepted effect can finish; later calls need a fresh check.

## Maintainer contracts

Core modules import the policy exports from `packages/core/src/code/index.ts`.
Other applications use the capabilities rather than Core imports or tables.

- `CodePolicyRow`, `CodePolicyValue`, `CodePolicyRule`, `CodePolicyDefinition`
  and `CodePolicy` define the shared policy vocabulary.
- `CODE_POLICY_ROWS`, `codePolicyPreset`, `codePolicyRow` and
  `codePolicyContracts` provide classifications, presets and transport schemas.
- `effective(row, owner, definition, groups)` resolves one row, with
  `CodePolicyGroups` containing memberships and transitive ancestry. Use
  `readCodePolicyGroups` to read current memberships from Postgres, rather than
  a cached user object.
- `readCodePolicySnapshot(db)` reads authoritative policy without a cache.
  Dispatch and activation must read it, current groups and approval in the same
  transaction snapshot. When taking locks, lock `code.policy` before Code rows.
- Checked version manifests include a unique `policyRows: CodePolicyRow[]` list, validated by
  `CodePolicyManifestSchema`. The list covers every used classification,
  including AI and external requests. Missing or invalid rows are evaluated
  conservatively against all classifications during a tightening, with
  `pauseReason: "policy_rows_unavailable"` when paused.
- C8 writes `replaceCodePolicyCoverage(versionId, rows, tx)` in the same
  transaction as its verified Cloud-admin approval decision. The version ID
  binds coverage to immutable source, bundle and manifest. The helper locks the owning Code; lock the policy first
  when approval also reads policy. Remove coverage on rejection or
  revocation. This storage helper supplies no approval or execution authority.
- `CODE_SETTINGS` and `codeSettings` register and read storage and execution
  budgets. The execution host enforces the runtime settings described in
  [Code operations](/en/docs/operations/code-policy).

`CODE_TABLES` names the policy tables alongside the data tables.
Core owns `code.policy`, `code.policy_rules`, `code.policy_coverage` and
`code.policy_pause_outbox`. Policy updates record `core.code.policy.updated`
with old/new revisions, presets, the complete changed-rule dictionary, an
expected pause count and pause job ID in the same transaction. Each applied
batch records `core.code.policy.pauses_applied` with the actual pause count.
