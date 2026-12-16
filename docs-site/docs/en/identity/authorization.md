---
title: Resource authorization
navTitle: Resource authorization
section: Identity and access
order: 320
description: Choose resource authorization rules, request contexts, and SQL filtering for application data.
tags: [identity, authorization, permissions, services]
updated: 2026-12-11
---

# Resource authorization

See [Who may do what](/en/docs/identity/access-model) for the access model.

For new application paths, use [permission contexts](/en/docs/identity/permission-context):
create one context after authentication, let each public domain operation choose
its required rule and level, and give private operations resource-specific
`Authorized` proofs. This context reuses pending and completed decisions across
services within one entry. Lists and recipient filtering retain the SQL rules
below.

## Existing PermissionSet paths

`PermissionSet` remains exported while applications migrate complete paths to
contexts. The snapshot examples in this reference describe that supported
contract.

Resolve snapshot permissions **once at the entry point**: an API route, SSR page,
capability handler, CLI-over-HTTP handler, job or workflow run. Pass the branded
`PermissionSet` to services as a required input. Services reuse it and do no
area or resource permission resolution of their own.

A set holds one permission level per requested resource under a private symbol.
Use fixed keys such as `item` or `venue`, and pass the resource ID alongside the
set. Never reuse it beyond one request, run or batch. Jobs and workflows resolve
again on every run; long runs resolve again for each batch.
A system job that fans out to many recipients filters them in one batched
query; a job acting for one principal resolves a `PermissionSet` per run or
batch. Authorization is best effort: revoking a grant during a running request does
not cancel work already authorized. Database and transaction invariants,
including keeping a manager and issuing a document only once, still apply.

Studio machine execution is retired. See [Studio retirement](/en/docs/operations/studio-retirement).

