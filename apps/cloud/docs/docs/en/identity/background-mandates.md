---
title: Background authority mandates
navTitle: Background mandates
section: Identity and access
order: 358
description: Let durable app work call another application without storing a user's session or API key.
tags: [identity, background, capabilities, mandates]
updated: 2027-01-02
---

# Background authority mandates

See [Who may do what](/en/docs/identity/access-model) for the access model.

A mandate records what one durable workload may ask Core to do later for a
current person or service account. It is not a bearer token, does not
grant resource access, and cannot be sent to a target application by itself.

Use a mandate when a job, workflow, or automation must call another Cloud
application after the originating browser session may have expired. Do not
store a browser cookie, OAuth access token, or personal API key with the job.

```text
interactive create/update                 later background run

user -> owning app -> mandate in Postgres
                         |
                         v
worker -- signed request + mandate id --> Core
                                          | validate current mandate + subject
                                          | sign exact 30-second invocation
                                          v
                                   target capability
                                          | current domain authorization
                                          v
                                        result
```

Only Core signs the target invocation JWT. The worker's app key signs requests
to Core, and the target never receives that app proof, mandate ID as authority,
or original user credential.

## Create one mandate with the workload

Create exactly one mandate for one durable workload, not one per target app.
Its bounded policy lists every target application and canonical operation the
workload may request.

```ts
import { mandates } from "@k2b/cloud/services";

const mandate = await mandates.create(
  {
    authority: { kind: "interactive", userId: user.id },
    subject: { type: "user", id: user.id },
    ownerAppId: "inventory",
    workloadType: "scheduled-report",
    workloadId: report.id,
    policy: {
      version: 1,
      apps: ["mail"],
      operations: ["capability.action.run:message.send"],
      actions: "require_approval",
    },
  },
  { db: transaction },
);
```

