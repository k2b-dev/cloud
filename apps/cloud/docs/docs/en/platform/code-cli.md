---
title: Develop Code with cld
navTitle: Code CLI
section: Platform services
order: 969
description: Pull, check, test and submit Code from local ID-based project folders.
tags: [code, cli, sdk, versions]
updated: 2026-11-09
---

# Develop Code with cld

The Core `code` CLI module turns local source into checked, immutable Code
versions. Install it with `cld plugins install code`; run `cld code reference`
for the bundled command reference. Check, test and simulation use the shared
runner pool. User source never runs in the CLI or Core process.

## Create and inspect a local project

```sh
cld code init grids/werkstatt
cld code init 'mail/Customer service' --title 'Mailbox automations'
cld code init --title 'Invoices' --owner-type example.box --owner-id box_1234 --out ./code
cld code sdk pull ./code/example/box_1234
cld code check ./code/example/box_1234
```

Use `cld code init <app>/<owner>` when the application supports short owner
references. Grids accepts a base ID or its exact name; Mail accepts a mailbox's
short ID, UUID or exact name. An authorized exact ID match takes precedence
over a matching name. UUIDs accept either letter case; both apps compare names
without regard to case. Quote the
whole reference when it contains spaces. These are resource owners;
`--app <id>` still selects an application owner.

The lookup includes only resources you currently manage. A missing match
fails; an ambiguous match lists authorized candidates with their types, IDs
and commands such as `cld code init grids/<base-id>`. Retry with the matching
ID command, or use `--owner-type` and `--owner-id` to select one explicitly.
An incomplete answer never counts as a unique match. Applications without
lookup support require those explicit flags.

The Grids Automationen empty state uses the base's ID in its command when
another base in the reader's visible base list has the same name, ignoring case.

For a short reference, `--title` defaults to “Code of <owner title>” in the CLI
language, limited to 200 characters. Other forms still require `--title`.
Do not combine a short reference with owner flags. Resolution creates nothing;
the CLI checks the resolved resource's local folder before creating Code,
and creation checks current owner administration again.

The read-only `POST /api/code/authoring/ownerResolve` accepts
`{ appId, reference }` and returns `{ version: 1, owner, title }` for a unique
resource. It uses the authenticated person's authority and read credential
scope; `POST /api/code/authoring/init` keeps its existing explicit-owner input
and write requirement.

