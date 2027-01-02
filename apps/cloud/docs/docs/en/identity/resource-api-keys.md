---
title: Resource API keys
navTitle: Resource API keys
section: Identity and access
order: 350
description: Offer service accounts and API keys for the objects of your application, and end them with the object.
tags: [identity, service-accounts, api-keys]
updated: 2027-01-02
---

# Resource API keys

See [Who may do what](/en/docs/identity/access-model) for the access model.

Cloud uses service accounts for credentials that are not browser sessions.

Your application receives the resulting actor. Cloud stores the service
account and issues the API key.

## Choose the identity

The API stores every account without a person under the technical name
`service_account`, with one `kind`:

| Kind | What it is | Grants |
| --- | --- | --- |
| `user_delegated` | A person's API key | The person's live grants |
| `resource_bound` | An API key at one app resource | Explicit grants to the key's account, and reading what is public |
| `agent`, `standalone` | An account of the organization | Explicit grants to that account |
| `code` | A service account, the account that Code runs as | Explicit grants to that account, and reading what is public |
| `null` | An [account of a person with rights of its own](/en/docs/identity/service-accounts#an-account-of-a-person-with-rights-of-its-own) | Explicit grants to that account while the person manages the object, and reading what is public |

Personal API keys use the `user_delegated` kind and resource API keys the
`resource_bound` kind. Accounts of the organization are created by an administrator; see
[Service accounts](/en/docs/identity/service-accounts).

Do not combine the person's grants with the key's own grants.
See [Resource authorization](/en/docs/identity/authorization#limit-resource-bound-credentials)
for the complete binding, grant, and scope check.

## Offer service accounts for your objects

Declare `serviceAccounts` at the type of the object in your capabilities. Cloud
then adds the routes with which people create service accounts and API keys for
one object. You write no route, no key handling and no audit entry of your own.
Show the accounts on your page with [one component](#show-the-section).
The [notice boards example](/en/docs/frontend/service-accounts-example) is a small
application with all of it.

Each account belongs to one object, has at most one key and has one level at that
object. An account without a key keeps its access and only cannot sign in.

```ts
import { defineCapabilities, type ObjectServiceAccountLevel, type ObjectServiceAccountsDeclaration } from "@k2b/cloud";
import { createAccess, deleteAccess, getEffectivePermission, ok, updateAccess } from "@k2b/cloud/server";
import type { TransactionSQL } from "bun";

const accountEntry = async (tx: TransactionSQL, itemId: string, serviceAccountId: string) => {
  const [entry] = await tx<{ id: string }[]>`
    SELECT a.id FROM inventory.item_access i JOIN auth.access a ON a.id = i.access_id
    WHERE i.item_id = ${itemId}::uuid AND a.service_account_id = ${serviceAccountId}::uuid`;
  return entry ?? null;
};

const itemServiceAccounts: ObjectServiceAccountsDeclaration = {
  levels: ["read", "write"],
  authorize: async (tx, { id }, { authority }) => {
    // The id can be any text, so compare it as text.
    const [item] = await tx<{ id: string }[]>`
      SELECT id FROM inventory.items WHERE id::text = ${id} AND deleted_at IS NULL FOR UPDATE`;
    if (!item) return ok(null);
    const entries = await tx<{ access_id: string }[]>`SELECT access_id FROM inventory.item_access WHERE item_id = ${item.id}::uuid`;
    const accessIds = entries.map((entry) => entry.access_id);
    return ok({ id: item.id, level: await getEffectivePermission({ accessIds, subject: authority.accessSubject }, tx) });
  },
  grants: {
    read: (tx, { id }, serviceAccountIds) =>
      tx<{ serviceAccountId: string; level: ObjectServiceAccountLevel }[]>`
        SELECT a.service_account_id AS "serviceAccountId", a.permission AS level
        FROM inventory.item_access i JOIN auth.access a ON a.id = i.access_id
        WHERE i.item_id = ${id}::uuid AND a.service_account_id IN ${tx(serviceAccountIds)} AND a.permission <> 'none'`,
    write: async (tx, { id, ref }, { serviceAccountId, level }) => {
      const entry = await accountEntry(tx, id, serviceAccountId);
      if (entry) return updateAccess({ id: entry.id, permission: level, object: ref }, tx);
      const created = await createAccess({ principal: { type: "service_account", serviceAccountId }, permission: level, object: ref }, tx);
      if (created.ok) await tx`INSERT INTO inventory.item_access (item_id, access_id) VALUES (${id}::uuid, ${created.data.id}::uuid)`;
      return created;
    },
    remove: async (tx, { id }, serviceAccountId) => {
      const entry = await accountEntry(tx, id, serviceAccountId);
      return entry ? deleteAccess({ id: entry.id }, tx) : ok();
    },
  },
};

export const inventoryAccountCapabilities = defineCapabilities({
  protocolVersion: 2,
  types: {
    item: {
      title: "Inventory item",
      description: "One item in the inventory catalog.",
      serviceAccounts: itemServiceAccounts,
    },
  },
});
```

The source of this example is
[`identity-object-service-accounts.ts`](https://github.com/k2b-dev/cloud/blob/main/apps/cloud/docs/examples/cloud-docs/identity-object-service-accounts.ts).

| Field | Required | What it does |
| --- | --- | --- |
| `levels` | Yes | The levels that people can choose, of `read`, `write` and `admin` |
| `authorize(tx, object, caller)` | Yes | Locks the object and returns its stored ID and the level that the caller has now. Return `null` for an object that does not exist or has ended |
| `grants.read` | With `grants` | Returns the level of each of the given accounts at the object |
| `grants.write` | With `grants` | Gives the account this level, also when it already has another one |
| `grants.remove` | With `grants` | Removes the grant of the account |

All functions of a change run in one transaction. Before Cloud changes an existing
account, `authorize` and `grants.read` also run once in a transaction of their own. Use
only the `tx` they receive, and call no other application and no network there, because
Cloud holds locks meanwhile.
Pass `object.ref` to `createAccess()` and `updateAccess()`, or they refuse
[**Manage**](#manage-only-at-the-own-object).

`object.id` comes from the request and can be any text. Return the `id` from your table
in `authorize`, never the one you received. Cloud compares the two and answers `404` if
they differ. A `uuid` column also finds an ID in capitals, and an account
with that spelling would not end with its object.

For these routes, Cloud itself checks how much the sign-in allows. In your own routes, use
the lower one of the access at the object and
[what the credential allows](/en/docs/identity/service-accounts#ask-the-platform-what-a-credential-allows).
Otherwise a program that may only read and write can delete the object of a person who
manages it.

Put rules of your application into `authorize`. For example, a source of
measurements can be changed only while its base is active. Read the level first and
return it if it is `none`. A failed `Result` goes to the caller as it is, so an
earlier rule would tell a stranger that the object exists.

Leave out `grants` if belonging to the object is the whole right, as for a source
of measurements. Declare exactly one level then, and compare
`actor.serviceAccount.owner` with the object when a request arrives.

The functions stay on the server. The manifest of your application says only that
the type offers service accounts, and with which levels.

### The routes

The routes start with the first prefix in `routes` of your application, followed by
`/_cloud/service-accounts/<type>`. For the type `item` and the prefix
`/api/inventory`, this is `/api/inventory/_cloud/service-accounts/item`. They are part
of the OpenAPI document of your application.

| Route | What it does |
| --- | --- |
| `GET /<object>` | Lists every account of the object, also those that Cloud or your application manages |
| `POST /<object>` | Creates an account with `name`, `level` and, if `key` is an object, a key. `picture` is optional and takes what `PUT …/avatar` takes; without it the account gets a robot |
| `PATCH /<object>/<account>` | Changes the name, the level, or both |
| `DELETE /<object>/<account>` | Deletes the account with its key and all its access |
| `GET`, `PUT`, `DELETE /<object>/<account>/avatar` | Reads, changes or deletes the picture |
| `POST /<object>/<account>/key` | Creates the key of an account without one |
| `POST /<object>/<account>/key/<key>/replace` | Ends the key and returns a new one |
| `DELETE /<object>/<account>/key/<key>` | Deletes the key; the account and its access stay |

A type with `grants` also has [routes for accounts from elsewhere](#give-an-account-from-elsewhere-access).

Write the ID of the object as one part of the path, for example with
`encodeURIComponent(id)`. An ID can hold `/`, `?`, `#` or `%`, and `hc` from
`hono/client` does not encode a parameter. The section and `cld` do this themselves.
An object whose ID is exactly `.` or `..` cannot have service accounts, because an
address drops these parts even when they are encoded.

A new key is in the answer once, as `key.token`. Cloud cannot show it again. If the
answer to creating or replacing gets lost, the change may be done all the same. Read the
list before you try again, and replace a key that nobody has seen.

`key.state` says [whether the key works, and what stops
it](/en/docs/identity/service-accounts#whether-a-key-works). Show it, and do not work it out
from `expiresAt`, because the clock of a person's device can be wrong. An end in the past is
refused with `400` and the code `API_KEY_END_IN_PAST`.

`key.lastUsedAt` is the last use of the key. An account of Code has no key, so
`managedBy.lastRunAt` names the last run of its Code. It is `null` for every other
account and also while Cloud has no run on record, because it deletes old runs. So `null`
does not mean "never used". An application with a database role of its own needs
[read access to four columns of `code.runs`](/en/docs/operations/deployment-upgrades#grant-access-to-separate-database-roles).

Only a person who has `admin` at the object right now can use these routes:

- **Someone who can only view or edit** gets `403`, also for the list.
- **Someone who cannot see the object** gets the same `404` as for an object that
  does not exist.
- **Someone who signed in with OAuth but without the scope `admin`**, such as with a
  plain `cld login`, gets `403` with the code `ADMIN_SCOPE_REQUIRED`. The answer is the
  same for every object and says nothing about it. A browser never gets it.
- **A service account** gets `403`, whatever level it has.
- **A personal API key** can list and rename accounts, change their level up to
  `admin`, and create accounts without a key. It cannot create, replace or delete a
  key, and it cannot delete an account (`API_KEY_CANNOT_CHANGE_KEYS`). A new level
  stays when the personal key ends. If somebody else got hold of such a key, also
  check the levels of the accounts after you revoke it.
- **Accounts that Cloud or your application manages** can only be read
  (`SERVICE_ACCOUNT_MANAGED`).

Every route can answer `409` if someone else changes the same object at that moment.
The person can try again. Deletions of accounts do not get in each other's way. If two
people delete the same account, the second one gets `404`.

A change to an account of an object first checks that the account belongs to this object.

An account keeps working after the person who created it is gone. Each change
writes one entry to the audit log, with the person who made it. If Cloud refuses a change
to an account, for example because the account does not belong to this object, the entry
has the reason and names the account only by its ID.

To find these routes from the type alone, ask Core with
`GET /api/resources/types/<app>.<type>/service-accounts`. The answer has the `path` before
`/<object>` and the `levels` of the type. It is `404` with the code
`RESOURCE_TYPE_UNKNOWN` if no running application has the type or the caller cannot use
that application, and `404` with `SERVICE_ACCOUNTS_NOT_OFFERED` if the type has no service
accounts. The section and `cld` use this address.

### Give an account from elsewhere access

An account that exists already, such as one of the organization or of another object, can
get access to an object too. Every type with `serviceAccounts` and `grants` has these
routes. Your application does nothing for them. A type without `grants` does not have
them, because belonging to the object is the whole right there.

| Route | What it does |
| --- | --- |
| `GET /<object>/access/<account>` | Reads the level of the account at the object |
| `PUT /<object>/access/<account>` | Gives the account exactly this `level`, also when it already has another one |
| `DELETE /<object>/access/<account>` | Takes the access away. The account itself stays |

Every answer is `{ "level": … }` with the level that the account has at the object itself
after the request, or `null`. `null` does not mean that the account cannot reach the
object: a group that it belongs to can still have access, or the object can be public. The
same request again gets the same answer and changes nothing.

**Only a person can use these routes.** They need `admin` at the object right now, and they
must do it themselves, signed in with the browser or the mobile app. A personal API key,
an OAuth client such as `cld`, and an agent of the person get `403` with the code
`ONLY_IN_PERSON`, also if the person has `admin`. Such an account keeps its access after
the key or the agent is gone, so a program must not be able to hand it out. A person who
can see the object but not manage it gets `403`. Everyone who cannot see it gets the same
`404` as for an object that does not exist, whatever account they name.

**Nobody learns anything about the account of another person here.** Every request for it
gets `403` with the code `ACCOUNT_NOT_AVAILABLE`. An unknown ID and an account that has
ended get exactly the same answer. Your application does nothing for this. There is one
exception: while the account of another person has a level at the object, `DELETE` takes it
away, because everyone who manages the object sees that entry anyway. The next `DELETE`
gets `403` again.

What every other account can get depends on what it is:

| Account | Answer to `PUT` |
| --- | --- |
| Of the organization | Every level of the type |
| Of another object | Every level except `admin` (`ACCOUNT_MANAGES_ONLY_ITS_OBJECT`) |
| Managed by Cloud or an application, such as an account of Code | Every level except `admin` (`SERVICE_ACCOUNT_CANNOT_MANAGE`). The message names the levels that are left. If the type offers only `admin`, the account cannot get access |
| Of this object | Refused (`SERVICE_ACCOUNT_OF_THIS_OBJECT`). Use the routes for the accounts of the object |
| Of the person who asks, with all their rights, such as a personal API key | Refused (`SERVICE_ACCOUNT_USES_OWNER_RIGHTS`), because it needs no access of its own |
| Of the person who asks, with rights of its own | Refused while it has no access to the object, because an application cannot share with such an account through `grants` yet. If it has access already, for example from the access dialog of your application, its level changes. It never gets `admin` |
| Disabled, waiting for its application, or its object has ended | Refused (`SERVICE_ACCOUNT_NOT_ACTIVE`, `SERVICE_ACCOUNT_WAITING`, `SERVICE_ACCOUNT_OBJECT_ENDED`) |

`DELETE` also works for an account that could not get access now, for example because it is
disabled.

Cloud locks the object with `authorize`, checks the person and the account, and calls
`grants` in the same transaction. If two people change the same access at once, the last
change counts. If somebody else holds the object or the account, the answer is `409`, and
the person can try again.

People see this access in the access dialog of the object, where they also see people and
groups. The account does not appear in the section "Service accounts", because that lists
only accounts of the object itself. Each change writes one entry to the audit log with the
person, the account, the object, and the level before and after:
`service_account.access.set` or `service_account.access.remove`.

### Show the section

Place `ServiceAccounts` from `@k2b/cloud/access/v2` on the page or in the settings of the
object. The page must be built with `@k2b/ui/v2`:

```tsx
import { ServiceAccounts } from "@k2b/cloud/access/v2";
import { Show } from "solid-js";

export function ItemAccounts(props: { item: { id: string; level: "read" | "write" | "admin" } }) {
  return (
    <Show when={props.item.level === "admin"}>
      <ServiceAccounts type="inventory.item" id={props.item.id} />
    </Show>
  );
}
```

| Prop | Required | What it does |
| --- | --- | --- |
| `type` | Yes | The full type with the ID of your application |
| `id` | Yes | The ID of the object |
| `onChange()` | No | Runs after somebody created or deleted an account here, or changed its name or its level. Use it if your page also shows the access of the accounts in another place, and load that place again. It also runs after a request that failed or got no answer, because the change may have happened. A new picture and a new or deleted key do not run it |
| `onRead()` | No | Runs each time the section has read accounts: when the section opens, for each further page of the list, when somebody opens an account, after a change, and after a new `revision`. While the dialog of an existing account is open, it also runs when the person comes back to the browser tab, unless a change is still being saved. The list alone does not read again then. Use `onRead` if `accessNote` needs data of your own, and read that data again here. Return the promise, so that both change together. The promise has to end, because the section shows the accounts only then. If it fails, the section shows the accounts anyway |
| `accessNote({ accountId, level })` | No | Returns what a level covers at one account, or `undefined`. Use it if the same level can cover more or less in your application, as in Mail with "Assigned conversations only". Write a short phrase in the language of the person. It stands beside the level in the list, and below the chosen level in the dialog. `accountId` is `null` for a new account |
| `levelDescriptions` | No | A sentence of your own for a level. See below |
| `revision` | No | Pass a new value after another part of your page changed what the accounts may do, such as the access dialog. The section then reads its accounts again, and an open dialog stays |
| `anchor` | No | The `id` of the section, for a link that leads to it, such as `service-accounts` for `#service-accounts`. It must be unique on the page |

The section finds the routes and the levels itself. It loads the list in the browser,
page by page, and says so when loading fails. It does not notice when another part of your
page changes the access of an account. Pass a new `revision` after such a change.

Where a person chooses between levels, each one is a card that says what the program can do. By
default, that is "Reads what is here." for **View**, "Reads and changes what is here." for **Edit**
and "Also changes settings and access." for **Manage**. Where nobody can choose, the dialog shows
the level in a row, and by default only the word "Access" stands below it. This is so for an account
that can only be read. If the type has only one level, it is also so for a new account and for one
that has this level already. An account that people can edit shows a card even then if it has no
access, or a level that the type no longer offers. The person selects the card once before saving.

If a default says too little or is not true in your application, pass a sentence of your own in
`levelDescriptions`, in the language of the person. It then stands on the card and in the row. A
level that you leave out keeps its default. If `accessNote` says something too, the row shows it below
this sentence, and instead of the word "Access" if you pass no sentence:

```tsx
<ServiceAccounts
  type="inventory.item"
  id={props.item.id}
  levelDescriptions={{ write: t().programMayBook, admin: t().programMayManage }}
/>
```

People can do all of this in the section:

- See each account with its level, the end of its key and its last use. An account that
  Cloud or your application manages is in the same list and can only be read. An account of
  Code shows its last run. Whether a key still works comes from the server, also if the
  device of the person has the wrong date.
- Create an account with a name, a robot, a level and a key. The key is valid for 90 days
  unless the person chooses another end: 15 minutes, 1 hour, 30 days, 1 year, until a day,
  or no end. A key until a day works through that day in the time zone of the browser. For a
  key that ends less than a day after its creation, the section also says the time of day.
- Copy a new key. The section shows it once, and asks before somebody closes it or goes
  Back in the browser without a copy.
- Change the name, the robot and the level, replace or delete the key, and delete the
  account, unless Cloud or your application manages it. If somebody took its access away
  elsewhere, or if the type does not offer its level, the dialog says so and lets the person
  choose an offered level.

Show the section only to people with `admin` at the object. For everybody else the routes
answer `403`, and the section then says who can see the accounts. If an administrator
[disables an account](/en/docs/identity/service-accounts#disable-and-enable), the section
shows that, and only an administrator can enable it again.

The `id` may change while the page is open. The section then shows the accounts of the new
object, and an open dialog closes, because it belongs to the object it was opened at. Keep
the chosen object in the address and change it with `navigate()` or `listenPopState()` from
`@k2b/ssr/nav`. Then Back asks first if a new key or something typed would be lost.

If something else on your page can change what the accounts may do, such as the access
dialog, pass a new value in `revision` after the change. The section then reads its accounts
again. An open dialog stays, also one that shows a new key.

Texts, dates and times follow the language and the time zone of the person.

### Use the command line

`cld service-accounts` manages the accounts of every type that offers service accounts. Your
application supplies nothing for it. The command is a plugin that each person installs once
for each profile:

```bash
cld plugins install service-accounts
cld service-accounts ls inventory.item 42
cld service-accounts add inventory.item 42 --name "Website form" --level write --out ./form.key
cld service-accounts set inventory.item 42 <account> --level read
cld service-accounts replace-key inventory.item 42 <account> --out ./new.key --yes
cld service-accounts rm inventory.item 42 <account> --yes
```

A Cloud link can stand in place of the type and the ID. `--out` writes the key to a new
file that only the person can read. Without it the key is on standard output once.

Every command needs a sign-in with the scope `admin`, which `cld login` does not ask for
by itself. If it is missing, `cld` names the command that signs in with it:

```bash
cld login <profile> --scope 'openid profile email offline_access read write admin'
```

Instead of a sign-in, a personal API key is enough for what the routes allow it.
`cld service-accounts reference` explains every command.

### What a new key can enter

The key enters every application that is open to all signed-in people, also one with
`noGuests()` when a guest created the key. There it can read what is public, and gets
what is shared with its account. A public share never lets it change anything, also not
with `write` or `admin`. The key never enters an
application for administrators, and it enters an application with a list only if
its account is on that list. See [app access](/en/docs/identity/app-access).

So your application can receive the key of an object of another application.
Require a person with `auth.requireUser()` for personal data, and check every
other request with a [permission context](/en/docs/identity/permission-context).

### Manage only at the own object

A service account of an object can have `admin` only at exactly that object. Everywhere
else it can have `write` at most. `createAccess()` and `updateAccess()` therefore
need the object of the entry when they give `admin` to such an account:

```ts
await updateAccess({ id: accessId, permission: "admin", object: { type: "inventory.item", id: item.id } }, tx);
```

Without `object`, or with another object, they refuse with
`ACCOUNT_MANAGES_ONLY_ITS_OBJECT`. This applies wherever your application gives
access, also in the dialog for access.

## End the accounts with the object

Call `resourceEnded()` in the transaction that deletes the object, also for a soft
delete. Call it for every object that goes with another one, too:

```ts
import { busyOnLockConflict, resourceEnded, resourceRestored, sql } from "@k2b/cloud";

const itemRef = (id: string) => ({ type: "inventory.item", id });

export const deleteItem = (id: string) =>
  busyOnLockConflict(() =>
    sql.begin(async (tx) => {
      const [item] = await tx<{ id: string }[]>`
        UPDATE inventory.items SET deleted_at = now() WHERE id = ${id}::uuid RETURNING id`;
      if (item) await resourceEnded(tx, itemRef(item.id));
    }),
  );

export const restoreItem = (id: string) =>
  busyOnLockConflict(() =>
    sql.begin(async (tx) => {
      const [item] = await tx<{ id: string }[]>`
        UPDATE inventory.items SET deleted_at = NULL WHERE id = ${id}::uuid RETURNING id`;
      if (item) await resourceRestored(tx, itemRef(item.id));
    }),
  );
```

`resourceEnded()` stops every account of the object, whoever manages it. The keys
end, and the grants at other objects are gone. Live connections end within seconds.
[Code of the object](/en/docs/platform/code-lifecycle) stops as well, and Core then
deletes it. Nobody can add an account or Code to the object afterwards. A
rollback changes nothing.

`resourceRestored()` allows new accounts and new Code again. The accounts that ended
stay ended, so say that in your delete dialog.

The rules for both functions:

- Use the type and ID that the accounts have. For accounts from the routes, this is
  `<app>.<type>` and the ID that `authorize` returns.
- Take the ID from your table, as the example does with `RETURNING id`, never from the
  request. A `uuid` column also finds an ID in capitals, but Cloud finds no account with
  it. The object would then be gone, while its keys go on working at every other object that
  somebody shared with their accounts.
- Lock the object first, for example with the `UPDATE` above.
- Use an ordinary transaction. Both refuse another isolation level than
  `READ COMMITTED`. The same applies when you add an account to an object, move it
  to another object, or enable it again, because an older view of the data does not
  show that the object has ended. This is a mistake in your application, so do not
  try again. An account that stays or becomes disabled can change in every level.
- Statements of your own on `auth.service_accounts` follow the same rules. After the end
  no account at the object can be active or become active. A disabled one can still be
  added, moved and changed. If you add or move an account, `resourceEnded()` waits until
  your transaction is over and then ends the account too.
- Only the application of the object can call them. They throw for a type of another
  application.
- Put `busyOnLockConflict()` around the whole transaction, as in the example, and around
  every other transaction of yours that locks the object. When several people change the
  object and its accounts at the same moment, their transactions can block each other.
  PostgreSQL then ends one of them, and it can be one that only waits for the object. The
  function turns this error into `AccessMutationBusyError`, which answers `409`. Nothing
  is saved, so the person can try again.
- Both throw `AccessMutationBusyError` themselves if someone changes the object or one of
  its accounts at the same time. Do not catch it inside your transaction.
- If you delete the row for good, delete the grants that are left at the object in the
  same transaction, with `deleteAccess()` for each entry. `resourceEnded()` removes only the
  grants of the object's own accounts, so those of people and groups would stay behind.
  After a soft delete keep them, because the object can come back.
- Do not call `resourceEnded()` when your application only goes offline.

Every application needs a test for this, because Cloud cannot notice a missing call.
Create an account at an object, delete the object the way your application does, and
expect that the account is gone:

```ts
const account = await startReminder(item.id, reminderId);
if (!account.ok) throw new Error(account.error.message);

await deleteItem(item.id);

expect(await serviceAccounts.get({ id: account.data.id })).toBeNull();
expect(await startReminder(item.id, reminderId)).toMatchObject({ ok: false });
```

## Keep an account for your application

An automation or another part of your application can have a service account of its
own. `ensureManagedServiceAccount()` creates it at the first call and returns the
same account from then on, also when two calls run at the same time:

```ts
import { ensureManagedServiceAccount, removeManagedServiceAccount } from "@k2b/cloud";

const reminder = (itemId: string, reminderId: string) => ({
  owner: itemRef(itemId),
  for: { type: "inventory.reminder", id: reminderId },
});

export const startReminder = (itemId: string, reminderId: string) =>
  ensureManagedServiceAccount({ ...reminder(itemId, reminderId), name: "Inventory reminder" });

export const stopReminder = (itemId: string, reminderId: string) => removeManagedServiceAccount(reminder(itemId, reminderId));
```

`owner` is the object that the account belongs to, and `for` is the thing it works
for. Both must be types of your application. Take the ID in `owner` from your table too, or
the account does not end with its object. The account has no access at first. Give
it what it needs with `createAccess()`, `write` at most. It never gets an API
key, and it ends with its object. Never share something with
[the account with which your application signs in](/en/docs/identity/service-accounts#the-account-with-which-an-app-signs-in):
Cloud refuses that. An administrator can
[disable it](/en/docs/identity/service-accounts#disable-and-enable), so check the `status` that
`ensureManagedServiceAccount()` returns before you start the work.

Pass `{ db: tx }` as the second argument to run in your own transaction. To create an
account, it must have the isolation level
[`READ COMMITTED`](#end-the-accounts-with-the-object). Both functions
throw `AccessMutationBusyError` if another transaction gets in the way. Let it end your
transaction, and run the whole transaction again or answer with `409`. Never put
the title of an object into the name, because the name
[stays after the account is deleted](/en/docs/identity/service-accounts#after-an-account-is-deleted).

## Take over the accounts from before

Skip this section if your application never created API keys for its objects before it
declared `serviceAccounts`.

At its first start, the new Core lets every account that belongs to an object wait for
its application. Nobody can sign in with such an account, neither with a key nor with an
OAuth client. Only your application knows its objects today, so only it can end the wait.
[Declare the type](#offer-service-accounts-for-your-objects) and call
`takeOverServiceAccounts()` for it:

```ts
import { takeOverServiceAccounts } from "@k2b/cloud";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** A UUID in capital letters is the same ID. In any other ID they can make another one. */
const sameUuid = (id: string) => (UUID.test(id) ? id.toLowerCase() : id);

export const takeOverItemAccounts = () =>
  takeOverServiceAccounts(inventoryAccountCapabilities, "item", {
    // The `resourceType` that your application used for these accounts until now.
    type: "inventory_item",
    objects: async (tx, ids) => {
      const known = ids.map(sameUuid);
      // A key can have been created with the ID of today, so both IDs lead to the item. An ID can be any text.
      const items = await tx<{ id: string; old_id: string; deleted_at: Date | null }[]>`
        SELECT id, old_id, deleted_at FROM inventory.items
        WHERE CASE WHEN old_id ~* ${UUID.source} THEN lower(old_id) ELSE old_id END IN ${tx(known)} OR id::text IN ${tx(known)}
        ORDER BY id FOR SHARE`;
      return ids.map((before) => {
        const [item, another] = items.filter(({ id, old_id }) => [id, sameUuid(old_id)].includes(sameUuid(before)));
        // Also if one of them is in the trash: nobody can tell whose key it is.
        if (another) throw new Error(`Two items have the ID ${before}`);
        return { before, id: item && !item.deleted_at ? item.id : null };
      });
    },
    // Every scope that your application accepted besides `read`, `write` and `admin`.
    scopes: { "inventory:import": "write" },
  });
```

Every stored ID must lead to one object only. The example throws if two items have the same ID, also
if one of them is in the trash. "Never choose between two objects", further down, says what you can
do then.

Call it in [`lifecycle.setup`](/en/docs/build/lifecycle), after your own
migrations and before your application answers requests:

```ts
await app.start({
  fetch: router.fetch,
  lifecycle: {
    setup: async () => {
      await migrate();
      await takeOverItemAccounts();
    },
  },
});
```

| Field | Required | What it says |
| --- | --- | --- |
| `type` | Yes | The `resourceType` that your application used until now, also if it is still the name of the type. Check it for every call. [Several types can have the same old name](#types-with-the-same-old-name) |
| `objects(tx, ids)` | Yes | For each stored ID the ID that `authorize` returns today, or `null` for an object that is gone or in the trash. Its accounts end if it is still missing 10 minutes after your application is ready. Return an entry for every ID, and [lock the rows](#lock-the-objects-that-you-look-up) |
| `scopes` | Without `grants` | The level that a scope of your own gave |

`grants` and `levels` come from the declaration. Pass the definitions of all your types.
The function throws before it changes anything if `type` names another one of them,
because it cannot tell whose the accounts are.

Cloud reads the three fields once, when you call the function. It calls `objects` as a method of
the object that you pass, so that can also be an instance of a class. Do not change what `objects`
reads there, because Cloud calls it again after the start.

Answer `null` for an object that is gone, and also for one in the trash, as `deleted_at`
does in the example. One `null` is not the end yet: Cloud asks again right before the deletion.
Only if the object is missing then too, Cloud deletes its accounts with their keys, as
[`resourceEnded()`](#end-the-accounts-with-the-object) does today. An object that somebody restores
after the deletion needs new keys. A missing answer stops the takeover, and so do two different
answers for the same stored ID, for example if your query finds a living and a deleted object with
it.

**A wrong `null` can end the keys of an object that is still there, and only a backup brings them
back.** So `objects` must throw if it cannot know the answer. Never turn an error into `null`.

**Only accounts from before the changeover are deleted.** An account that was created since then,
the old way or with the declared type, stays also if its object is gone, because its key works. An
administrator can disable it.

**`objects` can also receive IDs of today,** if keys were created under the old type with such an
ID: before the update, through a route that you forgot, or in an earlier release that declared the
type under its old name. These objects are there, so `objects` has to find them too, as the example
does, or throw. If it answers `null`, the accounts from before the changeover are deleted with
their keys.

**Never choose between two objects.** An ID of today can also be the old ID of another object, for
example if both are numbers. If you then search for both IDs, the key of one object can open the
other one. This also holds if one of the two objects is gone. Which IDs to search for depends on
your application:

- **No ID of today was ever the old ID of another object:** search for both, as the example does.
- **Some were, and your application always stored the old ID:** search only for the old ID.
- **Some were, and it can have stored both:** nobody can tell which object such an ID means, and
  Cloud cannot either. Throw, and the takeover stops there until you know. Or answer `null` for
  exactly these IDs. Then the keys from before with these IDs end, and people create new ones. This
  `null` is your decision that these keys end, not the answer to an error. Search for both with all
  other IDs.

The deletion begins 10 minutes after `app.start()` has made your application ready, and takes a
few accounts at a time. The log says at the start how many accounts will end if their object is not
back by then. If this number cannot be right, an operator has to stop all containers of the
application within 10 minutes after the first of them became ready, because each container has its
own 10 minutes. Cloud calls `objects` again in every transaction that deletes, so it can run several
times and while your application works. It must have no effect of its own. An object that is back by
then keeps its accounts, and the next start takes them over.

An object that comes back while Cloud deletes its accounts can lose them, as if it came back right
after. All accounts from before with the same old `type` and the same stored ID end in one
transaction, with their keys and grants. If an object has accounts under two old types or two
stored IDs, they can end in two transactions, and an object that comes back in between can lose
only a part of its keys. The object then works as usual. So tell people in your release notes to
**bring an object back before the update. If its accounts are already deleted, they create new keys
at the object.**

After a lock conflict during the deletion, also one that `objects` throws, Cloud tries again in the
same pass. It makes up to 20 attempts in all. If all of them fail, or after any other error, the
accounts stay for a later pass. Your application goes on, and its log says why.

**Restore an object with [`resourceRestored()`](#end-the-accounts-with-the-object)** if
`resourceEnded()` was called for it. Otherwise Cloud goes on counting it as ended, also if
`objects` returns its ID, and deletes its accounts from before the changeover with their keys.

If your application gives the ID of a deleted object to a new one, this ID can mean two objects,
too: throw, or answer `null` for it. Otherwise the old keys of the deleted object open the new one.
It is safer never to use an ID again.

Compare a stored ID the way your application did until now. If it also accepted a UUID in
capital letters, `objects` has to find that spelling too, and return `before` as stored. The
example finds a UUID in capital and in small letters if its hyphens divide it into 8, 4, 4, 4 and
12 digits, such as `5b0c8a1e-7d42-4f6b-9a3d-c1e2f4a6b8d0`. It compares every other text exactly. A
`uuid` column accepts more spellings of the same UUID: without hyphens, with hyphens after other
groups of four digits, or in braces. The example does not find those. If your application accepted
them, bring a stored ID into the form above before you compare it, and still return `before` as
stored. If `objects` misses a spelling, it answers `null` for an object that is there, and Cloud
deletes the accounts from before the changeover with this ID and their keys.

A converted key never allows more than its application allowed before. One thing is new: an old key
that still works can also read what is public. If your application accepted scopes with its own name
in front, name them in `scopes`.

With `grants`, only `read`, `write` and `admin` count without being named. If your
application also accepted `<app>:read`, `<app>:write`, `<app>:admin` or `<app>:*`, give
each of them its level in `scopes`, `admin` for `<app>:*`. Without `grants`, no scope counts
by itself: name every scope that opened the object, and give each one the level of the
declaration. All other keys end.

### Types with the same old name

If several of your types had the same `type` before, **take all of them over in the same
start**, with one call for each. Cloud cannot tell whose an account is. So it asks the `objects`
of all these calls, and deletes an account only if none of them knows its object. If you leave a
type out, for example until a later release, its accounts are deleted with their keys.

This does not work if one of your types still has the old name, because the function throws for
the others. If you catch the error, [this container deletes none of your
accounts](#if-a-takeover-fails). If you leave these calls out, the accounts of the other types are
deleted after the takeover of that type.

You can make these calls one after the other or at the same time.

### The number of accounts that end

The object of some accounts from before can be gone or in the trash. As soon as your application is
ready, a warning in its log says how many of them will end if their object is not back by then, once
for each old name. An account counts if none of the calls for this name knows its object. An
account that was created since the changeover does not count, because it stays.

The log of each single call has a number of its own, `objectMissing`. It can also count accounts
that another call takes over, and accounts that were created since the changeover.

### If a takeover fails

If one of your calls throws and your application starts all the same, this container does not know
which accounts have lost their object. Then it deletes none of your accounts before its next start,
under whatever old name, and its log says why. This also holds if Cloud refuses a call, for
example because `scopes` is missing, and if a call is not done when your application is ready.

It holds only for this container. Another one in which all calls succeeded knows all your objects,
so it deletes the accounts whose object is gone.

### Lock the objects that you look up

End the query in `objects` with `ORDER BY id FOR SHARE`, as in the example. A person can
delete an object while your application takes over its accounts. With the lock, the deletion
waits until the package is done and then ends the new accounts with the object.

Without it, the two can block each other if you delete the row before you call
[`resourceEnded()`](#end-the-accounts-with-the-object). PostgreSQL then stops one of them
with the error `40P01`. It can be the deletion. `busyOnLockConflict()` answers it with "Try
again", but the lock avoids it.

The [deletion after the start](#take-over-the-accounts-from-before) calls `objects` in the same way.
An object that it finds stays locked until this transaction is over, also while the `objects` of
another type runs, and whoever changes this object waits until then. Cloud ends a transaction that
sends nothing to the database for five seconds, but not a slow query, so keep the query fast.

### What happens to each account

- **Some valid keys end:** a key that only opens AI models, and without `grants` also a key whose
  scopes gave nothing. The rest of this list is about the valid keys that go on.
- **The OAuth clients** of an old account keep it with its ID and its grant at the object. Without
  a client, the key that was used last keeps it. If no key was used, or several at the same time,
  the newest of them keeps it, and of equally new ones the one with the lowest ID. Every other key
  gets a new account at the object. The account of a key has the name of the key. If your
  application [shows who has access](/en/docs/identity/authorization#show-who-has-access), every
  account stands there on its own, also for people who cannot see the keys. Somebody with `admin`
  can change the name of the account afterwards.
- **The access of a key** is the lower of the old grant and the old scopes. The key
  then has no scopes, so people see and change its access at the object. A key whose
  scopes gave nothing keeps an account without a grant.
- **After the takeover, an account has access only at its own object, and it can still enter
  its own application.** If the old account stood in the
  [list of who may enter](/en/docs/identity/app-access) your application, every account that
  comes from it stands there with `read`. Every other grant is removed, also at AI models
  and Skills. If one key opened several objects in your application, somebody gives its
  account this access again afterwards. Say so in your release notes, and link to
  [where that is done](/en/docs/operations/deployment-upgrades#give-an-account-other-access-again).
- **An account that an administrator disabled** stays disabled. An account without a
  valid key and without an OAuth client becomes disabled.
- **An account of an object that is gone or in the trash** is deleted with its keys after the
  start, whatever its status is and also if an OAuth client uses it. The log says how many there
  are before the first one ends, and at the end how many have ended. Say so in your release
  notes, because only a backup brings them back.

Like every key of an object, an old key [only reads what is public](#what-a-new-key-can-enter).
Two things can change, so say them in your release notes if your objects can have a public
share:

- A key that could write only through a public share can only read afterwards. It needs a
  grant of its own.
- An old key that still works can also read what is public, even if its scopes opened nothing.

The takeover puts no title of an object into a name. Every new account, every key that ended
and every account that became disabled has an entry in the audit log. So has every account
that lost grants, with their number and the highest level among them.

From then on, the account has the type and ID of today everywhere, also in `resourceType`
and `resourceId`. If your application still compares these two, let it expect the new
values in the same release. A manager of the object cannot enable a disabled account. An
administrator can [disable and enable](/en/docs/identity/service-accounts#disable-and-enable) it.

### Run it at every start

An account that is taken over once stays as it is, also when a person changes its access
later. Stop using `createResourceApiToken()` in the same release.

If your application still creates a key the old way, for example in an older container that
runs beside the new one, no key that is there gets more access. `getByResource()` and
`getOrCreateResourceBound()` no longer find an account that was taken over. The new key gets
an account of its own, and the next start takes it over. It must have the old type, and an ID
that your `objects` finds. Otherwise the account stays as it is, and its key goes on working with
its scopes.

There is one exception. A container with a version of `@k2b/cloud` from before this function
still finds the account if neither the type nor the ID has changed. If it raises the access
of the account for the new key, the key that is there gets this access, and creating the
new one fails. So stop all containers of the older version before you start the new
one, as the [update notes](/en/docs/operations/deployment-upgrades#change-over-to-one-account-for-each-api-key)
say for the update to this version.

The function works through 100 objects at a time, each time in one transaction. If one
fails, this package changes nothing, the function throws, and your application does not
start. The packages before stay. The next start goes on there. The error names the account
and the object, or your application and the old type if the package failed outside of a
single account, for example in `objects` or because the database was gone.

Several applications can start at the same time, and none of them waits until another one
is done. Two containers of your application take turns, one package at a time. If another
transaction blocks a package, for example because somebody is changing access at that moment,
the package waits and tries again. After five minutes the function throws, and the error
names the application, the old type and the reason.

If your application hangs in the middle of a package, PostgreSQL ends the transaction after
five seconds without a statement. The package then changes nothing, what it had locked is
free again, and the function throws. So use only the database in `objects` and in your
`grants`, and do not wait for anything else. A slow query does not count.

Your application is not ready until the function is done. With thousands of keys this can
take minutes. The log shows the progress, and a restart meanwhile does no harm.

It throws before it changes anything if Core has not converted the accounts yet, or if the
database uses another isolation level than `READ COMMITTED`.

### If you never call it

The accounts wait forever. Their keys and OAuth clients are refused, and Accounts shows
them as **Waiting for its app**. No administrator can end the wait. People can create new
keys at the same object, and an administrator can revoke the old ones.

## Create a key with your own routes

Use `createServiceAccountWithKey()` when the declaration does not fit: your
application already has routes for its keys, or it creates the key as one step of a
larger change. For everything else, [declare the type](#offer-service-accounts-for-your-objects).

The key has no scopes and [enters the same applications](#what-a-new-key-can-enter)
as a key from the declared routes.

An older key, or one from
[`createResourceApiToken()`](#share-one-account-between-keys), has scopes. With
`read`, `write` or `admin` it can enter the same applications. With a scope for one
application, such as `inventory:read`, it enters only that application.

Each create, list, and revoke route requires a user-backed actor with `admin`
permission on that resource.

Every key has an account of its own, which carries the name of the key. The key
has no scopes. What it may do stands only in the grant of its account, so a
person sees and changes it where they manage access to the resource.

`createServiceAccountWithKey()` creates the account, the key and the first grant
in one transaction. If one step fails, nothing remains:

```ts
const created = await serviceAccountCredentials.createServiceAccountWithKey({
  owner: {
    type: "resource",
    appId: "inventory",
    resourceType: "item",
    resourceId: item.id,
    actor: user,
    accessSubject: { type: "user", userId: user.id },
    authorize: (db) => requireItemManager(db, item.id, user),
    grant: (db, account) => grantItemAccess(db, item.id, account.id, "write"),
  },
  name: "Warehouse sync",
  expiresAt: "2027-01-01T00:00:00.000Z",
});

if (!created.ok) return created;
```

| Input | Required | Meaning |
| --- | --- | --- |
| `appId`, `resourceType`, `resourceId` | Yes | The resource that owns the account |
| `actor` | Yes | The person who creates the key, for the audit log |
| `accessSubject` | Yes | The subject whose access to the resource counts |
| `authorize(db)` | Yes | Checks that the caller may manage the resource |
| `grant(db, account)` | No | Writes the first grant into the table of your application. Omit it when belonging to the resource is the right, as for a source of measurements |
| `name` | Yes | Name of the account and of its key |
| `expiresAt` | No | ISO timestamp or `null` |

`authorize` and `grant` run inside the transaction. Use the connection they
receive, return a `Result`, and call no other application and no network there.
Cloud locks accounts and people first, so lock the resource in `authorize`.
If another change holds the accounts for too long, the call throws
`AccessMutationBusyError`, and the route answers with `409`. The caller can try
again.

The raw key is returned once. Never log it.

To change the key, replace it. The old key is refused from the next request on,
its live connections end, and the account keeps every grant:

```ts
const replaced = await serviceAccountCredentials.replaceApiKey({
  credentialId,
  owner: {
    type: "resource",
    appId: "inventory",
    resourceType: "item",
    resourceId: item.id,
    actor: user,
    accessSubject: { type: "user", userId: user.id },
    authorize: (db) => requireItemManager(db, item.id, user),
  },
});
```

An account has one valid key. A second one is refused, and of two replacements at
the same time only one succeeds.

> **Read the permission from the grant, not from scopes.**
>
> `actor.scopes` is an empty list for a key without scopes, so code that looks
> for `"write"` there refuses the key. Check requests with a
> [permission context](/en/docs/identity/permission-context) before you create
> such keys.

## Share one account between keys

`createResourceApiToken()` creates a key with scopes at an account that several
keys share. Applications that compare scopes by name still use it. For a new
application, [declare the type](#offer-service-accounts-for-your-objects).

Provision one `resource_bound` account for the resource's keys in the application's serialized
resource lifecycle:

```ts
const existing = await serviceAccounts.getByResource({
  appId: "inventory",
  resourceType: "item",
  resourceId: item.id,
});

const serviceAccount = existing
  ? ok(existing)
  : await serviceAccounts.createResourceBound({
      name: "Item API keys",
      appId: "inventory",
      resourceType: "item",
      resourceId: item.id,
      createdBy: user.id,
    });

if (!serviceAccount.ok) return serviceAccount;
```

Never put the title of the resource into the name. The name appears in every history and
[stays after the account is deleted](/en/docs/identity/service-accounts#after-an-account-is-deleted).
An account that serves one key carries the name of that key.

Retain the selected service-account ID with the application resource.
`getOrCreateResourceBound()` is a convenience lookup. It is not a database
uniqueness boundary. Serialize provisioning when duplicates would be
incorrect. The one exception is the account of an application itself,
`cloud.app/<appId>`: the database keeps one, so containers that start at the same
time get the same account.

Grant the service-account principal a stable maximum permission through the
application's resource adapter. For example, grant `admin` when this
integration family may create read, write, or admin keys.

Each key scope can only lower the stable grant. Creating or revoking a key does not reconcile the grant.

Before creating a key, load the selected account and verify its exact binding:

```ts
const account = await serviceAccounts.get({ id: serviceAccountId });

if (
  !account ||
  account.status !== "active" ||
  account.owner?.kind !== "resource" ||
  account.owner.ref.type !== "inventory.item" ||
  account.owner.ref.id !== item.id
) {
  return fail(err.notFound("Resource service account"));
}
```

Then create the credential:

```ts
const created =
  await serviceAccountCredentials.createResourceApiToken({
    serviceAccountId: account.id,
    actor: user,
    name: "Warehouse sync",
    expiresAt: "2027-01-01T00:00:00.000Z",
    scopes: ["write"],
  });

if (!created.ok) return created;
```

| Input | Required | Meaning |
| --- | --- | --- |
| `serviceAccountId` | Yes | Active resource-bound account |
| `actor` | Yes | User creating the key |
| `name` | Yes | Integration name |
| `expiresAt` | No | ISO timestamp or `null` |
| `scopes` | No | Permission caps such as `read`, `write`, or `admin` |

The raw token is returned once. Later list operations return metadata and the
token prefix.

## List and revoke keys

List keys with resource filters:

```ts
const page = await serviceAccountCredentials.listOverview({
  pagination: { page: 1, perPage: 100 },
  filter: {
    credentialStatus: "active",
    appId: "inventory",
    resourceType: "item",
    resourceId: item.id,
  },
});
```

Each key also has a `state`, which says
[whether it works](/en/docs/identity/service-accounts#whether-a-key-works). Pass it on:
`ResourceApiKeys` marks every key that does not work, for example with "Account
disabled". A key without `state` gets no mark.

Give each key one `PermissionLevel` before returning it to `ResourceApiKeys`. For
a key without scopes (`scopes` is `null`), this is the grant of its account. For
a key with scopes, use the highest recognized value: `admin`, then `write`, then
`read`, otherwise `none`.

Before revoking a credential, load its overview and verify that it belongs to
the requested resource. `revoke()` only checks the credential ID and current
status.

```ts
const credential = await serviceAccountCredentials.getOverview({
  id: credentialId,
});

if (
  !credential ||
  credential.serviceAccount.owner?.kind !== "resource" ||
  credential.serviceAccount.owner.ref.type !== "inventory.item" ||
  credential.serviceAccount.owner.ref.id !== item.id
) {
  return fail(err.notFound("API key"));
}

const revoked = await serviceAccountCredentials.revoke({
  credentialId,
  actor: user,
});

if (!revoked.ok) return revoked;
```

Revocation disables the secret. It does not remove the service account or its
resource grant.

If your application keeps such an account at its own resource, every request made with the
key must match its exact `appId`, `resourceType`, and `resourceId`. Resolve the service-account grant. For a key with scopes, cap
it with them. Scopes never create access.

Your application can also receive the key of a resource of another application,
because [app access](/en/docs/identity/app-access) does not depend on the
binding. Compare `appId` before you use `resourceId`, and require a person with
`auth.requireUser()` for personal data.

Use the canonical
[resource-credential authorization recipe](/en/docs/identity/authorization#limit-resource-bound-credentials)
in the service with a context created from the verified authority.

## Add the API-key UI

For a declared type, [show the section](#show-the-section) and skip this chapter. For
routes of your own, use `ResourceApiKeys` in the admin-only settings of the resource:

```tsx
import {
  ResourceApiKeys,
} from "@k2b/cloud/access/ui";

<ResourceApiKeys
  title="API keys"
  description="Keys for integrations that work with this item."
  initialKeys={apiKeys}
  createKey={async (input) => {
    const response = await apiClient[":id"]["api-keys"].$post({
      param: { id: item.id },
      json: input,
    });
    if (response.status !== 201) {
      throw new Error("Failed to create API key.");
    }
    return response.json();
  }}
  revokeKey={async (credentialId) => {
    const response = await apiClient[":id"]["api-keys"][":credentialId"].$delete({
      param: { id: item.id, credentialId },
    });
    if (!response.ok) throw new Error("Failed to revoke API key.");
  }}
/>
```

The component owns the create form, permission and expiry inputs, local list
updates, revoke confirmation, and one-time token display. The application owns
the API routes and their authorization.

On v2 pages, use `ResourceApiKeys` from `@k2b/cloud/access/v2`. Pass the
same `settings` controller as the embedded access editor. Save or discard
pending changes before creating or revoking a key. The creation form,
one-time token and revoke confirmation appear in place. Keep the token
out of draft values, change descriptions and logs.

Keep every other grant in `PermissionEditor` next to the key list, and hide
only the entries of the accounts that `ResourceApiKeys` shows. Compare the
account of each key:

```tsx
const keyAccounts = new Set(apiKeys.map((key) => key.serviceAccountId));

<PermissionEditor
  initialEntries={entries.filter(
    ({ principal }) => principal.type !== "service_account" || !keyAccounts.has(principal.serviceAccountId),
  )}
  grantAccess={grantAccess}
  updateAccess={updateAccess}
  revokeAccess={revokeAccess}
/>
```

Accounts of the organization stay visible, because
they can manage the resource; see
[Show the last manager](/en/docs/identity/authorization#show-the-last-manager).

`ResourceApiKeys` accepts:

| Prop | Use |
| --- | --- |
| `initialKeys` | Credential metadata with a derived `permission` |
| `permissionOptions` | Optional labels and allowed grantable levels |
| `createKey(input)` | Create a key and return its metadata plus the raw token |
| `revokeKey(id)` | Revoke one key |
| `title` / `description` | Optional resource-specific copy |
| `id` | Optional anchor on the section for `#id` links; only in `@k2b/cloud/access/v2` |
| `settings` | Shared settings controller for pending edits and inline actions on v2 |
| `disabled` | Block key actions during reconciliation on v2 |
