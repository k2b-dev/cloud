---
title: Write accounts and groups from an account source
navTitle: Account sources
section: Platform services
order: 552
description: Let an application own a directory of accounts and groups, such as FreeIPA, and keep Core's identities current through one write contract with handle reservations, flat memberships, and destruction limits.
tags: [identity, accounts, groups, contracts]
updated: 2026-12-08
---

# Write accounts and groups from an account source

An account source is an application that owns people and groups outside
Core, such as a directory. Core keeps the identity that sign-in, grants,
sessions, and every other application use. The source tells Core what its
directory contains; Core applies it with the same rules for every source.

The contract is `accountSource` from `@k2b/cloud/services`, with input
schemas from `@k2b/cloud/contracts`. It runs in your application's process.
Each call writes accounts, groups, and memberships in one transaction.
`sync()`, also with a partial snapshot, applies administrator claims in a
second transaction after that commit; the other calls apply them in the
same transaction.

The contract opens its own transactions in `READ COMMITTED`, the PostgreSQL
default. Core refuses a write of a source's directory fields, groups, or
memberships inside a `REPEATABLE READ` or `SERIALIZABLE` transaction with
"Account source writes require a READ COMMITTED transaction". This also
applies when the database or role sets a stricter
`default_transaction_isolation`.

Today the only source Core accepts is `freeipa`: Core's storage knows only
that source, and destruction limits exist only for it. The contract is
written for every source; a further source needs a Core release that adds it.

## Declare the source

1. Declare the permission in `defineApp`:

   ```ts
   export const app = defineApp({
     id: "freeipa",
     platformPermissions: ["accounts:source"],
     // ...
   });
   ```

2. The application ID is the source ID. Core accepts writes only after the
   operator made the application the owner of that source. Until then every
   write returns `account_source_not_owner`, and Core's built-in directory
   sync stays the only writer.

Ownership is enforced in the database. While an application owns the
source, a write of its accounts, groups, or memberships by any other writer
fails, also by an older Core release. Handing the source over waits until
writes that already started have committed. Administrator decisions stay
with Core: while the source may not set administrators, Core's
administrators still grant and withdraw them for your accounts.

Each call returns a `Result`. Errors carry a fixed `code`; Core never says in
a public response whether an account exists.

| Code | Meaning |
| --- | --- |
| `account_source_not_declared` | The application does not declare `accounts:source` |
| `account_source_not_owner` | The application does not own its source in Core |
| `invalid_input` | The input does not match the schema, or repeats an ID or handle |
| `stale_generation` | Core already applied a newer snapshot |
| `destruction_limit` | A final snapshot would remove or downgrade too much at once |
| `handle_taken` | The handle belongs to someone else; `suggestion` names a free one |
| `not_found` | No account of this source has that external ID |
| `ticket_invalid` | The ticket for a takeover is unknown, used, expired, or no longer matches the account |
| `email_taken` | A Core account uses the email of the account you return |
| `account_conflict` | The account cannot change its source, for example while it is an administrator, or it is no longer removed |
| `local_linux_identity` | The Core account has a Linux identity in Core, so a takeover would leave its files without an owner |
| `reauthenticate` | The person must sign in again before Core issues a ticket |
| `account_source_unavailable` | Core could not store the write; retry later. With status 503 another write held a lock too long, or PostgreSQL ended the transaction to resolve a deadlock |

## Reserve handles

Core is the only issuer of usernames and group handles, one namespace for
every source. Before your source creates a directory entry with a new name,
reserve it:

```ts
const reserved = await accountSource.reserveHandle({ kind: "account", handle: "ada" });
if (!reserved.ok && reserved.error.code === "handle_taken") offer(reserved.error.suggestion);
```

For a new creation attempt, pass `exclusive: true` to `reserveHandle()`. Core
refuses even a reservation already held by your source and returns a
`reservation` marker on success. Keep that marker with the attempt. After the
directory definitely refused creation, release it with
`accountSource.releaseHandle({ kind: "group", handle: "staff", reservation })`
(or kind `account`). The idempotent call releases only that exact unused
reservation while the caller owns the source. It leaves later reservations
and reservations attached to existing Core accounts untouched; input with
`account` is refused. After an uncertain transport failure, retain the
reservation until a directory read establishes whether the entry was created.
Persist a failed release with its marker for retry.