For machine inference, [models-only API keys](/en/docs/ai/openai-compatible-api#connect-a-machine-account)
use the service account's explicit model grants and shared account allowance.

## Permission levels

Cloud permissions are ordered:

```text
none < read < write < admin
```

Use `hasPermission()` instead of comparing strings:

```ts
import { hasPermission } from "@k2b/cloud/server";

if (!hasPermission(permission, "write")) {
  return fail(err.forbidden("Access denied"));
}
```

Applications decide what each level means for their resources. `admin` also
makes an entry a manager; see [Keep at least one manager](#keep-at-least-one-manager).

## Installation administration in a transaction

For a mutation that requires installation administration, use
`accounts.users.hasInstallationAdminInTransaction(actor, tx)` from
`@k2b/cloud/services` inside the mutation's database transaction. It returns a
boolean and keeps the current user, provider authority, and relevant settings
stable until commit. It respects the request actor's role ceiling, account expiry,
and account-category policy. Resource permissions remain a separate check.

Call it before acquiring resource, grant, or mandate locks. If account locks
must come first, only the first account lock may wait. Acquire subsequent account
locks and the remaining user and membership locks with `NOWAIT` before calling
the helper. Roll back and return a conflict on PostgreSQL
`lock_not_available`; the caller can submit a fresh request. This keeps account
and user deletion compatible with the mutation.

## Principals

An access entry grants one permission to one principal:

```ts
type Principal =
  | { type: "user"; userId: string }
  | { type: "group"; groupId: string }
  | { type: "service_account"; serviceAccountId: string }
  | { type: "authenticated" }
  | { type: "public" };
```

| Principal | Matches |
| --- | --- |
| User | One user |
| Group | Direct and nested members |
| Service account | One machine identity: resource-bound, standalone, agent, or Code |
| Authenticated | Any signed-in person, including guests |
| Public | Every caller, including anonymous requests, except Code accounts |

The authenticated tier means **All signed-in people**. It matches only
`AccessSubject.type === "user"`, including guests. Sessions, personal API keys
(`user_delegated`), a person's OAuth credentials, invocations, and mandates
retain that person's access subject. Agents and other service accounts need
a direct or group grant: authenticating a machine does not make it a person.
Public grants retain their existing behavior. Before upgrading, run the
[people-only access inventory](/en/docs/operations/app-access-upgrade#all-signed-in-people).

Public application reads can explicitly bypass the resource-grant resolver.
Venue's `venue.read` and `venue.status` allow Code accounts to read a public
Venue without a direct account grant. This is an exception to “only its own
grant row”, not a grant inherited from the public tier. Non-public Venues
still require the Code account's own row.

### Discover principals safely

Cloud's entity search is caller-scoped before it applies text, kind, provider,
or relation filters:

- full user accounts can search the account directory;
- guest accounts can find only themselves and their direct or recursively
  inherited groups;
- standalone and agent accounts with a `read` scope find only exact entries
  an administrator has shared through [Directory access](/en/docs/identity/directory-shares);
- anonymous and resource-bound callers cannot search identities.

Exact lookups accept `user_ids`, `group_ids`, and `service_account_ids`;
all remain within the caller's directory visibility. Group relation queries
return only their actual user, group, and eligible service-account relations;
exact service-account filters still apply. Recursive membership queries use
active machine recipients, as access resolution does. Direct membership
queries retain disabled members so a group manager can remove them.

`GET /api/accounts/entities` accepts optional service-account filters:

| Query parameter | Values | Default |
| --- | --- | --- |
| `service_account_kinds` | Comma-separated `user_delegated`, `resource_bound`, `standalone`, `agent` | All kinds; an empty list also allows all |
| `service_account_status` | `active` or `disabled` | Both statuses |

These filters apply only to service-account rows, before totals and pagination;
users and groups remain eligible. Unknown kinds or statuses return `400`.
For local group member selection, request
`service_account_kinds=standalone,agent&service_account_status=active` so
ineligible matches cannot displace eligible accounts. The shared `EntitySearch`
component from `@k2b/cloud/account/ui` forwards `serviceAccountKinds` and
`serviceAccountStatus` when `includeServiceAccounts` is enabled. Omit these
filters when listing direct members that may need removal after being disabled.

A group result contains the group's identity, not its members. A guest who
shares a group with another user cannot discover that user through entity
search. Applications may narrow results to accepted principal kinds, but
client-provided filters never widen the caller's server-side visibility.
Relationship filters are directory operations and remain limited to full user
accounts.

`GET /api/accounts/entities` accepts `service_account_kinds` (comma-separated
`standalone`, `agent`, `resource_bound`, or `user_delegated`) and
`service_account_status` (`active` or `disabled`). Omitting either filter
leaves that field unrestricted; an empty kind list is also unrestricted. Invalid
values return `400`. These filters apply only to service accounts, before totals and
pagination; user and group results keep their existing visibility.

### Local group recipients

Local Cloud groups accept people, nested local groups, and active `standalone`
or `agent` service accounts. A machine member inherits grants to its group and
the group's local ancestors. Removing membership or disabling the account ends
that inherited access on the next authoritative lookup. Resource-bound and
user-delegated accounts cannot join independently; a delegated credential uses
its person's access subject.

Full user accounts that manage the group, and installation administrators,
add or remove a named machine account through Accounts, its API, or
`cld accounts groups members add <group> --service-account <id-or-name> --yes`
(or the corresponding `remove` command). Membership alone does not authorize a
machine to edit groups, search the directory, or acquire an installation role.
Changing membership as a machine requires a separate direct
[local group management grant](./machine-group-management.md). A resource grant or
credential scope cannot grant an installation role either. Applications still enforce scopes and resource
(or the corresponding `remove` command). Group management remains a user-backed directory operation: membership alone does
not authorize a machine to edit groups, search the directory, or acquire an
installation role. A resource grant or credential scope cannot grant an
installation role either. Applications still enforce scopes and resource
bindings when a group grant matches.

This membership exists only in Cloud. It creates no Unix identity or FreeIPA
membership. Directory-synced (IPA) groups retain their directory policy and
cannot contain these machine accounts or local users. Manage directory
membership in FreeIPA; use a local Cloud group or a direct grant for local
recipients.

## Link access entries to the resource

Cloud owns `auth.access`. The application owns a junction table:

```sql
CREATE TABLE IF NOT EXISTS inventory.item_access (
  item_id   UUID NOT NULL
    REFERENCES inventory.items(id) ON DELETE CASCADE,
  access_id UUID NOT NULL
    REFERENCES auth.access(id) ON DELETE CASCADE,
  PRIMARY KEY (item_id, access_id)
);
```

Implement a `ResourceAccessAdapter` around that table.

```ts
const itemAccess: ResourceAccessAdapter = {
  list: (itemId) => repository.listAccess(itemId),
  add: (itemId, accessId) => repository.linkAccess(itemId, accessId),
  remove: (itemId, accessId) =>
    repository.unlinkAccess(itemId, accessId),
  count: (itemId) => repository.countAccess(itemId),
};
```

The adapter returns normalized `AccessEntry` values and keeps the platform
grant separate from the application junction table.

## Resolve one resource

Use `resolvePermissionSet(input, grants)` from `@k2b/cloud/server`:

```ts
const resolved = await resolvePermissionSet(
  { accessSubject: c.get("accessSubject") },
  {
    item: sql`SELECT access_id FROM inventory.item_access
      WHERE item_id = ${itemId}::uuid`,
  },
);
const allowed = requirePermission(resolved, "item", "write");
if (!allowed.ok) return respond(c, allowed);
return respond(c, updateItem({ id: itemId, permissions: resolved, input }));
```

The grants are `auth.access.id` UUIDs, **not resource IDs**. Each fixed key
names one requested resource; its value is a readonly UUID array or a Bun SQL
subquery selecting those UUIDs. Widened `string` keys are rejected so a
service can require `PermissionSet<"item">` instead of accepting any key.
Keep each actual resource ID paired with the set produced for it at entry.

The resolver returns `Promise<PermissionSet<Key>>` directly, using one SQL
statement for all keys, or none when all inputs are empty bare grant arrays.
Missing grants produce `none` unless the entry has established a minimum as
described below. Infrastructure errors throw.

The plain input accepts `accessSubject` (or `null` for public access) and an
optional `ceiling` permission. It requires no Hono context. Levels live in a
frozen record under a private symbol, rather than public replaceable fields.
A plain object literal without that property does not satisfy `PermissionSet`.
Spreading a resolved set retains its original levels; adding public fields
cannot elevate or rekey them. This is a TypeScript contract, not validation
of untrusted JavaScript or serialized input. Never accept a set from an HTTP body.

`requirePermission(set, key, minimum, denied?)` checks the snapshot without
SQL and returns `Result<PermissionLevel>`. Services require their exact key
and operation level before reading or mutating data; a missing or denied key
fails closed. The default failure is `fail(err.forbidden())`. Pass
`err.notFound("Item")` where the existing endpoint conceals resource existence.
Keep each endpoint's current missing-versus-denied response semantics.

### Include rights established at entry

An entry adapter may already have established a right through personal
ownership, current administration of an owning resource or application, or
installation administration. For that key, pass
`{ grants?: AccessIds | SQLQuery; atLeast: PermissionLevel }`, where `AccessIds`
is a readonly array of `auth.access.id` UUIDs. The resolver combines the higher
of `atLeast` and the matching grant level in the same SQL statement, then caps
the result by the input's credential `ceiling`. For example, an owner's
`atLeast: "write"` with `ceiling: "read"` produces only `read`.

Derive `atLeast` only from facts the entry adapter has checked itself. Never
accept it from a client, request body, or queued payload. This example reads
only ownership metadata before resolving the item's permission:

```ts
const subject = c.get("accessSubject");
const [identity] = await sql<{ owner_user_id: string }[]>`
  SELECT owner_user_id FROM inventory.items WHERE id = ${itemId}::uuid
`;
const permissions = await resolvePermissionSet(
  { accessSubject: subject, ceiling }, // The entry derives ceiling from the verified credential.
  {
    item: {
      grants: sql`SELECT access_id FROM inventory.item_access WHERE item_id = ${itemId}::uuid`,
      atLeast: subject?.type === "user" && identity?.owner_user_id === subject.userId ? "write" : "none",
    },
  },
);
return respond(c, readItem({ id: itemId, permissions }));
```

Omit `grants` when the resource has no share grants. The derived form still
uses one statement for all keys, including keys without grants. Bare UUID
arrays and subqueries keep their existing behavior. Services receive only the
resulting `PermissionSet`; they do not establish another minimum.

The grant component returns the highest matching permission.

For a user subject it includes:

- the direct user grant;
- direct and recursively nested group grants;
- authenticated grants;
- public grants.

For a standalone or agent service account it includes:

- the direct service-account grant;
- direct and nested local group grants;
- public grants.

A resource-bound account matches direct and public grants,
but has no independent group membership.

A standalone or agent account has no resource binding, so it is not capped to
one resource; its grants and its credential scopes limit it.

Do not pass `User.memberofGroupIds`. The shared resolver reads authoritative
membership itself.

To decide one resource for many subjects, for example the readers of a
[live channel](/en/docs/automation/live-updates), use
`getEffectivePermissions({ accessIds, subjects })`. It returns one permission
per subject, in the same order, with one query instead of one per subject, by
the same rules. `accessIds` accepts an array or a Bun `SQLQuery` selecting one
uuid column, so large grant sets can stay in the database.

Pass an owned Bun `SQL` pool or its transaction as the optional second argument,
`getEffectivePermissions({ accessIds, subjects }, db)`, just as for
`getEffectivePermission(params, db)`. Omit it to use Cloud's shared pool. The
batch query reads grants, junction subqueries and nested memberships through
that executor, including the transaction's uncommitted changes. It returns
only permission levels and keeps no permission cache or executor reference.
It uses the caller's transaction isolation and does not lock grants against
concurrent changes. For independent subject/resource pairs, use
`getEffectivePermissions({ resources: [{ accessIds, subject }, ...] }, db)`.
Results follow pair order, including empty grant sets and anonymous subjects,
with one SQL statement for the batch. Keep batches within the owning entry's
input or operational budget.

```ts
import { sql } from "@k2b/cloud";
import { getEffectivePermissions } from "@k2b/cloud/server";

await sql.begin(async (tx) => {
  // Read or change your resource's junction rows through tx as well.
  const levels = await getEffectivePermissions({ accessIds, subjects }, tx);
  // Use levels within this transaction; do not reuse them for later deliveries.
});
```

### Show who has access

Everyone with access of their own may see who else has access to a resource
and with which role, read-only. Access of one's own is a direct, group, or
authenticated grant. Public access alone never shows the list: anyone with the
link reads a public resource. Decide it on the server with
`getMemberPermission({ accessIds, subject })`. It follows the rules of
`getEffectivePermission` without the public tier and returns `none` for an
anonymous caller. Return the list as `AccessMember` values from
`@k2b/cloud/contracts`, through `toAccessMember(entry)`: principal, role,
display name, avatar, and service-account kind, without grant IDs, dates, or
scopes. Keep the full `AccessEntry` list for people who may manage access.

```ts
import { toAccessMember } from "@k2b/cloud/contracts";
import { getMemberPermission, hasPermission } from "@k2b/cloud/server";

const member = await getMemberPermission({ accessIds: entries.map((entry) => entry.id), subject });
if (!hasPermission(member, "read")) return respond(c, fail(err.forbidden("No access")));
return respond(c, ok(entries.map(toAccessMember)));
```

Cap a service account's member permission by its credential scopes, as for
every other check. Make the same decision before the page shows the section,
so a public-link reader neither gets the list nor sees an empty section. The
`DetailAccess` section of a [detail panel](/en/docs/frontend/detail-panels)
renders the result.

### Resolve the caller's group IDs

`getEffectiveGroups({ userId }, db?)` returns authoritative `{ id, name }`
records ordered by name. `getEffectiveGroupIds` returns just their IDs. Both
also accept `{ serviceAccountId }` for active standalone and agent accounts;
a null ID returns an empty list. Pass one identity kind at a time. Existing
user lookups keep their directory/provider rules, while machine lookups
expand only local groups.

Use these helpers for the authenticated subject's own membership, for example
to match the subject and its effective groups against people stored in a
record. This does not authorize a directory listing or expose other identities.

## Pass authorization into the service

Use `accessSubject` when resolving grants at entry, and `actor` for identity
and audit context. Services require the resulting `PermissionSet` alongside
their operation inputs and check the operation's level from it without SQL.
They do not accept a bare user ID as proof of access, call the permission
resolver again, or recheck application access.

See the complete route, service and job example in
[Services and Result](/en/docs/server/services-and-results#resolve-at-entry-and-pass-the-set).

## Limit resource-bound credentials

A resource-bound service account must pass three checks:

1. its `appId`, `resourceType`, and `resourceId` match the requested resource;
2. its service-account principal has a matching access grant;
3. its credential scope allows the operation.

The effective permission is the lower of the resource grant and the scope.

```text
resource grant: admin
credential scope: read
effective: read
```

Scopes never grant access.

At entry, validate the credential's resource binding, translate its scopes to
a `PermissionLevel`, and pass that level as `ceiling` to
`resolvePermissionSet`. Then use `requirePermission` before calling the service.
The ceiling can only lower a grant; it never creates access.

User and user-delegated actors use their user grants. Standalone, agent and
resource-bound accounts are capped by their credential scopes. Code invocations
use their verified mandate and exact account grants; Code accounts have no credentials.
Standalone, agent and Code accounts have no resource binding; resource-bound
accounts must match the application, resource type and exact resource ID.
The resolver deliberately takes generic Cloud concepts: the application
entry adapter owns its scope vocabulary and binding checks.

Collection and search endpoints must restrict a resource-bound credential's
query to its bound resource or reject it. A standalone or agent account lists
exactly what its grants cover, like a user; never reject it only because it is
not user-backed. Authentication alone must not expose every item.

See [Resource API keys](/en/docs/identity/resource-api-keys) for service-account
and credential creation.

## Repeat the check for SSR

An SSR page often calls the service directly. Its JSON route did not run.

The page must therefore:

1. use a [route policy](/en/docs/identity/route-policies);
2. resolve its own resource `PermissionSet`;
3. pass the set to the service, which requires its operation's level, and render
   only its authorized result.

Do not treat a successful page login as resource authorization.

## Filter lists in SQL

Lists, search and discovery still apply resource permission predicates inside
their SQL queries and counts. Do not fetch unauthorized rows and filter them in
memory, or resolve one set per row. Preserve the caller's subject, credential
ceiling, exact resource binding and the application's permission precedence
together in the query. A resource-bound credential must be restricted to its
bound resource or rejected before a collection query.

Use the existing `buildAccessPrincipalCondition()` predicate for canonical
principal matching, alongside the endpoint's credential and permission filters.
A `PermissionSet` contains no list subject or credential metadata. The Venue
reference in this change covers single-resource API and SSR reads; collection
services retain their existing SQL filtering until migrated with a complete
entry and list contract.

## Create and change grants

Use the shared grant services:

```ts
const created = await createAccess({
  principal: { type: "group", groupId },
  permission: "write",
});

if (created.ok) {
  await itemAccess.add(itemId, created.data.id);
}
```

| Helper | Result |
| --- | --- |
| `createAccess()` | Validate and create a platform access entry |
| `updateAccess()` | Change its permission |
| `deleteAccess()` | Delete the entry |

If linking a new entry fails, remove it again. Protect grant mutations with
`admin` permission on the resource.

### Keep at least one manager

A resource keeps at least one manager: an `admin` entry for a user, a group,
all signed-in people, or a standalone or agent service account. A group counts
regardless of its current members. Public entries never count, and neither do
resource-bound or user-delegated service accounts: they disappear with their
key or their user without passing the resource's rules.

`isManagerEntry(entry)` classifies grant rows for last-manager protection.
An authenticated admin row always counts because it keeps the resource
manageable by people. The helper takes only the entry; authorize callers with
the resource resolver before changing grants.

Check every change of an existing grant with `ensureManagerRemains()` from
`@k2b/cloud/server`, on administration routes too. At entry, resolve the set
once and require `admin`. In the mutation transaction, lock the resource and
read the entries with `serviceAccountKind` to guard the invariant:

```ts
const permissions = await resolvePermissionSet(
  { accessSubject: c.get("accessSubject"), ceiling },
  { item: sql`SELECT access_id FROM items.item_access WHERE item_id = ${itemId}::uuid` },
);
const allowed = requirePermission(permissions, "item", "admin");
if (!allowed.ok) return allowed;
const result = await sql.begin(async (tx): Promise<Result<void>> => {
  if (!(await lockAccessMutationAuthority({ subject: c.get("accessSubject"), accessId }, tx))) {
    return fail(err.forbidden("Access denied"));
  }
  await tx`SELECT id FROM items.items WHERE id = ${itemId}::uuid FOR UPDATE`;
  const before = await listItemAccess(itemId, tx);
  // The mutation service requires admin from permissions without SQL.
  const after = before.map((entry) => (entry.id === accessId ? { ...entry, permission } : entry));
  const guarded = ensureManagerRemains({ before, after, locale: getLocale(c) });
  if (!guarded.ok) return guarded;
  return updateAccess({ id: accessId, permission }, tx);
});
```

The lock makes concurrent changes see each other: two managers who lower each
other at the same moment cannot both remove the last manager. Authorization
remains best effort: an already authorized request can finish after revocation.
Only a change from at least one manager to none fails, with status `409`, code
`LAST_MANAGER`, and a localized message. The message calls the level “Manage”, as the permission
editor does; if your editor names `admin` differently, pass your localized name
as `level`. A resource that has no manager already stays repairable,
because granting a manager is always allowed. To hand a resource over, or to
recover it as an administrator, grant the new manager first and then change
the old one.

If your application's precedence lets one entry shadow another, such as a
`none` that overrides `admin` in the same tier, drop the shadowed entries from
both lists before the check, and check a new `none` grant as well. Share that
function with the permission editor, as
[Show the last manager](#show-the-last-manager) describes. Changes
outside the grants are not checked: deleting an account, a group, or a service
account, and changing group membership. Some built-in applications still use
their own older check; see
[Resources keep at least one manager](/en/docs/reference/deprecations-and-migrations#resources-keep-at-least-one-manager).

### Show names instead of IDs

Call `resolveDisplayNames()` when adapter entries do not include names. It also
accepts `{principal}` records for a proposed grant, preserves supplied fields,
and adds optional `displayName`, optional `avatarHash`, and, for service-account
principals, `serviceAccountKind`. A person's `displayName` is their display
name, or their login name when they have none, so every permission editor names
people the same way. Authorize the resource operation
before resolving names. Finish the grant transaction before calling the resolver:
it can read other principal tables and registry metadata. If a registry read
fails or expires, managers still see the stored Code title snapshot and handle.
Other viewers see the generic Code type label; translated type details and
resource links require registry metadata.
A confirmation should show both name and principal ID;
names are presentation, never identity or authorization.

Missing principals have no `displayName`; audiences carry no stored name.
Use `principalLabel(entry, locale)` from `@k2b/cloud/shared` or
`@k2b/cloud/access/ui` whenever naming a principal for people. It localizes
audiences and missing names, formats group names for the locale, and never
falls back to an ID. Keep IDs beside the name in confirmations as described
above. The permission editor uses this helper for names, avatars, and
accessible labels. A missing person reads “Unknown person”, a missing group
“Deleted group”, and a missing service account “Unknown service account”
(or “Unknown agent” when its kind is known).

Return resolved entries from grant responses too: call
`resolveDisplayNames([entry])` after authorizing the grant. The editor keeps
picker metadata when the response omits it; supplied server metadata wins.
Do not resolve additional identities for viewers who cannot already see them.

### List and pick principals

`listUsersWithAccess()` expands direct user and nested group grants for bounded
pickers. It supports search, included and excluded user IDs, a minimum
permission, and a limit from `1` to `500`. It does not expand `public` or
`authenticated` into every account.
Search results list exact login-name matches first, then exact display-name
matches, so a limit never hides them.
Search also matches the sorted, space-separated list of distinct granting group
names, preserving word order within each name. Each name occurs once even when
several grants target the same root, a person belongs to several of its
subgroups, multiple inheritance paths reach that person, or different roots
share the same name. A search phrase can span two different names in this list.

For a bounded machine-recipient query, use
`recursiveServiceAccountGroupIdsSubquery(serviceAccountId)` from
`@k2b/cloud/server`. It accepts an account ID or a Bun SQL fragment for a
correlated account column and selects group IDs by the same local, active,
independent-account rules as access resolution:

```ts
const groups = recursiveServiceAccountGroupIdsSubquery(sql`account.id`);
// Inside a resource-scoped auth.access join:
const namedRecipient = sql`a.service_account_id = account.id
  OR a.group_id IN (${groups})`;
```

Join only that resource's grants, require the operation's permission level,
and keep active-state and resource-binding checks on candidates. The direct
branch can include a resource-bound account only when its binding matches.
User-delegated accounts are not independent recipients. Never expand public
or authenticated grants into assignable accounts. Spaces uses these
named-recipient rules for both people and machines; credential scopes still
or authenticated grants into assignable accounts. Credential scopes still
cap operations performed by the selected account.

Keep grant editing and credential creation separate. The permission editor
must not display raw keys or own secret lifecycle.


For assignment forms that need identity selection without permission levels,
use `PrincipalPicker` from `@k2b/cloud/access/ui`. Its `onSelect` callback returns
a `Principal` and display metadata: `displayName`, optional `avatarHash`, and,
for service accounts, `serviceAccountKind`. The consumer owns persistence and authorization.
Pass `existing` to exclude already selected principals. Users and groups are
searched through Accounts after two characters; personal Linux groups are left
out, so people are granted directly. All signed-in users are
available by default; `allowAuthenticated={false}` removes that option.
Service accounts and agents are included by default. Set
`allowServiceAccounts={false}` only for a documented identity requirement.
Public selection requires `allowPublic`. `PrincipalPicker` leaves service-account
kinds and status unrestricted unless `serviceAccountKinds` or
`serviceAccountStatus` is supplied. `PermissionEditor` forwards both options
and defaults grant selection to active accounts; existing grant rows remain
visible. Use the filters to match the resource's accepted recipients. `serviceAccountFilter` narrows the offered service accounts further on the
client, for example to accounts bound to this resource. They never widen
directory visibility; the service still checks every assignment. This picker grants no access itself.

On a page built with `@k2b/ui/v2`, use `PrincipalPicker` from `@k2b/cloud/access/v2`, such as for the people of a new
chat. It holds the chosen principals as chips, each removable by its name, with `value` and `onChange`
(`PickedPrincipal[]`). "Add" opens the search beside the field; on the phone it is a sheet. The search is the same
directory search with the same options (`existing`, `target`, `allowAuthenticated`, `allowPublic`,
`allowServiceAccounts`, `kinds`, `serviceAccountKinds`, `serviceAccountStatus`, `serviceAccountFilter`,
`takenReason`, `findServiceAccount`): it waits 200 ms after typing and aborts an older search. Each match shows its
face (a person's avatar, a group's or a Code account's mark) and its kind. A principal already on the list stays
dimmed with `takenReason`, or is left out without one. The keyboard moves from the search into the list, and Space
picks. With `single`, a pick replaces the one before and closes the search; the v2 `PermissionEditor` adds this way:
one principal, its level, **Add**. The same rule for service accounts applies to both pickers.

```tsx
import { type PickedPrincipal, PrincipalPicker } from "@k2b/cloud/access/v2";

const [people, setPeople] = createSignal<PickedPrincipal[]>([]);
<Field label="People">
  <PrincipalPicker label="People" value={people()} onChange={setPeople} allowAuthenticated={false} />
</Field>
```

### Keep the editor mounted across refetches

`PermissionEditor` mounts from `initialEntries` and keeps its own copy after
successful changes. It keeps rows by entry id and merges a later changed
`initialEntries` list once no change is saving. Rows the caller changed since
its previous list replace the editor's rows; unchanged rows keep the editor's
confirmed result, so a refetch that started before a save does not undo it.

Keep the editor mounted during a refresh. Do not wrap it in a keyed `Show` or
`Match`, or hide it while a query is refreshing: remounting drops keyboard
focus and closes open group member lists. The `access-editor-mounts`
repository check enforces these mounting rules.

### Expanded access lists

Use `expanded` for a full access list with a separate Add action, per-row save
feedback, and two-line principal labels. `placeholder` changes the picker hint;
`signedIn={{ label, description }}` names the all-signed-in audience in both
the picker and the rows. `entryDetail(entry)` supplies the expanded row subtitle,
for example an authorized group-member count. Expanded rows do not fetch or
expand group membership. Compact resource editors retain their Members toggle.
These presentation props never change authorization.

When `canEdit` becomes false, expanded rows hide failed-change messages and
retries. The caller explains why editing stopped and provides recovery.
Re-enable editing after reading the canonical list; old failed changes and
their retries are then cleared.

### Edit access in a dialog

`openAccessDialog()` from `@k2b/cloud/access/ui` opens who may use one resource
as one list, with "What changes" below it. Nothing applies before **Save**: rows
show what is pending ("New", "before View", "Will be removed" with **Undo**),
and the summary lists each change once. Save asks again only when someone loses
access, then calls the same `grantAccess`, `updateAccess`, and `revokeAccess`
seams as `PermissionEditor`, one at a time: new grants first, then raised levels
and removed denials, then lowered levels, other removals last, so the resource
always keeps a manager. A failed call stops the
save; changes already saved stay saved, and the dialog keeps exactly the open
ones with **Try again**. Closing with open changes asks before discarding them.

#### Start with proposed grants

Pass optional `pendingEntries` to open the dialog with proposed grants already
shown as unsaved changes. Each `PendingAccessEntry` contains `principal`,
`permission`, optional `scope`, and server-supplied `display` metadata.
Use it for a handful of server-supplied proposals; never build proposals from URL state.
The type is exported from both `@k2b/cloud/access/ui` and
`@k2b/cloud/access/v2`. For example, after the server resolves a resource's
[Code account](/en/docs/identity/code-service-account-handles#resolve-a-resources-code-account):

```ts
import type { PendingAccessEntry } from "@k2b/cloud/access/v2";
import type { CodeOwnerAccount } from "@k2b/cloud/contracts";

export function proposeCodeEdit(account: CodeOwnerAccount | null): PendingAccessEntry[] {
  return account?.status === "active"
    ? [{ principal: account.principal, permission: "write", display: account.display }]
    : [];
}
```

Keep `initialEntries` or `loadEntries` for the **stored** grants. Proposals
are seeded after the baseline loads, including a failed load's retry. Equal
principals and scopes merge; adequate stored grants are never lowered, and
other scopes stay unchanged. A weaker grant becomes a visible pending change;
an explicit stored denial for that principal and scope blocks the proposal.
Read-only dialogs ignore proposals, as do proposals
outside `allowedLevels`; Code accounts still cannot receive Manage.

No callback runs when the dialog opens. The person can edit or discard the
proposal, and **Save** is the only write. A partial failure keeps exactly the
unsaved changes for retry. Removing or discarding a proposal does not add it
back while editing. All callbacks still require live server authorization.

#### Edit access alongside settings

Use `AccessEditor` from `@k2b/cloud/access/v2` inside a settings dialog or page.
It adds the access draft to the same `createSettings()` controller as the
resource fields. The host reviews removals before any write. Provide
`loadEntries` to check the grants again before saving. With `initialEntries`
the editor can show the first rows immediately. Both reads must include the
same kinds of entries.

```tsx
<AccessEditor
  settings={settings}
  target={target}
  resourceName={name}
  initialEntries={entries}
  loadEntries={loadEntries}
  grantAccess={grantAccess}
  updateAccess={updateAccess}
  revokeAccess={revokeAccess}
/>
```

A linked page that unmounts tabs can call `createAccessEditor(props, settings)`
in the page owner and render the returned component on its access tab. Keep the
controller bound to one resource. After a partial save, retry sends only the
remaining changes. The server still checks every grant and the last manager.
A preflight read cannot prevent a concurrent write after that read.

#### Dialog layout and behavior

On a page built with `@k2b/ui/v2` (its layout has `ui: "v2"`), import
`openAccessDialog` from `@k2b/cloud/access/v2` instead. It takes the same props,
keeps the same draft, rules, questions, and saving order, and opens a v2
`Dialog` in its own v2 scope, so it works from any island. It is a separate
entry, so pages that are still v1 do not load v2. Pass v2 content as
`extraSections`, such as `ResourceApiKeys` from the same entry: the same props
as the v1 component, one row per key, an inline form for name, level and expiry, and its token shown once to copy. `AccessSummary` from the same entry
shows the members as one stack of faces with "+n" and the same line as v1.
`AccessList` from the same entry takes the same props and an optional `label`
and lists the grants in full, one row each: the face, the name, what it is
("Person", "Group", "Service account · code-werkstatt-7f3a") and its strongest
level. Use it where a settings page shows who has access as a list: its rows
stand flush with the column around them, with small faces (`List flush`). Like the
summary, it leaves out API keys and denials. In the v2 dialog, summary and
list, people and agents show their avatar; groups, Code's accounts, API keys
and the audiences show a mark in their kind's colour.

The v2 dialog lists access by kind: **People**, **Groups**, **Agents**,
**Service accounts**, **API keys**, **General**, and inherited access. One add
field (a person with a plus, "Add a person, group or agent", "Add …" on the
phone) adds a person, group or agent by name or a service account by its exact
handle; the level for new entries stands beside the field as "as View" and is
chosen there before adding, and a level the principal may not have (Manage for
Code) falls back to its first level. Results stand above the list while the
field holds a search, each new one saying the level it gets ("+ as View"); a result already
listed says its level and, when chosen, highlights its row instead of adding it
again. A section shows eight rows and every staged one, with **Show all** for the
rest. Staged changes stand in the v2 unsaved bar in the dialog's foot ("3
changes not saved · Discard · Save"); a failed save keeps the open changes there
with **Try again**. Without changes the foot offers **Close** at the same height.

Pass `inherited: [{ from, href, entries }]` for access that applies because it is
given on a container that holds the resource. The dialog shows it
read-only under "Inherited from …" with a link to `href`, where it is changed.
It is display only: the server stays the authority for what applies.

The last entry that manages the resource keeps Manage: its lower levels and its
removal are disabled, counted on the result after saving (`effectiveEntries`
applies as in the editor). "All signed-in people" and "Public with link" are
switches under **General** (`allowAuthenticated`, `allowPublic`, `publicLink`).
The signed-in person is marked "You" in the list; the dialog reads them from the
page's shell data, so no app passes them.
Turning on public access warns that nobody changes anything without signing in;
pass `publicWarning` when visitors can do more, for example send a published
form. Each stored entry is its own row, so a principal with a grant and a denial
shows both. A **General** switch follows that audience's denial when one is
stored and shows off; turning it on changes the denial into the first offered
level, and further entries of the audience appear in the list. Removing a denial
asks nothing, because nobody loses access by it, and **Undo** is disabled when
it would leave the resource without a manager.
The search offers people, groups, and agents; it never finds the account of an
object or app by name. Someone already on the list stays in the results, greyed
with their level, and a search without results names what was searched.

Each row's level opens a menu of the offered levels, each with one sentence on
what it means, and **Remove** at its foot. Pass `description` in
`allowedLevels` for wording that fits the resource; otherwise the dialog uses
general sentences. Read-only (`canEdit: false`) names who manages the resource,
shows **General** in words, and offers only **Close**. Pass `loadEntries(signal)`
instead of `initialEntries` to open the dialog at once: rows that are still
loading take the list's place, and a failure offers **Try again**.

Pass the resource reference as `target: { type, id }`. The shared dialog
provides **Add service account** and exact handle lookup automatically, including
the same lookup from the search for people. It sends this target to Core, which
checks current Manage and applies the shared rate limit. Applications do not
implement a lookup callback. Code accounts (`serviceAccountKind: "code"`) appear in that section,
never offer Manage, and the section shows one note, naming the resource,
which includes "Whoever edits the code acts with this right." while accounts
are listed. The empty section explains how to add one; the note and empty text
hide while adding an account. Long names wrap instead of being cut. Each row's
second line is the entry's `serviceAccountDescription` with its level, such as
"Service account of a mailbox · may edit"; read-only, it says only "May edit",
and the row has no controls. When the entry carries `serviceAccountHref`, the
name links there in a new tab, so an unsaved draft stays. Read-only, the
section appears only when accounts are listed. The v2 dialog has no separate
**Add service account**: its one field takes the exact handle, and the section
appears once an account is listed.
In the v1 dialog, **Add service account** sits beside the section's title with its full label at
every width and opens a field with
**Cancel**; the sheet scrolls it into view. A complete handle is looked up
as it is typed, and its hit appears below the field with the "Service account"
badge; choosing it adds the row. A new account starts with Edit where the
resource offers it, and "What changes" adds "The code may do everything Edit
allows, not only what it calls today." Core answers only
someone who manages that resource, returns nothing for any other handle,
and never searches by name. The search for people uses the same lookup when
someone types an exact Code handle (`code-` and 10 characters, exported as
`CODE_ACCOUNT_HANDLE_PATTERN` from `@k2b/cloud/contracts`) instead of the
directory. Its hit carries the "Service account" badge, says that it goes to
Service accounts, and becomes a new row in that section; the sheet scrolls that
row into view. The lookup carries
the server's `serviceAccount.description`, such as "Service account of a mailbox",
for its second line; the new row keeps it. A name, a prefix, or a handle Core
refuses finds nothing there. Without a target or lookup override the
**Service accounts** section shows existing rows only. `extraSections` adds further sections, such
as the resource's object API keys. When opening the dialog from an event handler,
construct the section in a property getter:

```tsx
await openAccessDialog({
  ...accessProps,
  get extraSections() {
    return <ResourceApiKeys {...keyProps} />;
  },
});
```

The dialog reads the getter within its render scope and owns the section's
cleanup. If you pass an already-created section, construct it within the
caller's own scope and tie its requests to the `signal` you pass. The service
still checks every grant change.

**Service accounts** lists only the accounts that Code of an object or an app
runs as, with the kind `code`. The account behind an object's API keys
(`resource_bound`) is labelled "API key" and has its own **API keys** section.
It is never called a service account.

When the dialog opens from settings that can close on their own, pass their
`signal`. Aborting it closes the dialog without asking and sends nothing that is
still pending; changes already saved stay saved, and the dialog resolves
`false`. Reload the list after any change your seams saved, also when the
dialog resolves `false`: a save can fail halfway and the person can discard
the rest.

Settings open the dialog from a summary instead of a second list:
`AccessSummary` from `@k2b/cloud/access/ui` shows a few faces and one line such
as "3 people, groups and agents · All signed-in people: off · 1 service
account". It counts each principal once, at its strongest grant, and leaves out
a part without entries. API keys keep their own section. The faces open the
full list with each level. Pass the same `allowedLevels`, `effectiveEntries`, and
`allowAuthenticated` as to the dialog, so the levels read in the app's words,
shadowed grants do not count, and a resource without "All signed-in people"
leaves General out of the line unless a stored entry for it remains.
Put **Edit access** with the `ti-lock-access` icon beside it. Someone who
cannot open the dialog still needs the full list, for example the read-only
`PermissionEditor`.

### Confirm access changes

A `beforeChange` confirmation keeps its opener focusable so Cancel can return
to it. The editor prevents another change while confirmation is pending and
disables controls once saving begins. If editing stops or the editor closes
before confirmation finishes, the pending change is not sent.

### Code with access

A `code` service account receives `read` or `write` through the target's normal
`grantAccess` callback, just like another principal. Pass
`serviceAccountKind: "code"` in both selected display metadata and stored
`AccessEntry` rows. `PermissionEditor` shows ordinary editable rows, filters out
Manage even when `allowedLevels` includes it, and uses the normal update and
revoke callbacks. Each row explains that anyone editing the Code acts with
this permission. Existing loading, save, failure and retry feedback applies.

`PermissionEditor` also accepts `target: { type, id }`. Editable resource
sharing then includes **Add service account**, with exact handle lookup and the
ordinary grant, failure, and retry behavior. Read-only editors offer no lookup.
Neither editor requires a Code declaration in the application.

For a share surface with additional grant fields, such as a relative path,
compose `ServiceAccountSection` from `@k2b/cloud/access/ui` with those fields.
It is the access dialog's own **Service accounts** section: the title with its
count, **Add service account** beside it, the rows you pass as children, the
handle field, and the note under the rows or the empty text. Pass `target`,
`resourceName` for the note, `count`, `hasRows`, `disabled`, and
`add(account)`, which saves the grant and resolves `false` when it failed so
the field keeps the handle and the hit for retry. A complete handle is looked
up as it is typed or pasted, and the hit shows the Code icon, its description
and the **Service account** mark.

Render each row with `AccessRowFrame`, `AccessRowControls` and
`AccessLevelMenu`, the dialog's row parts. `serviceAccountLine(locale, ...)`
gives the second line from the server's description, such as "Service account of
a mailbox · may edit", and `serviceAccountLevels(locale)` the levels View and
Edit; never offer Manage. Files machine storage keeps Code accounts in this
section, each row with its path after the line, while people, groups, and agents
stay in its path grants. `ServiceAccountLookup` remains for an inline editor
that only needs the button and the field.

`PrincipalPicker` accepts a Code account supplied in a result. It does not add a
name-search path; the general directory excludes Code accounts. Pass
`target: { type, id }` to use the shared exact-handle lookup by default, or
override `findServiceAccount(handle, signal)` with the resource as the target to let an
exact handle find the account: such a query asks only that lookup, and the
hit carries a "Service account" badge. Exact handle
lookup requires a target that the caller manages, as described in
[Code account handles](/en/docs/identity/code-service-account-handles).

The target application's access list supplies authorized Code names; see
[Code account handles](/en/docs/identity/code-service-account-handles).
Activation-created shares are normal access entries too. Activation no longer
inspects, grants or removes target shares. Restoring access requires an explicit
normal share operation by a target manager.

`createAccess` and `updateAccess` reject `admin` for a Code account, and the
database rejects direct inserts and updates too. Code accounts inherit no
group, authenticated or public grant. Use the canonical principal predicates
for joined queries and the shared permission resolvers for single or batched
subjects. Credential ceilings and the exact `accessSubject` still apply;
configuration that names a target supplies no permission.

#### Retain manager authority while changing a grant

Use `lockAccessMutationAuthority` from `@k2b/cloud/server` in the same SQL
READ COMMITTED transaction that changes the share. Other isolation levels are
refused. Pass the current `subject` and either the
recipient `principal` on create or the `accessId` on update/removal. An access
ID may also be a SQL fragment selecting the internal UUID from an application's
public short ID. A subject whose account is missing, inactive or expired fails the check.

Resolve the entry's `PermissionSet` once, including credential ceilings. Inside
the mutation transaction, acquire this authority lock before the resource lock.
Then lock the target with the same lock used by every grant or ownership change.
The mutation service requires its level from the set without SQL and preserves
the last-manager invariant.
The helper retains account, person and directory authority; it grants no
permission. It waits for settings and directory writers or maintenance before
locking people and accounts. That wait uses at most half the ordinary
10-second request budget: five seconds across all directory tables. It releases
partial locks before waiting, so directory writers can finish even when they
update tables in another order. A shorter transaction statement or lock timeout
still applies, and the helper restores the previous statement timeout after
waiting.

An exhausted directory wait or a conflicting identity row lock throws
`AccessMutationBusyError`, aborting the transaction. It carries HTTP 409 and
`retryable: true`; pass that response through so the caller can retry the
complete operation. Do not resolve again in the service after waiting; the
authorization snapshot remains best effort.
Only trusted initialization or recovery paths may pass `subject: null`.

```ts
const result = await sql.begin(async (tx) => {
  if (!(await lockAccessMutationAuthority({ subject, principal }, tx))) {
    return fail(err.forbidden("Access denied"));
  }
  // The entry already resolved permissions and required admin; lock the target here.
  // Pass the set to the mutation service; keep the manager invariant in tx.
  // Insert the grant and its resource link in this same transaction.
});
```

Code access adapters have been removed. Normal grants and their revocation
use the same entry resolution and domain service as other principals.

To share a Code itself with its editors and readers, spread
`codeSharing(locale)` from `@k2b/cloud/access/ui` into the editor. It offers
Reader (`read`) and Editor (`write`) and allows only people and groups:

```tsx
<PermissionEditor {...codeSharing(locale())} initialEntries={shares} grantAccess={grant} updateAccess={update} revokeAccess={revoke} />
```

### Restrict editor levels by principal

`PermissionEditor` from `@k2b/cloud/access/ui` accepts either an `allowedLevels`
array or a function `(principal: Principal) => AllowedLevel[]`. The function is
used for both new grants and existing rows. For example, return `["read"]` for
public recipients and `["read", "admin"]` for users and groups. A single allowed
level renders as a fixed badge. Enforce the same restriction in the resource's
service; the editor does not authorize requests.

A pick appears at once as a pending row. The picker keeps focus but accepts no
new pick until the server answers, so `grantAccess`, `updateAccess`, and
`revokeAccess` never run concurrently from one editor. A failed grant removes
its row and shows the error, also when the dialog closed meanwhile.

### Offer a level on part of the resource

An `allowedLevels` entry may carry a `scope`: the level then applies to a
narrower part of the resource that the application defines, such as Mail's
conversations assigned to the person. The editor lists it next to the
whole-resource levels with its own `label`, `icon`, and an optional
`description` in the level menu. It shows an entry's level by its `level` and
`scope` together and passes the chosen `scope` to `grantAccess` as the fourth
argument and to `updateAccess` as the third; a whole-resource level passes
`undefined`. Return `scope` on the `AccessEntry` of a scoped grant. A scoped
grant never counts as a manager. The application stores the scope and enforces
it in its service.

While a change saves, rows keep their permission pickers, disabled until it
finishes; only the changed row shows progress and, for a level change, the
chosen level. If the update fails, it returns to the stored level and shows
an error.

### Show the last manager

When exactly one entry is a manager, as defined in
[Keep at least one manager](#keep-at-least-one-manager), the editor keeps its
row from changing: the lower levels are disabled with a short explanation, and
the remove button is disabled with the same explanation as its hint and its
accessible description. The row
keeps its size, so granting a second manager unlocks it without moving
anything. The editor counts only the entries it shows; the service stays the
authority, and its `LAST_MANAGER` message reaches the person as an error.

If your service drops shadowed entries before the check, pass the same function
as `effectiveEntries`. The editor calls it with its current entries and counts
managers only among the entries it returns; when exactly one remains, it locks
that row. Without it, a person and a manager whose `admin` a same-principal
`none` overrides look like two managers: the editor offers to lower the person,
and the service refuses.

```tsx
<PermissionEditor
  initialEntries={entries}
  effectiveEntries={unshadowedGrants}
  grantAccess={grantAccess}
  updateAccess={updateAccess}
  revokeAccess={revokeAccess}
/>
```

The lock matches the service's refusal when only a `none` shadows other
entries. The editor never offers `none`, so a change to another
row cannot hide the remaining manager, and lowering or removing that manager
brings no other one into effect. Under other rules, for example when the latest
of two `admin` grants wins, the editor can lock a row whose change the service
accepts.

Pass the editor every entry that can count as a manager, and, with
`effectiveEntries`, every entry that can shadow one, such as a `none`. Agents
and standalone service accounts manage a resource like people do, so they keep
their row and their kind label. Hide only entries that do neither: an editor
next to
[`ResourceApiKeys`](/en/docs/identity/resource-api-keys#add-the-api-key-ui)
hides the resource-bound entries that the key list manages. An editor that hid
an agent with “Manage” would lock the person who manages next to it, although
the service accepts their change. One that hid a shadowing `none` would count
the manager it hides and offer a change the service refuses.

Rows for all signed-in users and for the public always show the editor's
localized label, whatever `displayName` the entry carries.

A member list of your own that loads its entries page by page cannot count the
managers it shows. Let its service return the number of managers, counted the
way its `ensureManagerRemains()` check counts them, and lock a row when
`isManagerEntry(row)` from `@k2b/cloud/access/ui` is true and that number is 1.

### Show service-account kinds

Editor rows and picker results show one icon and label per service-account
kind:

| Kind | Icon | Label |
| --- | --- | --- |
| `agent` | `ti-robot` | Agent |
| `standalone` | `ti-robot` | Agent |
| `code` | `ti-code` | Code |
| `resource_bound` | `ti-key` | API key |
| `user_delegated` | `ti-user-key` | Personal |

Picker and entity-search results for resource-bound accounts show the app,
resource type, and resource ID instead of the label, because several such
accounts often share a name.

A row reads the kind from the entry's `serviceAccountKind`. Return entries
from `resolveDisplayNames()`, or select `auth.service_accounts.kind` next to
the name, both from the list and from `grantAccess`. A form that keeps new
grants as a draft builds the entry from the `display` argument of
`grantAccess`, which carries the kind the picker showed. An entry without a
kind, or with a kind that the app's `@k2b/cloud` version does not know yet,
shows a key icon and no label. A form that renders its own rows for
`PrincipalPicker` selections, such as the AI cost limit rules, keeps
`serviceAccountKind` from `onSelect` and uses the same icons and labels.

On narrow screens the name and the label stay on one line. When both do not
fit, each gets an equal share and the shorter one stays whole.

### Show who a group grant reaches

A group row has a “Members” toggle beside the group name. It expands a list
below the row of the people and active standalone or agent accounts that
currently receive access through the group: its direct members and the
members of nested groups, using the same membership rules as access
resolution. The count includes these recipients, with machine names and kind
labels in the list. It shows 20 members at a time; further pages load only
when the viewer asks for them. The editor needs no extra props or server routes for this.

The first page loads when the row appears, so the list usually opens
complete. The row itself never changes when it arrives: the toggle keeps its
label and stays whole on narrow screens, and the group name truncates
instead. Only the viewer's own selection pushes the rows below down.

The editor reads members from the Accounts entity search in the browser, with
the viewer's own [directory visibility](#discover-principals-safely). Full
user accounts see the count and the names. Guest accounts are refused member
lists by the server, so the expanded list says that their account cannot see
the members. Applications cannot widen this from the client.

For a directory (FreeIPA) group, the expanded list also says that local
users, such as guests, and machine accounts cannot be members and need a
local Cloud group or a direct grant. Cloud rejects these recipients in
directory groups. Change eligible membership in the directory, or grant the
local recipient separately.

## Machine-owned file storage

For independently owned file storage and explicit path grants, see
[Files machine storage](/en/docs/identity/files-machine-storage).

## Local group management by machines

Standalone and agent accounts can receive a direct, revocable local group
management grant, separate from membership. A matching token scope is also
required. See [Machine group management](./machine-group-management.md).
