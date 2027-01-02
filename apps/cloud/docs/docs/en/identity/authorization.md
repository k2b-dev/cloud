---
title: Resource authorization
navTitle: Resource authorization
section: Identity and access
order: 320
description: Choose resource authorization rules, request contexts, and SQL filtering for application data.
tags: [identity, authorization, permissions, services]
updated: 2027-01-02
---

# Resource authorization

See [Who may do what](/en/docs/identity/access-model) for the access model.

Use [permission contexts](/en/docs/identity/permission-context) for authenticated operations.
Let each public domain operation choose
its required rule and level, and give private operations resource-specific
`Authorized` proofs. This context reuses pending and completed decisions across
services within one entry. Lists and recipient filtering retain the SQL rules
below.

Create a fresh context for each HTTP request, SSR load, capability invocation,
job attempt or bounded batch. CLI commands that call an API use its HTTP
entry. On resume, resolve current authority again. A system job that fans
out to many recipients filters them in one batched query.

Studio machine execution is retired. See [Studio retirement](/en/docs/operations/studio-retirement).

The [OpenAI-compatible API](/en/docs/ai/openai-compatible-api#connect-a-client) decides for
itself which key opens it. A service account with rights of its own uses the AI models of its
person there after the person added it. Nowhere else does this account count as the person.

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
| Service account | One machine identity: of the organization, of an object, of Code, or of a person with rights of its own. Never the account with which an application signs in |
| Authenticated | Any signed-in person, including guests |
| Public | Every caller, including anonymous requests; for accounts of an object and of Code only up to `read` |

The authenticated tier means **All signed-in people**. It matches only
`AccessSubject.type === "user"`, including guests. Sessions, personal API keys
(`user_delegated`), a person's OAuth credentials, invocations, and mandates
retain that person's access subject. Other service accounts need
a direct or group grant: authenticating a machine does not make it a person.
Public grants still match them;
[Who gets a public grant](/en/docs/identity/public-and-anonymous-access#who-gets-a-public-grant)
says at which level. Before upgrading, run the
[people-only access inventory](/en/docs/operations/app-access-upgrade#all-signed-in-people).

Public application reads can explicitly bypass the resource-grant resolver.
Venue's `venue.read` and `venue.status` allow Code accounts to read a public
Venue without a grant row, because the public page of a Venue is a setting and
not a public grant. Other Venues still require the Code account's own row.

### Discover principals safely

Cloud's entity search is caller-scoped before it applies text, kind, provider,
or relation filters:

- full user accounts can search the account directory, except for accounts that
  act with all rights of a person;
- guest accounts can find only themselves and their direct or recursively
  inherited groups;
- accounts of the organization with the right to read find only exact entries
  an administrator has shared through [Directory access](/en/docs/identity/directory-shares);
- anonymous and resource-bound callers cannot search identities.

An account of a person with rights of its own appears only in the results of the
person who owns it. Nobody else finds it, not even with its exact name or ID. Only the administration shows it to
administrators, in the [list of keys](/en/docs/identity/service-accounts#see-every-key-and-its-owner)
and on the record of the person.

Agents and other programs find recipients with the query `core.entities.search`. It gives a
person the entries that they may see here. A program with all rights of this person
gets the same entries in the same order, if its sign-in may read. An account with rights of
its own gets `403`, also one of the organization with shared directory entries.

An account that acts with all rights of a person, such as the account of a
personal API key, carries a name that the person typed. The search leaves it out
for active and ended keys, for every filter and in the total. People do not find
their own keys here either; those stand under **My account → Service accounts**. Only
administrators get these accounts, when they ask for them with
`personal_account_access=owner`.

Nothing can be shared with the
[account with which an app signs in](/en/docs/identity/service-accounts#the-account-with-which-an-app-signs-in),
so the search leaves it out as well, for every filter and in the total. Only
administrators get these accounts, when they ask for them with
`sign_in_accounts_of_apps=true`. Do not send this parameter from a search for somebody to
share with. The audit log finds these accounts too, in a search of its own.

Exact lookups accept `user_ids`, `group_ids`, and `service_account_ids`;
all remain within the caller's directory visibility. Group relation queries
return only their actual user, group, and eligible service-account relations;
exact service-account filters still apply. Recursive membership queries use
active machine recipients, as access resolution does. Direct membership
queries retain disabled members so a group manager can remove them.

`GET /api/accounts/entities` accepts optional service-account filters:

| Query parameter | Values | Default |
| --- | --- | --- |
| `service_account_owner` | `organization`, or `me` for the caller's own accounts that have only the access they were given | Every owner |
| `personal_account_access` | `owner`. Of the accounts of people, only those that act with all rights of their person. Only administrators get them; anybody else gets no account of a person | The caller's own accounts that have only the access they were given |
| `service_account_status` | `active` or `disabled` | Both statuses |
| `sign_in_accounts_of_apps` | `true`, only for administrators | Without the accounts with which apps sign in |
| `shared_agents` | `true` or `false`: whether the caller also finds the accounts of the [shared agents](/en/docs/identity/service-accounts#the-account-of-a-shared-agent) that they manage | `true`; with `service_account_owner=organization`, `false` |

These filters apply only to service-account rows, before totals and pagination;
users and groups remain eligible. An unknown value returns `400`.
For local group member selection, request
`service_account_owner=organization&service_account_status=active` so
ineligible matches cannot displace eligible accounts. The shared `EntitySearch`
component from `@k2b/cloud/account/ui` forwards
`serviceAccountStatus` when `includeServiceAccounts` is enabled. Omit these
filters when listing direct members that may need removal after being disabled.

Each service account in the answer has `serviceAccountOwner`: `organization`, `person`, `object`,
or `code`; see [Show names instead of IDs](#show-names-instead-of-ids). Do not confuse it with the
filter `service_account_owner` above, which chooses the accounts that are found. It also has
`serviceAccountAccess`: `owner` if it acts with all rights of its person, otherwise `own`.

To offer a person their own accounts before they type, request
`kinds=service_account&service_account_owner=me&service_account_status=active` without
`search`. `per_page` limits the answer, and `exclude_service_account_ids` leaves out the
accounts that are on the list already. A guest gets their own accounts too. A program that
acts with all rights of a person gets what the person gets, and an account of the
organization gets nothing.

A group result contains the group's identity, not its members. A guest who
shares a group with another user cannot discover that user through entity
search. Applications may narrow results to accepted principal kinds, but
client-provided filters never widen the caller's server-side visibility.
Relationship filters are directory operations and remain limited to full user
accounts.

### Local group recipients

Local Cloud groups accept people, nested local groups, and active service
accounts of the organization. A machine member inherits grants to its group and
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

Declare a rule once in the application. Supply a subquery that selects the
grant IDs for the canonical resource ID. Each operation chooses its minimum.

```ts
const item = grantRule({
  name: "items.item",
  accessIds: (id) => sql`SELECT access_id FROM items.item_access WHERE item_id = ${id}::uuid`,
});

async function rename(permissions: PermissionContext, id: string, title: string) {
  const allowed = await permissions.require(item, id, "write");
  if (!allowed.ok) return allowed;
  return renameItem(allowed.data, title);
}

async function renameItem(target: Authorized<typeof item, "write">, title: string) {
  const id = authorizedId(target, item, "write");
  await sql`UPDATE items.items SET title = ${title} WHERE id = ${id}::uuid`;
  return ok();
}
```

Pass a custom denial such as `err.notFound("Item")` as the fourth argument
to `require` when the service hides resource existence. Use `requireMany` for
a known group of targets that must all pass. For anonymous access, check
[public grants or a validated share](/en/docs/identity/public-and-anonymous-access).

### Include rights established at entry

A rule's `pre(authority, id)` may return `{ floor: "write" }` for a verified
owner or `{ deny: true }` to reject the target. Derive a floor only from
trusted facts about that exact resource. The credential ceiling still
applies. For ownership stored in the database, load current facts with
[an application loader](/en/docs/identity/permission-context) on the same
executor as the operation.

The grant component returns the highest matching permission.

For a user subject it includes:

- the direct user grant;
- direct and recursively nested group grants;
- authenticated grants;
- public grants.

For a service account of the organization it includes:

- the direct service-account grant;
- direct and nested local group grants;
- public grants.

An account of an object, such as one of a Space, and a Code account match
direct grants, and public grants up to `read`. They have no group membership. The
[account with which an application signs in](/en/docs/identity/service-accounts#the-account-with-which-an-app-signs-in)
matches only public grants, with their full level. An account of a person with rights of its own does the same as Code, but a
direct grant counts only while its basis does. The table in
[Which shares count](/en/docs/identity/service-accounts#which-shares-count)
lists every account.

An account of the organization has no resource binding, so it is not capped to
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
display name, avatar, `serviceAccountOwner` and `serviceAccountAccess` for a service
account, and `atRest: true` for an entry that gives no access now. It never holds
grant IDs, dates, scopes, or the reason for the pause. Keep the full `AccessEntry`
list for people who may manage access.

Service accounts stand in this list like people and groups. Whoever sees the list
sees which service accounts have access to the object, with name and level. Only
people with **Manage** see the keys of its accounts. If a person added a service
account of their own, the list does not say whose it is.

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
also accept `{ serviceAccountId }` for active accounts of the organization;
a null ID returns an empty list. Pass one identity kind at a time. Existing
user lookups keep their directory/provider rules, while machine lookups
expand only local groups.

Use these helpers for the authenticated subject's own membership, for example
to match the subject and its effective groups against people stored in a
record. This does not authorize a directory listing or expose other identities.

## Pass authorization into the service

Use `auth.getAuthority(c)` after authentication. It carries the grant subject,
the actor for auditing and the credential scope. Pass a context built from that
authority to the [domain operation](/en/docs/server/services-and-results#authorize-in-the-service).
A user ID alone cannot establish authority.

## Limit resource-bound credentials

A resource-bound service account must pass three checks:

1. the `binding` of your grant rule admits it, for example because its `owner.ref` names the
   requested resource, by type and ID. Spaces admits it at every Space;
2. a grant matches it, one to exactly this account or a public one;
3. its credential scope allows the operation. A new API key has no scopes, so
   only the grant limits it.

With scopes, the effective permission is the lower of the resource grant and the
scope.

```text
resource grant: admin
credential scope: read
effective: read
```

Scopes never grant access.

Define [`binding(authority, id)`](/en/docs/identity/permission-context#define-a-resource-rule) on the grant rule. A resource-bound account
fails closed without it. The context applies the credential ceiling to the
result, including any floor.

User and user-delegated actors use their user grants. Accounts of the organization and
resource-bound accounts are capped by their credential scopes, if the credential
has any. An empty list allows them nothing. Code invocations use their verified
mandate, exact account grants and public grants up to `read`; Code accounts have
no credentials.
Accounts of the organization and of Code have no resource binding. For the account of an
object, your application decides with `binding`: it can keep the account at its own object,
then application, resource type and exact resource ID must match. Or it admits the account at all
objects with `binding: () => true`, and the grants to exactly this account count. Venue does so: an
account belongs to one venue, and can also use another venue that somebody shares with it. A public
grant gives the account of an object only `read`, also when it allows `write` or `admin`.

The [account with which an app signs in](/en/docs/identity/service-accounts#the-account-with-which-an-app-signs-in)
needs the `binding` too. If that admits it, a public grant gives it the level of the grant. A grant to
this account gives it nothing.
Use the context's `app` option for application-qualified scopes.

If your application keeps such accounts at their own object, collection and search
endpoints must restrict their query to that object or reject it. Otherwise they list what the
grants of the account cover. An account of the organization lists
exactly what its grants cover, like a user; never reject it only because it is
not user-backed. Authentication alone must not expose every item.

See [Resource API keys](/en/docs/identity/resource-api-keys) for service-account
and credential creation.

## Rights in a passed-on call

Core signs every call that it passes on to your application. The call names who acts
and whose rights apply. Two forms of it need a word, because more than one account or
more than one limit is involved. Your application needs no code for either. The
checks on this page and `auth.getCaller(c)` already include both.

**An account that acts for a person.** While a person is signed in, a service account can
do something for them, such as an agent in a chat. The call names this account as the one
that acts, and the person as the one whose rights apply. The sign-in is the one of the
person, in the browser or in the Cloud app. No built-in feature uses this form yet.

- `accessSubject` is the person. So the account may do what the person may do. A share
  that only the account has does not count.
- Only an active account that has all rights of exactly this person can stand there.
  Core checks this when it signs, and your application checks it again when it admits
  the call. Both ask the database. An account with rights of its own is refused beside
  a person's session.
- A history shows "Anna Berger via Gustav", see
  [Show who acted in a history](/en/docs/identity/service-accounts#show-who-acted-in-a-history).
- The call can never agree to an approval, create or change a key, or get a sign-in or
  a token. Nothing that asks for a sign-in of the person opens, also when the person is
  an administrator. Beside the Cloud app the administrator role is missing altogether.

**The limit of the sign-in that gave an order.** A program with OAuth or a key can start
work that goes on later under a [mandate](/en/docs/identity/background-mandates). Nobody
is signed in then, but the work may do no more than the program or the key could do. So
the call carries the scopes of that sign-in as a limit.

- The limit allows exactly what the sign-in itself would allow. It counts when your
  application opens, for administration, for changing routes, for queries, Actions and
  streams of capabilities, and for the level at an object.
- An empty list allows nothing. A call without a limit has none.
- If a caller has two limits, the lower one wins. The two are never added up.
- The limit stays the same when your application calls another one. No application can
  widen it, drop it or name one.

Do not compare the names of scopes yourself, because a list in `actor.scopes` does not
show this limit in every case. Ask a permission context, `hasCredentialScope()` or
`actorCredentialScopeCeiling()`.

If an application is older than Core, it refuses both forms. The caller then gets
`APP_UPDATE_REQUIRED` with the name of the application, and Core writes the same into
its log. Update Core and all applications together.

## Repeat the check for SSR

An SSR page often calls the service directly. Its JSON route did not run.

The page must therefore:

1. use a [route policy](/en/docs/identity/route-policies);
2. create a context from the page's verified authority;
3. pass the context to the service, which requires its operation's level, and render
   only its authorized result.

Do not treat a successful page login as resource authorization.

## Filter lists in SQL

Lists, search and discovery still apply resource permission predicates inside
their SQL queries and counts. Do not fetch unauthorized rows and filter them in
memory, or resolve permissions per row. Preserve the caller's subject, credential
ceiling, the application's rule for accounts of an object and its permission precedence
together in the query. If your application keeps an account at its own object, restrict
the query to that object or reject it before a collection query.

Use the existing `buildAccessPrincipalCondition()` predicate for canonical
principal matching, alongside the endpoint's credential and permission filters.

A matching row does not always give the level it names: Code and an account of an
object get at most `read` from a public row. Two things belong together: pass the
column with the level as `permission`, and read the level only with
`buildAccessPrincipalPermission()`:

```ts
const subject = authority.accessSubject;
const columns = {
  userId: sql`a.user_id`,
  groupId: sql`a.group_id`,
  serviceAccountId: sql`a.service_account_id`,
  authenticatedOnly: sql`a.authenticated_only`,
  basisId: sql`a.basis_id`,
  basisInherited: sql`a.basis_inherited`,
  permission: sql`a.permission`,
};
const rows = await sql<{ id: string; permission: PermissionLevel }[]>`
  SELECT r.item_id AS id, max(${buildAccessPrincipalPermission({ subject, columns })}) AS permission
  FROM inventory.item_access r
  JOIN auth.access a ON a.id = r.access_id
  WHERE ${buildAccessPrincipalCondition({ subject, columns })}
  GROUP BY r.item_id
`;
```

With the column, a public row matches these accounts whatever level it gives. So never
compare, sort by, aggregate, or return `a.permission` itself in such a query: a public
row with `write` would let the key of an object write. Only `a.permission <> 'none'`
and a list of all three levels are safe, because they ask for no more than `read`.

`permission` is required. With `null` instead of the column, a public row matches no
Code account, no account of an object, and no
[account of a person with rights of its own](/en/docs/identity/service-accounts#an-account-of-a-person-with-rights-of-its-own):
these accounts do not find what is public. So pass the column also in a query that
needs no level, such as
[`hasAnyRight()`](/en/docs/identity/app-access#derive-entry-from-existing-resource-permissions).
Pass `null` only if its objects can never be public, or if it refuses these accounts
before.

`basisId` and `basisInherited` are required, too. An entry for an account of a person
counts only while the entry it rests on does, and the condition checks both. If your
objects inherit entries, such as those of a folder, also pass
[`resourceAccessIds`](/en/docs/identity/service-accounts#if-objects-inherit-entries).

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
| `createAccess()` | Validate and create a platform access entry; pass `resourceAccess` and `requestedBy` so that the owner of an [account of a person](/en/docs/identity/service-accounts#add-it-to-an-object) can add it, and `object` to give `admin` to a [service account of this object](/en/docs/identity/resource-api-keys#manage-only-at-the-own-object) |
| `renewAccess()` | Give an entry at rest a new basis, for the owner of the account |
| `updateAccess()` | Change its permission; pass `object` as for `createAccess()` |
| `deleteAccess()` | Delete the entry |

The first three refuse every level except `none` for the
[account with which an application signs in](/en/docs/identity/service-accounts#the-account-with-which-an-app-signs-in),
with the code `ACCOUNT_ONLY_SIGNS_APP_IN`.

If linking a new entry fails, remove it again. Protect grant mutations with
`admin` permission on the resource.

### Keep at least one manager

A resource keeps at least one manager: an `admin` entry for a user, a group,
all signed-in people, or a service account of the organization that an
administrator created. A group counts regardless of its current members. Public
entries never count, and neither do accounts of a person, an object, an app or a
Code: they disappear with their owner without passing the resource's rules. An application may count
fewer entries: it drops them from both lists before the check. Mail, for
example, counts only entries with an active account behind them.

`isManagerEntry(entry)` classifies grant rows for last-manager protection.
Import it from `@k2b/cloud/server`, or from `@k2b/cloud/access/ui` in the browser.
An authenticated admin row always counts because it keeps the resource
manageable by people. The helper takes only the entry; authorize callers with
the resource resolver before changing grants. `canBecomeFirstManager(actor)` from
`@k2b/cloud/server` answers whether a caller may create a new resource at the
top level and so become its first manager.

Check every change of an existing grant with `ensureManagerRemains()` from
`@k2b/cloud/server`, including on administration routes. Lock the target,
authorize in that transaction and read its entries with `serviceAccountFacts`
(`owner` and `managedBy`) and, beside them, `serviceAccountOwner`. The facts decide, but only the
word still says that an account belonged to a Code that is gone. Read both from the
database; do not store the word or take it from a request for this check.

```ts
const authority = auth.getAuthority(c);
const result = await sql.begin(async (tx): Promise<Result<void>> => {
  if (!(await lockAccessMutationAuthority({ subject: authority.accessSubject, accessId }, tx))) {
    return fail(err.forbidden("Access denied"));
  }
  await tx`SELECT id FROM items.items WHERE id = ${itemId}::uuid FOR UPDATE`;
  const permissions = createPermissionContext(authority, { db: tx, signal: c.req.raw.signal });
  const allowed = await permissions.require(item, itemId, "admin");
  if (!allowed.ok) return allowed;
  const before = await listItemAccess(authorizedId(allowed.data, item, "admin"), tx);
  if (!before.some((entry) => entry.id === accessId)) return fail(err.notFound("Grant"));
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
principals, `serviceAccountOwner` and `serviceAccountAccess`. Entries of an account that an
application manages also have `serviceAccountManagedByApp: true`, and the account of a
[shared agent](/en/docs/identity/service-accounts#the-account-of-a-shared-agent) also has the
description `Agent`. Never decide about rights with these fields. A person's
`displayName` is their display name, or their login name when they have none, so every
permission editor names people the same way. Authorize the resource operation
before resolving names. Finish the grant transaction before calling the resolver:
it can read other principal tables and registry metadata. If a registry read
fails or expires, managers still see the stored Code title snapshot and handle.
Other viewers see the generic Code type label; translated type details and
resource links require registry metadata.
A confirmation should show both name and principal ID;
names are presentation, never identity or authorization.

`serviceAccountOwner` says whose account it is, in the one word a list needs:

| Value | The account belongs to |
| --- | --- |
| `organization` | The organization |
| `person` | A person, with rights of its own or with all rights of that person |
| `object` | An object, such as a mailbox, or an application that signs in with it |
| `code` | Code of an object or an application, also after that Code was deleted |

A deleted account has none. The word is for reading. Never decide about access with it. The
one exception is `isManagerEntry()` with the rule of the last manager. It reads the word
beside `serviceAccountFacts`, because only the word still says that an account belonged to a
Code that is gone. Without the facts, the word alone decides.
If your own query lists accounts, select `serviceAccountOwnerWordSql()` from
`@k2b/cloud/server`; it expects `auth.service_accounts` as `sa`, or takes another alias. For an
account that you already loaded, use `serviceAccountOwnerWord(account)` from
`@k2b/cloud/services`. Both give the same word.

`serviceAccountAccess` says whose rights the account uses: `own` for only the access it was given,
`owner` for all rights of its person. A list needs it only for an account of a person. With `owner`
beside `person`, the components of Cloud show the label "Personal" and its icon. If your own query
lists accounts, select `sa.account_access`.

The limits for AI costs send neither field. See
[Usage and feedback](/en/docs/ai/usage-and-feedback).

Missing principals have no `displayName`; audiences carry no stored name.
Use `principalLabel(entry, locale)` from `@k2b/cloud/shared` or
`@k2b/cloud/access/ui` whenever naming a principal for people. It localizes
audiences and missing names, formats group names for the locale, and never
falls back to an ID. Keep IDs beside the name in confirmations as described
above. The permission editor uses this helper for names, avatars, and
accessible labels. A missing person reads “Unknown person”, a missing group
“Deleted group”, and a missing service account “Unknown service account”.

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
branch can include a resource-bound account only when the `binding` of your application
admits it.
User-delegated accounts are not independent recipients. Never expand public
or authenticated grants into assignable accounts. Spaces uses these
named-recipient rules for both people and machines. Credential scopes still
cap operations performed by the selected account.

Keep grant editing and credential creation separate. The permission editor
must not display raw keys or own secret lifecycle.


For assignment forms that need identity selection without permission levels,
use `PrincipalPicker` from `@k2b/cloud/access/ui`. Its `onSelect` callback returns
a `Principal` and display metadata: `displayName`, optional `avatarHash`, and,
for service accounts, `serviceAccountOwner` and `serviceAccountAccess`. The consumer owns persistence and authorization.
Pass `existing` to exclude already selected principals. Users and groups are
searched through Accounts after two characters; personal Linux groups are left
out, so people are granted directly. All signed-in users are
available by default; `allowAuthenticated={false}` removes that option.
Service accounts are included by default. Set
`allowServiceAccounts={false}` only for a documented identity requirement.
Public selection requires `allowPublic`. `PrincipalPicker` does not filter service
accounts by owner or status unless `serviceAccountOwner` or
`serviceAccountStatus` is supplied. `PermissionEditor` forwards `serviceAccountStatus`
and defaults grant selection to active accounts; existing grant rows remain
visible. Use the filters to match the resource's accepted recipients. `serviceAccountFilter` narrows the offered service accounts further on the
client, for example to accounts bound to this resource. These options never widen
directory visibility; the service still checks every assignment. This picker grants no access itself.

Set `ownAccounts` on either picker to offer the signed-in person's own service accounts too. Up to 10 of them stand
there before the person types, and each says that it cannot manage. Nobody finds the account of another person. Use it
only if your server passes `resourceAccess` and `requestedBy` to `createAccess()`, because it refuses these accounts
otherwise.

On a page built with `@k2b/ui/v2`, use `PrincipalPicker` from `@k2b/cloud/access/v2`, such as for the people of a new
chat. It holds the chosen principals as chips, each removable by its name, with `value` and `onChange`
(`PickedPrincipal[]`). "Add" opens the search beside the field; on the phone it is a sheet. The search is the same
directory search with the same options (`existing`, `target`, `allowAuthenticated`, `allowPublic`,
`allowServiceAccounts`, `ownAccounts`, `kinds`, `personalAccountAccess`, `serviceAccountStatus`, `serviceAccountFilter`,
`takenReason`, `findServiceAccount`). On both pickers, the prop `serviceAccountOwner="organization"` is a filter,
for a resource that accepts no account of a person or an object. It leaves these accounts out of the search. Code is still
found by its exact handle. If the resource accepts shared agents too, add `allowSharedAgents`.
`allowSharedAgents={false}` alone leaves out the shared agents that the person manages, for a resource that refuses
them. The field `display.serviceAccountOwner` of a chosen principal has the same name, but it says
whose account was chosen and can be any of the [four words](#show-names-instead-of-ids).
For a page of an administrator, `personalAccountAccess="owner"` also finds the accounts that act with all rights of their
person, such as that of a personal API key. It leaves out the administrator's own accounts with rights of their own.
The search waits 200 ms after typing and aborts an older search. Each match shows its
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
seams as `PermissionEditor`, one at a time: new grants and renewals first, then raised
levels and removed denials, then lowered levels, then other removals, so the resource
always keeps a manager. Grants and renewals of a person's own service accounts come last:
they count only while the entry counts through which the person manages, and the same save
can lower or remove that entry.

A refused change does not stop the others of its kind. But once any other new grant or
renewal, a raised level, or the removal of a denial is refused, the save lowers and removes
nothing more: in a handover, the old manager stays until the new one has Manage. And as long as a
change that takes access away is open, a person's own service account waits too. Changes
already saved stay saved. The dialog keeps exactly the open ones, says why they are open,
and **Try again** sends them in the same order. Closing with open changes asks
before discarding them, and so does leaving the page from the v2 dialog, also while the
form of a new service account is open.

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

In a wide dialog or linked settings page, each person's address sits
beside their name. On phones the address moves below the name. The last
manager's warning stays visible even when the name is long. On a linked
page, place the editor below the section heading. It supplies its own
compact groups and leaves scrolling to the page.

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

#### Offer a person's own service accounts

Set `ownAccounts` on `openAccessDialog()`, `AccessEditor`, or `createAccessEditor()` of
`@k2b/cloud/access/v2` only if your server passes `resourceAccess` and `requestedBy` to
[`createAccess()`](/en/docs/identity/service-accounts#add-it-to-an-object), because Cloud
otherwise refuses on **Save** what the dialog offers. The default is off. Your
`grantAccess` also has to call
[`renewAccess()`](/en/docs/identity/service-accounts#show-what-is-at-rest) for an account
whose entry is at rest.

While the empty add field has the focus, **Your service accounts** then stands in the place
of the list: one row for each account with rights of its own that has no entry that counts
here, and **New service account** at the end. An account gets at most Edit, and its row says
the level before the person chooses it. The search finds these accounts by name too. Nobody
else finds them.

**New service account** shows the form in the window of the editor: in place of the list in
the dialog, and as a page of the same window in a settings dialog. Only an editor on a linked
page opens a dialog for it. The new account stands in the list as an open change, and only
**Save** gives it access. If the person drops that change, the dialog says that the account
exists without access here. If its grant was sent and not confirmed, the dialog says that
this is not certain and asks the person to reload and look. **Add again** stands only at
entries whose account is active.

Use `ownAccounts="only"` for an editor that offers nothing else: no people, no groups, no
accounts of others and no General section. With one entry in `allowedLevels` there is no
level to choose either:

```tsx
<AccessEditor
  ownAccounts="only"
  allowedLevels={["read"]}
  settings={settings}
  resourceName={name}
  initialEntries={entries}
  grantAccess={grantAccess}
  updateAccess={updateAccess}
  revokeAccess={revokeAccess}
/>
```

A row then ends with a button that removes the account, and an offer says **Add**. `entryDetail`
stands in place of the owner, because every account in the list belongs to the person, but an entry at
rest keeps its own sentence. `accountLastUsed(lastUsedAt, { locale, timeZone, now })` from the same
entry says when an account was last used. For a page that the server renders first, pass the time
of that render as `now` until the page is mounted.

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
stand flush with the column around them, with small faces (`List flush`). An entry
that gives no access now says so and shows no level. Like the summary, the list leaves
out denials and service accounts of objects; the accounts of Code stay in it. Pass
`objectAccounts` to list the accounts of objects too, and leave out of `entries` those
that your page shows in its own section. In the v2 dialog, summary and list, people and
service accounts show their avatar; groups, Code's accounts and the audiences show a mark
in their kind's colour.

The v2 dialog lists access by kind: **People**, **Groups**, **Service accounts**,
**Code accounts**, **General**, and inherited access. An account that belongs to a person
says whose it is, such as "Belongs to Anna Berger", and its owner also reads "You". An entry
at rest says that it is paused and what makes it count again. Its owner finds **Add again**
there if they manage the resource. Like every change, it counts after **Save**. One add
field (a person with a plus, "Person, group or service account", "Add …" on the
phone) adds a person, group or service account by name or an account of Code by its exact
handle; the level for new entries stands beside the field as "as View" and is
chosen there before adding, and a level the principal may not have (Manage for
Code) falls back to its first level. Results stand above the list while the
field holds a search, each new one saying the level it gets ("+ as View"); a result already
listed says its level and, when chosen, highlights its row instead of adding it
again. A section shows eight rows and every staged one, with **Show all** for the
rest. Staged changes stand in the v2 unsaved bar in the dialog's foot ("3
changes open · Discard · Save"); a failed save keeps the open changes there
with **Try again**, and a refused change says why in its own row. Without changes the
foot offers **Close** at the same height.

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
The search offers people, groups, and service accounts of the organization; it never finds
the account of an object or app by name. Someone already on the list stays in the results, greyed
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
implement a lookup callback. Code accounts (`serviceAccountOwner: "code"`) appear in that section,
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

In the v1 dialog, **Service accounts** lists only the accounts that Code of an object or an
app runs as, with the kind `code`. In both dialogs, the account of an object
(`resource_bound`) is called "Service account". If your page shows the accounts of this
object in a section of its own, leave them out of the entries that you pass, and keep those of
other objects. The dialog offers Manage for the account of an object only if its entry has Manage
now; an account of this object gets Manage in the section
[**Service accounts**](/en/docs/identity/resource-api-keys#show-the-section) of the object.

When the dialog opens from settings that can close on their own, pass their
`signal`. Aborting it closes the dialog without asking and sends nothing that is
still pending; changes already saved stay saved, and the dialog resolves
`false`. Without that, the dialog resolves `true` as soon as it saved anything, also when
a save failed halfway and the person discarded the rest. So reload the list after `true`,
and after an abort if one of your seams saved something.

Settings open the dialog from a summary instead of a second list:
`AccessSummary` from `@k2b/cloud/access/ui` shows a few faces and one line such
as "3 people, groups and service accounts · All signed-in people: off · 1 Code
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
`serviceAccountOwner: "code"` in both selected display metadata and stored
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
section, each row with its path after the line, while people, groups, and accounts of
the organization stay in its path grants. `ServiceAccountLookup` remains for an inline editor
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
database rejects direct inserts and updates too. The same holds for every
account that an application manages. Code accounts inherit no group or
authenticated grant, and a public grant gives them `read` at most. Use the canonical principal predicates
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

Inside the transaction call `lockAccessMutationAuthority` before locking the
target. After both locks, require admin through a fresh transaction context.
Preserve the last-manager invariant in the same transaction.
The helper retains account, person and directory authority; it grants no
permission. It waits for settings and directory writers or maintenance before
locking people and accounts. That wait uses at most half the ordinary
10-second request budget: five seconds across all directory tables. It releases
partial locks before waiting, so directory writers can finish even when they
update tables in another order. A shorter transaction statement or lock timeout
still applies, and the helper restores the previous statement timeout after
waiting.

Lock the target first only if a writer of the directory can need the target too.
Pass `holdsRows: true` then. The helper asks for the directory again and again
instead of waiting in the queue, so that writer never waits for your transaction
in a circle. Pass `deletesAccount: true` if the transaction deletes a service
account, because that also changes the groups of the account.

An exhausted directory wait or a conflicting identity row lock throws
`AccessMutationBusyError`, aborting the transaction. It carries HTTP 409 and
`retryable: true`; pass that response through so the caller can retry the
complete operation with current authority.
Only trusted initialization or recovery paths may pass `subject: null`.

```ts
const result = await sql.begin(async (tx) => {
  if (!(await lockAccessMutationAuthority({ subject: authority.accessSubject, principal }, tx))) {
    return fail(err.forbidden("Access denied"));
  }
  await tx`SELECT id FROM items.items WHERE id = ${itemId}::uuid FOR UPDATE`;
  const permissions = createPermissionContext(authority, { db: tx });
  const allowed = await permissions.require(item, itemId, "admin");
  if (!allowed.ok) return allowed;
  return linkGrant(tx, allowed.data, principal);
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
`effectiveEntries`, every entry that can shadow one, such as a `none`. Service
accounts of the organization manage a resource like people do, so they keep
their row and their label. Hide only entries that do neither: an editor
next to
[`ResourceApiKeys`](/en/docs/identity/resource-api-keys#add-the-api-key-ui)
hides the resource-bound entries that the key list manages. An editor that hid
such an account with “Manage” would lock the person who manages next to it, although
the service accepts their change. One that hid a shadowing `none` would count
the manager it hides and offer a change the service refuses.

Rows for all signed-in users and for the public always show the editor's
localized label, whatever `displayName` the entry carries.

A member list of your own that loads its entries page by page cannot count the
managers it shows. Let its service return the number of managers, counted the
way its `ensureManagerRemains()` check counts them, and lock a row when
`isManagerEntry(row)` from `@k2b/cloud/access/ui` is true and that number is 1.

### Show whose service account it is

Editor rows and picker results choose the icon and the label of a service account by its owner:

| `serviceAccountOwner` | Icon | Label |
| --- | --- | --- |
| `organization` | `ti-robot` | Service account |
| `object` | `ti-robot` | Service account |
| `code` | `ti-code` | Service account |
| `person` with `serviceAccountAccess: "owner"` | `ti-user-key` | Personal |
| `person` otherwise | `ti-robot` | None in a row, “Service account” in a picker |

With `ownAccounts`, the picker says “Your service account · cannot manage” for the service accounts of the
person who shares.

Picker and entity-search results for accounts of objects show the app,
resource type, and resource ID instead of the label, because several such
accounts often share a name.

A row reads `serviceAccountOwner` of the entry. Return entries from `resolveDisplayNames()`, or select
`serviceAccountOwnerWordSql()` and `sa.account_access` next to the name, both from the list and from
`grantAccess`. A form that keeps new grants as a draft builds the entry from the
`display` argument of `grantAccess`, which carries what the picker showed. An entry
without an owner, or with a value that the app's `@k2b/cloud` version does not
know yet, shows a key icon and no label. A form that renders its own rows
for `PrincipalPicker` selections keeps both fields from `onSelect` and uses the same icons
and labels.

On narrow screens the name and the label stay on one line. When both do not
fit, each gets an equal share and the shorter one stays whole.

### Show who a group grant reaches

A group row has a “Members” toggle beside the group name. It expands a list
below the row of the people and active accounts of the organization that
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

Accounts of the organization can receive a direct, revocable local group
management grant, separate from membership. A matching token scope is also
required. See [Machine group management](./machine-group-management.md).