A handle is taken when an account or group of that kind uses it, another
source or account reserved it, or another source reports it as a known
name. Core itself obeys the same rule: it cannot create a Core account or
group with a name your source knows or reserved. A group's handle is its
name: a group of another source holds it, so a Core group `staff` makes
your directory group `staff` a `handle_taken` conflict, and the other way
round. Every handle write,
reservation, and known-name change takes one lock, so two writers can never
both take the same name.

To move an existing Core account into your source, reserve its own username
with `account: <account ID>`.

A reservation ends when the entry is created, when your final snapshot
reports the name, or when it is still unused one full snapshot cycle later.

## Check ownership

`accountSource.status()` reports whether Core accepts your writes now, the
`generation` of the last snapshot it applied, and `next`: the generation and
observation time Core reserves for your next snapshot. Every call reserves a
new pair, unique and increasing, also when the database clock steps back,
and the time lies after every observation Core stored for your accounts.
`next` is `null` while you do not own the source. Read your directory only
while you own the source, and only after this call. Every write still checks
ownership itself and returns `account_source_not_owner` otherwise.

```ts
const status = await accountSource.status();
if (!status.ok || !status.data.next) return; // not declared, or not the owner
const { generation, observedAt } = status.data.next; // ask before you read
const directory = await readDirectory();
```

Take both values from `next`, not from your own clock. Replicas of your
application can run overlapping syncs with clocks that disagree; with
`next`, the run that asked Core later always wins, and an older read that
ends late cannot undo a newer one, such as a lock.

## Send snapshots

`accountSource.sync()` applies one snapshot:

```ts
await accountSource.sync({
  generation, // from status().next, asked before the read
  observedAt, // from status().next
  final: true,
  accounts: [{ externalId, handle, profile: "user", givenName, familyName, displayName,
    email, expiresAt: null, locked: false, admin: false }],
  groups: [{ externalId, handle: "staff", label: "Staff", description: null }],
  memberships: [{ group: groupExternalId, account: externalId }],
  knownNames: ["ada", "staff", "retired-user"],
  idRanges: [{ first: 100000, last: 299999 }],
});
```

- **External IDs identify entries.** Core finds an account or group by its
  external ID, and by its handle only while it has none yet. A renamed group
  keeps its ID, members, and grants. Email never selects an account.
- **Groups are flat.** Resolve nesting in your source and send every
  effective (group, account) pair. Core keeps no nesting and no managers for
  source groups.
- **Order.** Core refuses a snapshot whose `generation` is not above the
  last one. Within an account, a newer `observedAt` always wins; a lock
  applies at once and signs the account out everywhere.
- **Final snapshots** are complete. Accounts they omit can no longer sign
  in (`status` `removed`) and lose their sessions; groups they omit are
  deleted with their grants. Their `knownNames` and `idRanges` replace the
  stored ones. Core refuses the whole snapshot when it would remove or
  downgrade more than the operator's destruction limits allow.
- **Partial snapshots** (`final: false`) add and update only what they carry.
- **Administrators.** `admin` is the source's claim. It applies only while
  the operator lets the source set administrators; Core never removes the
  last usable administrator this way.
- **Unix identities.** An account may carry `posix: { uidNumber,
  primaryGidNumber, homeDirectory, loginShell }` and a group `gidNumber`.
  Core keeps them for applications that read Linux identities, such as
  Files for network drives, with the account's newest observation. A value
  the source does not have is `null`; `posix` or `gidNumber` left out keeps
  what Core has.
  IDs are 1 to 2,147,483,647. Core never replaces an identity it manages
  itself.

Each call accepts at most 2,000 accounts, 1,000 groups, 20,000 memberships,
4,000 known names, and 32 ID ranges. A final snapshot must fit these bounds,
so they also limit the size of a source.