A mandate keeps acting after the person's device is removed, so the
[Cloud app's session](/en/docs/identity/authentication#app-sessions-preview)
never creates, widens, or resumes one. Before you create a mandate, change its
policy, or resume it with an interactive authority, reject such requests:
`auth.rejectAppSession` on the route, or `isAppSessionActor(actor)` in a service
or capability. Answer `403` with
`{ "code": "FORBIDDEN", "message": "Use Cloud on the web for this." }`.
Pausing and revoking stay allowed. `POST /api/me/mandates` follows this rule.
Assistant routines and Mail rules are retired; mailbox Code has its own version mandate.

Built-in applications that share Postgres create the mandate and owning
workload in one transaction. A separately deployed application that cannot
share that transaction creates a pending mandate, persists the workload, and
then confirms it with a signed app request (or legacy workload credential). A pending mandate
cannot issue invocations. Revoke it when persistence fails; Core also revokes
unconfirmed mandates after the bounded confirmation window.

Only confirmed active or paused mandates reserve an owning workload coordinate.
Pending registrations cannot block a legitimate workload. Confirmation returns
HTTP 409 if another confirmed mandate already owns the coordinate. Revoked
metadata remains visible, and a failed registration can retry with a new mandate.

Each creator may have at most 100 live pending mandates during the 15-minute
confirmation window. Paused pending mandates count too; expired ones do not.
At HTTP 409, confirm or revoke outstanding registrations before creating more.

Use `POST /api/me/mandates` from the signed-in browser session for that remote
sequence. Core always derives the user subject from that session; the request
contains only the bounded owner app, workload coordinates, policy, and optional
expiry. Persist the returned ID and revision first, then call
`POST /api/_internal/identity/v1/mandates/<mandateId>/confirm` with the same
revision and a signed app request (or legacy workload credential). Ordinary `mandates.create(...)`
remains the atomic same-transaction path and is confirmed immediately.
Before confirming, the owning app must verify that the persisted workload
belongs to the mandate's subject; knowing a workload ID is not proof of ownership.

Policy values are:

- `apps`: an explicit target-app allowlist, or `"*"` only for a deliberately
  open program that a person sponsors;
- `operations`: canonical values such as `capability.query:item.read`,
  `capability.action.review:item.rename`,
  `capability.action.run:item.rename`, `search.query`, or
  `widget.read:weather`;
- `actions`: `deny`, `require_approval`, or `preapproved`;
- optional `grants`: exact capability pairs and fixed inputs, checked in addition
  to the app and operation allowlists.

`preapproved` requires explicit non-empty app and operation allowlists. A
wildcard mandate always requires approval. It cannot silently approve an
operation that the product or capability contract says needs user attention.
Unattended Actions follow the live capability policy: `ask`, `routines: false`,
and legacy Actions without `none` or `rememberable` approval require an
interactive workflow. Optional grants add exact capability and input
constraints. A `require_approval` mandate without grants can execute an Action
after its separate approval has completed through Cloud. The app invocation
broker never supplies this approval.

Background work does not inherit remembered interactive approvals, neither
those for a chat, including a website allowed for a chat, nor those that apply
everywhere. Use a
narrowly scoped `preapproved` mandate only for explicitly authorized unattended
operations. Missing, paused, expired or revoked authority must not be replaced
with a user's browser session or silently recreated by a worker.

Only a current interactive subject or administrator can create, resume, or
broaden a mandate. For an account of a person, only
[this person](#act-with-an-account-of-a-person) can. The owning workload may
narrow, pause, or revoke it. A revoked mandate is terminal.

A mandate that names a person directly works again after this person is unlocked or
gets more time. Nobody has to resume it.

Active accounts of the organization can also be mandate subjects. Only an
administrator can create authority for a machine; the editing person's grants
are never substituted for the machine's own grants.

A person can also have work done through one of their service accounts. See
[Act with an account of a person](#act-with-an-account-of-a-person).

## Act with an account of a person

The subject of a mandate can be a service account that acts with all rights of its
person (`access: "owner"`). A call with this mandate may do what the person may do
at that moment, within the policy of the mandate. The history of the target names
both, such as "Anna via Night work".

| Who | Create, widen, resume | Narrow, pause, revoke |
| --- | --- | --- |
| The person who owns the account | Yes | Yes |
| An administrator | Only for an account of their own | Yes |
| The application that owns the work | No | Yes |
| Everyone else | No | No |

Creating, widening and resuming such a mandate work only in Core. In every other
application, `mandates.create()`, `mandates.createPending()`,
`mandates.updatePolicy()` with a wider policy, and `mandates.resume()` throw an
error that says so.

The mandate works only while the person and the account are both active. Cloud
pauses it, and writes the reason to the audit log, when:

- the person is locked, expires, or is removed from their account source
- an administrator disables the account
- the account gets another owner or other rights

When the end date of a person passes, the mandate stops working at that moment
but still shows as active. Cloud pauses it when the person gets more time.

**The API key of the account plays no part.** The mandate goes on when the person replaces or
removes this key, and it also works for an account without a key.

If the person or the account is deleted, the mandate is deleted too. A call that
Core has already signed is refused as well.

**The mandate stays paused after the cause is gone.** An unlock, more time for the
person, or an enabled account does not start it again. The person has to resume it.
There is no page and no route for this yet: `mandates.resume()` does it in Core, with
the authority of the person. While the cause lasts, it answers with an error. Show in
your application that the work is paused and that its owner has to resume it. Only
[agents](#the-mandate-of-an-agent) go on when their person opens the Assistant.

If an administrator turns off a whole
[category of accounts](/en/docs/operations/account-categories), the mandate has no
effect meanwhile. It works again when the category is back, because no person was locked.

In the target, `actor.scopes` is empty and `actor.unscoped` is `true`, because the
policy is the limit. Ask
[the platform what a credential allows](/en/docs/identity/service-accounts#ask-the-platform-what-a-credential-allows)
instead of comparing scopes. An application with an older `@k2b/cloud` may refuse
the call where it checks scopes.

An [account of a person with rights of its own](/en/docs/identity/service-accounts#an-account-of-a-person-with-rights-of-its-own)
cannot be the subject. `mandates.create()` answers with an error, and the database
refuses such a mandate too.

## The mandate of an agent

Every [agent](/en/docs/reference/migrations-ai#tables-for-agents) has exactly one mandate,
its permission to act when nobody is signed in. No part of Cloud calls with it yet.

| Field | Value |
| --- | --- |
| `ownerAppId`, `workloadType` | `core`, `agent` |
| `workloadId` | The public ID of the agent |
| `subject` | The service account of the agent |
| `policy` | `null` |
| `expiresAt` | `null` |

**It comes and ends with the agent.** The database writes it together with the agent.
Nobody can create, confirm, change, pause, resume or revoke it: no person, no
administrator and no application. The functions and routes for mandates answer `403`, and
the database refuses such a change as well. The account of an agent gets no other mandate
either. Reading works as for every mandate.

An earlier release also accepted a mandate with `core` and `agent` from anybody. Such a mandate has
a policy and belongs to no agent, and nobody can confirm or resume it. When Core starts, it revokes
every confirmed one and writes a `mandate.revoke` entry to the audit log. A registration of a person
that still waits expires by itself.

**What the agent may do.** A personal agent may do what its person may do at that moment.
For a person who administers Cloud, this includes the administration. A shared agent may
do what was shared with its account, up to `write`. It never administers anything.

**Core checks every call.** The mandate has no list of operations. Instead, Core asks the
rules of the agent before it signs a call. So only Core calls with this mandate:

- The [invocation broker](#invoke-a-capability) answers an application with `403`.
- An application that handles a call of an agent cannot
  [ask another application](/en/docs/platform/app-to-app-queries) on its behalf.

**An application has to let shared agents in.** The account of a shared agent belongs to an
object, the agent. Applications refuse such an account unless their
[grant rule](/en/docs/identity/permission-context) admits it with `binding(scope, id)`. The
built-in applications do not do this yet. An application with an older `@k2b/cloud`
refuses a shared agent, too.

| What happens | Personal agent | Shared agent |
| --- | --- | --- |
| The person is locked, expires, or is removed from their account source | Paused | Goes on |
| An administrator disables the account of the agent | Paused | Every call is refused until the account is enabled again |
| Somebody deletes the agent | Revoked for good | Deleted with the account |
| The person is removed from Cloud | Deleted with the agent | Goes on, and `createdByUserId` becomes empty |

**Only the person brings a paused one back.** When they open the Assistant after the
unlock, all of their agents go on. Cloud does not ask. A key, a program with OAuth, an agent,
a background job and an administrator do not bring it back.

**What was bound to the old revision stays ended.** Each pause and each resume raises the
revision of the mandate. A subscription to events or a download link that names the old
revision does not come back by itself. Code that subscribes for an agent has to subscribe
again after a resume.

## The limit of the sign-in that gave the order

A mandate itself has no scopes. But the person may have given the order through a program
with OAuth or through a key that has a limit. The order must not do more than that
sign-in could. Core can therefore put the limit beside the mandate when it signs the
call. It has a kind, `oauth` or `api_key`, and the list of scopes. The policy of the
mandate, the rights of its subject and this limit all count.

With a limit to `read`, a query works. An Action, a changing route and a stream that
writes are refused, and so is administration that needs more than reading. A limit that
names only one application, such as `grids:read`, opens no other. An empty list opens
none. For Code the `read` and `write` in `actor.scopes` never go beyond the limit.

An application does nothing for this. The scope checks of Cloud apply the limit, and it
goes on unchanged when the application calls another one. To show it, read
`signInLimit` beside `mandate` from
[`auth.getCaller(c)`](/en/docs/identity/authentication#ask-who-calls). An application
cannot set a limit in its requests to Core.

No built-in feature stores such a limit with its work yet, so today every order runs
without one. An application that is older than Core refuses a call with a limit, see
[Rights in a passed-on call](/en/docs/identity/authorization#rights-in-a-passed-on-call).

## Bind operations to targets

`CapabilityGrant`, exported from `@k2b/cloud/services`, is the durable grant
format for Code versions and other retained workloads. `MandateGrant` includes
this format and the personal Code HTTP grant. Routine-only `TaskGrant` exports and Studio database grants are removed.

- `appId`, `capabilityId`, `kind`: one discovered operation, with its local ID.
- `target`: `{ type, id }` using the qualified resource type, or `null` for an
  app-wide Action. Omitting it does not authorize a resource-bound Action.
- `refs`: the complete map of additional targets, keyed by the operation's
  declared reference fields. Omitted means an empty map. Each type and ID must
  match; grants for different targets cannot be combined into a broader pair.
- `fixedInput`: exact top-level domain values, defaulting to `{}`. Target
  fields belong in `target` and `refs`, never in `fixedInput`.

Core compares the validated `NormalizedCapabilityCall` with one complete grant
before issuing either a review or an execution. Another target, reference,
operation or fixed input is denied. A workload cannot narrow its policy by
removing or changing an existing target restriction.

Old Assistant routine mandates are revoked at upgrade. Their stored grants are
archive evidence and cannot authorize new work. See
[Routines became Code](/en/docs/operations/routines-to-code).

## Code version mandates

`CodeVersionMandateBinding`, `CODE_VERSION_ENTRY_APP_ID` and
`CODE_VERSION_MANDATE_WORKLOAD_TYPE`, exported
from `@k2b/cloud/services`, bind one entry to `ownerAppId: "runner"`,
`workloadType: "code.version"`, and the immutable version ID in `workloadId`.
Core creates and confirms it atomically when switching on the version after
current policy and approval checks. Its `policy` is `null`; the subject is the
personal owner or the object's or application's service account of kind `code`.
Personal Code activation requires the owner's browser session. Code entries use
Core's activation lifecycle rather than the self-service creation or remote
app-owned lifecycle routes.

All entry points share that entry. Pending entries cannot issue; the existing
15-minute confirmation window and 100-pending-per-person limit still apply.
Only the authenticated runner bridge can issue Code invocations, bound to the
run, version, subject and current entry revision. Target applications check
current rights. Code service accounts use their own resource grants
and can read what is public. A public grant never lets them change anything.
Signed-in and group grants supply no access.

Existing `core` Code mandates keep their saved policies and never become
policy-free through update, resume or same-version reactivation. Explicit
activation of a new version creates the new entry. Old entries are revoked
only after their queued and running work drains. Apart from Code, only
[agents](#the-mandate-of-an-agent) have no policy. Retired routine mandates are revoked.

Code Actions need an explicit `silent` policy that permits routines. Version
approval does not override `ask`, `routines: false`, or `unattended: false`.
The target provider repeats the Action review immediately before execution;
a failed review or a per-call `ask` blocks the call. The chat remembering
scope is not additional authority for Code.

Spaces declares `silent: "shared"` on both `task.create` and `task.update`.
An approved version with the matching mandate and Space access can create
or update tasks unattended. It cannot create from a template or with
assignees, because the review asks for such a call.

Only `task.create` of these two Actions adds `chat: "automatic"`. It allows
a person to create ordinary tasks in a signed-in chat without another prompt.
For task edits the person can remember approval for the Space. In a chat, a
per-call confirmation cannot be remembered, and deletes and sends still require
confirmation.

The signed invocation carries empty credential scopes. Once the platform has
verified its current version mandate and Code principal, the mandate replaces
credential scopes and human app-entry rules for this capability request. For
existing app scope resolvers, `actor.scopes` projects a `read`/`write` ceiling;
it never projects `admin`. The invocation's signed scopes and
`RequestAuthority.scopes` remain empty. Applications must still intersect this
ceiling with their current resource grants. Code cannot obtain this projection
through an API key, OAuth, an ordinary app-access grant or a non-version mandate.

## Invoke from a worker

Configure the owning application's [app key](/en/docs/operations/app-keys) and
`CLOUD_CORE_INTERNAL_ORIGIN`. Workers supply mandate coordinates and context;
the platform signs each final request, including every safe retry. Core resolves
the key to `cloud.app/<appId>` with `identity:invoke`, checks revocation directly,
and applies the current mandate and grant checks.

### Legacy credentials during this release

Apps without an app key retain the deprecated workload-credential path.
Core automatically delivers an app-bound `identity:invoke` credential to each
registered app instance. Use `getAppWorkloadCredential()` from
`@k2b/cloud/services` at call time so rotation takes effect. It returns
`undefined` when no valid credential is available; dependent work must fail
closed with a visible reason. A transient refresh failure keeps the current
token available until it expires. Never cache the returned token or pass it to a browser
or target app.

Set `CLOUD_CORE_INTERNAL_ORIGIN` to Core's private service origin. Workload
broker routes are not reachable through the public gateway, and the helper
does not fall back to the public origin for mandate calls. For host-run apps,
deprecated `CLOUD_APP_CREDENTIAL` is an optional explicit override; it wins over automatic
delivery and remains operator-managed. See [runtime configuration](/en/docs/operations/runtime-configuration)
for rotation, revocation, health diagnostics, and the shared-infrastructure trust limit.

For an explicit host-run override, an administrator opens **Administration → Apps** (`/admin/apps`), opens the owning app,
then **Keys**, unfolds **Tokens for host operation**, chooses **Create token**, and enters a name and
optional expiration time in the dialog. The old address `/admin/app-credentials` opens the Apps page with a hint.
The token is shown once. Save it in the deployment's secret store and inject it
only into that app. The table lists credentials across all apps and supports revocation.

The CLI exposes the same operations. For example, using an administrator profile:

```sh
cld admin app-credentials apps
cld admin app-credentials list mail
(umask 077; cld admin app-credentials create mail --name production --yes > mail-credential.txt)
cld admin app-credentials revoke mail <credential-id> --yes
```

The create command prints the token once (structured output includes token and
metadata). Transfer it into the deployment secret store and remove the temporary
file. Use `--expires-at` with a future ISO 8601 timestamp to set the expiration time.
Create/list/revoke also work for an explicit app ID before it registers; the UI
selector and `apps` command show registered applications.

Core's administrator API provides the same creation operation:

```http
POST /api/admin/identity/workloads/inventory/credentials
Content-Type: application/json

{"name":"Inventory background work","scopes":["identity:invoke"]}
```

The raw token appears only in this credential-creation response. List bounded
credential metadata across apps with `GET /api/admin/identity/workloads/credentials`,
or for one app with `GET /api/admin/identity/workloads/inventory/credentials`, and
revoke one exact credential with
`DELETE /api/admin/identity/workloads/inventory/credentials/<credentialId>`.
Revoking an automatic runtime credential disables the app's workload access
across all instances and restarts. Restore it in the app's **Keys** column with
**Turn on again**, with `cld admin app-credentials enable <app> --yes`,
or with `PATCH /api/admin/identity/workloads/<app>` and `{"status":"active"}`.
The shared capability client refreshes a broker-rejected workload credential
and retries once; persistent credential rejection returns HTTP 503 so workers
can retry later. Subject and target authorization failures remain permanent.

For a host-run override, rotate by creating a new credential, deploying it to the owning app, verifying
broker calls, and then revoking the old credential. Do not reuse the OAuth
broker secret; it is shared only by Core and OAuth for OAuth issuance.

The same app-key proof or legacy app-bound credential owns the remote mandate lifecycle under
`/api/_internal/identity/v1/mandates/<mandateId>`. It may read its mandate,
confirm a pending workload, narrow policy, pause, or revoke. It cannot create
user authority, broaden policy, or resume a paused mandate. Core derives the
owner from the authenticated credential; an app ID in a request body is never
trusted as owner authority. Code version entries use Core activation instead
of these remote lifecycle routes.

For remote lifecycle requests, use `sendAppRequest` from
`@k2b/cloud/services/identity` with the final `Request` and `{ appId }`.
Call it again for every safe retry. It signs the exact method, path including
query, and body with a fresh proof and disables redirects. Without an app key,
it uses the legacy workload credential. It sets `X-Cloud-App-Id` in both modes
and rejects a conflicting caller-supplied app identity before sending.
It never retries an uncertain transmission on its own.

Signed request body reads have an absolute 10-second deadline, including
uploads that continue to send data. Core returns `DEADLINE_EXCEEDED` (HTTP 504)
when that deadline expires. Admission returns `RATE_LIMITED` (HTTP 429) with
`Retry-After`; authentication failures retain their HTTP 401 or 403 status.
All these failures include the capability error fields `code` and `message`.

Lifecycle request bodies are limited to 256 KiB, including streamed requests
without a reliable `Content-Length`. Oversized bodies return HTTP 413. Missing
mutation authority returns HTTP 403; an authorized but stale revision returns
HTTP 409.

### Invoke a capability

Use the server capability helper with the current mandate revision:

```ts
import { invokeCapability } from "@k2b/cloud/capabilities/server";

const result = await invokeCapability(
  {
    appId: "mail",
    capabilityId: "message.send",
    kind: "action",
    input: { draftId: job.draftId },
    idempotencyKey: job.id,
  },
  {
    mandate: {
      id: job.mandateId,
      revision: job.mandateRevision,
      callingAppId: "inventory",
    },
  },
);
```

The helper signs with the app key, or uses the legacy workload credential when
no key is configured. Only Core receives it. Core checks the app binding and
`identity:invoke` scope, reloads the mandate and subject,
matches the target and operation, signs one target-specific invocation, and
dispatches through the live capability schema. The target then performs its
ordinary effect-time permission checks.

An app workload credential cannot use the ordinary interactive capability
route to bypass the mandate.


## Handle lifecycle and retries

Persist the mandate ID and revision with the workload. A policy update,
pause, resume, or revocation increments the revision. Core rejects requests
carrying an old revision; the worker must reload current workload state before
trying again. This does not require freezing the revision when work is queued.


Pause the mandate when the workload pauses. Revoke it when the workload is
deleted or permanently disabled. Revocation blocks new issuance immediately;
an invocation already admitted can remain valid for at most 32 seconds: its
nominal 30-second lifetime plus the dedicated two-second clock tolerance.

Cloud also pauses a mandate when an application gives a local ID it names a
[new meaning](/en/docs/platform/capabilities#reuse-a-local-id-with-a-new-meaning).
Treat that pause like one a person made: stop the work and show that the
mandate needs to be resumed.

Keep the capability's existing idempotency and approval rules. A mandate does
not make an unsafe retry safe. If a non-idempotent Action loses its response,
the helper returns `ACTION_OUTCOME_UNKNOWN` and the worker must reconcile
instead of retrying blindly.

Users can inspect their own mandates through the bounded
`GET /api/me/mandates` listing, including those of their service accounts that act
with all their rights. In every listing, `subject` says who acts and `personId` whose
rights count. It is `null` for an account with rights of its own. Administrators use
`GET /api/admin/identity/mandates`; owning applications keep product-specific
routine and automation presentation in their own UI. Lifecycle and issuance audit
records include subject and workload provenance, target application, operation,
revision, and outcome, but never a JWT, app credential, policy body, or
capability payload.

A signing failure is recorded as a failed issuance before an internal error is
returned, and no target request is sent.



## What still authorizes the effect

Authentication reconstructs the current `actor` and `accessSubject`. It does
not copy or freeze application permissions. The target application must still
check its current domain grants, resource ownership, object state, and any
app-owned workflow snapshot before committing the effect.

Continue with [App capabilities](/en/docs/platform/capabilities) and
[Resource authorization](/en/docs/identity/authorization).
