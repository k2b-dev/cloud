---
title: Find a Code service account
navTitle: Code account handles
section: Identity and access
order: 359
description: Find Code accounts by their copyable handle and show owner titles only within managed target resources.
tags: [code, identity, permissions, service-accounts]
updated: 2027-01-02
---

# Find a Code service account

Code of a resource or an app runs as a credentialless service account. Its Code
page shows a copyable handle such as `code-7k2q9m4xwt`, even before its first
run. The handle identifies the account; knowing it grants no access. Personal
Code runs as its person and has no service-account handle.

Ask the person who manages the target to add that account through the target's
normal access editor: with **Add service account**, or by typing the handle
into the search for people, which asks the same targeted lookup and adds the
hit under **Service accounts**. Grants continue to refer to the account UUID, so a handle
never replaces a principal ID in a stored grant.

## Search with the target

`GET /api/accounts/entities` accepts `target_type` and `target_id` together.
A Code account matches only its complete, case-sensitive handle in `search`.
The server checks Manage through the target's own resource reader before
including that account, so the target type needs a `reader`. No target, no Manage, a name, a UUID, or a partial
handle never finds a Code account. Other directory results retain their
existing visibility rules.

For a Skill or a Project, a program with all rights of a person finds the account if this
person may find it. Its sign-in has to allow managing: the scope `admin`, or an API key
without scopes. If the person has the role `admin`, less is enough: `write` for an API key,
`read` and `write` together for an OAuth sign-in. With only `read` the program finds nothing.

Handle lookups share a Valkey budget per person across all targets. They use
`security.rate_limit_per_second`; exceeding it returns `429 RATE_LIMITED`.
A disabled account remains findable by its exact handle, with status `disabled`
and a localized description. Deleted accounts return no match.

The matched `serviceAccount` contains its UUID, `handle`, localized `name`,
`description`, and `status`. Clients pass the UUID to grant operations.
`cld <app> access grant … --service-account <handle>` uses the same lookup when
the command's resource resolver supplies `AccessResource.target`.

## Return names from the authorized target

Call `resolveDisplayNames(entries, { permission, locale, cloudAdmin })`
from `@k2b/cloud/server` after your service checks the viewer's current local
permission. `permission` is the effective result of that check, never client input
or a Cloud-admin role. An omitted permission grants no manager presentation.

For resource Code, managers receive `Code of <owner title>`; other viewers
receive only a localized resource-type label. An app's Code is named
`Code of <App>` for everyone, with the app's name in the viewer's language. Its
link to that app's Code in Administration › Code
(`/admin/code?sec=code&app=<appId>`) is returned only when `cloudAdmin` is true. Resource links use the owner's registered Code page and
are returned only in a managed target context.

Resolved rows include `serviceAccountOwner: "code"`, a manager-only `serviceAccountHandle`,
`serviceAccountDescription`, and an optional `serviceAccountHref`. The older
`serviceAccountKind: "code"` stays beside it until the next major version. They contain
no separate private owner-title field. Never forward a manager's response to a
different viewer. Name resolution adds no SQL statements or owner-app calls:
the existing account query reads the snapshot alongside the account kind.

The previous `POST /api/resources/code-access/accounts` route is removed.
Supply authorized names with the target's access list instead.

## Keep owner titles current

Core sets a title snapshot when it creates the Code and its account. It refreshes
that snapshot while checking an owner it already reads. When your application
renames a declared Code owner, update its snapshot in the same transaction:

```ts
import { codeOwnerTitleChanged } from "@k2b/cloud";

await sql.begin(async (tx) => {
  await tx`UPDATE inventory.items SET title=${title} WHERE id=${id}`;
  await codeOwnerTitleChanged(tx, { type: "inventory.item", id }, title);
});
```

The function accepts only this application's declared `code.owners`. It does
nothing when that owner has no Code. Keep the owner's existing permission check
before this transaction. Technical owner names remain `code:<type>:<id>` or
`code:app:<appId>`; account binding columns remain empty.

Resource Types may declare final generic labels in `codeAccount: { name,
description }`, including translated labels in `presentation.translations.<locale>.types`.
For example, Mail supplies “Code eines Postfachs” and “Dienstkonto eines Postfachs”.
These labels contain only the type, never a resource title. This avoids guessing
grammatical gender or genitive forms from the type title. Types without labels
use the generic resource wording followed by their localized type title.

## Core AI permission dialogs

Core uses the same entity endpoint for `core.ai.skill` and `core.ai.project`.
Its local Manage adapter checks the current Skill or Project grants, or the
Cloud administrator's existing recovery authority, and verifies that the
target still exists. `CoreApiOptions.principalSearchTarget` supplies this
adapter when Core builds its API. Return `undefined` for other target types
to use their declared resource reader; `false` denies the lookup. The shared
endpoint retains exact-handle matching and its user-wide Valkey budget.