`sync()`, also with a partial snapshot, applies administrator claims after
the account commit. A snapshot that fails there returns
`account_source_unavailable`. The
accounts are already stored, so the same snapshot again returns
`stale_generation`; send the next snapshot with a higher `generation`
instead. The other calls write accounts and administrator claims in one
transaction, so a call that fails before its commit changed nothing.
`account_source_unavailable` can also come while the commit is under way:
send the same call again, and after a takeover that answers
`ticket_invalid`, check with `accountOf` as described under the takeover.

Entries Core cannot apply come back in `conflicts` with a code such as
`handle_taken` or `email_taken`; the rest of the snapshot still applies.
Show them to your administrators.

## Preview a snapshot

`accountSource.preview()` compares a complete snapshot with what Core holds
for your source and writes nothing. It needs no ownership, so a source can
check its data before the operator makes it the owner:

```ts
const preview = await accountSource.preview({ accounts, groups, memberships });
if (preview.ok) {
  const { access, codePolicy, admins, groups, accounts: changed } = preview.data;
}
```

The answer lists only differences, by Core account ID and username:

- `access`: groups an account would gain or lose for access checks, which
  count an account's groups and every group above them through Core's
  nesting. An account the snapshot creates appears with `account` `null`,
  here and in `codePolicy`.
- `codePolicy`: for FreeIPA, groups the code policy would count differently.
  It counts an account's groups and the effective FreeIPA groups Core stores.
  `codePolicyFingerprint` is the SHA-256 of this list, so a confirmation of
  the list fits only the same list.
- `admins`: accounts that would gain or lose administrator rights they can
  use, as an active, unexpired user. A new account appears with `account`
  `null`. `usableCoreAdmins` counts the usable administrators with a Core
  account now, before the snapshot. Core's protection of the last
  administrator is not applied here.
- `accounts`: accounts the snapshot would create, accounts it would remove
  from sign-in, and accounts whose `profile`, `status` or `expiry` would
  change. `status` changes to `active` or `locked`, also from `removed`.
- `coreEmailSignIn`: for FreeIPA, Core accounts whose email sign-in would
  end, because an account of your source would get the same address.
- `groups`: groups the snapshot would create, and groups it would delete
  with the number of their access grants. `portable` is `false` for a name
  that the contract cannot carry, so the source can never send that group.
  `managed` lists groups whose managers in Core would end, because source
  groups have no managers.
- `conflicts`: memberships that name an account or a group the snapshot does
  not carry.
- `fingerprint`: the SHA-256 of what a takeover of the source may change
  without refusing: `codePolicy`, the removed accounts, the deleted groups,
  the ended Core email sign-ins and the accounts that become guests. An
  administrator confirms a takeover for exactly this value.
