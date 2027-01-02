---
title: Action approvals
navTitle: Action approvals
section: Identity and access
order: 357
description: How Cloud records, decides, and uses one approval for exactly the Action a person saw.
tags: [identity, approvals, capabilities, audit]
updated: 2026-12-30
---

# Action approvals

See [Who may do what](/en/docs/identity/access-model) for the access model.

When Cloud asks a person to approve an Action, it records the question as one
approval request owned by the platform. The Assistant chat, `cld`, and code in
Assistant chat code asks through the same record, so one decision answers the
question wherever the person gives it.

An application does not opt in. When the Assistant, in a chat or in
`cld assistant`, or code in an Assistant chat calls a Capability Action without
`approval: "none"`, Cloud asks first, as described in
[Approve Capability Actions](/en/docs/ai/tools-and-approvals#approve-capability-actions).
In the chat of a team agent, Cloud asks for every Action.
The application declares its Actions, an optional
[review](/en/docs/platform/capabilities#describe-an-action-before-it-runs), and
its approval sentence; Cloud does the rest. A direct call with a person's own
credential, such as `cld capabilities action` or a request to
`/api/capabilities`, does not ask: the person makes that call themselves.

## What a request records

| Field | Meaning |
| --- | --- |
| Scope | The application that owns the effect and the Action, taken from the capability ID, never from the caller |
| Approval scope | The app-owned scope from the review, used for remembered approvals |
| Requester | Who asked: an Assistant turn and its tool call, or a chat-code capability call |
| Approver | The person who may decide: the owner of the chat, or the person running the Chat code |
| Level | `standard` when the person may remember the approval of this call, otherwise `confirm` |
| Sentence and review | What the person read, as a snapshot in their language |
| Input and review digests | SHA-256 over the canonical Action input and over the review snapshot |
| Status | `pending`, then `approved`, `rejected`, `expired`, or `cancelled`; `approved` becomes `consumed` when the Action runs |
| Decided via | The decision channel: `web_session`, `app_session`, `oauth`, `api_key`, `invocation`, `acp_bridge`, or `cloud_login` |
| Deciding device | The Cloud Login device that decided, if any; an approval from a device revoked since then is not used |
| Approver's sign-out epoch | The approver's authentication epoch when Cloud asked; signing out everywhere moves it and ends the request |
| Expiry | When an undecided request stops accepting a decision |

The level follows what the call offers. An Action with
`approval: "rememberable"` whose review names an approval scope for the
arguments, a tool whose policy allows remembering, and a website request are
`standard`. Every other approval is `confirm`: an Action without `approval`,
which includes every destructive and open-world Action, and a call of a
rememberable Action whose review leaves out the scope, because that call asks
every time in a chat. Cloud records the level and checks the decision channel.

A form in chat, search or a dashboard tile does not lower the level. After
the person submits it, an Action that asks still shows its review and waits
for a separate decision. So does a call whose review leaves out the scope, and
a rememberable Action that gets fixed input the form does not show. See [Forms](/en/docs/platform/capability-views#forms).

## Where to decide

A person can decide the same request in these places:

- The approval card in the chat that waits for it.
- The owning app's list, rendered with the shared `Approvals` component.
  Mail lists the request on the draft that the Assistant wants to send.
- The Assistant's **Approvals** view at `/app/assistant?approvals=1`.
  Its navigation row sits in the sidebar while a request waits.
  The row appears or disappears only on navigation. It stays while the view
  is open. If its count reaches zero before navigation, it shows a muted `0`.
- [Cloud Login](/en/docs/operations/cloud-login), on a paired device.
  It shows the request, then asks for an explicit approve or reject choice.
- **My account → Activity** at `/me/activity`, for all apps; its tab
  **Approvals** is the default view and shows how many requests wait.
  Use `/me/activity?app=mail` to filter by app.
  Select a request to read its review. If a link points to a request that
  has left the page, the detail pane says the request is unavailable.
  **All approvals** opens the full list, including group actions and
  the option to load more requests.

The approvals page shows the same request as the chat in a compact card.
Open **See everything** to inspect the proposal. In chat, a light background
marks the pending decision and clears when you answer. The reason
comes from the app's review or declared policy, not the model's explanation;
legacy reviews and Actions without a policy use `app_asks`. Filling a missing
reason in a displayed copy never changes the approval snapshot or its digest.

The list reuses the chat's approval card and reading
controls. They show the stored review, including its locale and revision links.
An excerpt without a link can expand in place; a preview with an `open` link
opens the app's reviewed revision. These surfaces share the
[review limits](/en/docs/platform/capabilities#describe-an-action-before-it-runs): opening the approvals
page does not recover content omitted from the snapshot. The app must make
the complete proposed content available at that link. A saved resource that
does not yet contain the proposed edits cannot serve as that complete review.

For Action consent, the lists contain only open, unexpired requests that a chat still waits for.
They include Assistant chats and Chat code that asked through a chat.
Studio requests are retained only as cancelled historical records.
Each page holds up to 20 requests, newest first. An app filter includes
requests whose effect belongs to that app or that the app asked for.

The rail and app grid add each app's open approvals to its icon count.

## Code-version approvals

`code_version` requests address the **Cloud-admin role**, independently of a
chat or chat-code call. Current Cloud admins see them in the shared list and
counts and can read the complete review. Other people cannot read or decide
them, including the author when that person is not a Cloud admin. Cloud checks
the account's current administrator field, account category, and
credential authority on every read and decision. Request adapters pass
`ApprovalRoleContext` with the full `RequestAuthority`. Web sessions, personal
unscoped CLI keys, and credentials explicitly scoped `admin` may act for an
admin; app sessions, machine accounts, mandates, and ordinary `write` tokens
cannot. App invocations cannot act as role approvers, even when their
originating person is an admin. Omitting the context preserves personal Action reads only.

While a version waits, its author reads that an administrator decides, without
names, because any administrator can. After the decision the card names the
person who made it.

A Cloud admin can approve another author's version or reject any version.
An author can approve their own version only when no other active human
Cloud admin can review it. Service accounts, guests, expired or
locked accounts, disabled account categories, and the local emergency
`admin` identity do not count as other reviewers. The emergency admin may
approve its own version when no active human admin exists; an active human
admin must review it otherwise. An active ordinary account such as
`dev-admin` counts even if it has never signed in. Cloud counts local and
FreeIPA admins in the decision transaction. An in-flight account or role
change blocks self-approval with retryable `BUSY` (HTTP 503); otherwise the
population stays locked until the decision commits, including FreeIPA account lock state.
Self-approvals serialize through this lock, including handlers that update
accounts. Keep handlers short and free of external effects.
Adding a second admin blocks new self-approvals and leaves existing approvals valid.

The shared question always uses `ask: changes_access`. For an eligible
self-approval it also shows: “You are approving your own Code. There is no
second Cloud admin to review it.” In German: “Du gibst deinen eigenen Code
frei. Es gibt keinen zweiten Cloud-Admin, der ihn prüft.” A browser decision
requires the existing full sign-in from the last ten minutes; otherwise
`REAUTHENTICATE` asks the person to sign in again and return to retry. Cloud
Login reuses its active signed device confirmation. Personal CLI keys and
OAuth credentials can review another author's version but cannot substitute
for this self-approval confirmation. Open the review in the full Cloud browser
session or use Cloud Login; renewing a CLI credential or an app session is not
a full browser sign-in.

When another admin exists, the browser disables the author's approval with a
reason and keeps rejection available; Cloud Login does not offer that author
their own question. These requests always use `confirm`, never offer remembered
choices, and never use chat preferences.
Signing out the author does not end a role request; its explicit expiry and
cancellation still apply. Deleting the author preserves the request. Approving
records the deciding admin and updates the version through its owning service;
it does not continue a chat or consume personal Action consent.

Cloud Login uses the same role checks and records its active deciding device.
A device receives a Code question only when the complete question fits its
existing display limits. Reviews with separately loaded content or truncated
text stay in the browser. Role questions appear when the admin polls the
inbox; the existing chat notification and device wake-up jobs remain for
personal Action requests.

### Connect the version service

The following server-only exports live at
`@k2b/cloud/services/approvals`. They are platform-owned integration points
for the Code version service and administration surfaces:

- `ApprovalKind` is `"action" | "code_version"`; `ApprovalApproverRole` is
  `"admin"`.
- `ActionApprovalRequestInput` preserves the existing personal request shape.
  `CodeVersionApprovalRequestInput` requires `kind: "code_version"`,
  `approverRole: "admin"`, `authorUserId`, and a `code_version` requester with
  a stable submission-attempt `ref`, an `appId`, and a same-origin `href` to the
  Code. The version service chooses a finite `expiresInMs` whose deadline
  fits a JavaScript `Date`; invalid lifetimes throw `TypeError`. The personal
  Action limit does not apply. A resubmission after expiry needs a new `ref`.
- `request(input, tx?)` records an immutable question. For a version, its
  `input` contains the complete version binding, including Code ID, version
  ID, source hash, bundle hash, and comparison revision. The owning service
  supplies that binding and the review snapshot. Reusing a version reference
  with different input or review digests returns `CONFLICT`.
- `registerApprovalDecisionHandler("code_version", handler)` installs the
  owning service's transition once at startup and returns a disposer. Its
  `ApprovalDecisionHandler` receives `(tx, request, actor, detail?)`, where
  `ApprovalDecisionActor` identifies the deciding person, channel, and
  `authority` from the authenticated request. Cloud Login instead requires
  an active signed device. The
  handler checks the current version, its author, hashes and comparison, and
  writes the durable version-decision evidence on the supplied transaction.
  Throwing rolls back that write, the platform decision and its audit event.
  It runs once for the winning decision, never for a replay. Do not send
  external effects from it. `ApprovalRequest.soleAdmin` is true only for the
  winning sole-admin self-approval. Copy it to the domain `version_decisions`
  row (`sole_admin`) and domain audit metadata; the platform approval rule
  is the sole owner of the exception. Other decisions carry false. Cloud records
  audit metadata `soleAdmin: true` and reason `self_approved_sole_admin`.
- `decide(id, { approved, detail? }, actor, tx?)` applies the current recipient rules
  and invokes that handler in the same transaction. Optional `detail` is passive
  JSON, limited to the 32 KiB review-metadata budget. It is forwarded as the
  handler's fourth argument; the kind owner validates its shape. The platform
  still has only approved/rejected outcomes. It returns `NOT_FOUND`
  to non-admins, `SELF_APPROVAL` when the author is not the sole eligible admin,
  `REAUTHENTICATE` when self-approval needs a recent full sign-in, `REJECT_ONLY` for
  an ACP approval, `BUSY` during a competing population write or self-approval,
  and `UNAVAILABLE` while the version owner is not installed.
  No decision is recorded in those cases.
- `get(id, tx?, compactReview?)` is a trusted server-side snapshot read;
  it does not authorize a caller. HTTP consumers use the shared routes.
  `listPending`, `countPending`, and `readApprovalContent` check recipients
  using their `roleContext`. `PendingApproval.canApprove` is false for the
  Code author unless sole-admin eligibility currently applies.
  `PendingApproval.soleAdminNotice` exposes the localized mandatory notice to
  administration clients. List eligibility is advisory; decisions recheck it.
  `presentPendingApproval(row, apps, policy?, locale?)` uses the reader's locale
  for the notice (English by default). The version-list label belongs to the
  owning administration surface: “selbst freigegeben (einziger Admin)”.
  `consume` accepts personal Action requests only; version decisions are
  durable evidence in the owning version service.

Platform rows are pruned 90 days after expiry. Durable version evidence belongs
to the version service and must be written by its decision handler.

Passing a transaction to `request` or `decide` joins that transaction; the
caller must commit or roll it back. Sole-admin self-approval requires
`READ COMMITTED` isolation so the population read sees changes committed before
its lock; a caller retaining an older snapshot receives `SELF_APPROVAL`.
Without a supplied transaction, the service owns the transaction. The version service must install its handler in every Core
process that serves approval decisions. Without it, the HTTP decision returns
`503` with a retry message and the request stays pending. Existing Action
approvals work without a kind handler.

## Decision channels

| Channel | Approve `standard` | Approve `confirm` | Reject either level |
| --- | --- | --- | --- |
| Web or app session | Yes | Yes | Yes |
| The person's `cld`, OAuth, or API key | Yes | Yes | Yes |
| Cloud Login (`cloud_login`) | Yes | Yes | Yes |
| Editor bridge (`acp_bridge`) | Yes | No | Yes |

Without the ACP header, personal credentials decide both levels as before.
A client that sends `x-cloud-client: acp` declares itself as an editor bridge.
Cloud records its decisions as `acp_bridge`. Approving an open `confirm`
request through that channel returns `403`. The request stays open so the
person can approve it in Cloud. A request that is already decided or has
expired answers the bridge as it answers every other channel.

Cloud cannot verify this header. It is the bridge's own declaration.
It protects against the editor that drives the bridge. It does not protect
against a client that holds the person's `cld` token and leaves the header out.

## Decide once

- **First decision wins.** Two decisions that arrive at the same time, for
  example from two open tabs, cannot both apply. The second one gets the
  existing conflict answer of its route, or succeeds unchanged when it repeats
  the same decision.
- **Only the approver decides.** Another account gets the same answer as for a
  request that does not exist.
- **One question, one request.** When Cloud asks the same question again, for
  example after a restart, it keeps the request and the snapshot it recorded
  first. A decision on it never applies to a changed effect; that effect asks
  again, as described below.
- **Requests expire.** A chat request accepts a decision for 24 hours, like the
  turn that waits for it. A chat-code capability call waits up to one day.
  Code-version requests use the expiry chosen by their owner.
- **Signing out everywhere ends open requests.** They leave lists, counts,
  and Cloud Login. A decision on such a request answers as expired.
- **Ending the wait cancels the request.** When a turn ends, its open requests
  and the approvals no call used are cancelled. A chat-code capability call that is
  still open after one day is abandoned, and its request with it.

Rejecting is always possible while the request is open, also when the owning
application is unavailable.

## Pending approvals notification

Core sends **Pending approvals** when a request waits and no signed-in
browser tab shows its chat. While a tab streams the chat, the request appears
there and Core sends nothing. When the last such tab closes while the turn
keeps running, Core checks the chat's waiting requests again, as for a new
request. Turns from `cld`, an editor bridge, or Code have no such tab.
A notice names the newest request that no tab shows.
A person gets at most one notice every 15 minutes. One notice covers all
their waiting requests. A request that arrives within 15 minutes of the last
notice is included in a later notice, which Core sends once the 15 minutes
have passed. Core sends no notice for a request that an earlier notice
already included. It also sends none when the person has decided another
request since the newest waiting request arrived, because they are already
deciding in Cloud. Requests created before Core first registered this
notification are not notified.

The title is **Approval waiting** for one request or **N approvals waiting**
for several. The count includes all waiting requests from eligible turns.
The body shows the newest request's plain question and reason. With several
requests, a last line says how many more wait. The whole
notification uses the question's language: the language of the turn that
asked, or the app's base language when the app lacks that one. Email adds the link after those lines. Older events
and failures to load the question keep the general approval notice.
The notification opens `/me/activity`. It has no decision buttons.
A browser push shows only the title: the question names people and their
addresses, so it stays off lock screens and paired devices. Browser delivery
is recommended. Users can change delivery in their
notification settings.

Cloud also wakes paired Cloud Login devices for open requests that no
signed-in browser tab shows, by the same rule: when the request is asked
without such a tab, or when the last tab of its chat closes. Each request wakes
the devices once, also when several tabs close on different Core replicas.
Deciding in the reopened chat or in Cloud Login settles the request once; the
other place then finds it decided. Only devices that have read the Action inbox receive these
pushes, at most once per device in 30 seconds. A truncated `sends` question
stays in the browser and sends no device push; it still counts in the inbox's
`moreActions`. See [Device text mapping](/en/docs/operations/app-approval#approve-an-action).
A push is a hint; the device reads the signed request before the person
decides.

## Use an approval once, for what was shown

An approval is used directly before the Action runs, not when the person
decides. At that moment Cloud computes the input digest from the real input
again and runs the Action's review again. Both must match the snapshot the
person saw. Then the request changes from `approved` to `consumed` in one step,
so no other call can use it.

| Situation | Assistant chat | Chat code |
| --- | --- | --- |
| Review and input unchanged | The Action runs | The Action runs |
| The review changed, for example a draft got another recipient | Cloud asks again with the current review; nothing runs | The call fails with `CONFLICT`; the person can still decline |
| The device that approved was revoked, or the person signed out everywhere | Cloud asks again; nothing runs | The call fails with `CONFLICT` |
| The approval was already used, for example after a restart during the Action | The call ends with an error and does not run again; a new call asks again | The stored result is returned, or `CONFLICT` |

Asking again about a changed review keeps the call's idempotency key, so an
application that already performed the effect does not perform it a second
time.

A turn that continues after a later question of the same call runs the tool
from its start again, and that run uses the call's earlier approvals again. It
is the same call, not a second one.

Where an approval is used depends on who runs the effect. A chat uses it right
before the tool or Action runs. When code in an Assistant chat asks through the
chat, the chat-code capability call uses its own request as it runs. A website
request from code uses the chat's request when the chat hands the decision to
it; Assistant sends each such request at most once.

The input digest binds only the input. When an Action's input refers to state
that can change, such as a draft ID, only the repeated review protects the
person, and only for what the review shows. Give such Actions a revision in
their input, as Mail's `draft.send` does with `expectedRevision`, and check it
in the Action.

## Audit

Every decision writes an audit event `auth.action.approve` or
`auth.action.deny`. Its target is the approval request, labelled
`<appId>.<action>`, and its metadata names the level, the requester, and the
`decidedVia` channel: `web_session`, `app_session`, `oauth`, `api_key`,
`invocation`, `acp_bridge`, or `cloud_login`. Assistant tool calls also keep
the channel next to their approval state. Cloud Login decisions also record
`deviceId` in the audit metadata. The device signs the digest of the view the
person saw; a changed view, expired request, or decision elsewhere returns
`409`.

Approval requests are deleted with the capability execution records, 90 days
after they expired.

## Remembered approvals stay separate

Where allowed, **Yes, and don't ask again in this chat** remembers the reviewed
scope for that chat. The browser no longer offers **Always approve**; earlier
choices still apply until the next major release. These choices and allowed
websites remain preferences in Assistant and resolve a later matching call
without a new request. In the chat of a team agent they do not count, and its cards
do not offer them. Only a person in a signed-in browser session can remember a website.
Mandate-authorized background calls never ask and never use a remembered approval;
see [Background mandates](/en/docs/identity/background-mandates).
Remembering and revoking a preference each write an [audit event](/en/docs/platform/audit-events#remembered-ai-approvals).

## Show approvals in your app

Mount `Approvals` from `@k2b/cloud/approvals/ui` with your app ID in `app`.
For one resource, also pass `link`. Use the same href that the Action's review
uses in `links`. Load the first page during SSR with
`loadPendingApprovals(c, query)` from `@k2b/cloud/server`.
Pass that page as `initial` for the same query.

In server code:

```ts
import { type AuthContext, loadPendingApprovals } from "@k2b/cloud/server";
import type { Context } from "hono";

export const loadInventoryApprovals = (c: Context<AuthContext>) =>
  loadPendingApprovals(c, { app: "inventory" });
```

Call this loader in your authenticated SSR handler.
Pass its result to your island:

```tsx
import { Approvals, type ApprovalsProps } from "@k2b/cloud/approvals/ui";

type ApprovalPage = NonNullable<ApprovalsProps["initial"]>;

export const InventoryApprovals = (props: { initial: ApprovalPage }) =>
  <Approvals app="inventory" initial={props.initial} />;
```

Pass `link` to list only the requests for one resource, such as the draft a
send Action would send; that list shows nothing until such a request waits.
Decided rows stay as receipts until the next load. Without `link` the list
includes an empty state.
Without `initial`, the component loads in the browser.

If a separate list shows the same requests, pass `onSettled` to update it.
The callback receives the request ID when its card shows a receipt, including
a request that expired or that someone else decided. A retryable failure leaves
the request open and does not call the callback.

An optional navigation row can use `ApprovalsNavStatus` and `approvalNavCount`
from the same UI entry point. Pass the app ID and the initial page's `count`.
`ApprovalsNavStatus` renders the count. `approvalNavCount(app, initial)` reads
its current value. Keep row visibility stable until navigation.

No app-owned approval route, table, or opt-in is needed.
See [Cloud approvals](/en/ui/cloud/approvals) for the component properties,
navigation example, and decision states.

## Approval routes

Core serves these routes for authenticated, user-backed actors only.
Each route reads or decides that person's requests, including role requests
when the person is currently a Cloud admin.
An actor without a user gets `403`. An unauthenticated caller gets `401`.

| Route | Input | Success response |
| --- | --- | --- |
| `GET /api/approvals` | Optional query fields `app`, `link`, and `cursor` | `{ items, nextCursor, count, elsewhere }` |
| `GET /api/approvals/counts` | None | `{ total, apps }` |
| `GET /api/approvals/:id/content` | UUID `id`, SHA-256 `digest` query | One complete pending review content object |
| `GET /api/approvals/conversations/:conversationId/turns/:turnId/reviews/:callId` | Conversation and turn UUIDs, call ID, SHA-256 `digest` query | One historical chat review content object |
| `POST /api/approvals/:id/decision` | UUID `id` and JSON `{ approved, remember? }` | `{ status: "approved" }` or `{ status: "rejected" }` |

Full-content readers require the matching snapshot digest and normal user
credentials. The pending-request reader also checks the approver, pending
execution, expiry and current sign-out epoch for personal Actions; Code-version
reads check current Cloud-admin membership and expiry. Historical chat reads require
ownership of an unarchived conversation and the exact turn and call; they
remain available after the approval is consumed. Missing or inaccessible
snapshots return `404`. Responses are private and use `Cache-Control: no-store`.
Lists omit the complete content and retain its `contentRef` instead.

`app` matches the effect owner or requester app. `link` matches an exact review
link href that starts with `/`. Both filters apply when both are present.
Pass `nextCursor` as `cursor` for the next page. It is `null` at the end.
`count` includes matching requests across all pages. `elsewhere` counts the
person's other open requests. It is zero without an app or link filter.
Invalid query fields or cursors return `400`.

Each item contains `id`, `app` (`id`, localized `name`, nullable `icon`),
`action`, `assurance`, `sentence`, nullable `review`, `requester`
(`kind: "chat" | "code_version"`, `appId`, nullable `title`, `href`), `remember`
(`chat`, `always`, `website` booleans), `createdAt`, and `expiresAt`.
Code-version items also include `canApprove` and, for eligible sole-admin
self-approval, `soleAdminNotice`.
A chat request whose turn the person's own Code started adds
`requester.automation` (`title` as the Code was named when it wrote, `href` to
its Code page). Waiting for you then reads “From the automation … · in the
chat …”.
The timestamps use ISO strings. `apps` maps app IDs to positive open counts.
An approval can count for both its effect owner and requester app.
`total` counts each request once.

`approved` is a boolean. `remember` is optional and accepts `"chat"` or
`"always"` only where the request allows it. Website remembering requires
`"chat"` and a signed-in browser session.
A successful Action decision continues the waiting chat, like its approval card.
A Code-version decision calls the version owner without a chat continuation.

| Decision status | Meaning |
| --- | --- |
| `200` | Decision accepted, or the same decision repeated |
| `400` | Invalid ID or body, or a choice that cannot be remembered |
| `403` | No user-backed actor, disallowed Code self-approval, required recent sign-in (`code: "REAUTHENTICATE"`), or the ACP bridge tried to approve an open `confirm` request |
| `404` | No request for this person, an expired request, or the chat no longer waits |
| `503` | Code-version decision owner is unavailable or the admin population is busy (`code: "BUSY"`); retry later |
| `409` | The request already has a different decision |
| `429` | Too many requests from this person; retry after `Retry-After` seconds |

The decision body is limited to 1 KiB. A larger body returns `413`.
All three routes use Cloud's per-person API rate limit, like `/api/ai`.

## Platform-owned service

`@k2b/cloud/services/approvals` owns the table, migration, and the `request`,
`decide`, and `consume` functions. It also provides `listPending`,
`countPending`, and `presentPendingApproval` for platform consumers.
These functions are platform-owned. Applications show and decide requests
through the shared component and Core route. They load initial data through
`loadPendingApprovals` from `@k2b/cloud/server`.

## Upgrade

For the initial platform-request upgrade, Core creates `approvals.requests`
on start and gives every chat
approval that is still open a request, with the same digests the running
Assistant computes. A chat-code capability call that was waiting during the
upgrade receives its request when the person decides, and keeps the one day it
had to wait. A chat Action whose review changed since the question asks
again instead of running. See
[Deployment requirements](/en/docs/operations/deployment-requirements#record-approvals-as-platform-requests)
for the initial upgrade order. See
[Decide pending approvals in Cloud](/en/docs/operations/deployment-requirements#decide-pending-approvals-in-cloud)
for the list routes and ACP channel upgrade.

### Refuse a changed domain review

A registered kind owner may throw `ApprovalDecisionConflictError` when a review
is stale or no longer valid. The decision transaction rolls back. The shared
browser decision route returns `409` with the owner's stable code and message;
Cloud Login leaves the request undecided and reports a conflict. Unexpected
owner failures remain errors. Core's [Code versions](/en/docs/platform/code-versions)
use this path for changed hashes, superseded versions and stale comparisons.