Resource-bound API-key accounts have no handle: the database permits this
column only for `kind = 'code'`. This lookup does not accept their UUID or
introduce another handle.

## Wire a resource share dialog

Pass the resource's public reference as `target: { type, id }` to
`openAccessDialog()` or `PermissionEditor` from `@k2b/cloud/access/ui`.
The platform supplies **Add service account** and exact handle search. No
application lookup function or Code declaration is needed. The target's canonical
reader returns its current permission in `data.view`; Core admits the lookup
only for `admin` on that target.

When returning an access list, pass the permission already checked by the target
service to `resolveDisplayNames(entries, { permission, locale })` from
`@k2b/cloud/server`. The platform derives manager presentation from `admin`.
Readers see the resource type; target managers also see its stored title, handle,
and available Code link. App-owned Code keeps its public app name; its handle
still requires target management. Omitting the permission reveals no private
resource title or handle. Installation administration alone does not replace a
resource's Manage decision.

## Resolve a resource's Code account

On the server, use `readCodeOwnerAccount(owner, context)` from
`@k2b/cloud/server` when a resource's settings need its Code identity.
`owner` is one public `{ type, id }` resource reference. `context` is the
person transport: application servers forward the originating
cookie or authorization to Core, together with the locale, request ID and
abort signal. It is for **root requests only** (SSR, API and CLI), outside a
capability invocation. Nested `context.query`, in-process authority, app,
mandate and workload callers are refused with `FORBIDDEN` before lookup:
Core needs its child Query for the owner's live reader. The helper accepts
`CodeOwnerAccountContext`, also exported from `@k2b/cloud/server`, with
`cookie`, `authorization`, `locale`, `requestId`, `signal` and an optional
trusted server `transport`.

```ts
import type { CloudResourceRef } from "@k2b/cloud/contracts";
import { getLocale, readCodeOwnerAccount } from "@k2b/cloud/server";
import type { Context } from "hono";

export function ownerCodeAccount(c: Context, owner: CloudResourceRef) {
  return readCodeOwnerAccount(owner, {
    cookie: c.req.header("cookie"),
    authorization: c.req.header("authorization"),
    locale: getLocale(c),
    requestId: c.req.header("x-request-id"),
    signal: c.req.raw.signal,
  });
}
```

Core requires the person's **current Manage on the owner**, through its
canonical resource reader and original request authority. A Code share or
installation administration alone does not replace this check. Missing or
inaccessible owners return `NOT_FOUND`; an authorized owner without a Code
account returns `null`. Deleting Code also returns `null`. Draft, active and
paused Code keep their identity. A disabled account is returned with
`status: "disabled"`, so it is distinct from a missing account.

The result is `CodeOwnerAccount`, exported from `@k2b/cloud/server` and
`@k2b/cloud/contracts`: `{ principal, status, display }`. `principal` is a
service-account subject; `display` includes `displayName`,
`serviceAccountOwner: "code"`, `serviceAccountDescription`, and an optional
handle and Code link. The older `serviceAccountKind: "code"` is optional in the contract and
goes with the next major version; Core still sends it, because an application of the version
before refuses an answer without it. The backing Core Query is `code.owner.account`, with
`{ owner }` input and `{ account }` output. That answer has only the older field;
`readCodeOwnerAccount()` adds `serviceAccountOwner`. `codeOwnerAccount` and
`CodeOwnerAccountSchema` are exported from the contracts barrel.

The lookup makes one Core request, bounded by its own two-second settings
render allowance: one fifth of Cloud's ten-second HTTP idle window, leaving
eight seconds for other reads and rendering. The attention dot keeps its
separate 800 ms budget. Reuse the lookup result within the request. Cancellation,
transport failure and owner-provider failure reject; they never become an
authoritative absence. Capability failures retain their `code` and `status`.

To answer whether that account has access to a target, the **target service**
first checks the viewer's Manage on that target, then uses its own permission
resolver with `account.principal` as the subject. It applies the target's
lifecycle, scope and precedence rules. The person remains the request actor;
do not fabricate a Code actor. Grants and account status are separate facts,
and neither proves that a version can run. This lookup grants nothing.

For an explicit grant, pass the active account to the dialog's
[pending entries](/en/docs/identity/authorization#start-with-proposed-grants).
The ordinary grant service checks the caller’s authority on the target
inside the grant transaction.

The `filesv2.template` and `filesv2.storage` Types use `template.read` and
`storage.read` to check the same administration authority as their share editors.
Their open links lead to the corresponding administration pages. These readers
return metadata only, never template or storage contents.
