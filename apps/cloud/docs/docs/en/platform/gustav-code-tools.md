---
title: Build Code in Gustav
navTitle: Gustav Code tools
section: Platform services
order: 970
description: Build, check, test and submit lasting Code in a Gustav conversation.
tags: [code, ai, sdk, versions]
updated: 2027-01-02
---

# Build Code in Gustav

Ask Gustav to build a schedule or edit existing Code. Gustav can prepare and
submit a checked version. Review and activate that version yourself on the
version card in the chat, on the [Code page](/en/docs/platform/code-page) or in
the CLI; the chat tools do not activate Code or change its access.

You need Code editor rights for every authoring tool, including reads and
comparison of resource-owned Code. Creating Code for a resource or application
requires administration of that owner. Authoring runs in an interactive chat;
background tasks cannot use these tools to edit lasting Code.

## Build and review a version

| Tool | What it does |
| --- | --- |
| `code_init` | Creates Code, returns its initial editable project and initializes this chat's draft. Omit `owner` for personal Code. In a chat of a shared agent the result has `startsWithoutChat`: the Code is not bound to this chat, and its owner chooses one on the Code page. |
| `code_pull` or `code_read({codeId})` | Returns the latest submitted files and `code.json` metadata, including `baseVersionId`, and resets this chat's draft. |
| `code_sdk` | Without `apps`, returns an index of every app export, method path, policy row and automation event. With `apps` and `descriptions: true`, returns only those apps' one-line method and event descriptions; `descriptions: true` requires `apps`. With `apps` alone (at most two per call), returns the generated `@sdk` declarations of those apps and of the shared `app`, page, `db`, `http` and event types. |
| `code_write({codeId,path,content})` | Replaces one draft file and returns a compact summary of paths, byte counts, entry, base version and expiry. Use `{codeId,path,delete:true}` to remove a file or `{codeId,path,renameTo}` to rename it. |
| `code_check({codeId})` | Checks the draft and lists permissions with source file and line. The checked bundle stays on the server; its hash is in `manifest.hashes.bundle`. |
| `code_test({codeId})` | Checks the draft and runs its `test/NAME.json` fixtures against fake data. Write fixtures through `code_write`. |
| `code_simulate({codeId,fixture})` | Checks the draft and simulates one fixture with exactly one invocation. |
| `code_submit({codeId, summary})` | Checks and saves the draft as an immutable version against its saved base. Core runs the draft's fixtures and shows the result to reviewers; a successful submit advances the draft's base to that version. `summary` is one line (at most 120 characters) on what the version changes; the Code page's version switcher shows it. |
| `code_diff` | Returns complete file differences and permissions for a submitted version. |

Guests are offered neither these authoring tools nor the `code-authoring` Skill; Gustav explains that creating Code and submitting versions requires a Cloud member.

Gustav loads the `code-authoring` Skill with these tools. It holds the
workflow, the page building blocks, mail events, schedules, AI, what each
app's Actions allow unattended, tests and common errors, plus complete
templates. Every example in it passes the real checker in CI.

When an authoring turn reaches its attempt or input-token allocation, or the
same error repeats, Gustav shows a **Gustav is taking a break** card.
It explains why he is waiting for you and lists completed and remaining work.
The saved-state line distinguishes a safe working draft from a submitted
version, including when only some drafts have versions. These allocations
are not a statement about monetary cost. **Continue** resumes only when you
choose it.

## The version card

After `code_submit`, the chat shows a version card below Gustav's answer.
One sentence states its approval or operating state. A quiet line gives a
short summary, the reviewer's message, or the current operation's progress.
The card keeps the same form after approval, activation, pause, or replacement.
**See everything** opens that version on the Code page, with its access,
triggers, examples and comments.

- **Switch on** starts the same durable activation as the Code page. Core checks
  current owner authority and any required version approval before switching.
  A lost response offers **Check status** before another attempt.
- Once switched on, **Open** leads to the server-selected home page. If the
  version has several openable pages, the arrow offers the others, in a menu
  or a phone sheet. Versions without a page offer **See runs** alone. A paused
  version leads back to the Code page to continue.
- A version waiting for Cloud-admin approval or refused by policy says so.
  A phone or non-interactive credential sees why it cannot switch on.
- A version replaced by a newer one links to that version. Lost access to the Code
  and failed requests remain visible, with recovery through **Retry** or
  **Check status**.

The card reads Core's public version, review and operating-state projections.
Openable pages come from the version's server-projected page links, and the
automation list supplies the next run. It does not inspect target rights or
managers, and activation creates no shares. Target managers use normal
sharing with the service account's handle. A host enables the card through
`renderCodeVersion` in `AiChatActions`; without it, `code_submit` stays an
ordinary step. The Assistant workspace and the Cloud app on a phone both show it.

## Draft and conflict rules

Core holds one draft per Code and chat. The draft is what the last
`code_init`, `code_pull` or `code_read` returned, plus later writes. Those
three tools reset the draft's files, entry and base version and clear its
fixtures. Another conversation has its own draft.

Write one file at a time. Paths under `test/` ending in `.json` are fixtures;
other paths are source files. Parallel writes to different files both survive.
A rename never overwrites another draft file; it returns `CONFLICT` instead.
Check, test, simulate and submit read this same draft, so later calls need
only `codeId` (plus `fixture` for simulation).