- `takeover`: the size of a takeover of this snapshot. `accounts` counts the
  accounts it writes (matched, created and removed), `groups` the groups it
  writes (the snapshot's and the deleted ones), `budgetMs` is how long one
  attempt of this size may take, and `maxBudgetMs` is the most one attempt
  may hold Core's administrator lock: 30 seconds. Each account and each group
  adds to `budgetMs`, so many groups lower the number of accounts one attempt
  carries.
- `pendingRequests`: for FreeIPA, Core's open account requests. Once the
  source owns its accounts, Core cannot decide them, so a takeover refuses
  while any are open, and Core refuses new ones with `ACCOUNT_SOURCE_OWNED`.
  Zero for other sources.

The preview compares Core's state with the state after the snapshot applied
in full, every write taking effect. It does not predict a write that
`sync()` refuses or skips, such as a handle or email conflict, an older
observation, or the destruction limits; `sync()` reports those itself.

The input takes the same bounds as `sync()`: at most 2,000 accounts,
1,000 groups and 20,000 memberships. Above them Core answers
`invalid_input` (400) and names the limit. Core reads in one read-only
transaction and a fixed number of statements, for one account as for 2,000.
The answer names Core's account IDs and the administrator rights of your
source's accounts, and the number of Core's usable administrators. For
FreeIPA it also names the Core accounts that sign in by email with an
address of the snapshot. It holds only for the moment Core gave it.

## Take over the source

Before a source owns its accounts, Core's own directory sync may write them.
The takeover hands them to the source in one transaction, after an
administrator confirmed it in Core:

1. Show `preview()` to the operator, with the first 12 characters of
   `fingerprint`, and send them to
   `/admin/sources/<source>/confirm?fp=<fingerprint>`. Core shows the same
   characters and, after a browser sign-in from the last ten minutes, issues
   a ticket for exactly this fingerprint. The ticket is shown once and lasts
   15 minutes; a newer ticket of the source replaces it. Core stores only its
   SHA-256. Never log, store or return the ticket.
2. `accountSource.reserveTakeover()` reserves the snapshot's `generation` and
   `observedAt`, as `status()` does for an owner. It answers
   `{ switched: true }` when the source already owns its accounts.
3. Read the directory after the reservation and call
   `accountSource.takeOverSource({ generation, observedAt, accounts, groups,
   memberships, knownNames, idRanges, ticket }, startedBy)`. `startedBy`
   names who started the takeover, for the audit record: `{ userId,
   serviceAccountId }`, with the service account when an agent started it.

```ts
const reserved = await accountSource.reserveTakeover();
if (reserved.ok && !reserved.data.switched) {
  const { generation, observedAt } = reserved.data;
  const read = await readDirectory(observedAt);
  const taken = await accountSource.takeOverSource({ generation, observedAt, ...read, ticket }, startedBy);
}
```

Core first checks the size, the open account requests and the ticket,
without a lock and within one call's budget. When `budgetMs` is above
`maxBudgetMs` it refuses with `too_large_for_one_attempt` (409), names the
numbers in `size`, and keeps the ticket; the same snapshot never fits later.
A snapshot above the limit refuses this way at once, before Core reads it.
While Core has open account requests for the source it refuses with
`pending_requests` (409), names their number in `pendingRequests`, and keeps
the ticket. The attempt counts them again under its lock; a request sent
meanwhile waits for the attempt and is refused once it committed. Otherwise one attempt
takes Core's administrator lock and the source's exclusive lock for at most
`budgetMs`. Administrator sign-ins and changes wait meanwhile. The attempt
uses the ticket, compares the snapshot with Core, makes your application the
owner, applies the snapshot as a final one with its administrator step, and
checks again that access, the code policy and administrators did not change.
Any difference rolls everything back.

| Answer | Meaning | What to do |
| --- | --- | --- |
| `{ outcome: "switched" }` | Your application owns the source; `result` is the applied snapshot | Run your first sync as the owner |
| `{ outcome: "already_switched" }` | An earlier attempt committed | Continue as after `switched` |
| `account_source_unavailable` (503) | Another write held a lock until the attempt's budget ended, or ended it in a deadlock | Wait one budget, reserve and read again, use the same ticket |
| `changed_after_read` (409) | An account of the source changed after `observedAt`, and the snapshot differs from Core | Wait, reserve and read again, use the same ticket |
| `too_large_for_one_attempt` (409) | One attempt would need longer than `maxBudgetMs` | Do not retry |
| `pending_requests` (409) | Core has open account requests for the source | Accept or deny them in Core, then retry with the same ticket |
| `account_source_unavailable` (500) | Core could not run the attempt | The ticket stays; retry once Core works again |
| `invalid_input` (400) | The snapshot breaks the contract, for example above its limits | The ticket stays; fix the snapshot |
| any other code | Final: the snapshot differs from Core, the fingerprint does not match, or the ticket is invalid | The ticket is used up; fix the cause and ask for a new confirmation |

A final refusal is recorded as `accounts.source.switch` with outcome
`denied`; a takeover as the same action with outcome `allowed`. Should using
up the ticket fail, the refusal stays final and the ticket stays valid until
it expires. Core refuses
a snapshot that would change an account's access groups or administrators,
deletes a group with access grants, carries a group name the contract cannot
carry, or names unknown members. New accounts and changed account fields do
not refuse.

## Change one account

Use `accountSource.upsert()` after a change in your source, for example a
new account from an approved request. `groups`, when present, is the
account's complete list of group external IDs.

```ts
await accountSource.upsert({ observedAt, account, groups: ["g-staff"] });
```

A group change writes memberships only. Use
`accountSource.setMemberships({ observedAt, externalId, groups })` with the
existing account's complete flat list of source-group external IDs. Core
deduplicates the list and returns `{ applied, conflicts }`. An unknown or
removed account, or an unknown group, returns a conflict and writes nothing:
send only groups Core carries. An older observation returns
`applied: false`. A membership write never changes account fields, status,
lock state or administrator claims.

Account fields are ordered by `source_observed_at`. Memberships are ordered
independently by `memberships_observed_at`, with `source_observed_at` as the
fallback. The first membership write sets the membership observation; the
first field write after the account's creation keeps the field observation it
replaces as the membership observation. Snapshots and `upsert()` with `groups` use the
same membership order. A field-only `upsert()` never moves the membership
observation forward. An older full snapshot therefore cannot replace
memberships written from a newer observation. The exception is an account a
final snapshot removes: it loses its memberships with its sign-in.

Before you create an account for a person without one, for example from a
public request, check the email with
`accountSource.emailTaken({ email })`. It answers `{ taken: true }` when
any Cloud account, of any source, uses the email. An email proves no
identity, so never link such a request to that account: ask the person to
sign in and request with it instead. Keep the answer on the server; a public
page must not tell whether an account exists.

`accountSource.endSessions({ externalId })` signs the account out
everywhere. `accountSource.remove({ externalId, purge })` ends sign-in; with
`purge: true` Core deletes the account and records it as deleted.

## Change one group

Use `accountSource.upsertGroup()` after a group was created or changed in
your source, and `accountSource.removeGroup()` after it was removed there.
Memberships stay with the accounts: send them with `setMemberships()` or `upsert()`.

```ts
// before you create the group in your source
await accountSource.reserveHandle({ kind: "group", handle: "staff" });
await accountSource.upsertGroup({ observedAt, group: { externalId, handle: "staff", label: null, description: null } });

// before you remove it: what the group opens in Cloud, to name in the confirmation
const access = await accountSource.groupAccess({ externalId }); // { grants, apps: [{ id, manages }] } or null
await accountSource.removeGroup({ observedAt, externalId }); // { removed: true }
```

- **Order.** Each group keeps the `observedAt` it was last written with. A
  snapshot or single write observed earlier changes nothing, so a full
  snapshot read before your change does not undo it.
- **Removal** deletes the group with its memberships and access grants.
  An earlier observation does not create the group again. Core creates a
  group only from an observation after the last final snapshot. `removed` is `false` when Core has no such group,
  or wrote it from a later observation.
- **Final snapshots** delete only groups written before their observation; a
  group your source created after the read stays.

## Check administrators before a change

A change in your source can take memberships, or the scope they give, from
accounts. Before you make it, ask Core whether any of them is a usable Cloud
administrator:

```ts
const guard = await accountSource.adminGuard({ externalIds: affected });
if (!guard.ok) {
  // refuse: Core could not answer, for example 503 account_source_unavailable
} else if (guard.data.outcome === "remove_admin_first") {
  // refuse: guard.data.accounts names them ({ externalId, handle, displayName })
}
```

Refuse the change when the answer is `remove_admin_first`, also when the
administrator has another path, when Core gives no answer, and when you cannot
tell which accounts the change affects. The answer holds only for the moment Core gave it: ask again
right before the change. It takes at most 2,000 external IDs.

## Settle accounts that left

An account that a final snapshot omits, or that `remove` ended, stays
`removed` until your application settles it. After each full snapshot that
Core applied, page through `accountSource.removed()`: it lists these
accounts by Core account ID, at most 2,000 per call, with their external ID,
handle and profile. An account that Core never bound to an external ID has
`externalId: null`; match it by its handle. Pass `next` as `after` until
`next` is `null`.

Settle each account by your rule with `accountSource.settle()`: return it to
Core with a profile, purge it, or leave it, for example while your directory
locks the entry. Name the generation of the snapshot you just applied and the
reason, `expired` or `out_of_scope`:

```ts
let after: string | undefined;
do {
  const page = (await accountSource.removed(after ? { after } : {})).data;
  for (const { account, profile } of page.accounts) {
    await accountSource.settle({ action: "return", account, generation, reason: "out_of_scope", profile: "guest" });
    // or: await accountSource.settle({ action: "purge", account, generation, reason: "expired" });
  }
  after = page.next ?? undefined;
} while (after);
```

Core settles an account only while it is still `removed`, no newer
snapshot was applied, and nothing about the account, such as a lock, was
reported after the last full snapshot. Otherwise it returns
`account_conflict` or `stale_generation`; the next full snapshot decides. A settlement waits for a
snapshot that is being applied. A return that a Core account's email blocks
returns `email_taken`, and the account stays removed until the next
settlement. Core records each settlement in the account history with its
reason.

## Move accounts between Core and your source

`accountSource.changeSource()` moves one account between Core and your
source. Core changes the account's source, external ID, status, and
administrator fields in one transaction and signs the account out
everywhere in the same transaction. The account keeps its ID, username,
Core groups, and grants.

**Take over a Core account** only with Core's one-time ticket. Core issues
it in two ways:

- An administrator confirms the takeover in Core. Send them to
  `/admin/people/{accountId}/takeover?source={appId}&return={path}`, where
  `return` is a path of your own application. Core requires a browser
  sign-in from the last ten minutes, issues a ticket that is valid for 15
  minutes, and returns to `return` with the query parameter `ticket`.
  Cancel returns there without it. `return` is a plain path as the
  browser requests it: no empty, dot, or encoded dot segment, no
  backslash, and no fragment. The gateway must route it to your
  application alone: Core refuses a path on a route declaration that the
  gateway skipped, such as a prefix another application also declares.
  Only your application can use the ticket. Receive it on a server route that
  renders nothing and never logs the ticket. It answers with
  `Cache-Control: no-store` and `Referrer-Policy: no-referrer` and
  redirects at once to an address without the ticket.
- A person asks for it in your application. Call
  `accountSource.ticketForRequest(signIn, { request })` with the person's
  browser sign-in (`{ userId, sid }`) and your ID of the request. Core
  requires a browser sign-in from the last ten minutes, else it returns
  `reauthenticate`. The ticket lasts until you use it or drop it with
  `accountSource.dropTicket({ ticket })`, for example when the person
  withdraws the request.

Each account has at most one open ticket for your source; a new ticket
replaces the old one. A ticket ends when the person signs out everywhere,
is locked, or changes the password. An administrator account and Core's
emergency account never get a ticket.

A Core account with a Linux identity from Core does not move: Core issues
no ticket for it, and a takeover with a ticket issued before the identity
answers `local_linux_identity`. The account stays in Core, so its files keep
their owner.

Reserve the account's own username first, create the directory entry with
that username, then use the ticket once:

```ts
await accountSource.reserveHandle({ kind: "account", handle: "ada", account: accountId });
// create the entry in your directory
const moved = await accountSource.changeSource({
  direction: "takeover",
  ticket,
  observedAt,
  account: { externalId, handle: "ada", profile: "user", givenName, familyName, displayName,
    email, expiresAt: null, locked: false, admin: false },
  groups: ["g-staff"],
});
if (!moved.ok) lockTheNewEntry(); // the account stays in Core; show the change as open
```

Core checks the ticket, the account's sign-in epoch, its username, and the
confirming administrator again in the transaction of the change. A
conflict, such as an email another account of your source uses, refuses
the whole change; the ticket stays usable until it ends.

If your application cannot tell whether a takeover committed, for example
because its process stopped during the call or the call answered
`account_source_unavailable`, the ticket may already be used.
`accountSource.accountOf({ externalId })` then answers which Core account
holds your entry, or `null`. Compare it with the account you moved. It never
creates an account, unlike an `upsert` of the same entry.

`accountSource.externalIdOf({ account })` answers the other way round: the
external ID of your entry that a Core account holds, or `null` when the
account belongs to Core or to another source. Use it when a request names the
signed-in person and your application keeps facts of its own by external ID.
It also answers:

- `profile`: `user` or `guest`, `null` without an entry of your source;
- `usable`: whether the account may act now, as for a sign-in: active, not
  expired, and its account category enabled;
- `owned`: whether your source owns its accounts now;
- `generation`: the last snapshot Core applied. Core applies a snapshot
  before your application stores its own facts from the same directory read.
  Use your facts only while they come from this generation, so a failed or
  pending store never grants what an older snapshot granted. Ask again after
  you read your facts, and use them only when both answers name their
  generation: Core may apply a newer snapshot while you read.

It only reads, so it fits every request; `status()` reserves a generation and
belongs before a directory read.

**Return an account to Core** without a ticket, for example when it expired
or left your sync scope. An account that a full snapshot left out settles
instead, see [Settle accounts that left](#settle-accounts-that-left).

```ts
await accountSource.changeSource({ direction: "return", externalId, profile: "guest", reason: "out_of_scope" });
```

The account becomes a Core account with the chosen profile and Core's
default expiry for that profile. It leaves your source's groups, and its
status is active again. Store the account ID and your entry's ID before you
return it, so a later takeover can reactivate the same entry.

## Declare sign-in checks

When people sign in with the password of your source, Core asks your
application to check it. Declare the source and its sign-in Actions in
`defineCapabilities`:

```ts
import { AccountSourceVerifyDataSchema, AccountSourceVerifyInputSchema } from "@k2b/cloud/contracts";

export const capabilities = defineCapabilities({
  protocolVersion: 2,
  actions: {
    "verify-sign-in": {
      title: "Check a sign-in", description: "Checks a password in the directory.",
      input: AccountSourceVerifyInputSchema, data: AccountSourceVerifyDataSchema,
      openWorld: false, destructive: false, idempotency: "none",
      run: async () => ({ ok: false, error: { code: "FORBIDDEN", message: "Core only", status: 403 } }),
      app: { permission: "accounts:sign-in", callers: ["core"], run: verifySignIn },
    },
  },
  accountSource: {
    title: "FreeIPA",
    signIn: { verify: "verify-sign-in" },
    manageHref: "/app/freeipa/me",
    adminHref: "/app/freeipa/accounts/{accountId}",
  },
});
```

- `signIn.verify` names the Action that checks a password;
  `signIn.changeExpired` optionally names the Action that replaces an
  expired one (`AccountSourceChangeExpiredInputSchema` and
  `AccountSourceChangeExpiredDataSchema`).
- Both Actions take app authority with `permission: "accounts:sign-in"` and
  `callers: ["core"]`. Only Core may call them; people, Code, mandates, and
  other applications get 403, and their `run` never executes. They have no
  stream and are not destructive.
- `manageHref` is the page where people manage their own account of your
  source; `adminHref` is an account's administration page, where
  `{accountId}` stands for Core's account ID. Both are paths of your
  application.

Core refuses to start your application when a declaration does not match
these rules. A registry that receives a non-matching declaration ignores
only `accountSource` and logs it once.

The check is complete, not only the password: verify that the directory
entry with `externalId` exists and accepts this password, is not locked, and
has not expired. Return one fixed `outcome`:

| Outcome | Meaning |
| --- | --- |
| `ok` | The password is right; `externalId` names the verified entry |
| `invalid` | Wrong password, unknown name, or another entry than `externalId` |
| `password_expired` | Right password, but it expired; offer `changeExpired` |
| `locked` | The entry is locked in the source |
| `expired` | The account expired in the source |
| `unavailable` | The source cannot check now |

`changeExpired` returns `ok`, `invalid`, `rejected` (your password policy
refused the new password), `locked`, or `unavailable`.

Each call carries `attempt`, an ID Core chooses per sign-in attempt. Retries
are new attempts, so the Actions declare no idempotency. Passwords travel
only in Core's signed application call. Execution history stores input
field names, never values.
