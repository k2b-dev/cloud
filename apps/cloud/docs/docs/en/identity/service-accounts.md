---
title: Service accounts
navTitle: Service accounts
section: Identity and access
order: 352
description: Give a program its own account with an OAuth client or API keys, grant it access like a person, and stop it when needed.
tags: [identity, service-accounts, oauth, client-credentials]
updated: 2027-01-02
---

# Service accounts

See [Who may do what](/en/docs/identity/access-model) for the access model.

A program signs in to Cloud with a service account. Every service account has an
owner:

| Owner | Example | Who creates it |
| --- | --- | --- |
| A person | The account of a personal API key, or one [with rights of its own](#an-account-of-a-person-with-rights-of-its-own) | The person, under [**My account → Service accounts**](/en/docs/accounts#let-a-program-work-for-you) or over a [route of Core](#service-accounts-of-a-person) |
| An object of an application | The account of an API key at a Space | A person who manages the object |
| The organization | The account of a nightly export or a coding agent | An administrator |

Cloud itself creates these accounts:

- the account with which an application signs in
- the [account of Code](#code-accounts)
- the account that [Core keeps for one thing of a person](#an-account-that-core-keeps-for-a-person)

This page is mostly about accounts of the organization. Such an account has a name
and a picture, and it signs in with an API key or an OAuth client. Grant it access
exactly like a person, through Space membership, Notebook access, or any other
resource grant. A new account starts with nothing.

An account of the organization always shows a picture, never a bare icon: a robot
drawn from its ID, or a photo. Administrators change it on the record of the account
under **Accounts → Users** or with `cld admin service-accounts avatar`; see
[Profile pictures](/en/docs/identity/profile-pictures). People recognize the account
by name and picture in assignee lists, activity, and audit trails.

## Technical names

The API and the CLI have one technical name, `service_account`, for every
account of a program. An account of the organization authenticates as a
`service_account` actor with `delegatedUser: null`, and its `accessSubject` is
`{ type: "service_account", serviceAccountId }`. Ask for the owner of an account with
`serviceAccount.owner`. The ID of a service account never changes. The older field
`serviceAccount.kind` says less:

- `agent` and `standalone` are accounts of the organization. Both behave the same.
- `user_delegated` carries one API key of a person, has the name of that key and
  acts with the person's current access. A person has one such account for each
  key.
- `resource_bound` carries an API key at one resource, such as a Space or a
  Pulse source, and reaches that resource. The key can also sign in to other
  applications that are open to all signed-in people. There it can read what is
  public, and gets what is shared with this account; see [Which shares count](#which-shares-count).
  An account that an application keeps for an automation has this kind too, but no key. So does
  [the account of a shared agent](#the-account-of-a-shared-agent), which lists and searches show
  like an account of the organization.
  Applications [offer these accounts](/en/docs/identity/resource-api-keys#offer-service-accounts-for-your-objects)
  for their objects. Such an account can have `admin` only at
  [its own object](/en/docs/identity/resource-api-keys#manage-only-at-the-own-object),
  and it [ends with the object](/en/docs/identity/resource-api-keys#end-the-accounts-with-the-object).
- `code` is a service account for Code.
- `null` is an account of a person with rights of its own, or an account that
  [Core keeps for one thing of a person](#an-account-that-core-keeps-for-a-person).
  None of the other cases fits them, so ask for `owner` and `access` instead of the kind.
  `actsForPersonId(account)` from `@k2b/cloud/services` returns the person whose rights
  an account uses, or null for an account with rights of its own.

A third-party app shows `agent` and `standalone` the same way, as "Service account"
with the robot icon: ask for `serviceAccountOwner === "organization"` of the entry in the
browser, or use `isOrganizationAccount(account)` from `@k2b/cloud/services` on the server.

`isOwnAccountOfPerson(account)` from `@k2b/cloud/services` says whether a person gave
the account rights of its own.

`isAccountOfObject(account)` from `@k2b/cloud/services` says whether the account belongs
to one object or to an app and ends with it. It is false for the account of Code.

Do not ask for the kind in new code, because the kinds are going away. `owner` says whose
account it is: `{ kind: "resource", ref }` names the object of an account by its type,
such as `inventory.item`, and its ID. See
[Limit resource-bound credentials](/en/docs/identity/authorization#limit-resource-bound-credentials)
for the check, and [Request identity](/en/docs/identity/authentication#ask-who-calls) for
who calls.

## Which shares count

The kind does not decide which shares an account gets. Three facts do: who owns
the account (`owner`), whose rights it uses (`access`), and which application
manages it (`managedBy`). Every resolver of the platform applies this table:

| Account | A share with exactly this account | A share with a group it is in | All signed-in people | Everyone (public) |
| --- | --- | --- | --- | --- |
| Uses the rights of its owner (`access: "owner"`), such as a personal API key | Shares of the person count instead | Yes, as the person | Yes, as the person | Yes |
| Owned by a person, with rights of its own (`access: "own"`) | Yes, View or Edit, while its [basis](#an-account-of-a-person-with-rights-of-its-own) counts | No | No | Yes, but only for reading |
| Owned by the organization | Yes | Yes | No | Yes |
| Owned by an object, such as an API key at a Space | Yes | No | No | Yes, but only for reading |
| With which an app itself signs in | No | No | No | Yes |
| Managed by Core for Code or for a shared agent | Yes, View or Edit | No | No | Yes, but only for reading |

An API key of an object and Code read what is public and never change it, also
when the public share allows Edit or Manage. To let them write, share the target
with their account.

### The account with which an app signs in

An app signs in with an account of its own, `cloud.app/<appId>`. This account only
proves which app is calling, so it gets nothing through shares. It reads and uses
what is public. This holds for the list of who may use an app, for AI models, and for the
objects of each application whose [`binding`](/en/docs/identity/permission-context#define-a-resource-rule)
admits it.

`createAccess()`, `updateAccess()` and `renewAccess()` refuse every level except
`none` for it with the code `ACCOUNT_ONLY_SIGNS_APP_IN` and status `403`. An entry
for it counts nowhere, and you can still delete it. The access lists of Cloud for apps, AI
models and Skills return `atRest: true` for it. A list of your own gets the value
from [`accessAtRest()`](#show-what-is-at-rest).

If your app does work that needs access, give the work an account of its own with
[`ensureManagedServiceAccount()`](/en/docs/identity/resource-api-keys#keep-an-account-for-your-application)
and share the target with that account. Calls from your app to other apps need no share.

### Who keeps a resource manageable

Only an account of the organization that was created by hand keeps a resource
manageable. The platform and the database refuse `admin` for every account that
Core or another application manages, and for an account that a person owns.

## Service accounts of a person

A person can create service accounts for their own programs. The person chooses the
access once, and it never changes:

- **`own`:** the account reaches only what the person adds it to. The next section,
  [An account of a person with rights of its own](#an-account-of-a-person-with-rights-of-its-own),
  says what your application does for it. The person can also
  [let it use their AI models](/en/docs/ai/openai-compatible-api#let-an-account-use-your-ai-models)
  under **Assistant settings > AI gateway**.
- **`owner`:** the account may do everything the person may do. See
  [An account with all rights of its person](#an-account-with-all-rights-of-its-person).

The person looks after them on the page
[**My account → Service accounts**](/en/docs/accounts#let-a-program-work-for-you)
(`/me/service-accounts`). These routes of Core are for both:

| Route | What it does |
| --- | --- |
| `GET /api/me/service-accounts` | Lists the accounts, first those with `own`, then those with `owner`, both oldest first, with `page` and `per_page` |
| `POST /api/me/service-accounts` | Creates an account, with or without an API key |
| `PATCH /api/me/service-accounts/<account>` | Changes the `name` |
| `GET`, `PUT` and `DELETE /api/me/service-accounts/<account>/avatar` | Reads, changes and clears the picture |
| `POST /api/me/service-accounts/<account>/keys` | Creates a key for an account without one |
| `POST /api/me/service-accounts/<account>/keys/<key>/replace` | Ends the key and creates a new one |
| `DELETE /api/me/service-accounts/<account>/keys/<key>` | Ends the key and keeps the account |
| `DELETE /api/me/service-accounts/<account>` | Deletes the account, its key and its access |

### Create one

```http
POST /api/me/service-accounts
Content-Type: application/json

{"access":"own","name":"Backup","key":{"expiresAt":"2027-06-30T00:00:00Z"}}
```

The name has at most 120 characters, and two accounts may have the same one. For a key
without an end, send `"key": {}`. Without `key`, nobody can sign in with the account until
it gets a key. `picture` takes the same value as `PUT` on the picture; without it, the
account gets a robot of its own. Account, picture and key are one step: if one of them
fails, nothing remains. An end in the past is refused with `400` and the code
`API_KEY_END_IN_PAST`.

The answer has the `account` and the new `key`. `key.token` is the API key itself, and no
later answer contains it. If the answer gets lost, the account may exist all the same.
Read the list before you try again, and replace or remove a key that nobody has seen.

Every route describes an account with `id`, `name`, `avatarHash`, `access`, `status`,
`key` and `createdAt`. Its `key` has the same fields as the key of an account
[of an object](/en/docs/identity/resource-api-keys#the-routes), and `key.state` says
[whether the key works](#whether-a-key-works). `key` is `null` for an account without a
key. A key that has reached its end stays there with the `state` `expired`.

### Who may use these routes

- Creating an account and creating or replacing a key need a browser sign-in that the
  person [confirmed in the last ten minutes](/en/docs/identity/authentication#confirm-new-access-in-a-browser).
  API keys, OAuth sign-ins, the Cloud app on a phone and background mandates are refused.
  The emergency account gets neither an account nor a key.
- Everything else needs no confirmation, but the person has to be signed in. A
  program that signed in as the person with OAuth can read the accounts. With the scope
  `write` or `admin` it can change the name and the picture, remove a key and delete an
  account. `cld` signs in this way. The Cloud app can read the accounts and change the name
  and the picture, but it cannot remove a key or delete an account.
- No API key can use these routes, also not one of the person. The pages **Service
  accounts** and **Sign-in and devices** answer only the person who signed in, too. A key of
  an account with `owner` can read the activity of the person, which names service
  accounts that the person created or changed. A key with all rights of a person finds in
  the [directory search](/en/docs/identity/authorization#discover-principals-safely) what that
  person finds.
- Everyone else gets the same `404` as for an account that does not exist,
  administrators too.

The list has only accounts that the person created. It leaves out accounts that Cloud or
an application manages, and accounts that Core disabled at the
[changeover to one account for each key](/en/docs/operations/deployment-upgrades#change-over-to-one-account-for-each-api-key)
because they had no valid key any more. If an administrator enables such an account, it
appears.

### Change the key

An account has one key at most.

- **Replace** ends the old key at once and returns a new one for the same account. The
  account keeps its access everywhere. Without `expiresAt`, the new key ends when the old
  one would have ended. If the key was replaced or removed meanwhile, the answer is `409`.
- **Remove** ends the key. The account keeps its access, and it can get a new key later.
- **Create** answers `409` if the account has a valid key already. Replace that one.

A new key opens everything that `access` allows, also when the last key of the
account was one from before with a limit.

The next request with an old key is refused, and its live connections close. One thing goes
on for up to 5 minutes: in Files, a link that the program already has to a file in the folder of a
person or a group. See [Links outside a machine storage](/en/docs/identity/files-machine-storage#links-outside-a-machine-storage).

**Mandates go on.** A [mandate](/en/docs/identity/background-mandates#act-with-an-account-of-a-person)
that acts with an `owner` account does not use the key, so replacing or removing the key does
not stop it. To stop it, delete the account or revoke the mandate.

**Scheduled emails are not sent.** Before a stored command of a program runs, Mail checks its
key, its account and the access to the mailbox. If this key was replaced or removed or has
expired, Mail does not send an email that the program scheduled with it. When the email is due,
it goes back to the drafts with its attachments, and nobody gets a message. The mailbox shows
the reason at the email.
A new key does not change this. Before you end a key, look in Mail for scheduled emails of
the program, and schedule them again afterwards.

### Delete an account

Deleting an account ends its key, removes its access everywhere, closes its live
connections, and deletes the mandates that act with it. Emails that a program scheduled with
it [are not sent](#change-the-key). This cannot be undone.

Histories still show the name of the account until the person is deleted. If a program
repeats a request after its `owner` account is gone, now with another key of the same person,
Cloud knows the [idempotency key](/en/docs/platform/capabilities#retry-an-action-safely) and
does not run the request again.

### When an administrator disabled an account

`status` is `disabled` then, and the `state` of its key is `account_disabled` unless the
key has expired. The person can rename the account, remove its key and delete it. A new key
is refused with `400` and the code `SERVICE_ACCOUNT_NOT_ACTIVE`, and nothing but
[an administrator](#disable-and-enable) enables the account again. A person cannot disable
an account. They remove its key instead.

### From the terminal

These commands need the current account plugin. Update it for each profile with
`cld plugins update account`.

```bash
cld account service-accounts list
cld account service-accounts remove-key <account-id> --yes
cld account service-accounts delete <account-id> --yes
```

`list` also says when an administrator disabled an account, and prints the address of the
page where the person creates an account or a key. `cld` creates neither an account nor a
key, because both need the confirmed browser sign-in.

### In your application

The functions that create an account of a person or add a key to one work only in
Core. In every other application, they throw an error:

- `createServiceAccountWithKey()` with a person as owner and `createUserApiToken()`
- `serviceAccounts.createOwnOfPerson()` and `serviceAccounts.createUserDelegated()`
- `createApiToken()` and `replaceApiKey()` for an account that belongs to a person,
  also when its old key has expired

The error says what your application does instead: send the person to **Service
accounts** in their settings (`/me/service-accounts`), or use
[`ensureManagedServiceAccount()`](/en/docs/identity/resource-api-keys#keep-an-account-for-your-application)
for the work of the application itself.

## An account with all rights of its person

An account with `owner.kind === "person"` and `access === "owner"` may do what its
person may do, such as the account of a personal API key. Shares and groups of the
person count, and the account never has more access than the person.

It can also be the subject of a
[mandate](/en/docs/identity/background-mandates#act-with-an-account-of-a-person). Only
the person who owns the account creates, widens and resumes this mandate. If the person is
locked or expires, or the account is disabled, Cloud pauses the mandate, and it stays
paused until the person resumes it. The mandate of a personal agent goes on when its person
opens the Assistant. An API key of the account works again right after the
unlock. A mandate does not need a key, so it goes on when the
[key is replaced or removed](#change-the-key).

## An account of a person with rights of its own

[Who may do what](/en/docs/identity/access-model#give-a-program-less-than-you-have)
explains what such an account is for. In an application it is a service account
with `owner.kind === "person"`, `access === "own"`, and `kind === null`.
`delegatedUser` is `null` and `accessSubject` is the account itself. So code that
loads something personal finds no person and must refuse, as for an account of the organization.
`auth.requireUser()` does that for you. The name of the owner is in
`account.ownerName` of the [caller](/en/docs/identity/authentication); the ID of
the owner is not.

### What it can have

The person [creates it](#create-one) with `access: "own"`.

- It has no permission at first, and only its access limits it.
- It has only API keys without scopes, no OAuth client and no
  [mandate](/en/docs/identity/background-mandates). The functions of Cloud refuse
  anything else with an error. The database also refuses a key with scopes and a
  mandate, even when an existing key, mandate or account changes, or when one SQL
  statement adds the account together with them.
- [Reader checks between applications](/en/docs/platform/app-to-app-queries) never
  name it. This does not mean that it may not read the object.
- When a person creates an account, the audit log has the entry
  `service_account.create` with `access: "own"` or `access: "owner"`. A key has its
  own entry `service_account_credential.create` with `access: "own"`. The key of a
  person with all their rights has `access: "full"`.

### Add it to an object

`createAccess()` has to know which entries apply to exactly this object. Pass
their IDs, or a query that selects them, as `resourceAccess`: `own` for the
entries of the object itself, and `inherited` for those that apply to it only from
above, such as the entries of its folder. If your objects inherit nothing, pass
`inherited: null`. Cloud picks the entry through which the owner manages the object
and stores it as the basis. An entry of the object itself comes first.

Only the owner adds the account. So pass the `accessSubject` of the request as
`requestedBy`. For the person in the browser and for a program that acts with all their
rights, it is the person.

```ts
const created = await createAccess(
  {
    principal: { type: "service_account", serviceAccountId },
    permission: "write",
    resourceAccess: {
      own: tx`SELECT access_id FROM inventory.item_access WHERE item_id = ${itemId}::uuid`,
      inherited: null,
    },
    requestedBy: c.get("accessSubject"),
  },
  tx,
);
```

- Check first that the caller may manage the object, as for every other recipient.
- Pass only entries of this object. Entries of another object would let the
  account in without a reason.
- Never pass an entry of the folder as `own`. Cloud takes an own entry to move
  with the object.
- If the owner does not manage the object through one of these entries, the answer
  is `403` with the code `ACCOUNT_OWNER_DOES_NOT_MANAGE`.
- The answer is the same if the owner loses **Manage** at the same moment.
- Everybody else gets `403` with the code `ACCOUNT_NOT_AVAILABLE`, also with the exact
  ID. The answer is the same for an account that does not exist or is disabled. Pass it on
  as it is, and do not say more, such as that the account belongs to somebody else.
- An account with [all rights of its person](#an-account-with-all-rights-of-its-person)
  gets no entry, because it reaches what the person reaches. The owner gets `403` with the
  code `ACCOUNT_USES_RIGHTS_OF_ITS_PERSON`. An entry from before stays and works as before.
- If nobody makes the request, such as in work of your application itself, pass
  `requestedBy: null`. Then no account of a person can be added.
- Without `resourceAccess` and `requestedBy`, `createAccess()` refuses every account of a
  person with `ACCOUNT_NOT_AVAILABLE`. For every other recipient the two options change
  nothing.

### Check it

A permission with a basis counts only while the basis is still an `admin` entry,
still fits the owner, and still applies to the object, and while the owner is
neither locked nor expired. Cloud checks this in the database with every request.
So work that you stored for later stops as well, if you ask for the permission
before you run it.
"As high as the permission of the account" is not enough, because an application
can have shares of a part that the entry does not show.

`getEffectivePermission()`, `getEffectivePermissions()`, `grantRule`, and the
functions that build a condition for SQL know this rule. Your query passes the
columns `basis_id`, `basis_inherited` and `permission`; the type requires them. With
`null` for `permission`, the account does not find what is public. With the column, read
the level only with `buildAccessPrincipalPermission()`, because the account only reads
what is public. Never compare
`auth.access.service_account_id` with the caller yourself: that finds permissions
that no longer count. For a query over accounts instead of one caller, such as
"who can be assigned here", use `buildAccessServiceAccountCondition()` from
`@k2b/cloud/server`.

If your rule depends on whose account it is, do not compare `kind`. For a query that
calls `auth.service_accounts` `sa`, `@k2b/cloud/server` has one condition for each
sort: `organizationAccountSql()`, `ownAccountOfPersonSql()`, `accountOfObjectSql()`
and `signInAccountOfAppSql()`. The account of a Code is none of these. To only show whose
account it is, select `serviceAccountOwnerWordSql()`; see
[Show names instead of IDs](/en/docs/identity/authorization#show-names-instead-of-ids).

Whether the owner's kind of account is disabled is a setting that the database
cannot read. A sign-in checks it. For work that you stored for an account and run
without a sign-in, ask `serviceAccounts.isActive({ id })` from
`@k2b/cloud/services` too.

### If objects inherit entries

An object can move to a folder that the owner does not manage. The basis from the
old folder still exists then, but the permission must not count. You do not have to
change any permission when an object moves:

- `getEffectivePermission()`, `getEffectivePermissions()`, `getMemberPermission()`,
  and `grantRule` get the entries that apply to the object now, and check that the
  basis is one of them. Pass all of them, the inherited ones too.
- A condition for SQL sees one row and does not know the object. Name the entries
  that apply to it in `columns`:

```ts
const columns = {
  // ... the columns of the entry `a`, as above
  resourceAccessIds: sql`
    SELECT e.access_id FROM inventory.folder_access e WHERE e.folder_id = item.folder_id
    UNION ALL
    SELECT e.access_id FROM inventory.item_access e WHERE e.item_id = item.id
  `,
};
```

If you leave `resourceAccessIds` out, a permission with an inherited basis does not
count at all. A forgotten column refuses the account, and never lets it in. An
application whose objects inherit nothing does not need it.

If the object comes back, or inherits the entry again, the permission counts again.

### Show what is at rest

A permission is **at rest** if its basis exists but does not count now. So is every
entry for [the account with which an app signs in](#the-account-with-which-an-app-signs-in).
The row stays, and `AccessEntry.atRest` is `true`. A list that you read with your own query
gets the value from `accessAtRest()`, for the table alias `a`:

```ts
const rows = await sql`
  SELECT a.id, a.permission, ${accessAtRest()} AS at_rest
  FROM inventory.item_access r JOIN auth.access a ON a.id = r.access_id
  WHERE r.item_id = ${itemId}::uuid
`;
```

If objects inherit entries, call `accessAtRest({ resourceAccessIds })` with the same
query as above, and pass `resourceAccessIds` to `getAccess()`. Without it, every
permission with an inherited basis is shown at rest.

If the person adds the account again and it has an entry at the object, call
`renewAccess({ id, permission, resourceAccess, requestedBy })` instead of answering that it
exists already. Only the owner renews it, with the same answers as `createAccess()`.
Everybody else who manages the object can still lower the entry with `updateAccess()` or
remove it. An entry at rest gets a new basis and the new level, unless an app
signs in with the account. An entry that
counts stays as it is, and the answer is `409`.

If the basis is deleted, the database deletes the permission with it. Your own
link row has to go as well, so its foreign key to `auth.access` needs
`ON DELETE CASCADE`.

### Who finds it

Only the owner finds the account in a search, by name or by ID. Everyone else gets
nothing, administrators too, and the number of hits does not tell either. An
access list that contains the account shows its name to everyone who may see the list.
`resolveDisplayNames()` adds the name of the owner as `serviceAccountOwnerName`, for the
people who manage the object. In a list for others, leave it out. `toAccessMember()` does
so, and says only with `atRest` that an entry gives no access now. To let the owner choose
the account in the access dialog, see
[Offer a person's own service accounts](/en/docs/identity/authorization#offer-a-persons-own-service-accounts).
Only the administration shows the account and its key to administrators, so that they can
[stop it](#disable-and-enable).

Studio machine execution is retired. See [Studio retirement](/en/docs/operations/studio-retirement).

## An account that Core keeps for a person

The database accepts one form of managed account that a person owns. Core keeps
such an account for one named thing of the person. The first use is a personal agent.
The account has these facts:

| Fact | Value |
| --- | --- |
| `owner` | The person |
| `access` | `owner`: it may do what its person may do now |
| `managedBy` | `core`, with the type and the ID of the thing, such as `core.agent` |
| `kind` | `null` |

The database refuses a managed account of a person in every other form. In particular,
no application can manage one, and none can have `access: "own"`. The rules for managed
accounts hold here too: the account gets no API key, and no share can give it `admin`.
It ends with its person.

Core creates the account of a personal agent together with the agent. The account has the
name of the agent, so a history shows, for example, "Anna Berger via Gustav".

- **Nobody can share with it.** `createAccess()` refuses every level: its person gets
  `ACCOUNT_USES_RIGHTS_OF_ITS_PERSON`, everybody else `ACCOUNT_NOT_AVAILABLE`, both with
  `403`. The account also cannot join or manage a group. It already reaches everything that
  its person reaches, so share with the person instead.
- **It outlives its agent.** When the agent is deleted, the account is disabled at once and
  stays until the person is removed. What the agent wrote or created for its person stays
  theirs. Ask with [`ownActors()`](#what-a-person-and-their-keys-share), which also finds
  the account of a deleted agent.
- **It appears in no list.** The keys and [service accounts](#service-accounts-of-a-person) of
  a person, the accounts of the organization, the search for people and groups, the section
  "Service accounts" of an object, and the costs and limits of AI leave it out. What an agent
  uses counts for its person. Only the search of the audit log finds an agent by its name,
  because the log names it in its entries.
  An administrator reads it by its ID, for example with `cld admin service-accounts show <id>`.
  The answer says that Core keeps it for an agent, and names the person.
- **It has one mandate.** The
  [mandate of the agent](/en/docs/identity/background-mandates#the-mandate-of-an-agent) comes
  and ends with the agent. Nobody can change it or give the account a second one. The account of a
  shared agent has one, too.

## The account of a shared agent

A shared agent belongs to nobody, and its account has rights of its own. It reaches what somebody
shares with this account, and it can read what is public. Core creates the account with the agent,
gives it the name of the agent, and deletes it with the agent. Everything that was shared with it
then goes too.

| Fact | Value |
| --- | --- |
| `owner` | The object `core.agent` with the ID of the agent |
| `access` | `own` |
| `managedBy` | `core`, for the same agent |
| `serviceAccountOwner` and `serviceAccountAccess` in lists and searches | `organization` and `own` |

**Who finds it.** Only a person who manages the agent now, in the browser or in the mobile app.
They find it by its name, or with `service_account_ids` by its exact ID, in
`GET /api/accounts/entities`. Everyone else gets the answer that they would get without the agent:
people with "Use", administrators, and every key, program and agent of a manager. The number of
hits does not tell either. A search with `service_account_owner=organization` finds it only with
`shared_agents=true` beside it. Every other list of accounts leaves it out, such as the one for the
members of a group. The administration of service accounts shows it, as it shows the account of any
object.

The audit log has a search of its own. There, administrators find every shared agent by its name,
without managing it, and the entries keep this name after the agent is deleted.

**How it is shown.** A search result and an access entry say `organization` in `serviceAccountOwner`,
because people share with the agent as with an account of the organization, and `Agent` in the field
`description` or `serviceAccountDescription`. Every access dialog already finds shared agents, so an
application needs no change to share with them. These fields are only for people. For the rules of
access it stays the account of an object: `isAccountOfObject(account)` is true. To ask on the server
whether an account belongs to a shared agent, use `isSharedAgentAccount(account)` from
`@k2b/cloud/services`.

**What it can have.** Every level that the application offers, except "Manage". A search result has
`managedByApp: true`, and an entry has `serviceAccountManagedByApp: true`. Then the dialogs of
`@k2b/cloud/access` leave "Manage" out. This also holds for every other account that an application
manages. If somebody asks for it anyway, `createAccess()` and `updateAccess()` answer `400` with
`BAD_INPUT`. Pass `serviceAccountManagedByApp` on to `isManagerEntry()` with the entry, so that such
an account never counts as the last manager.

An application that reads its entries with SQL of its own instead of `resolveDisplayNames()` gets
these fields from `managedAccountDisplay(row, locale)` in `@k2b/cloud/server`. Select the columns
`managed_by_app` and `managed_for_type` of `auth.service_accounts` for it. If your service refuses a
service account because of its `kind`, ask who owns the account instead.

Code is shared only with people and groups, so an agent gets no access there. An agent cannot be
in a [directory share](/en/docs/identity/directory-shares) either. A picker for something that an
agent can never have asks with `shared_agents=false`, or `allowSharedAgents={false}` in
`PrincipalPicker` from `@k2b/cloud/access/v2`. A [Skill](/en/docs/ai/files-skills-and-personalization#reuse-shared-skills) that
somebody shares with an agent gives it nothing.

**Access by the exact ID.** Somebody who manages an object and knows the ID of the account can share
the object with it, also without managing the agent. This gives them nothing at the agent, and the
people who manage the agent get nothing at the object.

## Keys have no scopes of their own

An API key proves which account calls. What the account may do stands in the
access of the objects, and not a second time in the key. The key of a person or of
the organization therefore has no scopes: `scopes` is `null` in the credential that the
server reads and in [`auth.getCaller(c)`](/en/docs/identity/authentication).
`null` means that the key sets no limit. An empty list is something else: it
allows nothing, whoever owns the key.

These rules hold for every new API key:

- An account that a person created for themselves or for an object has one valid
  key. To change the key, replace it. An account of the organization can have several
  keys. If you add a key to an account with one valid key in your own transaction, the
  transaction must have the isolation level `READ COMMITTED`, the default of PostgreSQL. A
  stricter one gets an error, because it does not see a key that was added meanwhile.
- An account that an application manages gets no API key. The one exception is
  the account with which an application itself signs in, `cloud.app/<appId>`. Its
  keys keep their scopes, and a new one can overlap with the old one. The
  database refuses a key at any other managed account too.
- No new key can have the scope `ai:inference`, which older keys only for AI models carried.

Two functions of `serviceAccountCredentials` in `@k2b/cloud/services` create and
replace keys. [Resource API keys](/en/docs/identity/resource-api-keys) shows them
in an application:

- `createServiceAccountWithKey({ owner, name, expiresAt })` creates the account,
  its key and its first access in one transaction. The owner is an object or the
  organization. If one step fails, nothing remains.
- `replaceApiKey({ credentialId, owner, expiresAt, serviceAccountId })` ends the key and returns a
  new one for the same account. The old key is refused from the next request on
  and its live connections end. The account keeps its access everywhere. Without
  `expiresAt`, the new key ends when the old one would have ended. `serviceAccountId` is
  optional: the account that the request names. If Cloud refuses the replacement, the
  entry in the audit log then names the account by this ID and without its name.

Outside Core, both refuse an account of a person.

When a key of a person ends, its account stays active, with or without rights of its own.
Older history entries still show the name of an account after it was deleted.
`serviceAccounts.delete()` deletes only accounts with rights of their own. An account that
acts with all rights of a person is deleted by [this person](#delete-an-account), or
together with them.

Nobody finds the keys of another person. The
[directory search](/en/docs/identity/authorization#discover-principals-safely)
leaves out every account that acts with all rights of a person, also after its
key has ended. Only administrators can ask for these accounts. An account with rights
of its own is [found only by its owner](#who-finds-it). Administrators see the keys of
both in the [list of all keys](#see-every-key-and-its-owner). A history still names the
key that acted.

### What a person and their keys share

What is somebody's own follows whose rights apply. A personal key acts with all
rights of its person. So the person in the browser and all their personal keys
share what one of them made, also after a key has ended or its account was deleted. This
covers:

- repeated requests with the same idempotency key, see
  [Retry an Action safely](/en/docs/platform/capabilities#retry-an-action-safely)
- saved SQL queries and runs in Grids, imports that are not finished yet, and
  the permanent removals that one of them confirmed
- file uploads in Grids that are not finished yet. To go on with one, send the request again with
  the same idempotency key. The stream reference of the first sign-in does not work in another one
- favorites and recent files in Files, and uploads that are sent again in the same way with the same
  idempotency key, see [What each account can use](/en/docs/identity/files-machine-storage#what-each-account-can-use)
- comments in Mail, the lock on a draft, sent messages that count as their own, and the
  events that concern them. Drafts and scheduled emails belong to everybody who may edit
  the mailbox. An account with rights of its own can save a draft that a person began in the
  browser. It gets `409` (`DRAFT_ADOPTED`) for one that a program with all rights of a person
  began, and for one that a service account began and a person took over
- attachments that an Action in Mail has not uploaded completely yet. To go on, send the request
  again with the same idempotency key. Over the HTTP API of a draft, everybody who may edit the
  draft can go on with an upload by its ID
- Undo of a move in Mail. The sign-in that asks for Undo decides whether it is allowed, and the
  history names it beside the one that moved the message
- comments on notes
- a request in Pulse that saves or deletes an alert rule, repeated with the same
  idempotency key within 24 hours
- in Spaces: "My tasks", tasks that one of them took over, comments, and reactions. A task
  that a personal key takes over is assigned to its person
- a running SQL query in Pulse, which any of them can cancel

The history still names who acted: the person or the key. An account with rights
of its own, such as one of the organization, stands for itself here, also when it belongs to
a person.

"Own" gives nobody a right. An application first checks whether the caller may read
or change the object, and only then asks whose entry it is.

An application that stores who acted stores two values: `kind` is `user` or
`service_account`, and `id` is the id of the person or the account. Do not compare
them with `===`, and never compare the id alone.
`serviceAccounts.ownActorsSql({ kind, id })` in `@k2b/cloud/services` is a subquery
with every pair that belongs to the caller:

```ts
const mine = await sql`
  SELECT id FROM app.notes
  WHERE (author_kind, author_id) IN ${serviceAccounts.ownActorsSql({ kind: "service_account", id: account.id })}
`;
```

`serviceAccounts.ownActors({ kind, id })` returns the same pairs as a list. The
person comes first, then the accounts, the oldest first, and the deleted ones last. The first pair is the same
for all of them, so a lock can use it. `serviceAccounts.isOwnActor(own, kind, id)`
says whether a stored entry is in this list. Entries from before are found too, as
long as they name the person or the account that acted.

### Beside the session of its person

An account that has all rights of its person usually signs in with a key or an OAuth
client. In a call that Core passes on, it can also stand beside the session of this
person, in the browser or the Cloud app. Then nobody uses a key: `credential.kind` is
`session` or `mobile`, `account` is the service account, and `person` is its person.

An account with rights of its own never stands there, and neither does an account of
another person or of an object. Core signs no further call once the person signed out,
is locked or expired, or once the account is disabled, deleted or has another owner. A
call that is already signed ends after 30 seconds at the latest. See
[Rights in a passed-on call](/en/docs/identity/authorization#rights-in-a-passed-on-call).

### Ask the platform what a credential allows

`actor.scopes` is an empty list for a key without scopes, and `actor.unscoped` is
`true`. An application that compares scopes by name refuses such a key. Use a
[permission context](/en/docs/identity/permission-context), or one of these
functions from `@k2b/cloud/server`, which know every sort of credential:

- `hasCredentialScope(authority, appId, "read", "write", "admin")` says whether the
  credential reaches one of the named levels in your application.
- `actorCredentialScopeCeiling(actor, appId)` returns the highest level that the
  credential allows. Take the lower one of this level and the access of the object.

A call under a [mandate for an account of a person](/en/docs/identity/background-mandates#act-with-an-account-of-a-person)
has an empty list and `actor.unscoped` too, because the policy of the mandate is the limit.

An application that stores a caller for later work must also store that there was
no limit, or read the key again. An empty list alone allows nothing. A mandate has no
key: store the level that `actorCredentialScopeCeiling()` returns. An application
with an older `@k2b/cloud` refuses a request that another application passes on for
such a key.

## Accounts and keys from before the changeover

Earlier, a person had one account for all their API keys, and a key could limit its account. The
new Core converts what is there at its first start. Administrators [prepare the
update](/en/docs/operations/deployment-upgrades#change-over-to-one-account-for-each-api-key) and
can list beforehand which keys end. The keys of [objects that are gone or in the
trash](/en/docs/operations/deployment-upgrades#find-the-keys-of-objects-that-are-gone-or-in-the-trash)
have a list of their own.

| Before | After |
| --- | --- |
| Valid personal key without scopes | Works as before, with an account of its own that carries the name of the key |
| Personal key with any scope, also one only for AI models | Ended |
| Valid key of an account of the organization with the scope `admin` | Works as before and has no limit any more |
| Any other key of an account of the organization, also one only for AI models | Ended |
| Key of a Space, a notebook or another object, also a source key of Pulse | Refused until the application of the object has taken its account over. A new key works right away. If the object is gone or in the trash, the key ends |
| Metrics token with the scope `metrics:read` | Works again as soon as Gateway operations has started |
| Any other metrics token | Ended, because it could not read the metrics |
| OAuth client that signs in as the account of an object | Refused in the same way. It works right away with the account of a new key. If the object is gone or in the trash, the client loses its account |
| Key of an application | Works as before |

If one of your keys has ended, create a new one. A key of an object that is refused can
be replaced the same way: create a new key at the object and enter it where the old one
was used. See
[Replace a key that still waits](/en/docs/operations/deployment-upgrades#replace-a-key-that-still-waits).
For a program with an OAuth client, an administrator can
[link the client to another account](/en/docs/operations/deployment-upgrades#link-oauth-clients-of-objects-to-another-account).

A key of the organization with `admin` but without `read` could already do everything
that the access of its account allows. One thing is new: it may search the
[shared directory](/en/docs/identity/directory-shares), and finds only what an
administrator shared with exactly this account.

### Accounts that wait for their application

An account of an object from before the changeover has the status **Waiting for its
app**, `waiting` in the API. No key, no OAuth client, no call that another
application passes on and no order in the background works with it. Its access stays
as it is. Until a version of the application takes it over, a new key at the object works,
because it gets an account of its own.

Afterwards the old keys work again if their object is there. Every old key that still works has
an account of its own at the object. The access of this account is at most what the key opened
before. A key whose scopes did not open the object gets an account without access or ends, and an
account without a valid key or an OAuth client is disabled.

Like every account of an object, it only reads what is public. So an old key that could
write only through a public share can only read afterwards and needs a permission of its
own. And an old key that still works can also read what is public, even if its scopes opened
nothing. Administrators can
[find the public shares that allow more](/en/docs/operations/deployment-upgrades#find-what-is-shared-publicly-with-edit-or-manage)
before the update.

An account whose object is gone or in the trash is deleted with its keys, at the earliest 10
minutes after the application that takes over its accounts is ready, if the object is still missing
then. This also holds if it is disabled or has no valid key. If somebody restores the object after
that, also while the accounts are being deleted, create new keys there. Administrators can [find these
accounts](/en/docs/operations/deployment-upgrades#find-the-keys-of-objects-that-are-gone-or-in-the-trash)
before the update.

Application authors find the
[complete rules](/en/docs/identity/resource-api-keys#what-happens-to-each-account).
Administrators can still show, disable and enable the accounts that were taken over with the
commands below.
An account whose keys have all ended opens nothing, also after somebody enables it. Create
a new account with a key at the object instead.

Nobody can end the wait by hand, neither in Accounts nor with `cld` or the API,
which answers `409`. A waiting account can be disabled. When it is enabled later, it
waits again.

### Accounts that the changeover disabled

An account without a valid key and without an OAuth client is disabled. Core does not delete it.
There is one exception: if it belongs to an object that is [gone or in the
trash](/en/docs/operations/deployment-upgrades#find-the-keys-of-objects-that-are-gone-or-in-the-trash),
the application of the object deletes it later, also if somebody has enabled it. Older entries
still show the name of the account in both cases. The [command that
counts](/en/docs/operations/deployment-upgrades#change-over-to-one-account-for-each-api-key)
lists these accounts with their ids. Administrators enable one again:

```bash
cld admin service-accounts show <account-id>
cld admin service-accounts enable <account-id> --yes
```

### Names without a title

Several applications wrote the title of an object into the name of its account, such
as "Salaries API keys". Everybody who can read a history could read this title. The
changeover replaces the whole name, also in the audit log and in the log of outgoing
mail: an account with exactly one key gets the name of the key, every other one is
called "API key". This includes the names of accounts that were deleted before.

Names of accounts of people, the organization, Code and applications stay in old
entries. The id in the entry decides whose account it is. Two sorts of old entries do not
say it, and their name becomes "API key" as well:

- An entry without an id, if an account at an object has or had the same name, or if
  Cloud knows no account with this name.
- An entry or a mail with the id of a deleted account, if nothing in the audit log says to
  whom the account belonged.

The former name in these entries can only be read in the backup.

## Code accounts

The `code` kind is reserved for Code owned by a resource or an application.
It is a separate principal: it uses access granted to that exact account, and
it can read what is public. A public entry gives it `read` at most, also when
the entry allows more. Group and all-signed-in entries never grant it access.
The same holds when an application answers `access.readable`. A Code account
never counts as a resource manager and cannot receive `admin`, including through
direct storage writes or account reclassification.

Code accounts cannot receive API keys, OAuth clients or
OAuth tokens. App keys belong only to a `resource_bound` account for
`cloud.app/<appId>`, never to a Code account. The ordinary account creation
and credential APIs remain limited to their existing kinds.

A target's manager grants a Code account `read` or `write` through the same
resource service used for people. `createAccess` and `updateAccess` reject
`admin` for Code accounts; the database enforces the same rule. Applications
need no Code access adapter to accept this principal. Creating a
Skill requires an initial manager grant, so Code accounts cannot create them. A setting that names a
target grants no access to it.

The shared permission editor accepts a Code account returned by its identity
provider and shows it as an ordinary row with View and Edit. It never offers
Manage. The general directory still excludes Code accounts: target-scoped
lookup by exact handle is supplied separately. Do not add name search or
fall back to the Code owner's personal grants.

For server-side account handling, `@k2b/cloud/services` exports two independent
kind predicates:

- `serviceAccountUsesOwnGrants(kind)` accepts `standalone`, `agent`, and `code`.
- `serviceAccountMayHoldCredentials(kind)` accepts `user_delegated`,
  `resource_bound`, `standalone`, and `agent`; it refuses `code`, `null`, and unknown
  kinds. An account of a person with rights of its own holds only API keys without
  scopes.

Use the first to distinguish account grants from user delegation or resource
binding. Use the second before credential work, then check that credential's
binding requirements. Neither predicate authorizes a request. Application
resolvers use `buildAccessPrincipalCondition` or
`buildAccessPrincipalTierConditions` from `@k2b/cloud/server` to retain the
shared principal rules; batched `getEffectivePermissions` uses those same rules.
They require the column `permission`, or `null` if public grants do not count for Code
and the accounts of objects. A query that passes the column reads the level only with
`buildAccessPrincipalPermission`, never from the access entry itself; see
[Filter lists in SQL](/en/docs/identity/authorization#filter-lists-in-sql).

An application that lets callers create something at its top level asks
`canBecomeFirstManager(actor)` from `@k2b/cloud/server`. It answers yes for a
person, for a key that uses the rights of a person, and for an account of the
organization that was created by hand. An account of a person with rights of its
own gets no.

A Code holds the id of its account, and the account names `core` and this Code as its
manager. Find the account only by these two. Its technical `name` is no key, and people
see the name from `codeAccountPresenter()`.

When the person who wrote the Code or switched it on is locked, reaches their end date or
loses access, the account and its mandate stay as they are. Deleting that person clears
the account's `createdBy` and the mandate's `createdByUserId`; it does not delete either
record.

The account ends when the Code or the resource that owns it is deleted. Removing an
application from the application list does not end it. If the application is still missing
at the next run, its Code and the Code of its resources pause, and the account stays
active and keeps its shares. Remove those shares yourself if they are no longer needed. See
[Code owner lifecycle](/en/docs/platform/code-lifecycle).

## Show who acted in a history

A history says who did something and with what:

| Who acted | The history shows |
| --- | --- |
| A person in the browser or in an app | **Anna** |
| An API key of a person, or an account of a person with rights of its own | **Anna** · via Backup script |
| An API key of an object, or an account of the organization | Invoices |
| Code of an object | Code of a mailbox |

An account of an object or of the organization stands alone, also when a person
created it. For an account of a person with rights of its own, `requestCaller` gives
no person. Store what it gives: Cloud finds the owner when you show the history.
Two keys of one person may have the same name.

An entry stores ids and never a name: the kind and the id of the account, and the
id of the person whose rights applied. Take both from
[`requestCaller`](/en/docs/identity/authentication#ask-who-calls). Name them when
you show the history:

```tsx
import { historyActivity } from "@k2b/cloud/history/v2";
import { type HistoryViewer, resolveHistoryActors } from "@k2b/cloud/server";
import { type HistoryActorNames, historyActorLabel } from "@k2b/cloud/shared";
import { Digest } from "@k2b/ui/v2";

// On the server, after your application decided that this viewer may read the history.
export const nameChanges = async (changes: StoredChange[], viewer: HistoryViewer) => {
  const actors = await resolveHistoryActors(
    changes.map(({ accountKind, accountId, personId }) => ({ account: { kind: accountKind, id: accountId }, personId })),
    viewer,
  );
  return changes.map(({ id, text, at }, index) => ({ id, text, at, actor: actors[index] ?? null }));
};

// On the page.
export function Changes(props: { changes: NamedChange[]; locale: string }) {
  return (
    <Digest
      timeline
      label="Changes"
      activity={props.changes.map(({ id, text, at, actor }) => ({
        id,
        text,
        at,
        time: new Date(at).toLocaleString(props.locale),
        ...historyActivity(actor, props.locale),
      }))}
    />
  );
}

// The same as one plain sentence, for `cld`, a tooltip or an export.
export const madeBy = (actor: HistoryActorNames, locale: string) => historyActorLabel(actor, locale);
```

`resolveHistoryActors` takes one query for the accounts and one for the people,
however long the list is. Inside a transaction, pass its connection as the third
argument. It answers in the order of the entries, with null for an
entry that names nobody. An entry that has only a `personId` shows that person.

The title of an object that owns Code is only for people who manage that object. When
your application has checked that the viewer manages the object of this history, name
the object in `managedObject`, as a
[resource reference](/en/docs/platform/resource-references) with its type and id:

```ts
const viewer = { locale, managedObject: manages ? { type: "inventory.item", id: item.id } : undefined };
```

Code of this item then reads "Code of Orders". Code of any other object can appear in
the same history, because an item can be shared with it. It keeps the general label,
such as "Code of a mailbox". Never search or export such a title by another way.

The name of an account appears in every history and stays after the account is deleted.
Never put the title of an object into it. An account at an object carries the name of
its key.

`HistoryActor` shows the same outside a list, with the picture, and
`HistoryActorName` without it. A screen reader reads the person and the account as
one text.

### After an account is deleted

An account that was deleted or disabled keeps its name in a history. The database
keeps the id, the name, the kind, and the owner when the row of an account goes, no
matter which code deletes it. Three limits apply:

- An account of Code keeps only its kind and the type of its object, never the title.
- When a person is deleted, the names of that person's accounts go too. A history that
  stores only ids then reads "Unknown person". The
  [audit log](/en/docs/platform/audit-events#the-account-that-acted) also stores the
  sign-in name of the person and keeps showing it.
- What is kept grants nothing. `resolveDisplayNames` and every search for recipients
  leave deleted accounts out.

With separate database roles, each application role needs
[read access to the kept names](/en/docs/operations/deployment-upgrades#grant-access-to-separate-database-roles).
An application that offers service accounts for its objects also needs read access to
four columns of `code.runs`, because the list names the last run of a Code. The same
section has the grants.

## Create the account

Administrators create accounts of the organization with
[`cld admin service-accounts create`](#use-a-service-account-from-the-cli) or
through Core's administrator API:

```http
POST /api/admin/identity/service-accounts
Content-Type: application/json

{"name":"Release bot"}
```

`name` is unique among the accounts of the organization, case-insensitively. The API
refuses a `kind` with `400`. `GET /api/admin/identity/service-accounts` lists these
accounts with the filters `status`, `search`, `page`, and `perPage`.
`GET /api/admin/identity/service-accounts/<id>` reads one account, also one of a person or
an object. The answer names the `owner` and says with `waitsForApp` whether the account
[waits for its application](#accounts-that-wait-for-their-application).

## Choose the credential

An account of the organization can hold both credential forms at once.
`cld admin service-accounts create` creates an OAuth client; administrators can also
issue API keys.

| Credential | Lifetime | Revocation | Create with |
| --- | --- | --- | --- |
| OAuth client (`client_credentials`) | Access tokens expire after one hour; the secret is long-lived | Disable the account, rotate the secret, or delete the client | `POST /api/oauth/admin/clients` with `serviceAccountId` |
| API key | Static bearer until revoked or expired | Revoke the key or disable the account | `POST /api/admin/identity/service-accounts/<id>/api-keys` |

The OAuth client must be confidential (`isPublic: false`). Its allowed scopes
cap every token. New clients created by `cld admin service-accounts create` receive
`openid profile email offline_access read write admin`. The `admin` scope does
not grant an administrator role; the account's grants still decide access.
Existing clients keep their scopes. Because the client has no
user, `allowedProfiles`, `accessMode`, and redirect URIs are irrelevant; leave
them empty. `GET /api/oauth/admin/clients?serviceAccountId=<id>` finds the
clients of one account.

Tokens follow the standard [client-credentials flow](/en/docs/identity/oauth#client-credentials-flow).
The access token carries `principal_type: "service_account"`,
`service_account_id`, and `service_account_kind` (`standalone` or `agent`); the
`app_id`, `resource_type`, and `resource_id` claims are `null`.

A new API key takes a `name` and, if you want, an `expiresAt`. The raw token appears
only in the creation response. The key has no scopes, so only the grants of its account
count. It can also enter applications that are open to every signed-in account, and create
resources where the account is eligible. The API refuses `access` and `scopes` with `400`.
A new key never changes an existing one.

A key of the organization also opens the
[OpenAI-compatible API](/en/docs/ai/openai-compatible-api#connect-a-machine-account), with the
AI models that are shared with its account.

## See every key and its owner

The record of an account under **Accounts → Users** shows its API keys, and the record of
a person shows the personal keys. `cld admin service-accounts keys list` shows the keys of
all accounts at once. Each key names its account and the owner of the account:

- a person, also for an account [with rights of its own](#an-account-of-a-person-with-rights-of-its-own),
  which nobody but its person finds in a search or a picker,
- an object, with its type and ID, because only its application knows the title,
- or the organization.

The API has the same two lists: `GET /api/admin/identity/service-accounts/<id>/api-keys` for one
account and `GET /api/accounts/service-accounts` for all, with the filters
`serviceAccountId`, `owner` (`person`, `object`, or `organization`), `status`, and `search`.
Both answer ended keys too. The record of a person leaves out the revoked ones.

The tokens with which an application signs in are in these lists, but not its app keys. Manage
both under **Administration → Apps**. If you revoke the automatic token of an application, its
account is disabled for all instances.

`DELETE /api/admin/identity/service-accounts/<id>/api-keys/<key-id>` revokes one key. A key
of another account answers `404`. Every route here requires an administrator.

### Whether a key works

A key can be fine itself and still not work, because its account is disabled or the person
who owns the account may not sign in. So the lists above, the list of a person's own keys, the
[service accounts of an object](/en/docs/identity/resource-api-keys#the-routes), and
`serviceAccountCredentials` give every key a `state`. If several things stop a key, it names the
first one from the top of this table:

| `state` | Meaning | What helps |
| --- | --- | --- |
| `revoked` | The key was revoked | A new key |
| `expired` | The end of the key has passed | A new key |
| `account_disabled` | The account of the key is disabled | An administrator [enables the account](#disable-and-enable) |
| `account_waiting` | The account [waits for its application](#accounts-that-wait-for-their-application) | An update of the application |
| `owner_locked` | The person who owns the account is locked or removed | An administrator unlocks the person. A removed person has to come back in the source of the account, such as FreeIPA |
| `owner_expired` | The account of the person who owns it has expired | An administrator extends the account of the person |
| `active` | Nothing of the above | |

`status` still says only whether the key was revoked, and `expiresAt` only when it ends. Do
not decide from them whether a key works.

People see the state of their own keys too, under
**My account → Service accounts**, in
`GET /api/me/service-accounts` and in `cld account service-accounts list`. If an
administrator disabled the account of a key, the person reads "Disabled". They can
remove the key or delete the account, but only an administrator can enable the account. They do not learn which administrator it was.

`state` does not know the [account categories](/en/docs/operations/account-categories): if
the installation turns off sign-in for a whole category, keys of these people stop as well,
but their state stays `active`.

`apiKeyStateMark()` from `@k2b/cloud/shared/api-key-state` gives the words in the language of
the person and the status of the mark. `ResourceApiKeys` shows them without any change in
your application.

## Disable and enable

An administrator can stop one key, or an account with everything that signs in with it:

```http
PATCH /api/admin/identity/service-accounts/<id>
Content-Type: application/json

{"status":"disabled"}
```

A disabled account rejects every credential immediately: the token endpoint
answers `invalid_client`, access tokens that were already issued stop resolving
to an actor, and API keys fail authentication. Setting `status` back to
`active` restores them, except what has ended: a revoked or expired key stays ended,
and an account goes with its person or object. Rotating an OAuth client secret invalidates
the previous secret at once but leaves already issued access tokens valid until they expire.

| Account | Where an administrator stops it |
| --- | --- |
| Of the organization | On its record in Accounts, or with `cld admin service-accounts disable` and its name or ID |
| Of an object, also one that an application [keeps for itself](/en/docs/identity/resource-api-keys#keep-an-account-for-your-application) | On its record in Accounts, or with the same command and its ID |
| Of a person | On the record of the person, under **API keys**, for each key, or with the same command and the ID of the account |
| Of a personal agent | With the same command and the ID of the account |
| Of an application itself | Under **Administration → Apps**, or with `PATCH /api/admin/identity/workloads/<app>`. The account route answers `409` with `SERVICE_ACCOUNT_OF_APP` |
| Of Code | Where the Code is stopped, under **Administration → Code**. The account route answers `409` with `SERVICE_ACCOUNT_OF_CODE` |

An account that [waits for its application](#accounts-that-wait-for-their-application) cannot
be made active; the answer is `409` with `SERVICE_ACCOUNT_WAITING`. One that was disabled while
it waited waits again. A disabled account whose object no longer exists stays disabled; the answer
is `409` with `SERVICE_ACCOUNT_OBJECT_ENDED`. The account of a personal agent that was deleted stays
disabled too; the answer is `409` with `SERVICE_ACCOUNT_AGENT_ENDED`. If the application takes the
account over at the same moment, the answer is `409` with `CONFLICT` and nothing changes: each key
has an account of its own then, so check them and try again.

Creation, status changes, API-key creation, and OAuth client operations are
recorded as audit events with the administrator as actor and the service
account as target.

## Grant access

Grant an account of the organization access like a person, with the CLI or
the REST API:

```bash
cld spaces access grant "Roadmap" --service-account "Release bot" --permission write
cld notebooks access grant "Product Notes" --service-account "Release bot" --permission read
cld contacts access grant "Customers" --service-account "Release bot" --permission read
cld pulse access grant "Ops telemetry" --service-account "Release bot" --permission read
cld venue access grant "Cafe Counter" --service-account "Release bot" --permission read
cld spaces access search-principals "Release bot" --kind service_account
```

The REST API takes the same principal:
`{"principal":{"type":"service_account","serviceAccountId":"<id>"},"permission":"write"}`.
The account's access entries carry `serviceAccountOwner: "organization"`, which the
permission editor shows next to the name. `cld spaces access list "Roadmap"` shows its
grant with type `service account`; see
[Application CLI modules](/en/docs/platform/cli-modules#add-access-commands).

A human group manager or installation administrator can also add an active
account of the organization to a local Cloud group through Accounts, its API,
or `cld accounts groups members add <group> --service-account <id-or-name> --yes`.
The account inherits resource grants through the group and its local ancestors;
removing membership or disabling the account ends that inherited access.
This creates no Unix or FreeIPA identity. IPA groups keep their directory
policy, and machine membership does not grant directory visibility, group
management authority, or an installation role. See
[Local group recipients](/en/docs/identity/authorization#local-group-recipients).

Two limits apply to every request, and the lower one wins:

- the account's grant on the resource, resolved through the same shared
  resolver as for a user (direct grant, local group grants, and public grants);
- the scopes of an OAuth token or of an API key that has some. A token with only
  `read` cannot write, even with a `write` grant; a token without `read` reaches
  nothing. A key without scopes sets no limit, so only the grant counts.

Scopes never add access to an existing resource, and there is no resource
binding to widen or narrow. [Choose the credential](#choose-the-credential) lists
the actions that need no grant.
In Spaces every account with rights of its own, such as one of the organization or one
of a Space, lists the Spaces that are shared with it and those that are public. With
`write` it changes items, takes over tasks, reports progress, comments, and reacts under
its own name. It has its own "My tasks", and it can edit and delete its own comments for
10 minutes, like a person. In Notebooks
it lists its notebooks, reads notes, and writes notes with a `write` grant. In
Contacts it lists, searches, and resolves its contact books and contacts, and
creates or changes contacts with a `write` grant. In Mail it lists and works in
the mailboxes it was granted; REST, capabilities, the CLI, and queued mailbox
work all use the lower of its grant and its token's scopes, so a `write` grant
with a `read`-only token only reads. In Pulse it lists its bases, checks source
health, and runs read-only SQL through `sql.run` with a `read` grant. The API,
CLI, and capability use the same base access check. A query sees only its own
base. Querying two bases requires two calls. Changing base settings needs
base admin access. By default, service accounts
with write or admin credential scope can also create a Pulse base and receive
its admin grant. A personal API key creates a base for its person, who
receives the admin grant. Cloud admins can restrict creation under
Administration → Pulse → Bases; "people only" excludes every service account,
personal API keys included. API keys at a resource
cannot create bases. In Venue it lists the venues it was granted, reads their
dashboards, and with an `admin` grant changes them.
In Spaces, Notebooks, Contacts, Pulse, and Venue, actions that belong to a
person stay user-only: creating a Space, Notebook, contact book, or venue, creating and revoking API keys, reading and
renewing the address of a Space's calendar, personal
views such as favorites, writing, editing, and deleting in the page discussion of a note in Notebooks,
writing contact notes, and
signing up for or cancelling Venue shifts. Managing access in Spaces, Notebooks, and Contacts follows the admin grant
and credential scope, also for service accounts. Listing
API keys stays user-only in those applications.
Managing the resource itself follows the grant: deleting a Space, Notebook, or
contact book, renaming, importing, or exporting a contact book, administering a
mailbox (its settings, access, sender identities, automations, and restoring it
after deletion), deleting or clearing a Pulse base, changing a venue's
settings, hours, shift templates, and page sections, deleting a venue, and
managing access in Pulse and Venue need an `admin` grant. A new API key has no
scopes, so only the grant of its account counts. A sign-in that carries scopes,
such as an access token of an OAuth client, has them as an upper limit on top: it
also needs the `admin` scope. In Venue this holds for a service account whoever it
belongs to, except for
[the account with which an app signs in](#the-account-with-which-an-app-signs-in).
New clients from `cld admin service-accounts create` include
that scope; existing clients keep their previous limits.
In an ordinary chat a service account needs an entry in the chat: **View** to read and
**Edit** to write. Only an account
[with all rights of its person](#an-account-with-all-rights-of-its-person) uses the
entries of this person instead; see
[Service accounts in ordinary chats](/en/docs/operations/chat-system-chats#service-accounts-in-ordinary-chats).
An API key at a resource belongs to that resource and ends with it. Whether its account can
also use other resources that somebody shares with it is
[decided by the application](/en/docs/identity/authorization#limit-resource-bound-credentials):
in Chat, Contacts, Grids, Mail, Notebooks, Pulse, Spaces and Venue it can, except for the key of a Pulse
source. That key only sends data to its source and reads nothing, also when somebody shares a base with its
account. In these as elsewhere, the account cannot create a resource at the top level. In Contacts it also
reads public books. Only in Chat, Mail and Spaces does it have personal views of its own, such as "My tasks".

Mail asks only for access entries, also for the account of a mailbox and for an
[account of a person with rights of its own](#an-account-of-a-person-with-rights-of-its-own).
Pinned and hidden mailboxes, private saved views and "Mine" belong to the person
for an account with all rights of this person, and to the account itself for every
other one.

People who manage a Grids base
[create its accounts in its settings](/en/apps/grids/guide#give-a-program-access-to-a-base).
While the base is in the trash, its accounts do not reach it. Deleting it permanently
deletes them with their API keys.

People who manage a whole mailbox
[create its accounts in its settings](/en/apps/mail/guide#give-a-program-access-to-a-mailbox).
Deleting the mailbox deletes them with their API keys. If an administrator restores the
mailbox, its programs need new accounts and new keys.

### What belongs to a person in Dashboard, Weather, Tools and Accounts

These things belong to a person:

- the settings of the Dashboard
- saved places in Weather
- webhooks in Tools
- the search in Accounts

The person reaches them in the browser. A program with all rights of that
person, such as one with a personal API key, reads and changes the same ones.
The scopes still count, so a key with only `read` changes nothing.

An account with rights of its own is refused, also when a person owns it. An
HTTP API answers `403`. A capability answers `400` with the code
`ONLY_FOR_PEOPLE`. Both say that this needs a person. Cloud checks the scopes
first. A key of the organization or of an object with only `read` that wants to
change something gets the `403` for its scope instead.

Whatever needs no person stays open to every account that may use the
application, as far as its scopes allow. Examples are the search for a place and
the forecast in Weather, and the tools that store nothing.

The search in Accounts finds groups, and guests cannot use it. Somebody who acts
with the role `admin` also finds people and service accounts. Nobody finds a
service account of another person.

Below `/pwa/` only the paired phone of a person is signed in. API keys do not
count there.

The administration in Accounts, the IPA hosts, and the settings of Weather and
Tools need the role `admin`. Only a person has this role. A program with all
rights of an administrator acts with this role as far as its scopes allow. With
only `read` it changes nothing. A program that signs in through OAuth needs
`read` or `admin` to read there.

## Use a service account from the CLI

Clients can read the server-verified account with
[`GET /api/identity`](/en/docs/identity/authentication#read-your-current-identity).
The profile name and its stored authentication method are not proof that the
current request acts as this account.

`cld admin service-accounts` does everything that an administrator does with accounts and
keys:

```bash
cld admin service-accounts create "Release bot" --profile release-bot --yes
cld admin service-accounts list --json
cld admin service-accounts show "Release bot"
cld admin service-accounts rotate-secret "Release bot" --profile release-bot --yes
cld admin service-accounts keys create "Release bot" --name automation --expires 2027-01-01T00:00:00Z
cld admin service-accounts keys list "Release bot"
cld admin service-accounts keys list --owner object
cld admin service-accounts keys revoke "Release bot" <key-id> --yes
cld admin service-accounts disable "Release bot" --yes
cld admin service-accounts enable "Release bot" --yes
```

`create` creates the account and its confidential OAuth client under the
administrator's authority, and writes a local `cld`
profile that holds the client ID and the client secret. The secret is never
printed and never logged; it is stored like a refresh token, in the config file
with owner-only permissions or, with `--fd0`, in fd0. Pass `--server` when the
profile should point at another origin than the administrator's own profile. If a later step
fails, the new account is disabled.

`keys create` prints the raw API key once; store stdout securely. `keys list` without an
account shows the keys of all accounts with their owners. `keys revoke` revokes the key only
when it belongs to the named account. The commands accept the ID of an account, or the exact
name of an account of the organization. `keys create` and `avatar` work only for accounts of
the organization.

A profile with client credentials obtains an access token through the
client-credentials grant on first use, caches it in the profile until shortly
before it expires, and obtains a new one after a `401`. Nothing else changes:
the program runs the same `cld` commands as a person, under its own identity, and
only sees what it was granted. Read the CLI's `cld admin reference` for the
complete command list.

## Machine-owned file storage

An account of the organization can own a storage in Files. An account of a person with rights of its own gets
nothing there. See [Files machine storage](/en/docs/identity/files-machine-storage) for what each account can use.

## Local group management

An account of the organization can receive a direct, revocable local group
management grant, separate from membership. A matching token scope is also
required. See [Machine group management](./machine-group-management.md).

## Find names through a directory share

An administrator can share exact people, groups, or accounts on the record of an account of
the organization, under **Directory access**. A key without scopes, or another machine
credential with `read`, can then resolve those entries through `/api/accounts/entities`. Sharing a name
does not grant resource access or disclose group relationships. See
[Directory shares](/en/docs/identity/directory-shares).