A draft expires seven days after its last change; checking it does not extend
that time. Deleting the chat removes its drafts at the next cleanup. A submit
moves the draft to the new version only while the draft still holds what was
submitted; a draft pulled or expired meanwhile keeps its state, and the saved
version still reaches the chat. Missing or expired drafts return `NOT_FOUND` with guidance to call
`code_pull` or `code_init` first. Pull retrieves saved files, so unsaved edits
cannot be recovered by pulling. On a version conflict, pull resets the draft
to the latest version; re-apply edits and fixtures, check and submit again.

Drafts share the checker limits: at most 64 source files, 256 KiB of UTF-8
source in total and 8 MiB for the whole draft, paths included. A write exceeding
these limits returns `BAD_INPUT` and leaves the previous draft intact.

Existing chats can still supply `files`, `entry`, `tests` or `baseVersionId`
where the command accepts them: each supplied part replaces that draft part
before the command runs. A call with `files` can create a missing draft,
using the supplied base or `null`. The legacy
`code_write({project,path,content})` alias replaces the draft with that
edited project and returns the complete replacement project as before.
Alias inputs retain the request-size guard. HTTP and CLI inputs stay unchanged.

The operation list names stored target handles, source locations and differences
from the running version. It grants no permission and does not inspect current
shares. A missing display title is `null`; IDs still identify the target.
Dynamic handles are allowed.

Tests and simulation use a fixed clock, a seed and explicit fictional replies.
They never call real capabilities or create a durable run. See
[Test Code](/en/docs/platform/test-code) for fixture shapes. Runner failures
remain failures; source is never executed inside Core.

Keep the base version from pull or init. If someone submits another version
first, submit returns a conflict with the complete file comparison. Pull,
reconcile and check again. After an uncertain submit, pull to inspect the
latest version before retrying.

## Rebuild an exported automation

Give Gustav a version 1 `cloud.mail-automation` or `cloud.chat-tasks` export and
select one rule or routine. Gustav explains its old behavior and drafts a
replacement through the same authoring tools, with fictional tests. An export
is evidence: its grants, enabled flags and resource IDs grant no access.

Mail arrival rules use the mailbox event and Mail capabilities. Routines use a
personal schedule with an explicit time zone. Use `core.ai.chat.send` for a
Gustav turn in the selected Assistant chat. For a prepared result, put it in
`context` and ask for a brief confirmation in `text`. See [Routines became Code](/en/docs/operations/routines-to-code)
for the supported mapping and unresolved inputs. Gustav checks the live SDK
before promising equivalent behavior.

When Gustav delegates through `ai.chat.send` in a person's turn, the other chat's
message names its source. Its completion, failure or cancellation adds one
activity in the source chat with **View result**. This activity starts no turn
and cannot chain work into another chat. It also works with an existing target
chat; creating a chat is not a prerequisite.

The original routine target is an Assistant AI chat. General Chat delivery is a
different destination; choose that change explicitly. Automatic replies are
reference-only and are not rebuilt.

Review the chosen version, target changes, permissions, limits and test results
before switching on. Nothing activates automatically. Coordinate the old path's
shutdown separately so both versions do not process the same arrivals.

## Export data in one run

A one-off `code_run` can import the same generated capability SDK. It needs no
saved Code, version or owner, and its IDs may be dynamic. Default-export an
async function as with other script runs:

<!-- gustav-code-export -->
```ts
import { grids, sheet } from "@sdk";

export default async () => {
  const { data, page } = await grids.base("00000000-0000-4000-8000-0000000000b1").records.list({
    table: "orders",
    limit: 200,
  });
  if (page?.hasMore) throw new Error("Select a smaller export or read on with the cursor.");
  return sheet.toCsv(data.rows.map(row => ({ name: row.name })));
};
```

Replace the fictional base and table with discovered sources. This example
exports at most 200 records. For a larger export,
[read on with the cursor](/en/docs/platform/code-sdk#read-a-whole-grids-table)
within a deliberate page and record budget. Query methods return domain
`data` and optional `page`; an Action returns its domain data directly. `sheet` uses the existing runtime spreadsheet helpers. Writes
still use the normal capability permissions and approval dialogs.

The chat aliases `code_read`, `code_write`, and `code_check` accept lasting
Code projects only. They do not fall back to Studio source operations.

Studio apps and direct app APIs have been retired.

## Maintainer contract: shared CLI and chat JSON

Chat results use the same schemas and services as [cld code](/en/docs/platform/code-cli).
Chat-only inputs make draft parts optional, and `code_write` returns
`CodeChatDraftSummarySchema` for single-file edits. A chat `code_check`
returns `CodeChatCheckDataSchema`: the CLI result without the checked bundle.
Other success results remain unchanged. The shared HTTP/CLI contracts are
`codeAuthoringContracts`, `CodeAuthoringInput<K>` and `CodeAuthoringData<K>` in
`apps/cloud/services/core/src/code/authoring-contracts.ts`; `CodeProjectSchema`,
`CodeAuthoringPermissionSchema` and `CodeAuthoringErrorSchema` describe metadata,
permission rows and failures. Test and simulation reuse `CodeTestResultSchema`.
`codeAuthoringServices` owns execution of these commands for both transports.

## Start another chat

Use `ai.chat.create` for a new empty personal chat and keep its returned
`core.ai.chat` ref. This is a separate, reviewed `silent_you` Action; send work
with `ai.chat.send` only after the destination and message are clear. Both
Actions require an unrestricted person-initiated source turn. A Code- or
chat-initiated turn cannot create another chat. Reusing the creation key returns
the original chat; an archived or deleted result is not replaced.