Resource- and app-owned Code starts with a `code.tsx` page built from SDK
components. The generated TypeScript configuration uses the SDK’s `jsx` factory;
see [Return a page](/en/docs/platform/code-sdk#return-a-page).

The default owner is the current person. Personal Code starts with a schedule
in `code.ts`; it can add routes open to every signed-in person. Handlers
restrict access through `c.user`; public routes also admit visitors. `--owner-type` and `--owner-id`
select a resource; `--app` selects an application owner. Creating resource or
application Code requires administration of that owner. For a resource owner,
the application must also declare its local type in `code.owners`; otherwise `init` refuses the
request before creating Code or its account. Editing and checking
requires Code editor access and a write credential. Pull and diff require read
access.

Project folders use resource IDs. Titles and owners belong in `code.json`:

```text
code/
  me/c_1234/                  code.json  code.ts  test/
  example/box_1234/           code.json  code.tsx test/
                             sdk/       tsconfig.json
```

`code.json` has version 1, `codeId`, `title`, `owner`, `entry` and nullable
`baseVersionId`. Project commands accept the project directory or a file inside it;
omitting the path searches upward from the current directory for `code.json`.
Folder names never derive from titles or addresses. Linked filesystem paths
are refused. Source collection excludes generated `sdk`, `test`, dependencies,
build output at the project root, and hidden folders. Nested TypeScript
source directories such as `lib/test/` remain source. The checker accepts
`.ts` and `.tsx` source files and the optional root `README.md` summary.

`sdk pull` refreshes the generated SDK and TypeScript configuration. Code may
import `@sdk`, its own source files, and the platform's
[stdlib entries](/en/docs/platform/code-sdk#standard-library). The binding check uses current server SDK metadata,
even when local generated files are stale.

## Read the operation list

Check reports each operation, target handle, authorized target title when
available, and one-based source location as review evidence. New or existing
compares against the running version’s manifest, not against current shares.
It reads no target manager list. Dynamic handles are allowed; the list grants
no access and does not bind runtime calls. The target checks the subject’s
current rights per call.

Routes, TSX pages, named schedules and hand starts are supported. Webhook
registrations remain unavailable. Lasting Code can use its own lazy
[database](/en/docs/platform/code-sdk#database) through `db` from `@sdk`.
Check output records database use. `cld code show <code>` shows storage used
and its current limit, without creating the database. SQLite export through
`cld` is not available yet.

Human check and run output uses each automation's reviewed title followed by
its identifier in parentheses. Without a title, it shows the identifier. JSON
keeps `entrypoint` unchanged and adds the optional `title`; pass the identifier
to `cld code run`.

## Test with fixed fixtures

```sh
cld code test ./code/example/box_1234 --json
cld code simulate ./code/example/box_1234 --fixture test/monday.json --trace --json
```

Tests read declarative `test/*.json`, including nested directories.
[Code test kit](/en/docs/platform/test-code) defines `now`, `seed`, fake
capability replies and expected results. Simulation accepts exactly one
invocation. Neither command receives production access. A failed fixture,
check, assertion or runner request exits 1 and leaves an explicit result.

## Save without overwriting another author

```sh
cld code pull c_1234 --out ./fresh-code
cld code submit ./fresh-code/example/box_1234 --json
cld code diff ./fresh-code/example/box_1234 --json
```

If init creates remote Code but cannot write locally, its error includes
`details.config` and the Code ID. Use that ID with pull into a new directory.

Pull creates a new folder and downloads the latest saved version's exact
source and base. It refuses an existing folder. For an update, pull into a
new root and reconcile your local changes there.

Push and submit also send `test/**/*.json`; Core runs them once and shows the
result to reviewers. Push and submit use the same [version submission](/en/docs/platform/code-versions)
service: check the source, save an immutable version, and request any required
Cloud-admin approval. The active version keeps running. Both send the local
`baseVersionId`; a successful save advances that field in `code.json`.
`--base-version-id <UUID|null>` supplies an explicit base and cannot force an
overwrite. `--summary <text>` adds one line of at most 120 characters on what the
version changes; the Code page shows it beside the version. The new version uses
each [secret's](/en/docs/platform/code-secrets) current destination.

The JSON result also supplies `nextStep: { next, who }`, using the same live
approval check as the version card. `admin_approval` means a `cloud_admin`
must approve first. `switch_on` names the `personal_owner` or `owner_manager`
who can activate it. `revise` asks a `code_editor` to revise the version;
`check_status` asks an editor to read the live card because the follow-up
check was unavailable. That still means the version was saved: do not
resubmit it. Older responses may omit `nextStep`; read the live card then.
Gustav explains that returned step in plain words, without source code,
file names or diagnostic codes.

A concurrent save returns `code_version_conflict`, “Neuere Version vorhanden”
in German, and the complete difference. The failed command leaves local files
and base unchanged. JSON contains the latest version ID and all diff rows in
`error.details`. Pull into a fresh directory, reconcile, and retry against the
newly pulled base.

Diff compares a saved version with its recorded approval baseline, including
unchanged lines and files. Its default is the project's base version;
`--version <UUID>` selects another saved version.

## Activate or start a schedule

```sh
cld code activate ./code/example/box_1234
cld code activate ./code/example/box_1234 --activation-id 11111111-1111-4111-8111-111111111111 --yes --json
cld code run monday ./code/example/box_1234 --key monday-manual-1 --json
```

Activation requires an approved saved version, current owner administration, and a normal person's session or personal OAuth credential.
Phone sessions, API keys and machine identities are refused by Core. The CLI
also refuses activation when its host reports CI. CI can check, test and submit
with its granted credential; keep personal interactive credentials out of CI.

In a terminal, `activate` explains the version and whether it runs as the person
or its service account, then asks `Einschalten? [j/N]` (`Switch on? [y/N]`) once.
Anything but yes changes nothing and exits 1. It never lists or grants target
rights. It waits a bounded time for the version switch; if Core is still working,
it prints the activation ID to check again.

Without a terminal, scripts and `--json` require `--yes` and `--activation-id`,
return the receipt immediately, and never wait. `--yes` skips only the question;
Core still checks the owner, credential and required version approval. Personal
Code requires its owner's browser session.

`--version` overrides the project's base version. Reuse `--activation-id`
after a lost response. The returned [activation receipt](/en/docs/platform/code-activation)
may still be pending or waiting; it does not assert that the new version is
already active. Terminal failed/cancelled receipts exit 1.

Run starts the named schedule on the active version. Reuse `--key` only to
retry the same start. A new intentional run needs a new key. The receipt
contains the queued run ID and whether it was a duplicate; read the
[run state](/en/docs/platform/code-runs) for its final outcome.

## Pull the instance's resource Code and inspect status

```sh
cld code pull --all --out ./instance-code --json
cld code status ./instance-code --json
```

`pull` requires editor rights on the automation, including for Cloud
administrators. `show` returns metadata and grants no source access. Source
comparisons require the same editor right.

`pull --all` requires a Cloud administrator and downloads resource-owned
Code that this person may edit, through the same source reader as a single pull.
It skips Code for which the administrator has only reader visibility. Personal and
application-owned Code are excluded. Resource folders use short IDs, for
example `mail/box_1234`; titles and owners remain in `code.json`. If an ID
cannot be used as a filesystem segment or two resource types share the same
short ID, pull uses `mail/@<code-id>` for that Code. Existing checkouts are
never overwritten. Pull never
activates Code. It refuses existing project folders. If a later project fails,
earlier folders remain: inspect them and retry into a new root.

Status discovers every `code.json` below the selected root, or finds the
surrounding project from a source path. Without a path, it uses the current
project when present; otherwise it scans `./code`, matching pull's default. It compares local source with its saved base and reports the latest
server version, approval receipt, active version, execution state, pause reason,
and whether a newer server base exists. An empty root returns an empty list;
a missing default `./code` also returns an empty list.
Duplicate local Code IDs, linked paths, unavailable Code, and unreadable files
fail visibly. Status does not update files or advance local bases.

## Inspect runs and pause automations

```sh
cld code runs ./code/example/box_1234 --limit 20 --json
cld code runs ./code/example/box_1234 --run 11111111-1111-4111-8111-111111111111 --json
cld code pause ./code/example/box_1234 --yes --json
cld code resume ./code/example/box_1234 --yes --json
```

Run lists return metadata and `nextCursor`; pass it as `--cursor` to continue.
A single run returns metadata and an ordered call page. Pass
`contents.nextCursor` as `--call-cursor` to continue its call list. Each page
contains at most one call. Readers receive `contents: null`; editors can also
read inputs, outputs, calls and results. Large values have chunk flags; use
`--content input|output|call|result`, `--ordinal` for call/result, and `--offset`
from `contents.content.nextOffset` to continue the text. See
[Code runs](/en/docs/platform/code-runs) for call states and uncertain outcomes.

Pause and resume require `--yes` and the same execution-editor authority as
the Code surface. Phone sessions cannot change execution authority. A version
must already be active; resume rechecks its approval and is refused in CI.
Manual pause stops automations. Pages and routes remain reachable and may
read and write under the existing checks. Policy pauses and revoked versions
still stop pages. Missed events are not replayed. Pending newer versions remain pending.

## Read and replace policy

```sh
cld code policy read --json
cld code policy effective --json
cld code policy preview --revision 3 --preset admin --json
cld code policy update --revision 3 --preset admin --yes --json
```

Read returns the visible policy and its revision. Effective resolves the
current person's rules; `--owner owner.json` selects an owner and
`--author-id <UUID>` selects a resource/app version author. Other owners require
Cloud administration. Preview and update also require Cloud administration.
Update requires a full administrative credential; phone sessions are refused.

Use exactly one of `--preset off|admin|open` or `--from <file|->` for preview
and update. A file contains the complete `{preset,rules}` definition, including
all defaults and group overrides. Presets replace the whole table. Preview
pages affected Code with `--cursor` and `--limit`. Update returns the new policy
and a durable pause-job receipt; affected running Code may be paused later.

Always pass the revision read before editing. If preview or update returns
`CONFLICT`, read again, reconcile the definition and preview again. The CLI
never silently reads a newer revision or retries a stale write.

## Write secrets privately

Secret commands require Code editor access. Values are write-only and never
appear in list, set or delete responses. Keep values out of command arguments,
source files and version control. Put the value in a private file or pipe it
through stdin:

```sh
cld code secret set BANK_TOKEN ./code/example/box_1234 --from /private/bank-token --binding bank-binding.json --binding-revision null --json
# Or pipe a private secret source into the same command with --from -.
cld code secret list ./code/example/box_1234 --json
cld code secret delete BANK_TOKEN ./code/example/box_1234 --binding-revision 11111111-1111-4111-8111-111111111111 --yes --json
```

A new name requires `--binding` with a destination definition:

```json
{"origin":"https://bank.example","pathPrefix":"/api","headers":["authorization"]}
```

For an existing name, pass its current `binding_revision` from list/set as
`--binding-revision <UUID>`. Omit `--binding` to retain the destination.
Changed destinations create a new immutable binding revision and require a
new version submission. Replacing a value applies immediately to all versions
using that name. One final newline from file/stdin is removed; other bytes
are preserved. Values must satisfy the server's printable ASCII contract. Selected input files
may be symlinks, including mounted secret files. Use `--from -` for pipes.

List returns names, destinations, binding revisions and `configured`, with
`nextCursor` for `--cursor`; `--limit` accepts 1–20. Delete requires `--yes`
and the current binding revision. It removes the value for every version and
retains binding evidence. A stale binding revision fails; read metadata and
reconcile before retrying. No command reads a secret value.

## JSON and exit codes

Every command supports `--json` (one value) and `--jsonl` (one compact value).
Exit 0 means it completed the requested operation; 1 means failure, including
failed checks, tests and simulations. A successful activation/start command
returns a durable receipt, not completion of background work.

| Commands | Stable success value |
| --- | --- |
| init, pull | `{version:1, config, files}` |
| sdk pull | `{version:1, files}` |
| check | `{version:1, result, manifest, permissions}` |
| test, simulate | C17 `{version:1, mode, ok, error, diagnostics, cases, trace?}` |
| submit | `{version:1, submission, runningVersion?, nextStep?}` (`runningVersion`: the version that keeps running, or null when none runs; absent when it could not be read; `nextStep`: the required human step and role) |
| diff | `{version:1, diff}` |
| activate | `{version:1, activation}` |
| run | `{version:1, run:{runId, duplicate}}` |
| pull --all | `{version:1, items:[{version:1,config,files}], nextCursor:null}` |
| status | `{version:1, items:[{code,permission,baseVersionId,baseCurrent,modified,latest}]}` |
| runs | `{version:1, items, nextCursor}` |
| runs --run | `{version:1, run, contents}` |
| pause, resume | `{version:1, state}` |
| policy read | `{version:1, policy}` |
| policy effective | `{version:1, revision, rows}` |
| policy preview | `{version:1, revision, total, items, nextCursor}` |
| policy update | `{version:1, policy, pauseJobId}` |
| secret set | `{version:1, secret}` (metadata only) |
| secret list | `{version:1, items, nextCursor}` (metadata only) |
| secret delete | `{version:1, deleted}` |

Check embeds `CodeCheckResultSchema`; `manifest` is complete C8 submission
evidence or null on failure. Permission rows carry operation, target, nullable
title/typeTitle, own, file, line, optional `entrypoints`
(the schedules whose handler makes the call) and new/existing status.
Test and simulation reuse `CodeTestResultSchema` unchanged. Output adds no elapsed times, process
IDs or local absolute paths. Stateful operations return durable IDs and times.
JSON keys and enum values remain untranslated.

Executed-command failures use
`{version:1,error:{code,message,details}}`. Conflicts retain all C8 evidence;
other details may be null. Help and failures before module loading use the
shared CLI host contract. A busy/unavailable runner fails visibly; retry when
capacity returns. HTTP work is bounded by the platform's 240-second request
budget and cancelled on disconnect.

Core defines these schemas once in `code/authoring-contracts.ts`:
`codeAuthoringContracts`, `CodeProjectSchema`, `CodeAuthoringErrorSchema`,
`CodeAuthoringPermissionSchema`, and `CodeAuthoringConflictSchema`, with
`CodeAuthoringInput<K>` and `CodeAuthoringData<K>`. `codeAuthoringServices`
exposes the matching permission-aware service operations for C19 chat tools.
They are re-exported from `apps/cloud/services/core/src/code/index.ts`. HTTP clients POST
inputs to `/api/code/authoring/<contract-key>` and receive the schema's data
value directly. Check/test/simulate use C13b's runner hosts; callers cannot
supply compiler paths, SDK metadata or budget overrides.

Policy and binding conflicts, denied reads/writes, incomplete pulls and invalid
local input exit 1. Status differences alone exit 0. Secret write failures
return a generic message without private input. The shared contract adds
`pullAll`, `status`, `runs`, `runRead`, `pause`, `resume`, `policyRead`,
`policyEffective`, `policyPreview`, `policyUpdate`, `secretSet`, `secretList`
and `secretDelete`; `CodeLocalStatusSchema` and `CodeWorkspaceStatusSchema`
define the local comparison. Existing C18a keys and version 1 stay unchanged.

## Export database data

Read usage with `cld code show <code>`. To save a consistent SQLite snapshot,
run `cld code db export <code> --out ./database.sqlite`. Code editors and
Cloud administrators can export; readers cannot. The output path must be a
new file. A failed or cancelled download leaves that path untouched.

The export streams separately from JSON command results. It has a two-minute
deadline and the Code database's storage ceiling; successful JSON or JSONL
output contains `codeId`, `path`, `bytes` and `format: "sqlite"`. Exporting
does not create a database. See
[Code storage](/en/docs/operations/code-storage) for limits and cleanup.
