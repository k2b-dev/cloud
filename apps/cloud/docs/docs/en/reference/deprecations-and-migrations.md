---
title: Deprecations and migrations
navTitle: Deprecations
section: Reference
order: 1250
description: Find removed or superseded APIs and the supported migration path.
tags: [deprecations, migrations, compatibility]
updated: 2027-01-02
---

# Deprecations and migrations

## Applications must be built with this release

**Breaking:** Rebuild every application with this release of `@k2b/cloud` and set `protocolVersion: 3` in
its capabilities. See [Capability protocol 3](/en/docs/reference/migrations-platform#capability-protocol-3).

## Lists say whose service account it is, not its kind

**Breaking:** `serviceAccountKind`, `serviceAccountKinds` and the address parameter
`service_account_kinds` are gone from shares, members, pickers and the search for people and
accounts. `serviceAccountOwner` says whose account it is: `organization`, `person`, `object`, or
`code`. `serviceAccountAccess` is `owner` if an account acts with all rights of its person, and
otherwise `own`.

| Older kind | `serviceAccountOwner` | `serviceAccountAccess` |
| --- | --- | --- |
| `agent`, `standalone` | `organization` | `own` |
| `resource_bound` | `object` | `own` |
| `code` | `code` | `own` |
| `user_delegated` | `person` | `owner` |
| None, for an account of a person with rights of its own | `person` | `own` |

If you call these routes yourself:

| Before | Now |
| --- | --- |
| `serviceAccountKind` in the access entries and members of every application | `serviceAccountOwner` and `serviceAccountAccess`. The [members of a chat](#the-member-list-of-a-chat-says-whose-account-it-is) have only `serviceAccountOwner` |
| `serviceAccountKind` in `GET /api/identity` | `serviceAccountOwner` and `serviceAccountAccess`, always there for a service account |
| `kind` of a service account in `GET /api/accounts/entities` | `serviceAccountOwner` and `serviceAccountAccess`, always there |
| `delegatedUserId` of a service account in `GET /api/accounts/entities` | Removed |
| `service_account_kinds=agent,standalone` in `GET /api/accounts/entities` | `service_account_owner=organization` |
| `service_account_kinds` with `user_delegated` and other kinds in `GET /api/accounts/entities` | `personal_account_access=owner`, still only for administrators. It also returns accounts of the organization and of objects |
| `service_account_kinds=user_delegated` alone in `GET /api/accounts/entities` | No filter. Ask with `personal_account_access=owner` and pick the accounts with `person` and `owner` from the answer |
| `service_account_kinds` with another choice | Removed. Read `serviceAccountOwner` of each account in the answer |
| `serviceAccountKind` of a grant in the limits for AI costs | Removed from the answer. Cloud still accepts it and ignores it |
| `serviceAccountKind` in the answer of the query `code.owner.account` | `serviceAccountOwner` |
| `serviceAccountKind` of an assignee and of a claim in the API and the capabilities of Spaces | `serviceAccountOwner` |
| `serviceAccountKind` of an assignee in the API and the capabilities of Mail | `type`, which says `service_account` |

The search ignores `service_account_kinds` now and answers without this filter. Change your request
when you update. Cloud still checks every grant when somebody saves it.

If your application uses `@k2b/cloud`:

| Before | Now |
| --- | --- |
| `serviceAccountKind` of `AccessEntry`, `AccessMember`, `AiSkillAccess`, and `AiProjectAccess` | `serviceAccountOwner` and `serviceAccountAccess` |
| `serviceAccountKind` of the `display` of a picker, of `PendingAccessEntry.display`, and of the `display` that `grantAccess` of an editor gets | `serviceAccountOwner` and `serviceAccountAccess` |
| `serviceAccountKind` of a grant in the limits for AI costs | Removed |
| `kind` of a `PrincipalPickerServiceAccount`, which `serviceAccountFilter` gets | `serviceAccountOwner` and `serviceAccountAccess` |
| `serviceAccountKind` of `RequestIdentity` | `serviceAccountOwner` and `serviceAccountAccess` |
| `serviceAccountKind` of a `ManagerCandidate` | `serviceAccountFacts` and `serviceAccountOwner` together. Only the word still says that an account belonged to a Code that is gone |
| `serviceAccount.kind` and `serviceAccount.delegatedUserId` of an `EntityListItem` | `serviceAccount.serviceAccountOwner` and `serviceAccount.serviceAccountAccess` |
| `serviceAccountKind` in `CodeOwnerAccount` | `serviceAccountOwner` |
| Prop `serviceAccountKinds` of `PrincipalPicker` | `serviceAccountOwner="organization"`, or `personalAccountAccess="owner"` on a page for administrators |
| Prop `serviceAccountKinds` of `PermissionEditor` | Removed. The editor offers Code no **Manage**, and your server refuses an account that it does not accept |
| Prop `serviceAccountKinds` of `EntitySearch` | Removed. To choose by owner, use `PrincipalPicker` |
| `kind` of an `EntitySearchPrincipal` that is a service account | `serviceAccountOwner` and `serviceAccountAccess` |
| `serviceAccountKinds` of `accountsAppService.entity.list()` and `accounts.entities.list()` | `serviceAccountOwner: "organization"` or `personalAccountAccess: "owner"` |

These commands of a `cld` from before the update go on without an error, but show less:

| Command | What it shows until you update |
| --- | --- |
| `access list` of an application | `service account` for every service account, and also the accounts of objects that it left out before |
| `access search-principals` of an application | Nothing in the column `HANDLE` for a service account |
| `cld accounts groups members list` | Nothing in the column `KIND` for a service account |

Update the plugins of the applications with `cld plugins update <application>`. Then `access list`
leaves out the accounts of objects again and says how many it left out. With
`--include-service-accounts` it shows them as `resource-bound`. An account with all rights of its
person is `user-bound`, and a column `OWNER` names the person if the list knows the name.
`cld accounts groups members list` says `service_account` in the column `KIND`.

## Service accounts have no kind

**Breaking:** `@k2b/cloud` no longer knows kinds of service accounts. `ServiceAccount` and
`ServiceAccountSchema` have no `kind` and no `delegatedUserId` any more. `owner`, `access`, and
`managedBy` are always there. TypeScript shows every place that you have to change:

| Before | Now |
| --- | --- |
| `account.kind === "agent"` or `"standalone"` | `isOrganizationAccount(account)` from `@k2b/cloud/services` |
| `account.kind === "user_delegated"` | `actsForPersonId(account) !== null` from `@k2b/cloud/services` |
| `account.kind === "resource_bound"` | `isAccountOfObject(account)` from `@k2b/cloud/services`. To get the object of a caller, use `objectOfAccount(authority)` from `@k2b/cloud/server` |
| `account.kind === "code"` | `isCodeAccount(account)` from `@k2b/cloud/services` |
| `account.kind === null` | `isOwnAccountOfPerson(account)` from `@k2b/cloud/services` |
| `account.delegatedUserId` | `actsForPersonId(account)` from `@k2b/cloud/services` |
| `userFromActor(actor)` from `@k2b/cloud/server` | `requestCaller(authority).person` from `@k2b/cloud/server`. In a page or a route, `auth.getCaller(c).person` |
| `getUserBackedActor(c)` from `@k2b/cloud/server` | `auth.getCaller(c).person` from `@k2b/cloud/server` |
| `expectUserBackedActor(c)` from `@k2b/cloud/server` | `auth.getCaller(c).person` from `@k2b/cloud/server`, and your own answer if it is null |
| `serviceAccountUsesOwnGrants(kind)` from `@k2b/cloud/services` | `isOrganizationAccount(account) \|\| isCodeAccount(account)` from `@k2b/cloud/services` |
| `serviceAccountMayHoldCredentials(kind)` from `@k2b/cloud/services` | Nothing for an API key: the functions that create one refuse an account that cannot have one. For an OAuth client, `isAccountOfObject(account) \|\| isOrganizationAccount(account)` from `@k2b/cloud/services`. Such a client still gets no token for an account that an application manages, except the one with which this application signs in. See [Choose the credential](/en/docs/identity/service-accounts#choose-the-credential) |
| `serviceAccountAccess(account)` from `@k2b/cloud/services/service-accounts` | `account.access` |
| `isAgentServiceAccountKind(kind)` from `@k2b/cloud/contracts` and `@k2b/cloud/contracts/service-account-kinds` | `isOrganizationAccount(account)` on the server. In the browser, `serviceAccountOwner === "organization"` of the entry |
| `STANDALONE_SERVICE_ACCOUNT_KINDS` and the type `StandaloneServiceAccountKind` from `@k2b/cloud/services` | `isOrganizationAccount(account)` from `@k2b/cloud/services` |
| `ServiceAccountKindSchema` from `@k2b/cloud/contracts`, and the type `ServiceAccountKind` from there and from `@k2b/cloud/services` | `ServiceAccountOwnerWordSchema` and the type `ServiceAccountOwnerWord` from `@k2b/cloud/contracts` for what a list shows |
| `kind` in `serviceAccounts.createStandalone()` | Leave it out |
| The filter `serviceAccountKind` of `serviceAccountCredentials.listOverview()` | The filter `owner` with `person`, `object`, or `organization`. It takes one value instead of a list, and `organization` finds the accounts of both former kinds `agent` and `standalone` |
| `serviceAccount.kind` and `serviceAccount.delegatedUserId` in the answers of `listOverview()` and `getOverview()` | `serviceAccount.owner` and `serviceAccount.access` |

`person` is the same user that the three older functions gave. `auth.getCaller(c)` throws an
error if nobody is signed in. On a page or a route that is open to everyone, ask for the actor first:

```ts
const person = c.get("actor") ? auth.getCaller(c).person : null;
```

See [Ask who calls](/en/docs/identity/authentication#ask-who-calls).

If your tests build a `ServiceAccount` themselves, give it `owner`, `access`, and `managedBy`.
`ServiceAccountSchema` drops `kind` from an older answer, but it refuses an answer without one of
these three. A token that still names the kind stays valid.

Nobody gets more or less access. Cloud still reads what an older version stored, such as a message
that waits. Build your application again with this release of `@k2b/cloud`: one that was built with
an older release refuses the new answer about the account of a Code.

## Service accounts of a Pulse base and its sources

**Breaking:** The API keys of an HTTP source in Pulse are service accounts now, each with at most
one key. The details of a source show them under **Service accounts**. The routes under
`/api/pulse/bases/<base-id>/sources/<source-id>/api-keys` are gone. Once Pulse is ready, they answer
`410` with the code `API_KEYS_MOVED` and a message that names the commands to use. A sign-in that
may only read can get `403` for `POST` and `DELETE` instead. The commands `cld pulse source-tokens`
are gone too.

| Before | Now |
| --- | --- |
| `cld pulse source-tokens list <base> <source>` or `GET …/api-keys` | `cld service-accounts ls pulse.source <source-id>` or `GET /api/pulse/_cloud/service-accounts/source/<source-id>` |
| `cld pulse source-tokens create <base> <source> --name <name> --output-file <file>` or `POST …/api-keys` | `cld service-accounts add pulse.source <source-id> --name <name> --level write --expires never --out <file>` or `POST /api/pulse/_cloud/service-accounts/source/<source-id>` |
| `cld pulse source-tokens revoke <base> <source> <token> --yes` or `DELETE …/api-keys/<key-id>` | `cld service-accounts rm pulse.source <source-id> <account-id> --yes` deletes the whole account. `DELETE /api/pulse/_cloud/service-accounts/source/<source-id>/<account-id>/key/<key-id>` ends only the key |

The page about the service accounts of an object describes
[the routes](/en/docs/identity/resource-api-keys#the-routes).

`cld service-accounts` is a plugin of its own. Install it once for each profile with
`cld plugins install service-accounts`, which also updates an older version. If you choose a
profile with `--profile`, add it to both commands. `cld plugins update pulse` updates the commands of
Pulse itself. The new commands need the ID of the source from
`cld pulse sources list <base> --json`, not its name.

Only a person who manages the base can use them, and only while the base is active. Sign in as
this person with the `admin` scope, which a plain `cld login` does not ask for:

```bash
cld login <profile> --scope 'openid profile email offline_access read write admin'
```

A service account gets `403`, also with **Manage**. A
[personal API key](/en/docs/identity/resource-api-keys#the-routes) of the person can list the
accounts, change their name, and create one with `--no-key`. It cannot create, replace or
delete a key, and it cannot delete an account.

If a script uses the routes or reads the output of `cld`, change these things:

- **`level` takes the place of `permission`,** in the request and in the list. At a source, the only
  level is `write`. The old content `{name, permission, expiresAt}` gets `400`. `{name, level}`
  creates an account without a key. For a key, add `"key": {"expiresAt": null}`, or a date as its
  end.
- **A new key stands in `key.token`.** The old route had it in `token`. In a script, `add … --out
  <file>` is better: it writes the key to a new file that only you can read, and shows it nowhere
  else.
- **The list comes in pages.** The old route returned up to 500 keys at once. Now the command
  returns 50 accounts and the route 20. `--per-page` and `per_page` raise this to at most 100. As long as
  `pagination.has_next` is `true`, the script has to ask for the next page, with `--page` or
  `page`.

What else changes:

- **The key of `cld service-accounts add` ends after 90 days** if you leave out `--expires`.
  Before, a key without `--expires-at` never ended. With `--expires never` this stays so, and a
  date such as `--expires 2027-06-30` sets another end. `replace-key` without `--expires` keeps
  the end of the old key, also if it never ends. After a key that has ended, and for the first key
  of an account, it is 90 days too.
- **`cld service-accounts rm --yes` deletes the whole account,** with its key and all its access.
  To end only the key and keep the account, use the route in the last row of the table.
  `cld service-accounts ls pulse.source <source-id> --json` shows both IDs for it: in each entry of
  `items`, `id` is the account and `key.id` its key. Without a key, `key` is `null`.
- **The valid keys that can send work on.** Pulse
  [takes over its accounts](/en/docs/operations/deployment-upgrades#when-an-application-takes-over-its-accounts)
  when it starts. A key whose scopes did not allow sending ends then. The key of a removed source
  gets `401` from the update on. Pulse deletes it at the earliest ten minutes after it is ready.
  The key of a source that is only switched off stays. It gets `409` until somebody switches the
  source on.
- **Until Pulse has taken a key over, the key cannot send.** A request that reaches Pulse gets
  `401`. While Pulse is not ready, Cloud answers `503`. Send the batch again afterwards, unchanged
  and with the same `Idempotency-Key`. Within 24 hours of the first attempt it then counts once,
  also if that attempt got through. Later, Pulse takes it as a new batch. So check first whether
  the data is there.
- **A key can have a new account.** If an OAuth client uses the old account, the client keeps it
  with its ID, and every valid key gets a new account. Without a client, one valid key keeps it,
  usually the one that was used last, and the others get new accounts. To find the account of a
  key, search the same list for the entry with the ID of the key in `key.id`, and read its `id`.
- **Stored access can end.** After the takeover, an account has access only at its own object, and
  it can still enter its own application. Every other grant is removed. An account of a source only
  sends to this source. It reads nothing in the base, also if somebody shares the base with it.
- **A base has service accounts of its own.** A program that reads the base or works in it gets one
  under **Members** in the settings of the base, or with
  `cld service-accounts add pulse.base <base-id> --name <name> --level read|write|admin`. See
  [Let a program create and write telemetry](/en/apps/pulse/automation#let-a-program-create-and-write-telemetry).
- **Deleting a source** also deletes its service accounts. Deleting a base deletes its own and
  those of all its sources.

## Service accounts of a Space

**Breaking:** The API keys of a Space are service accounts now, each with at most one key. The
settings of a Space show them under **Integrations → Service accounts**. The routes under
`/api/spaces/<id>/api-keys` are gone. They answer `410` with the code `API_KEYS_MOVED` and a
message that names the commands to use. A sign-in that may only read can get `403` for `POST`
and `DELETE` instead. `cld spaces` never had commands for these keys.

| Before | Now |
| --- | --- |
| `GET /api/spaces/<id>/api-keys` | `GET /api/spaces/_cloud/service-accounts/space/<id>` or `cld service-accounts ls spaces.space <id>` |
| `POST /api/spaces/<id>/api-keys` | `POST /api/spaces/_cloud/service-accounts/space/<id>` or `cld service-accounts add spaces.space <id> --name <name> --level <level> --expires never` |
| `DELETE /api/spaces/<id>/api-keys/<key-id>` | `DELETE /api/spaces/_cloud/service-accounts/space/<id>/<account-id>/key/<key-id>` ends only the key. `cld service-accounts rm spaces.space <id> <account-id> --yes` deletes the whole account |

The page about the service accounts of an object describes
[the routes](/en/docs/identity/resource-api-keys#the-routes).

`cld service-accounts` is a plugin of its own. Install it once for each profile with
`cld plugins install service-accounts`, which also updates an older version. If you choose a
profile with `--profile`, add it to both commands. The commands need the ID of the Space from
`cld spaces ls --json`, not its name.

Only a person who manages the Space can use them. Sign in as this person with the `admin`
scope, which a plain `cld login` does not ask for:

```bash
cld login <profile> --scope 'openid profile email offline_access read write admin'
```

A service account gets `403`, also with **Manage**. A
[personal API key](/en/docs/identity/resource-api-keys#the-routes) of the person can list the
accounts, change their name and level, and create one with `--no-key`. It cannot create,
replace or delete a key, and it cannot delete an account.

If a script uses the old routes, change these things:

- **`level` takes the place of `permission`,** in the request and in the list. The old content
  `{name, permission, expiresAt}` gets `400`. `{name, level}` creates an account without a key.
  For a key, add `"key": {"expiresAt": null}`, or a date as its end.
- **A new key stands in `key.token`.** The old route had it in `token`. In a script,
  `add … --out <file>` is better: it writes the key to a new file that only you can read, and
  shows it nowhere else.
- **The list comes in pages.** The command returns 50 accounts and the route 20. `--per-page`
  and `per_page` raise this to at most 100. As long as `pagination.has_next` is `true`, the
  script has to ask for the next page, with `--page` or `page`.

What else changes:

- **The key of `cld service-accounts add` ends after 90 days** if you leave out `--expires`.
  Before, a key without an end never ended. With `--expires never` this stays so, and a date
  such as `--expires 2027-06-30` sets another end. `replace-key` without `--expires` keeps the
  end of the old key, also if it never ends. After a key that has ended, and for the first key
  of an account, it is 90 days too.
- **`cld service-accounts rm … --yes` deletes the whole account,** with its key and all its
  access. To end only the key and keep the account, use the route in the last row of the table.
  `cld service-accounts ls spaces.space <id> --json` shows both IDs for it: in each entry of
  `items`, `id` is the account and `key.id` its key. Without a key, `key` is `null`.
- **The valid keys from before work on.** Spaces
  [takes over its accounts](/en/docs/operations/deployment-upgrades#when-an-application-takes-over-its-accounts)
  when it starts. A key keeps the lower of its two levels, the one of its access and the one of
  its scopes.
- **Each of these keys has an account of its own,** with the name of the key. All keys of a
  Space shared one account before. OAuth clients that sign in with the old account keep it with
  its ID. Without a client, the key that was used last usually keeps it. A script that stored the
  ID of the account finds the right one by the ID of the key, in the same list. See
  [What happens to each account](/en/docs/identity/resource-api-keys#what-happens-to-each-account).
- **Tasks, comments and reactions stay with the old account.** A task that a key took over
  before the update is still held by this account. Another key that has a new account now
  cannot go on with it. Somebody takes the task over, or the account that kept the ID
  finishes it.
- **A task is free if the account that holds it does not work.** Before, a task stayed held by
  an account that was disabled or gone. Now everybody who sees the task sees it as free, and its
  history says why. Whoever may edit the task can take it, as long as it is open and nothing
  blocks it. If somebody enables the account again, it holds the task again, unless somebody took
  or completed the task before, made an event of it, moved it to another Space or took the account
  off it.
- **More people see the name of a key.** Everyone with access of their own to the Space sees
  which service accounts have access to it, with name and level. Before, all keys stood there as
  one entry, "<Space> API keys". If the name of a key says too much, change the name of its
  account after the update:
  `cld service-accounts set spaces.space <id> <account-id> --name "<new name>"`.
- **Stored access can end.** After the takeover, an account has access only at its own object,
  and it can still enter its own application. Every other grant is removed. If a program needs
  another Space, share that one with its account again.
- **Public Spaces.** A converted key never allows more than its application allowed before. One
  thing is new: an old key that still works can also read what is public. A key that could write
  only through a public share can only read afterwards. It needs a grant of its own.
- **`GET /api/spaces/<id>/settings-context`** has no `apiKeys` any more, and its `accessEntries`
  leave out the service accounts of the Space itself. `GET /api/spaces/<id>/access` lists them,
  and `?ownAccounts=false` leaves them out there too.
- **Deleting a Space** also deletes its service accounts, everywhere they have access.

## Service accounts of an address book

**Breaking:** The API keys of an address book in Contacts are service accounts now, each with at
most one key. The settings of a book show them under **Service accounts**. The routes under
`/api/contacts/books/<id>/api-keys` are gone. They answer `410` with the code `API_KEYS_MOVED`
and a message that names the commands to use. A sign-in that may only read can get `403` for
`POST` and `DELETE` instead.

| Before | Now |
| --- | --- |
| `GET /api/contacts/books/<id>/api-keys` | `GET /api/contacts/_cloud/service-accounts/book/<id>` or `cld service-accounts ls contacts.book <id>` |
| `POST /api/contacts/books/<id>/api-keys` | `POST /api/contacts/_cloud/service-accounts/book/<id>` or `cld service-accounts add contacts.book <id> --name <name> --level <level> --expires never` |
| `DELETE /api/contacts/books/<id>/api-keys/<key-id>` | `DELETE /api/contacts/_cloud/service-accounts/book/<id>/<account-id>/key/<key-id>` ends only the key. `cld service-accounts rm contacts.book <id> <account-id> --yes` deletes the whole account |

The page about the service accounts of an object describes
[the routes](/en/docs/identity/resource-api-keys#the-routes).

`cld service-accounts` is a plugin of its own. Install it once for each profile with
`cld plugins install service-accounts`, which also updates an older version. If you choose a
profile with `--profile`, add it to both commands. The commands need the ID of the book from
`cld contacts ls --json`, not its name.

Only a person who manages the book can use them. Sign in as this person with the `admin`
scope, which a plain `cld login` does not ask for:

```bash
cld login <profile> --scope 'openid profile email offline_access read write admin'
```

A service account gets `403`, also with **Manage**. A
[personal API key](/en/docs/identity/resource-api-keys#the-routes) of the person can list the
accounts, change their name and level, and create one with `--no-key`. It cannot create,
replace or delete a key, and it cannot delete an account.

If a script uses the routes or reads the output of `cld`, change these things:

- **`level` takes the place of `permission`,** in the request and in the list. The old content
  `{name, permission, expiresAt}` gets `400`. `{name, level}` creates an account without a key.
  For a key, add `"key": {"expiresAt": null}`, or a date as its end.
- **A new key stands in `key.token`.** The old route had it in `token`. In a script,
  `add … --out <file>` is better: it writes the key to a new file that only you can read, and
  shows it nowhere else.
- **The list comes in pages.** The old route returned up to 500 keys at once. Now the command
  returns 50 accounts and the route 20. `--per-page` and `per_page` raise this to at most 100. As
  long as `pagination.has_next` is `true`, the script has to ask for the next page, with `--page`
  or `page`.

What else changes:

- **The key of `cld service-accounts add` ends after 90 days** if you leave out `--expires`.
  Before, a key without an end never ended. With `--expires never` this stays so, and a date
  such as `--expires 2027-06-30` sets another end. `replace-key` without `--expires` keeps the
  end of the old key, also if it never ends. After a key that has ended, and for the first key
  of an account, it is 90 days too.
- **`cld service-accounts rm … --yes` deletes the whole account,** with its key and all its
  access. To end only the key and keep the account, use the route in the last row of the table.
  `cld service-accounts ls contacts.book <id> --json` shows both IDs for it: in each entry of
  `items`, `id` is the account and `key.id` its key. Without a key, `key` is `null`, and without
  access to the book, `level` is `null`.
- **The valid keys from before work on.** Contacts
  [takes over its accounts](/en/docs/operations/deployment-upgrades#when-an-application-takes-over-its-accounts)
  when it starts. A key keeps the lower of its two levels, the one of its access and the one of
  its scopes, and its account gets the name of the key.
- **A key can have a new account.** If an OAuth client uses the old account, the client keeps it
  with its ID, and every valid key gets a new account. Without a client, one valid key keeps it,
  usually the one that was used last, and the others get new accounts. To find the account of a
  key, search the same list for the entry with the ID of the key in `key.id`, and read its `id`.
- **Stored access can end.** After the takeover, an account has access only at its own object,
  and it can still enter its own application. Every other grant is removed. If a program needs
  such access, share the other book with its account.
- **Public books.** A converted key never allows more than its application allowed before. One
  thing is new: an old key that still works can also read what is public. A key that could write
  only through a public share can only read afterwards. It needs a grant of its own.
- **A service account sees the books that are shared with it,** whoever it belongs to, as far as
  the scopes of its sign-in allow. Before, the service account of a book saw no other book, and
  an account of a person with rights of its own could not list any. One account is an exception:
  [the account with which an application signs in](/en/docs/identity/service-accounts#the-account-with-which-an-app-signs-in)
  gets nothing through a share with it and uses only what is public.
- **The directory answers service accounts too.** `GET /api/contacts/directory` and its counts
  show what the access of the account covers, without favorites. Before, they answered `403`.
- **Creating a book, favorites, and writing notes** still need a person, or an API key that acts
  for one.
- **A repeated Action counts once for the person.** The browser and every API key that acts for
  the person share their idempotency keys in the Actions `contact.create` and `note.create`. If
  two of them used the same key before the update, a repeated request can get a `409`, such as
  `IDEMPOTENCY_CONFLICT`, in place of the earlier result. The ordinary routes know no such keys.
- **`GET /api/contacts/books/<id>/settings-context`** has no `apiKeys` any more, and its
  `accessEntries` leave out the service accounts of the book itself. `GET
  /api/contacts/books/<id>/access` lists them.
- **Deleting a book** also deletes its service accounts, everywhere they have access.

## Service accounts of a venue

**Breaking:** The API keys of a venue are service accounts now, one for each key. The settings
of a venue show them under **Service accounts**. `cld venue api-keys` and the routes under
`/api/venue/venues/<id>/api-keys` are gone. Run `cld venue api-keys list <venue>` with an older
`cld` to read there which commands to use.

| Before | Now |
| --- | --- |
| `cld venue api-keys list <venue>` | `cld service-accounts ls venue.venue <venue-id>` |
| `cld venue api-keys create <venue> --name <name> --permission <level>` | `cld service-accounts add venue.venue <venue-id> --name <name> --level <level> --expires never` |
| `cld venue api-keys revoke <venue> <key-id> --yes` | `cld service-accounts rm venue.venue <venue-id> <account-id> --yes`. This deletes the whole account. To end only the key, use the route in the last row |
| `GET` and `POST` at `/api/venue/venues/<id>/api-keys` | The [routes for the service accounts of an object](/en/docs/identity/resource-api-keys#the-routes) at `/api/venue/_cloud/service-accounts/venue/<id>` |
| `DELETE /api/venue/venues/<id>/api-keys/<key-id>` | `DELETE /api/venue/_cloud/service-accounts/venue/<id>/<account-id>/key/<key-id>` |

`cld service-accounts` is a plugin of its own. Install it once for each profile with
`cld plugins install service-accounts`, which also updates an older version. If you choose a
profile with `--profile`, add it to both commands.

The new commands need the ID of the venue from `cld venue list`, not its name.

Only a person who manages the venue can use them. Sign in as this person with the `admin`
scope, which a plain `cld login` does not ask for:

```bash
cld login <profile> --scope 'openid profile email offline_access read write admin'
```

A service account gets `403`, also with **Manage**. A
[personal API key](/en/docs/identity/resource-api-keys#the-routes) of the person can list the
accounts, change their name and level, and create one with `--no-key`. It cannot create,
replace or delete a key, and it cannot delete an account.

If a script reads the output, change two things:

- **A new key stands in `key.token`.** The JSON of `cld venue api-keys create` and of the old
  route had it in `token`. In a script, `add … --out <file>` is better: it writes the key
  to a new file that only you can read, and shows it nowhere else.
- **The list comes in pages.** The old list returned up to 500 keys at once. Now the command
  returns 50 accounts and the route 20. `--per-page` and `per_page` raise this to at most 100.
  As long as `pagination.has_next` is `true`, the script has to ask for the next page, with
  `--page` or `page`.

What else changes:

- **The key of `cld service-accounts add` ends after 90 days** if you leave out `--expires`.
  Before, a key without `--expires-at` never ended. With `--expires never` this stays so, and a
  date such as `--expires 2027-06-30` sets another end. `replace-key` without `--expires` keeps
  the end of the old key, also if it never ends. After a key that has ended, and for the first
  key of an account, it is 90 days too.
- **`cld service-accounts rm … --yes` deletes the whole account,** with its key and all its
  access. To end only the key and keep the account, use the route in the last row of the
  table. `cld service-accounts ls venue.venue <venue-id> --json` shows both IDs for it: in each
  entry of `items`, `id` is the account and `key.id` its key. Without a key, `key` is `null`.
- **The valid keys from before work on.** Venue
  [takes over its accounts](/en/docs/operations/deployment-upgrades#when-an-application-takes-over-its-accounts)
  when it starts. A key keeps the lower of its two levels, the one of its access and the one of
  its scopes, and its account gets the name of the key. The takeover leaves an account its grant at
  its own venue and its entry to Venue, and removes every other grant.
- **A key can have a new account.** If several keys, or keys and OAuth clients, used the same
  account, the OAuth clients keep it with its ID. Without a client, the valid key that was used last
  usually keeps it. Every other valid key gets a new account. To find the account of a key, run
  `cld service-accounts ls venue.venue <venue-id> --json`. Search `items` for the entry with the
  ID of the key in `key.id`, and read the ID of the account from its `id`.
- **A service account sees the venues that are shared with it,** whoever it belongs to, as far as
  the scopes of its sign-in allow. Before, the service account of a venue saw no other venue. One
  account is an exception:
  [the account with which an application signs in](/en/docs/identity/service-accounts#the-account-with-which-an-app-signs-in)
  gets nothing through a share with it and uses only what is public.
- **Creating a venue and taking or leaving a shift** still need a person, or an API key that
  acts for one.
- **`GET /api/venue/venues/<id>/settings-context`** has no `apiKeys` any more, and its
  `accessEntries` leave out the service accounts of the venue itself. `GET
  /api/venue/venues/<id>/access` lists them.
- **Deleting a venue** also deletes its service accounts, everywhere they have access.

## The page and the routes for personal API keys

**Breaking:** The page **API keys** in a person's own account is gone. Each API key belongs to
a service account, and the page **Service accounts** (`/me/service-accounts`) shows the
accounts with their keys. `/me/security?view=keys` and `/me/developer` lead there.

| Before | Now |
| --- | --- |
| `GET /api/me/api-keys` | `GET /api/me/service-accounts` |
| `POST /api/me/api-keys` | `POST /api/me/service-accounts` with `"access": "owner"` for a key that opens everything the person may do |
| `DELETE /api/me/api-keys/<key>` | `DELETE /api/me/service-accounts/<account>/keys/<key>` ends the key, `DELETE /api/me/service-accounts/<account>` deletes the account too |

- **The old routes answer `410`** with the code `API_KEYS_MOVED` and a message that names the
  page. An older account plugin of `cld` shows this message when somebody runs
  `cld account api-keys`. Updating `cld` alone does not change it: see
  [Commands for your own service accounts](#commands-for-your-own-service-accounts).
- **Nobody can create a key only for AI models any more.** `POST /api/me/service-accounts` has
  no such choice. A new key for an account whose last key was only for AI models opens
  everything that the account may do. For a program that needs only the models, create an account
  with rights of its own and [let it use your AI models](/en/docs/ai/openai-compatible-api#let-an-account-use-your-ai-models)
  under **Assistant settings > AI gateway**, the tab that was called **API access**.
- **`createUserApiToken()` and `createStandaloneApiToken()`** of `serviceAccountCredentials` in
  `@k2b/cloud/services` no longer take `access`. Both functions refuse a call that still passes `access`.
  Leave the parameter out. A key of
  `createUserApiToken()` then opens everything that the person may do. For a program that needs
  only AI models, use `createStandaloneApiToken()` for an account of the organization, and
  [share the model with this account](/en/docs/ai/openai-compatible-api#connect-a-machine-account).
- **`@k2b/cloud/contracts`** no longer exports `CreateUserApiKeySchema`, `CreateUserApiKey`,
  `CreateUserApiKeyResponseSchema` and `CreateUserApiKeyResponse`. Use
  `CreatePersonServiceAccountSchema` and `CreatePersonServiceAccountResponseSchema`.

## Metrics tokens are service accounts

**Breaking:** The routes `/api/gateway/metrics/tokens` and the commands `cld admin metrics tokens`
are gone. A monitoring system reads `/metrics` with the API key of a service account that belongs
to the metrics.

| Before | Now |
| --- | --- |
| `cld admin metrics tokens list` | `cld service-accounts ls gateway-ops.metrics cloud` |
| `cld admin metrics tokens create <name>` | `cld service-accounts add gateway-ops.metrics cloud --name <name>`. The key ends after 90 days; `--expires never` creates one without an end |
| `cld admin metrics tokens revoke <id> --yes` | `cld service-accounts rm gateway-ops.metrics cloud <account-id> --yes` |

`cld service-accounts` is a plugin of its own. Install it once for each profile with
`cld plugins install service-accounts`, which also updates an older version.

The old routes answer `410` and name the new command. In your own program, use the
[routes for the service accounts of an object](/en/docs/identity/resource-api-keys)
at `/api/gateway/_cloud/service-accounts/metrics/cloud`.

A token with the scope `metrics:read` goes on: Gateway operations gives it an account of its own
at the first start. Every other metrics token could not read the metrics and ends. New keys have
no scopes. See [Scrape platform metrics](/en/docs/operations/observability#scrape-platform-metrics).

## Commands for your own service accounts

**Breaking:** `cld account api-keys` is gone. `cld account service-accounts` lists the
service accounts that you created, those with rights of their own too.

These commands come with the account plugin, and a new `cld` leaves an installed plugin as it
is. Update it for each profile with `cld plugins update account`.

| Before | Now |
| --- | --- |
| `cld account api-keys list` | `cld account service-accounts list` |
| `cld account api-keys revoke <key> --yes` | `cld account service-accounts remove-key <account-id> --yes` ends the key and keeps the account. Nobody can sign in with it until it gets a new key. `cld account service-accounts delete <account-id> --yes` deletes both |
| `cld account api-keys create <name>` | Create an account with its key in the browser, under **My account → Service accounts** (`/me/service-accounts`). `list` prints the address of your Cloud. The old command had stopped working with every sign-in of `cld`, because a new key needs a confirmed browser sign-in |

The new commands take the ID of the account, not the ID, the prefix, or the name of the key.
With `--json`, `list` answers `items` and `pagination`. Each item is an account with its
`key`, which has a `state` and no `scopes` and no `tokenPrefix`.

- **An ended key no longer disables its account.** Before, this happened when a person or an
  administrator revoked a personal API key. Now the account stays active without a key,
  and it can get a new one. An administrator who wants to stop the account itself
  [disables it](/en/docs/identity/service-accounts#disable-and-enable).
- **`GET /api/me/service-accounts` also lists accounts with `access: "owner"`,** and `key` can
  be `null` in the answer to `POST`. Read `access` if your program needs only one sort.
- **`serviceAccounts.ownActors()` and `serviceAccounts.ownActorsSql()`** also name the deleted
  accounts of a person. If your applications have separate database roles, each of them needs
  `SELECT` on `auth.deleted_service_accounts`. Without it, the functions fail with an error.

See [Service accounts of a person](/en/docs/identity/service-accounts#service-accounts-of-a-person).

## Service accounts of a notebook

**Breaking:** The API keys of a notebook are replaced by service accounts. The settings of a notebook show them
under **Sharing → Service accounts**. `cld notebooks api-keys` and the routes under
`/api/notebooks/<id>/api-keys` are gone. An older `cld` gets `410` with the code
`API_KEYS_MOVED` and reads which commands to use. If its sign-in may only read, `create` and
`revoke` can get `403` instead.

| Before | Now |
| --- | --- |
| `cld notebooks api-keys list <notebook>` | `cld service-accounts ls notebooks.notebook <notebook-id>` |
| `cld notebooks api-keys create <notebook> <name> --permission <level>` | `cld service-accounts add notebooks.notebook <notebook-id> --name <name> --level <level> --expires never` |
| `cld notebooks api-keys revoke <notebook> <key-id> --yes` | `cld service-accounts rm notebooks.notebook <notebook-id> <account-id> --yes`. This deletes the whole account. To end only the key, use the route in the last row |
| `GET` and `POST` at `/api/notebooks/<id>/api-keys` | The [routes for the service accounts of an object](/en/docs/identity/resource-api-keys#the-routes) at `/api/notebooks/_cloud/service-accounts/notebook/<id>` |
| `DELETE /api/notebooks/<id>/api-keys/<key-id>` | `DELETE /api/notebooks/_cloud/service-accounts/notebook/<id>/<account-id>/key/<key-id>` |

`cld service-accounts` is a plugin of its own. Install it once for each profile with
`cld plugins install service-accounts`, which also updates an older version. If you choose a
profile with `--profile`, add it to both commands.

The new commands need the ID of the notebook from `cld notebooks ls`, not its name.

Only a person who manages the notebook can use them. Sign in as this person with the `admin`
scope, which a plain `cld login` does not ask for:

```bash
cld login <profile> --scope 'openid profile email offline_access read write admin'
```

A service account gets `403`, also with **Manage**. A
[personal API key](/en/docs/identity/resource-api-keys#the-routes) of the person can list the
accounts, change their name and level, and create one with `--no-key`. It cannot create,
replace or delete a key, and it cannot delete an account.

If a script reads the output, change two things:

- **A new key stands in `key.token`.** The JSON of `cld notebooks api-keys create` and of the old
  route had it in `token`. In a script, `add … --out <file>` is better: it writes the key
  to a new file that only you can read, and shows it nowhere else.
- **The list comes in pages.** The old list returned all keys at once. Now the command
  returns 50 accounts and the route 20. `--per-page` and `per_page` raise this to at most 100.
  As long as `pagination.has_next` is `true`, the script has to ask for the next page, with
  `--page` or `page`.

What else changes:

- **The key of `cld service-accounts add` ends after 90 days** if you leave out `--expires`.
  Before, a key without `--expires-at` never ended. With `--expires never` this stays so, and a
  date such as `--expires 2027-06-30` sets another end. `replace-key` without `--expires` keeps
  the end of the old key, also if it never ends. After a key that has ended, and for the first
  key of an account, it is 90 days too.
- **`cld service-accounts rm --yes` deletes the whole account,** with its key and all its
  access. To end only the key and keep the account, use the route in the last row of the
  table. `cld service-accounts ls notebooks.notebook <notebook-id> --json` shows both IDs: in each
  entry of `items`, `id` is the account and `key.id` its key. Without a key, `key` is `null`.
- **The valid keys from before work on.** Notebooks
  [takes over its accounts](/en/docs/operations/deployment-upgrades#when-an-application-takes-over-its-accounts)
  when it starts. A key keeps the lower of its two levels, the one of its access and the one of
  its scopes.
- **Each of these keys has an account of its own,** with the name of the key. All keys of a
  notebook shared one account before. OAuth clients that sign in with the old account keep it with
  its ID. Without a client, the key that was used last usually keeps it. A script that stored the
  ID of the account finds the right one by the ID of the key, in the same list. See
  [What happens to each account](/en/docs/identity/resource-api-keys#what-happens-to-each-account).
- **More people see the name of a key.** Everyone with access of their own to the notebook sees
  which service accounts have access to it, with name and level. Before, all keys stood there as
  one entry, "<notebook> API keys". If the name of a key says too much, change the name of its
  account after the update:
  `cld service-accounts set notebooks.notebook <notebook-id> <account-id> --name "<new name>"`.
- **An old account keeps its grant at its own notebook** and its entry to Notebooks. The update
  removes every other stored grant. If its program needs another notebook, share that one with the
  account again.
- **What is public:** A converted key never allows more than its application allowed before. One
  thing is new: an old key that still works can also read what is public. A key that could write
  only through a public share can only read afterwards. It needs a grant of its own.
- **`GET /api/notebooks/<id>/access?ownAccounts=false`** leaves out the service accounts of the
  notebook itself. Without this filter the list is as before.
- **Deleting a notebook** also deletes its service accounts, everywhere they have access.

## One kind of service account in the administration

**Breaking:** The accounts of the kinds `agent` and `standalone` are one sort now: service
accounts of the organization. No command, page, or administrator route asks for the kind any
more. The new commands come with the admin plugin. Update it for each profile with
`cld plugins update admin`.

| Before | Now |
| --- | --- |
| `cld admin agents create <name>` | `cld admin service-accounts create <name>` |
| `cld admin agents ls` | `cld admin service-accounts list` |
| `cld admin agents revoke <account>` | `cld admin service-accounts disable <account>` |
| `cld admin agents rotate-secret <account>` | `cld admin service-accounts rotate-secret <account>` |
| `cld admin agents keys list`, `create`, `revoke` | `cld admin service-accounts keys list`, `create`, `revoke`; `create` has no `--models` |
| `cld admin agents avatar …` | `cld admin service-accounts avatar …` |
| `cld accounts service-accounts list` | `cld admin service-accounts keys list` without an account, with `--search`, `--status`, `--user`, and `--owner` instead of `--kind` |
| `cld accounts service-accounts revoke <key>` | `cld admin service-accounts keys revoke <account> <key>` |

If you call the routes yourself:

- **`POST /api/admin/identity/service-accounts`** takes only `name`. It refuses `kind` with
  `400`, as `GET` on the same path does.
- **`POST /api/admin/identity/service-accounts/<id>/api-keys`** takes `name` and `expiresAt`. It
  refuses `access` and `scopes` with `400`. New keys only for AI models are no longer possible
  for an account of the organization.
- **The answers of these routes, and of `GET /api/accounts/service-accounts`,** name the
  `owner` of the account instead of its `kind`, and keys without `scopes`. An account no longer
  has `delegatedUserId`, `appId`, `resourceType`, and `resourceId`, because `owner` says it. The
  list of keys has the filter `owner` with `person`, `object`, or `organization`.
- **`GET /api/accounts/accounts`** calls the kinds `person`, `organization`, and `object`.
  Before, the last two were `agent` and `api-key`. An entry has `object: { type, id }` instead of
  `resource: { appId, type, id }`, where `type` now names the application too, such as
  `inventory.item`. The account with which an application signs in keeps the type `cloud.app`,
  and its `id` is the application.
- **`GET /api/admin/core/people` and `GET /api/admin/core/groups/<id>`,** with the routes below
  them, say `service_account` instead of `agent`, also in the filter `kind`.
- **`GET /api/admin/identity/directory-shares/<recipient>`** has `serviceAccountOwner` with
  `person`, `object`, or `organization` instead of `serviceAccountKind`.
- **`GET /api/accounts/entities`** also takes `service_account_owner` with `organization` or
  `me`. The filter `service_account_kinds` is gone, see
  [Lists say whose service account it is](#lists-say-whose-service-account-it-is-not-its-kind).

A script that reads `cld … --json` gets the same fields as from these routes. The list of keys
has `credentials` and `pagination`, also with an account. `cld admin agents keys list` had
`items`.

The `owner` of a key has a new form in the routes, in `--json`, and in `listOverview()` and
`getOverview()` of `serviceAccountCredentials`:

| Owner | Before | Now |
| --- | --- | --- |
| A person | `{ type: "user", userId, uid, displayName, mail, avatarHash }` | `{ kind: "person", userId, uid, name, mail }` |
| An object | `{ type: "resource", appId, resourceType, resourceId }` | `{ kind: "resource", ref: { type, id } }`, where `type` is for example `inventory.item`, or `cloud.app` for the account with which an application signs in |
| The organization | `{ type: "standalone", serviceAccountId, name, kind }` | `{ kind: "organization" }` |

Read the ID and the name of the account from `serviceAccount`. In your own application,
`serviceAccount` also keeps `appId`, `resourceType`, and `resourceId`. If you need the picture of
a person, load the person with `accounts.users.get({ id: owner.userId })`.

If your application uses `@k2b/cloud`, these names change too:

| Before | Now |
| --- | --- |
| Type `ServiceAccountCredentialOwner` from `@k2b/cloud/services` | `AdminServiceAccountOwner` from `@k2b/cloud/contracts` |
| `serviceAccountKind` of a `GroupMember` | Removed. A service account in a group always belongs to the organization |
| `serviceAccountKind` in the entry for `principalLabel()` | Removed. Leave it out |
| `openProfilePictureDialog()` with the subject `"agent"` | The subject `"service_account"` |
| `visibleAgent` in `profilePictureMessages` | `visibleServiceAccount` |
| `serviceAccounts.listStandalone()` with the filter `kind` | No filter `kind`. The items are `AdminServiceAccount`, with `owner` instead of `kind` |
| `"agent"` and `"api-key"` in `AccountDirectoryKind` | `"organization"` and `"object"` |
| `resource` in `AccountDirectoryEntry` | `object: { type, id }` |
| `agent` in `PeopleKind`, `PeopleOverview`, `GroupMemberEntry`, and `GroupRecord` | `service_account` |
| `serviceAccountKind` in the list of `directoryShares` | `serviceAccountOwner` |

If you build such values yourself, for example in a test, add the new required fields: `state`
to a `ServiceAccountCredential`, `state` and `waitsForApp` to a
`ServiceAccountCredentialOverview`, and `waitsForApp` to a service account in
`AccountDirectoryEntry`.

Links to `/app/accounts/agents/<id>`, to the view `agents`, and with `?kind=agent` or
`?kind=api-key` still lead to the same account or list. Your accounts, keys, groups, and shares
stay as they are.

See [Service accounts](/en/docs/identity/service-accounts#use-a-service-account-from-the-cli).

## Core converts the accounts and API keys from before

The new Core gives every valid personal key an account of its own and takes the
limit from the keys of people and of the organization that had every right. Their other
keys end. [Change over to one account for each API
key](/en/docs/operations/deployment-upgrades#change-over-to-one-account-for-each-api-key)
says what an administrator does.

- **An empty list of scopes allows nothing now, also for the key of a person.** A key
  without a limit has `null`. If your application stored callers of personal keys with
  an empty list, it refuses that work. Show the failure and let the person start again.
- **Your application asks for a scope by its name.** A key of the organization that had `admin`
  without `read` has no limit now, so it can do more in your application if you
  compared names. Ask the platform instead: `hasCredentialScope(authority, appId,
  "read")` or `actorCredentialScopeCeiling(actor, appId)` from `@k2b/cloud/server`. See
  [Ask the platform what a credential allows](/en/docs/identity/service-accounts#ask-the-platform-what-a-credential-allows).
- **You call `credentialScopeCeiling()`.** The parameter `accountKind` is gone, because
  the kind of the account makes no difference any more.
- **You call `serviceAccountCredentials.createApiToken()`.** `scopes` is required. Pass
  `null` for a key without a limit.
- **You read the status of a service account.** It can be `waiting`: the account belongs
  to an object, and its application has not taken it over yet. Treat everything except
  `active` as refused. `serviceAccounts.setStatus()` returns the new status.
- **You look up the account of an application or an object.**
  `serviceAccounts.getByResource()` returns only the managed account of an application,
  and leaves out accounts of objects that wait, that the changeover disabled or that
  the application has taken over.
- **You created keys for objects with `createResourceApiToken()`.** Their accounts wait
  until your application calls `takeOverServiceAccounts()` from `@k2b/cloud` in its setup.
  Without this call the keys never work again. With it, the accounts of objects that are
  gone or in the trash are deleted with their keys. See
  [Take over the accounts from before](/en/docs/identity/resource-api-keys#take-over-the-accounts-from-before).
  A converted key never allows more than its application allowed before. One thing is new:
  an old key that still works can also read what is public. If your application accepted scopes
  with its own name in front, name them in `scopes`.

## Accounts and keys of a person are created in Core

Only Core gives a person an account or an API key, because it asks the person to
[confirm this in a browser](/en/docs/identity/authentication#confirm-new-access-in-a-browser).
A person creates an account with rights of its own over
[`POST /api/me/service-accounts`](/en/docs/identity/service-accounts#create-one).

- **Your application creates a key or an account for a person.**
  `serviceAccountCredentials.createUserApiToken()`,
  `serviceAccounts.createUserDelegated()` and `serviceAccounts.createOwnOfPerson()` throw
  an error in every application except Core. So do
  `serviceAccountCredentials.createApiToken()` and
  `serviceAccountCredentials.replaceApiKey()` for an account of a person. There is no
  replacement. Send the person to the page **Service accounts** in their settings, or keep an
  account at an object of your application with
  [`ensureManagedServiceAccount()`](/en/docs/identity/resource-api-keys#keep-an-account-for-your-application).
- **Your application stores work for an account of a person with rights of its own.**
  Cloud refuses a [mandate](/en/docs/identity/background-mandates) for such an account.
  If the work needs one, do not store the work, and say why. You can store work that
  your application checks and runs itself. Before it runs, check the permission again and
  ask `serviceAccounts.isActive({ id })`. See
  [Check it](/en/docs/identity/service-accounts#check-it).

## The end of an object is one call

`codeOwnerDeleted()` from `@k2b/cloud` and `serviceAccounts.deleteForResource()` from
`@k2b/cloud/services` are removed. Call `resourceEnded(tx, { type, id })` from
`@k2b/cloud` in the transaction that deletes the object. It ends all service
accounts of the object and its Code. If the object can come back, call
`resourceRestored(tx, { type, id })` in the transaction that restores it.

- **`type` names the application too.** For `deleteForResource({ appId: "inventory",
  resourceType: "item", resourceId })`, pass `{ type: "inventory.item", id: resourceId }`.
- **After the end, nobody can add an account or Code to the object.** Without
  `resourceRestored()`, a restored object cannot get new ones.
- **A failure throws.** Put `busyOnLockConflict()` from `@k2b/cloud` around the
  transaction, and answer `AccessMutationBusyError` with `409`.

`createAccess()` and `updateAccess()` refuse `admin` for the account of an object with
`ACCOUNT_MANAGES_ONLY_ITS_OBJECT`, unless you pass the object of the entry as `object`.
Entries from before keep their level. See
[Manage only at the own object](/en/docs/identity/resource-api-keys#manage-only-at-the-own-object).

A key of an object without scopes now enters every application that is open to all
signed-in people, like a key with scopes. Check requests with a
[permission context](/en/docs/identity/permission-context), and compare the
application before you use the ID of an object.

Stop all applications for the update and start the new Core before the others. An
application with a database role of its own also needs
[new rights](/en/docs/operations/deployment-upgrades#grant-access-to-separate-database-roles),
among them `SELECT`, `INSERT` and `DELETE` on `auth.ended_resources`, and `SELECT` on
four columns of `code.runs`. Without the first, it cannot delete an object. Without the second, it
cannot show the service accounts of an object.

## Work that needs access has an account of its own

The [account with which an app signs in](/en/docs/identity/service-accounts#the-account-with-which-an-app-signs-in),
`cloud.app/<appId>`, gets nothing through shares. If your app shares objects with this account:

1. Create an account for the work with
   [`ensureManagedServiceAccount()`](/en/docs/identity/resource-api-keys#keep-an-account-for-your-application).
2. Share the objects with the account that it returns, `write` at most.
3. Use this account as the `accessSubject` when the work reads or changes the objects.

## A shared query names the basis of a grant

`columns` of `buildAccessPrincipalCondition()`, `buildAccessPrincipalPermission()`,
and `buildAccessPrincipalTierConditions()` now requires `basisId`, `basisInherited` and
`permission`. Change each query in two steps that belong to one change, and never deploy
after the first step alone. First, pass the columns `basis_id`, `basis_inherited` and
`permission` of the same `auth.access` row:

```ts
basisId: sql`a.basis_id`,
basisInherited: sql`a.basis_inherited`,
permission: sql`a.permission`,
```

With `permission`, the key of an object and Code match a public entry, whatever level it
gives, but they only read what is public. So the second step is the rest of the query:
where it compares, sorts by, aggregates or returns `a.permission`, put
`buildAccessPrincipalPermission()` with the same `subject` and `columns` instead:

```ts
// Before: with the new column, a public entry with `write` lets the key of an object write.
sql`a.permission IN ('write', 'admin')`;
// After
sql`${buildAccessPrincipalPermission({ subject, columns })} IN ('write', 'admin')`;
```

Only `a.permission <> 'none'` and a list of all three levels can stay. Pass
`permission: null` if no object of the query can be public, or if it never asks for such
an account. They then match no public entry; see
[Authenticated grants apply only to people](#authenticated-grants-apply-only-to-people).

`ServiceAccount` has no `kind` any more, see
[Service accounts have no kind](#service-accounts-have-no-kind). Stop all applications and start the new Core before those that use the new
`@k2b/cloud`, because their queries read the new columns.

A query that compares `auth.access.service_account_id` with the caller itself lets
such an account in after it lost its right. Use the shared condition instead. See
[An account of a person with rights of its own](/en/docs/identity/service-accounts#an-account-of-a-person-with-rights-of-its-own).

## New API keys have no scopes

A key that a person creates for themselves, and a new key of an account of the
organization, has no scopes of its own. Only the access of its account limits it.

- **Your application compares scopes by name.** It refuses such a key, because
  `actor.scopes` is an empty list. Use a
  [permission context](/en/docs/identity/permission-context), or check
  `actor.unscoped`.
- **Your application reads `serviceAccountCredentials` from
  `@k2b/cloud/services`.** `scopes` can now be `null`. This means "no limit", while
  an empty list allows nothing.
- **Your application looks up the account of a person's API keys.** A person now
  has one account for each new key. `serviceAccounts.getUserDelegated()` and
  `serviceAccountCredentials.getOrCreateUserDelegatedServiceAccount()` are gone.
  `serviceAccounts.delete()` refuses such an account.
- **Your application searches for accounts.** `GET /api/accounts/entities` and
  `accountsAppService.entity.list()` no longer return the accounts of personal
  keys, because their names are private. Only administrators get them, when they
  ask with `personal_account_access=owner`. See
  [Discover principals safely](/en/docs/identity/authorization#discover-principals-safely).
- **Your application stores which account made something.** Personal keys of the
  same person have different accounts now, and the person in the browser is the same
  owner as their keys. Compare kind and id with `serviceAccounts.ownActorsSql()`, or
  with `serviceAccounts.ownActors()` and `serviceAccounts.isOwnActor()`, so that a
  second key and the browser still reach it. See
  [What a person and their keys share](/en/docs/identity/service-accounts#what-a-person-and-their-keys-share).
- **A program of yours sends the same idempotency key as the browser of the same
  person.** Both now share one result. Use a new key for every new call. See
  [Retry an Action safely](/en/docs/platform/capabilities#retry-an-action-safely).
- **Your application stores a caller and builds it again later.** An empty list
  of scopes still allows nothing. Store as well that the key had no limit, or read
  the key again.
- **You update an installation.** Stop all applications and update them together with
  Core. An application with an older `@k2b/cloud` can sign in neither new nor converted
  keys. After a person has a
  second key, an older Core does not start on this database, because it wants to
  allow one account per person again.
- **You replace a personal key.** The new key reaches what the old one made. It
  can also retry a permanent removal in Grids that the old one confirmed. To finish a
  file upload in Grids that the old one began, send the request again with the same
  idempotency key. The stream reference of the old key does not work with the new one.

See [Service accounts](/en/docs/identity/service-accounts#keys-have-no-scopes-of-their-own).

## Service accounts name their owner

Core adds an owner, the access and the managing application to every service
account when it starts.

Update all applications together with Core. The sign-in of the new `@k2b/cloud` reads
the new columns, and an application with an older version cannot sign in the keys that
Core converts at the same start. See
[Change over to one account for each API key](/en/docs/operations/deployment-upgrades#change-over-to-one-account-for-each-api-key).

A program that writes `auth.service_accounts` itself can keep its statements. The
database now refuses a `code` account whose name does not contain its owner, and a
row whose old and new columns contradict each other. It also refuses an active account
at an object [that has ended](/en/docs/identity/resource-api-keys#end-the-accounts-with-the-object). See
[API surface](/en/docs/reference/api-surface) for the new fields of `ServiceAccount`.

## The member list of a chat says whose account it is

**Breaking:** `GET /api/chat/conversations/<id>/members` has new fields for a service account, and
`serviceAccountKind` is gone. If you call this route yourself, read the new fields instead:

| Field | What it says |
| --- | --- |
| `serviceAccountOwner` | `organization`, `person`, `object`, or `code` |
| `serviceAccountOwnerName` | The name of the person who owns the account. Only whoever manages the chat gets it |
| `yours` | `true` if the account belongs to the person who reads the list |

The kinds `agent` and `standalone` are both `organization` now, `resource_bound` is `object`,
and `user_delegated` is `person`.

A page of Chat that was open before the update does not know the new fields. Until somebody
reloads it, it shows no label for a service account and does not offer one as the next manager.

## Cloud's deployment files are in one folder

The files for an installation, for development and for tests moved out of the
top folder of the repository. The old places hold no link and no copy.

| File | Before | Now |
| --- | --- | --- |
| `compose.prod.yml`, `.env.prod.example` | Top folder | `apps/cloud/deploy/` |
| `seccomp.json`, `seccomp.NOTICE`, `apparmor.profile` | `apps/cloud/services/runner/` | `apps/cloud/deploy/` |
| `compose.yml`, `compose.dev.yml`, `.env.example` | Top folder | `apps/cloud/` |
| `Dockerfile`, `Dockerfile.dev` | Top folder | `apps/cloud/` |
| `compose.test-s3.yml`, `compose.sync-test.yml`, `compose.scale-test.yml` | Top folder | `scripts/fixtures/` |

- **You run your own copy of the files.** Copy `compose.prod.yml` and
  `seccomp.json` from the new folder, next to each other. Nothing else changes.
- **You run from a checkout.** Move `.env`, `secrets/` and your own Compose files
  to `apps/cloud/deploy`, and set `COMPOSE_PROJECT_NAME` in that `.env` to the name
  that `docker compose ls --all` shows. Without it, Compose starts a second, empty
  installation. Follow the steps in
  [Move to the new deployment folder](/en/docs/operations/deployment-upgrades#move-to-the-new-deployment-folder).
- **You develop Cloud.** The `bun run dev` commands keep your containers, volumes
  and the `.env` in the top folder. A `docker compose` command of your own needs the
  new path and the project name. If you open the checkout through a symbolic link,
  the project now has the name of the real folder. Set `COMPOSE_PROJECT_NAME` in the
  `.env` of the top folder to keep the old one. See
  [Keep one stack per checkout](/en/docs/operations/monorepo-development#keep-one-stack-per-checkout).
- **You build the images.** Build in the top folder with
  `docker build -f apps/cloud/Dockerfile .`

`bun run release:preflight` now reads the `.env` beside the first Compose file that
it checks, instead of the one in the top folder. Without `--compose`, this is
`apps/cloud/deploy/.env`.

## Resource operations require permission contexts

The server no longer exports `PermissionSet`, `resolvePermissionSet` or
`requirePermission`. [Adopt permission contexts](/en/docs/operations/permission-set-upgrade)
before updating applications that use these exports.

## The new Grids replaces the old Grids

See [The new Grids replaces the old Grids](/en/docs/reference/migrations-applications#the-new-grids-replaces-the-old-grids).

## Code downloads come from the checker, not the route's name

See [Code downloads come from the checker, not the route's name](/en/docs/reference/migrations-ai#code-downloads-come-from-the-checker-not-the-routes-name).

## Storage connection tests require bucket listing

See [Storage connection tests require bucket listing](/en/docs/reference/migrations-operations#storage-connection-tests-require-bucket-listing).

## Code page tabs: Versions and Secrets move into Files and Rights

See [Code page tabs: Versions and Secrets move into Files and Rights](/en/docs/reference/migrations-ai#code-page-tabs-versions-and-secrets-move-into-files-and-rights).

## Assistant storage distinguishes person and account owners

The platform-owned conversation store retains the existing person columns
and adds separate service-account FKs and replay keys. Existing person owners,
ownerless history and creation receipts keep their identities. This storage
change alone does not enable agent-owned HTTP chats or change confirmations.

Keep the added columns and keys on a rollback. Do not translate an account
owner into a person's UUID or drop account-owned history. See
[Store ownership](/en/docs/ai/chat-runtime-and-streaming#store-ownership).

## Mail interface pilot removed

See [Mail interface pilot removed](/en/docs/reference/migrations-applications#mail-interface-pilot-removed).

## In-app Help removed

See [In-app Help removed](/en/docs/reference/migrations-applications#in-app-help-removed).

## Code's RSQL connection becomes installation-wide

See [Code's RSQL connection becomes installation-wide](/en/docs/reference/migrations-ai#codes-rsql-connection-becomes-installation-wide).

## Pulse opens a base instead of its base list

See [Pulse opens a base instead of its base list](/en/docs/reference/migrations-applications#pulse-opens-a-base-instead-of-its-base-list).

## The Pulse base list returns one page

See [The Pulse base list returns one page](/en/docs/reference/migrations-applications#the-pulse-base-list-returns-one-page).

## The Pulse source list returns one page

See [The Pulse source list returns one page](/en/docs/reference/migrations-applications#the-pulse-source-list-returns-one-page).

## The Venue list returns one page

See [The Venue list returns one page](/en/docs/reference/migrations-applications#the-venue-list-returns-one-page).

## The log list keeps its filters in new address parameters

See [The log list keeps its filters in new address parameters](/en/docs/reference/migrations-platform#the-log-list-keeps-its-filters-in-new-address-parameters).

## The UI returns to the look of 0.83

See [The UI returns to the look of 0.83](/en/docs/reference/migrations-frontend#the-ui-returns-to-the-look-of-083).

## Pulse dashboards and the overview are removed

See [Pulse dashboards and the overview are removed](/en/docs/reference/migrations-frontend#pulse-dashboards-and-the-overview-are-removed).

## Code pages check what they read

See [Code pages check what they read](/en/docs/reference/migrations-ai#code-pages-check-what-they-read).

## One compact approval frame

See [One compact approval frame](/en/docs/reference/migrations-frontend#one-compact-approval-frame).

## One chat-writing capability

See [One chat-writing capability](/en/docs/reference/migrations-ai#one-chat-writing-capability).

## Capability views replace table presentations and review previews

See [Capability views replace table presentations and review previews](/en/docs/reference/migrations-platform#capability-views-replace-table-presentations-and-review-previews).

## Code SDK declarations are simpler

See [Code SDK declarations are simpler](/en/docs/reference/migrations-ai#code-sdk-declarations-are-simpler).

## Mail rules and automatic replies are retired

See [Mail rules and automatic replies are retired](/en/docs/reference/migrations-applications#mail-rules-and-automatic-replies-are-retired).

## Mail replies from capabilities and the CLI quote the original message

See [Mail replies from capabilities and the CLI quote the original message](/en/docs/reference/migrations-cli#mail-replies-from-capabilities-and-the-cli-quote-the-original-message).

## A stopped chat keeps its queue waiting

See [A stopped chat keeps its queue waiting](/en/docs/reference/migrations-ai#a-stopped-chat-keeps-its-queue-waiting).

## Conflict errors take the whole sentence

See [Conflict errors take the whole sentence](/en/docs/reference/migrations-frontend#conflict-errors-take-the-whole-sentence).

## Saved signed bar rows render again

See [Saved signed bar rows render again](/en/docs/reference/migrations-frontend#saved-signed-bar-rows-render-again).

## Geo uses a global budget

See [Geo uses a global budget](/en/docs/reference/migrations-platform#geo-uses-a-global-budget).

## AI providers use their OpenAI-compatible endpoints

See [AI providers use their OpenAI-compatible endpoints](/en/docs/reference/migrations-ai#ai-providers-use-their-openai-compatible-endpoints).

## Authenticated grants apply only to people

**Breaking:** “All signed-in people” (`authenticated`) now includes people
and guests, with their delegated credentials, and excludes service accounts
with rights of their own. Public grants still match them, but give an account of an
object [`read` at most](/en/docs/identity/public-and-anonymous-access#who-gets-a-public-grant).
In a query of your own with `buildAccessPrincipalCondition()` or
`buildAccessPrincipalTierConditions()`, a public grant matches the account of an object
only if `columns` names the level of the entry:

```ts
permission: sql`a.permission`,
```

The type requires `permission`. With `null`, the key of an object does not find what is
public. With the column, read the level only with `buildAccessPrincipalPermission()`, or
a public grant with `write` lets the key write; see
[A shared query names the basis of a grant](#a-shared-query-names-the-basis-of-a-grant).
Pass the column also in `hasAnyRight()` if your application declares
`appAccess.resources()`: the
[example](/en/docs/identity/app-access#derive-entry-from-existing-resource-permissions)
of earlier versions did not have it, and with `null` a key does not enter through a
public grant.

Give affected machines a direct or group grant before upgrading. Third-party apps using an older
`@k2b/cloud` keep the previous behavior until their dependency is updated and
they are redeployed. Run the read-only
[pre-switch inventory](/en/docs/operations/app-access-upgrade#all-signed-in-people)
and review app-owned copies of the predicate before switching.

## New API keys of the organization act as their account

A new key of an account of the organization has the rights of its account. New OAuth
clients from `cld admin service-accounts create` include `admin`; existing clients are
unchanged. Scopes do not grant roles or resource permissions. See
[Service accounts](/en/docs/identity/service-accounts) for issuance and the
`cld admin service-accounts keys` commands.

## Gustav release: major release operator note

See [Gustav release: major release operator note](/en/docs/reference/migrations-ai#gustav-release-major-release-operator-note).

## Capability targets: major release operator note

See [Capability targets: major release operator note](/en/docs/reference/migrations-platform#capability-targets-major-release-operator-note).

## Existing Assistant routines and approvals adopt capability targets

See [Existing Assistant routines and approvals adopt capability targets](/en/docs/reference/migrations-ai#existing-assistant-routines-and-approvals-adopt-capability-targets).

## Incoming Mail automations become mailbox Code

See [Incoming Mail automations become mailbox Code](/en/docs/reference/migrations-ai#incoming-mail-automations-become-mailbox-code).

## Spaces and Contacts Actions name their container

See [Spaces and Contacts Actions name their container](/en/docs/reference/migrations-applications#spaces-and-contacts-actions-name-their-container).

## Grids and Files capabilities name their container

See [Grids and Files capabilities name their container](/en/docs/reference/migrations-applications#grids-and-files-capabilities-name-their-container).

## Mail capabilities name their mailbox

See [Mail capabilities name their mailbox](/en/docs/reference/migrations-applications#mail-capabilities-name-their-mailbox).

## Core Code Actions name the Code resource

See [Core Code Actions name the Code resource](/en/docs/reference/migrations-ai#core-code-actions-name-the-code-resource).

## Application deployment moves to key files

See [Application deployment moves to key files](/en/docs/reference/migrations-operations#application-deployment-moves-to-key-files).

## App keys authenticate background work and OAuth

Applications with `CLOUD_APP_KEY` or `CLOUD_APP_KEY_FILE` now sign each request
to Core. The same key authenticates background capability calls and, with the
operator-owned `oauth:issue` grant, OAuth issuance. Keys enrolled before this
release for the built-in `oauth` app get the grant once through the migration;
every new key needs `--grant oauth:issue` explicitly, and third-party app keys can
hold it too. Keep
`CLOUD_CORE_INTERNAL_ORIGIN` pointing at Core.
Mandates, current grants, and domain idempotency still apply.

`CLOUD_APP_CREDENTIAL` and `CLOUD_OAUTH_BROKER_SECRET` are deprecated. During
this release, apps without an app key can still use automatically delivered or
explicit workload credentials, and OAuth can still use its broker secret. A
configured app key takes precedence; rejection never falls back to a bearer.
Their removal belongs to the following release as a separate breaking change.
The former Compose input `CLOUD_MAIL_APP_CREDENTIAL` is already unused; remove
it and revoke the corresponding old credential after verifying background work.

`CLOUD_OAUTH_JWKS_ORIGIN` is also deprecated. Remove it to load OAuth public
keys directly from Core through `CLOUD_CORE_INTERNAL_ORIGIN`. An explicit old
origin remains honored during this release. The public OAuth JWKS endpoint
and token issuer stay unchanged.

Enroll keys, roll out Core before its callers, verify a background action and
OAuth readiness and token issuance, then remove legacy secret injection and
revoke obsolete workload credentials. Keep the legacy configuration until
these checks pass. A rollback during this release can restore the old env
configuration; legacy credentials must still be active. See
[App keys](/en/docs/operations/app-keys) and
[runtime configuration](/en/docs/operations/runtime-configuration).

## Apps, app credentials and Gateway › Apps are one Apps page

See [Apps, app credentials and Gateway › Apps are one Apps page](/en/docs/reference/migrations-operations#apps-app-credentials-and-gateway-apps-are-one-apps-page).

## NATS diagnostics access moves to settings

The four Gateway Ops `NATS_ADMIN_*` inputs are deprecated. During this release,
startup imports missing settings from them, storing credentials, seeds, and CA
PEM as **contents**, never paths. Stored rows take precedence. Unreadable files
produce a warning with the variable and path; correct the mount and restart,
or configure diagnostics in **Administration → Observability → NATS → Diagnostics access**.

Verify cluster diagnostics with a refresh before removing the old inputs and
mounts. Later changes apply to the next diagnostics connection. The secret
System access value stays encrypted and hidden in administration responses.
See [NATS diagnostics access](/en/docs/operations/nats-operations#give-gateway-ops-access-to-diagnostics)
for setting keys and the migration steps.

## App workload credentials are delivered automatically

See [App workload credentials are delivered automatically](/en/docs/reference/migrations-platform#app-workload-credentials-are-delivered-automatically).

## Storage import

See [Storage import](/en/docs/reference/migrations-operations#storage-import).

## Network and AI environment values become administrator settings

See [Network and AI environment values become administrator settings](/en/docs/reference/migrations-ai#network-and-ai-environment-values-become-administrator-settings).

## Personal Linux groups in exports

Accounts group and entity exports and OAuth/OIDC group claims exclude personal
Linux groups. Remove `--include-personal` from CLI commands; `include_personal`
no longer opts into the API export. Use ordinary team groups in integrations
and inspect primary GIDs through user Linux identity diagnostics. See the
[operator upgrade note](/en/docs/operations/linux-identities#upgrade-group-exports-and-integrations)
for consumer checks and retained Files directories.

## Sign-in and security are one administration area with new addresses

**Administration → Sign-in & security** collects Sign-in, Registration,
Security, Linux identities, FreeIPA, and Account operations. The old addresses
open the e-mail templates and do not redirect:

| Before | Now |
| --- | --- |
| `/admin/settings?tab=user` | `/admin/signin` |
| `/admin/settings?tab=registration` | `/admin/signin/registration` |
| `/admin/settings?tab=security` | `/admin/signin/security` |
| `/admin/settings?tab=linux` | `/admin/signin/linux` |
| `/admin/settings?tab=freeipa` | `/admin/signin/freeipa` |
| `/admin/settings?tab=account-operations` | `/admin/signin/operations` |

`/admin/sync` without the Accounts app now leads to `/admin/signin/freeipa`.
Operators: no migration is needed. Update bookmarks and links in your own
runbooks.

## Notebooks page discussion moved to the discussion commands

See [Notebooks page discussion moved to the discussion commands](/en/docs/reference/migrations-applications#notebooks-page-discussion-moved-to-the-discussion-commands).

## Base settings are one administration area with new addresses

See [Base settings are one administration area with new addresses](/en/docs/reference/migrations-platform#base-settings-are-one-administration-area-with-new-addresses).

## Observability infrastructure and settings are two records

See [Observability infrastructure and settings are two records](/en/docs/reference/migrations-operations#observability-infrastructure-and-settings-are-two-records).

## Observability is one administration area with new addresses

See [Observability is one administration area with new addresses](/en/docs/reference/migrations-operations#observability-is-one-administration-area-with-new-addresses).

## Only Cloud administrators stop keeping Mail conversations

See [Only Cloud administrators stop keeping Mail conversations](/en/docs/reference/migrations-applications#only-cloud-administrators-stop-keeping-mail-conversations).

## Weather city search uses Core geo

See [Weather city search uses Core geo](/en/docs/reference/migrations-applications#weather-city-search-uses-core-geo).

## Application mail content grants

`mail.content(id, context)` adds audited plain-text and attachment-name reads.
Existing grants stay at metadata, and `mail.list` still omits foreign bodies.
Upgrade Core's additive schema before application libraries and admin clients.
Older clients replace selected sources with metadata access; a Core code
rollback alone does not revoke stored content grants. See the
[upgrade and rollback sequence](/en/docs/operations/outgoing-mail#upgrade-and-rollback)
for the required order and explicit downgrade.

## Mail send requires a content fingerprint

See [Mail send requires a content fingerprint](/en/docs/reference/migrations-applications#mail-send-requires-a-content-fingerprint).

## Mail safety review adds a missing-subject warning

See [Mail safety review adds a missing-subject warning](/en/docs/reference/migrations-applications#mail-safety-review-adds-a-missing-subject-warning).

## Pulse requires ClickHouse and starts empty

See [Pulse requires ClickHouse and starts empty](/en/docs/reference/migrations-cli#pulse-requires-clickhouse-and-starts-empty).

## Unknown principals and audiences have no English display name

See [Unknown principals and audiences have no English display name](/en/docs/reference/migrations-platform#unknown-principals-and-audiences-have-no-english-display-name).

## The Help panel reader moved to @k2b/cloud/ssr

See [The Help panel reader moved to @k2b/cloud/ssr](/en/docs/reference/migrations-applications#the-help-panel-reader-moved-to-k2bcloudssr).

## Confirm new personal access in a browser

Creating personal API keys and passkeys now requires a browser sign-in from
the last ten minutes. OAuth access tokens, API keys, background mandates, and
Cloud app sessions receive `403 BROWSER_SIGN_IN_REQUIRED` for those writes.
An older browser sign-in receives `403 REAUTHENTICATE`.

Automation that created personal API keys using an OAuth token or another API
key must stop doing so. Create the key in **My account → Service accounts**
(`/me/service-accounts`) after signing in again in the browser, then provide it to the
integration through its credential store. Resource and standalone
service-account keys keep their existing rules.

The browser flow of `cld login` now always shows consent. New OAuth refresh families
require recent browser confirmation; terminal Cloud Login approvals must match
the exact grant. Existing refresh rotation stays unchanged. A **New access**
notice tells the person about each new browser-confirmed OAuth sign-in.

Deploy updated Core and OAuth together so their confirmation checks and schema
agree: start Core first, then OAuth. OAuth adds the columns Core reads, so new
OAuth sign-ins fail until updated OAuth has started. See
[OAuth clients and flows](/en/docs/identity/oauth#confirm-new-access).

## OAuth sign-ins end once on upgrade

Every existing OAuth sign-in of a person ends once with this upgrade. Run
`cld login` again and reconnect MCP clients and other applications.
Client-credentials tokens are unaffected.

Update applications built on `@k2b/cloud` to the released package so they enforce
the live account-epoch check. Start updated Core and OAuth together: OAuth
sign-ins and refreshes fail until both run the new release. During a rolling
update, older application versions still accept access tokens of signed-out
accounts until those tokens expire, at most one hour after issuance.

After the upgrade, signing an account out everywhere also ends its OAuth
sign-ins and rejects their access tokens at the next request. See
[OAuth clients and flows](/en/docs/identity/oauth#validate-access-tokens).

## Action policies and per-call reviews replace approval and catalog sentences

See [Action policies and per-call reviews replace approval and catalog sentences](/en/docs/reference/migrations-platform#action-policies-and-per-call-reviews-replace-approval-and-catalog-sentences).

## Cloud administrators see only granted contact books in Contacts

Cloud administrators and their user-delegated keys now need a grant to read or
change a contact book inside Contacts. This affects the Contacts app, API, app
tools and capabilities (including Mail recipient suggestions), `cld contacts`,
and live updates that previously let administrators read books without a grant.

Requests for a book without access return HTTP 403, `forbidden`, or `not_found`,
depending on the operation. Lists and suggestions show only granted books.

**Administration → Contacts** still lists every book, shows its summary, and
opens its permission dialog. The administration endpoint
`/api/contacts/admin/books/:bookId/access` keeps the same behavior.

To keep using a book in the app, open **Administration → Contacts**, open the
access dialog of the book from its row, and grant yourself access. API clients
can grant access with `POST /api/contacts/admin/books/:bookId/access`. Then use
the Contacts app with that grant.

## Contacts requires finished short IDs

See [Contacts requires finished short IDs](/en/docs/reference/migrations-applications#contacts-requires-finished-short-ids).

## Help articles have kinds, next steps, key caps, and details

See [Help articles have kinds, next steps, key caps, and details](/en/docs/reference/migrations-applications#help-articles-have-kinds-next-steps-key-caps-and-details).

## Package plugins ship as verified bundles

See [Package plugins ship as verified bundles](/en/docs/reference/migrations-cli#package-plugins-ship-as-verified-bundles).

## Mail reference number commands moved

See [Mail reference number commands moved](/en/docs/reference/migrations-applications#mail-reference-number-commands-moved).

## @k2b/ui Calendar month reads range

See [@k2b/ui Calendar month reads range](/en/docs/reference/migrations-frontend#k2bui-calendar-month-reads-range).

## Spaces scrolling calendars load days in blocks

See [Spaces scrolling calendars load days in blocks](/en/docs/reference/migrations-frontend#spaces-scrolling-calendars-load-days-in-blocks).

## Mail drafts keep the signature outside the body

See [Mail drafts keep the signature outside the body](/en/docs/reference/migrations-applications#mail-drafts-keep-the-signature-outside-the-body).

## Studio source writes save one file per call

See [Studio source writes save one file per call](/en/docs/reference/migrations-applications#studio-source-writes-save-one-file-per-call).

## The dashboard becomes one board of widgets in three sizes

See [The dashboard becomes one board of widgets in three sizes](/en/docs/reference/migrations-frontend#the-dashboard-becomes-one-board-of-widgets-in-three-sizes).

## Actions can word their own approvals and receipts

See [Actions can word their own approvals and receipts](/en/docs/reference/migrations-platform#actions-can-word-their-own-approvals-and-receipts).

## Apps ship their own Assistant Skills

See [Apps ship their own Assistant Skills](/en/docs/reference/migrations-ai#apps-ship-their-own-assistant-skills).

## Mail conversations have several assignees

See [Mail conversations have several assignees](/en/docs/reference/migrations-applications#mail-conversations-have-several-assignees).

## Dashboard widgets stream in one by one

See [Dashboard widgets stream in one by one](/en/docs/reference/migrations-frontend#dashboard-widgets-stream-in-one-by-one).

## Help requires sign-in

Historical change. In-app Help has since been removed; see [the removal note](/en/docs/operations/in-app-help-removal).

## Spaces removes the calendar timeline

See [Spaces removes the calendar timeline](/en/docs/reference/migrations-frontend#spaces-removes-the-calendar-timeline).

## Applications can search their sent mail and read related apps' mail

See [Applications can search their sent mail and read related apps' mail](/en/docs/reference/migrations-applications#applications-can-search-their-sent-mail-and-read-related-apps-mail).

## Assistant notices when an offer fits

See [Assistant notices when an offer fits](/en/docs/reference/migrations-ai#assistant-notices-when-an-offer-fits).

## Security fix: the gateway keeps requests on the application's host

This release contains a security fix in the gateway. Update promptly.

Before this release, a request whose path started with two slashes could make
the gateway forward it, with its cookies and other headers, to a host other
than the matched application. The gateway now always sends a request to the
host and port of the application's `baseUrl`, for HTTP and WebSocket, and
passes a leading run of slashes on as one slash. Other paths, including inner
double slashes and percent-encoded characters, reach the application
unchanged.

Whether an installation was exposed depends on what sits in front of the
gateway. `compose.prod.yml` runs behind the operator's external Traefik and
does not pin its version:

- **Traefik v2.11.24 or a later v2.11 release, or v3.3.6 or later,** with the
  default `sanitizePath: true` collapses duplicate slashes before the gateway
  sees the request. An installation behind it was not exposed this way.
- **An older Traefik, including v3.0 to v3.3.5, an entrypoint with
  `sanitizePath: false`, another reverse proxy that passes the path unchanged,
  or a gateway port that clients reach directly** forwarded such requests.
  Update, then check the reverse proxy's access logs for request paths that
  start with `//`. If such requests came from untrusted sources, treat the
  sessions of the users who sent them as exposed and revoke them; see
  [Emergency signing-key revocation](/en/docs/operations/identity-key-operations#emergency-signing-key-revocation)
  for invalidating every session at once.

The same release also hardens related path handling:

- Sign-in redirects and the configured home path no longer accept a target
  whose dot segments resolve to `//host`.
- Command paths and `returnTo` destinations, including the Mail composer's
  return address, no longer accept a path whose dot segments resolve to
  `//host`.
- Proxy authentication returns to the protected host's root when
  `X-Forwarded-Uri` would resolve to another host or does not parse, and
  ignores an `X-Forwarded-Host` value that is not a plain host.
- The Jobs **Run now** action in Gateway operations and the Grids last-visited
  base stay within Cloud for the same kind of path.

No configuration change is needed.

## A failing island shows a notice instead of freezing

See [A failing island shows a notice instead of freezing](/en/docs/reference/migrations-frontend#a-failing-island-shows-a-notice-instead-of-freezing).

## AI provider behavior with Nessi 0.17

See [AI provider behavior with Nessi 0.17](/en/docs/reference/migrations-ai#ai-provider-behavior-with-nessi-017).

## Applications send mail through outgoing mail

See [Applications send mail through outgoing mail](/en/docs/reference/migrations-applications#applications-send-mail-through-outgoing-mail).

## Assistant keeps calculate loaded and offers after corrections

See [Assistant keeps calculate loaded and offers after corrections](/en/docs/reference/migrations-ai#assistant-keeps-calculate-loaded-and-offers-after-corrections).

## Notebooks levels keep title order until arranged by hand

See [Notebooks levels keep title order until arranged by hand](/en/docs/reference/migrations-applications#notebooks-levels-keep-title-order-until-arranged-by-hand).

## Assistant may end a reply with one offer

See [Assistant may end a reply with one offer](/en/docs/reference/migrations-ai#assistant-may-end-a-reply-with-one-offer).

## Failed Assistant turns say why and how to go on

See [Failed Assistant turns say why and how to go on](/en/docs/reference/migrations-ai#failed-assistant-turns-say-why-and-how-to-go-on).

## Studio apps are plain HTML

See [Studio apps are plain HTML](/en/docs/reference/migrations-applications#studio-apps-are-plain-html).

## Assistant offers Skills for recurring work

See [Assistant offers Skills for recurring work](/en/docs/reference/migrations-ai#assistant-offers-skills-for-recurring-work).

## Assistant offers code tools in every turn and says why a tool is missing

See [Assistant offers code tools in every turn and says why a tool is missing](/en/docs/reference/migrations-ai#assistant-offers-code-tools-in-every-turn-and-says-why-a-tool-is-missing).

## Studio script and action library

See [Studio script and action library](/en/docs/reference/migrations-applications#studio-script-and-action-library).

## Assistant turns end loops and long runs with an answer

See [Assistant turns end loops and long runs with an answer](/en/docs/reference/migrations-ai#assistant-turns-end-loops-and-long-runs-with-an-answer).

## Code tool failures are tool errors, and App action inputs are objects

See [Code tool failures are tool errors, and App action inputs are objects](/en/docs/reference/migrations-ai#code-tool-failures-are-tool-errors-and-app-action-inputs-are-objects).

## Assistant turns fold finished work into one line

See [Assistant turns fold finished work into one line](/en/docs/reference/migrations-ai#assistant-turns-fold-finished-work-into-one-line).

## Conversation streams announce provider retries

See [Conversation streams announce provider retries](/en/docs/reference/migrations-ai#conversation-streams-announce-provider-retries).

## Assistant learns from private chats by default

See [Assistant learns from private chats by default](/en/docs/reference/migrations-ai#assistant-learns-from-private-chats-by-default).

### Switch earlier "off" values to the default

See [Switch earlier "off" values to the default](/en/docs/reference/migrations-ai#switch-earlier-off-values-to-the-default).

### Upgrade and roll back

See [Upgrade and roll back](/en/docs/reference/migrations-ai#upgrade-and-roll-back).

## Resources keep at least one manager

Grids Bases, Pulse Bases, Venues, and contact books now refuse a grant change
that would leave them without a manager. They answer `409` with code
`LAST_MANAGER`; Venue used to answer a removal of its last admin with `400`,
and Contacts answered both a removal and a lowering of the last admin with
`400`. API keys bound to the resource and user-delegated accounts do not count
as managers. Grids also refuses a **None** grant for the same person, group, or
account as the last manager.
The administration routes follow the same rule; an administrator recovers a
resource by granting a new manager first. Pulse, Venue, and Contacts now also
check under the same lock that the person who makes the change still manages
the resource.

Spaces, notebooks, and Assistant projects and Skills got the same check in a later
release. Before that, they also counted API keys bound to the resource and answered
with a status and message of their own.

Mailboxes use the shared guard too, and count only managers with an active
account: a person who is neither locked nor expired, an active service account,
or a group with such a member. A refused removal or lowering of the last one
now answers `409` with code `LAST_MANAGER` instead of `400`. API keys bound to
the mailbox no longer count. Existing mailboxes are not changed.

`PermissionEditor` locks the row of the only manager in every application,
including third-party applications on this release. Add the server check with
`ensureManagerRemains()` as described in
[Keep at least one manager](/en/docs/identity/authorization#keep-at-least-one-manager).
The editor counts only the entries it shows. If your editor hides every
service-account entry, as the API-key guide used to recommend, hide only the
resource-bound ones; otherwise a person who manages next to an account of the organization is locked.
The access settings of contact books, Spaces, notebooks, and Venues now show
every grant except the resource's own API keys, which stay in the API key list. In a
contact book, a notebook and a venue they are in the section **Service accounts**.

Grids access lists now name people by their display name and show their photo.
The `displayName` of a person's entry in the Grids API and CLI is their
display name instead of their login name; match principals by ID, not by name.

## Info blocks follow one grammar

See [Info blocks follow one grammar](/en/docs/reference/migrations-frontend#info-blocks-follow-one-grammar).

## Applications can offer files to other applications

See [Applications can offer files to other applications](/en/docs/reference/migrations-applications#applications-can-offer-files-to-other-applications).

## Capability readers ignore fields from newer releases

See [Capability readers ignore fields from newer releases](/en/docs/reference/migrations-platform#capability-readers-ignore-fields-from-newer-releases).

## Files references survive rename and move

See [Files references survive rename and move](/en/docs/reference/migrations-applications#files-references-survive-rename-and-move).

## Assistant live updates use the shared live layer

See [Assistant live updates use the shared live layer](/en/docs/reference/migrations-ai#assistant-live-updates-use-the-shared-live-layer).

### Update Core first

See [Update Core first](/en/docs/reference/migrations-ai#update-core-first).

### Roll back

See [Roll back](/en/docs/reference/migrations-ai#roll-back).

### Removed in a later release

See [Removed in a later release](/en/docs/reference/migrations-ai#removed-in-a-later-release).

## Notices have one calm look

See [Notices have one calm look](/en/docs/reference/migrations-frontend#notices-have-one-calm-look).

## Grids writes live updates through the platform outbox

See [Grids writes live updates through the platform outbox](/en/docs/reference/migrations-operations#grids-writes-live-updates-through-the-platform-outbox).

## Mail writes live updates through the platform outbox

See [Mail writes live updates through the platform outbox](/en/docs/reference/migrations-operations#mail-writes-live-updates-through-the-platform-outbox).

## Files supports Filegate 7

See [Files supports Filegate 7](/en/docs/reference/migrations-applications#files-supports-filegate-7).

## Spaces writes live updates through the platform outbox

See [Spaces writes live updates through the platform outbox](/en/docs/reference/migrations-operations#spaces-writes-live-updates-through-the-platform-outbox).

## Mail folders choose where their mail appears

See [Mail folders choose where their mail appears](/en/docs/reference/migrations-applications#mail-folders-choose-where-their-mail-appears).

## Grids change-feed cursors need one rescan

See [Grids change-feed cursors need one rescan](/en/docs/reference/migrations-applications#grids-change-feed-cursors-need-one-rescan).

## Contacts writes live updates through the platform outbox

See [Contacts writes live updates through the platform outbox](/en/docs/reference/migrations-operations#contacts-writes-live-updates-through-the-platform-outbox).

## Live updates are served by routes(); subscribe() is removed

See [Live updates are served by routes(); subscribe() is removed](/en/docs/reference/migrations-operations#live-updates-are-served-by-routes-subscribe-is-removed).

## The legacy Files app is removed

See [The legacy Files app is removed](/en/docs/reference/migrations-applications#the-legacy-files-app-is-removed).

## Venue objects no longer carry a calendar token

See [Venue objects no longer carry a calendar token](/en/docs/reference/migrations-frontend#venue-objects-no-longer-carry-a-calendar-token).

## Venue exception notes are public and link addresses are checked

See [Venue exception notes are public and link addresses are checked](/en/docs/reference/migrations-applications#venue-exception-notes-are-public-and-link-addresses-are-checked).

## Service accounts gain standalone and agent kinds

This is the history of a field that [no longer exists](#service-accounts-have-no-kind).

`ServiceAccount.kind` was `user_delegated`, `resource_bound`, `standalone`,
or `agent`. Application code that treated every userless service account as
resource-bound must check `kind === "resource_bound"` before reading `appId`,
`resourceType`, or `resourceId`; a standalone account authenticates like a
user with its own grants. OAuth clients may bind a standalone account for the
client-credentials grant, and its access tokens carry `service_account_kind:
"standalone"` or `"agent"`. No migration is required: the `auth.service_accounts`
check constraints widen in place, and existing delegated and resource-bound
accounts, keys, and clients are unchanged. Operators create accounts with
`cld admin service-accounts` and stop them by disabling the account. See
[Service accounts](/en/docs/identity/service-accounts).

## The cloud-cli skill comes from cld

See [The cloud-cli skill comes from cld](/en/docs/reference/migrations-cli#the-cloud-cli-skill-comes-from-cld).

## First-party CLI modules are served plugins

See [First-party CLI modules are served plugins](/en/docs/reference/migrations-cli#first-party-cli-modules-are-served-plugins).

## CLI plugin installation

See [CLI plugin installation](/en/docs/reference/migrations-cli#cli-plugin-installation).

## Grids CLI commands

See [Grids CLI commands](/en/docs/reference/migrations-cli#grids-cli-commands).

## Mail CLI commands

See [Mail CLI commands](/en/docs/reference/migrations-cli#mail-cli-commands).

## Files CLI commands

See [Files CLI commands](/en/docs/reference/migrations-cli#files-cli-commands).

## Contacts CLI commands

See [Contacts CLI commands](/en/docs/reference/migrations-cli#contacts-cli-commands).

## Notebooks CLI commands

See [Notebooks CLI commands](/en/docs/reference/migrations-cli#notebooks-cli-commands).

## Spaces CLI commands

See [Spaces CLI commands](/en/docs/reference/migrations-cli#spaces-cli-commands).

## Workflow action costs

See [Workflow action costs](/en/docs/reference/migrations-platform#workflow-action-costs).

## Contextual Universal Search

See [Contextual Universal Search](/en/docs/reference/migrations-platform#contextual-universal-search).

## Production configuration cleanup

See [Production configuration cleanup](/en/docs/reference/migrations-operations#production-configuration-cleanup).

## Grids starts with a fresh schema

See [Grids starts with a fresh schema](/en/docs/reference/migrations-applications#grids-starts-with-a-fresh-schema).

### Reset an existing Grids installation

See [Reset an existing Grids installation](/en/docs/reference/migrations-applications#reset-an-existing-grids-installation).

## Mail automation authority is mandate-only

Mail incoming automations no longer create, store or forward user API tokens.
Spaces actions require a mandate and Mail's app-bound `identity:invoke`
credential. The authority-mode flag and credential backfill have been removed.

Mail is unreleased alpha, so this change does not convert old automation data.
Use a fresh Mail schema when replacing an older alpha installation. Existing
test data and previously issued credentials are not deleted automatically;
resetting them is a separate operator action, not an application startup step.

## Notebook scripts are now inert Markdown

See [Notebook scripts are now inert Markdown](/en/docs/reference/migrations-platform#notebook-scripts-are-now-inert-markdown).

## Identity authority rollout prerequisites

Deploy Core's purpose-specific session and invocation JWKS endpoints before
their consumers. Every Core replica behind the configured JWKS origin must
support them, including when Core is itself a consumer. Mixed old/new endpoint
pools can fail on cold caches. Drain every old replica before the coordinated
hard cut; no issuance-mode or old-writer fallback remains. See the
network, database, clock, and rollout requirements in
[Runtime configuration](/en/docs/operations/runtime-configuration).

The public gateway now rejects HTTP and WebSocket paths containing an
`_internal` segment. Broker callers must use the private Core origin. This is
an ingress boundary, not a substitute for workload authentication.

## Confirmed-only mandate coordinates require a coordinated cutover

The mandate uniqueness index now covers confirmed active or paused rows only.
This prevents pending registrations from reserving another workload's identity.
The previous targeted `ON CONFLICT` statement cannot run against that new
index and fails with PostgreSQL `42P10`. This schema change is not compatible
with old mandate-writing processes.

Before starting a Core version that migrates this index:

1. stop mandate-writing Core and application processes, including background
   workers and separately deployed applications using the old Cloud package;
2. update every writer to the version using `ON CONFLICT DO NOTHING`;
3. start updated Core to migrate, then start the updated application writers;
4. verify interactive creation, pending confirmation, and background delivery
   before restoring workload creation traffic.

Do not restart old mandate writers against the new schema. An operator needing
a rolling upgrade must first deploy a compatibility release that changes only
the insert conflict handling on every writer, then deploy the index migration.
This mandate-index change does not itself revoke credentials. The JWT-only
browser and OAuth hard cut below must be coordinated with it.

## Widget response validation and budgets

See [Widget response validation and budgets](/en/docs/reference/migrations-frontend#widget-response-validation-and-budgets).

## JWT-only sessions and internal invocations

Use the [coordinated upgrade checklist](/en/docs/operations/deployment-requirements#coordinate-an-existing-installations-identity-upgrade)
for preparation, startup order, verification, and rollback. The contract below
defines what changes for sessions and OAuth clients.

This is a coordinated hard cut, not a rolling compatibility release. All
Cloud users must sign in again. OAuth client registrations and secrets, API
keys, and background mandates are retained. OAuth sign-ins also
[end once on upgrade](#oauth-sign-ins-end-once-on-upgrade).

1. Back up PostgreSQL and the Core identity-key encryption key. Drain old Core
   and application replicas, including background workers, before migration.
2. Deploy Core and every application with the JWT-only release. Keep the
   Core-only key encryption key configured and both purpose-specific JWKS
   endpoints reachable. There is no browser or invocation issuance-mode switch.
3. Core's migration revokes existing JWT browser families once and removes the
   legacy generation column. Opaque Valkey sessions are always rejected.
   Repeated migrations preserve new logins and do not change user epochs.
4. Verify a new login, logout, WebSocket reconnect, search, widgets, and an
   existing OAuth client before restoring traffic and background work.

Do not roll an old binary back onto the migrated schema. Recovery requires a
coordinated compatible release or restoration of the backed-up database and
keys. Do not flush shared Valkey: unused opaque session keys expire naturally;
old generation keys are no longer read or written.

Application code must use request `actor` and `accessSubject`, not parse or
persist session tokens. `session.createDelegation`, `session.getData`,
`session.parseToken`, and the legacy forwarding middleware are removed.
Use `session.authenticate` for live session reauthorization and the public
capability/mandate APIs for cross-application work. Internal capability and
widget endpoints reject browser cookies, OAuth tokens, and API keys; Core
issues target- and operation-bound invocation JWTs for them.

### OAuth signing hard cut

OAuth no longer accepts `CLOUD_APP_CREDENTIAL` or the Compose input
`CLOUD_OAUTH_APP_CREDENTIAL`. Replace them with `CLOUD_OAUTH_BROKER_SECRET` on
Core and OAuth; see [Runtime configuration](/en/docs/operations/runtime-configuration).
Revoke any previously provisioned OAuth workload credential through the admin
identity API. The retired `identity:oauth-issue` scope is no longer provisionable
and remains blocked at ordinary API entry points. Client secrets are unrelated
and do not need replacement.

Include every OAuth replica in the maintenance window. Configure the same
`CLOUD_OAUTH_BROKER_SECRET` exclusively on Core and OAuth, start updated Core,
then start updated OAuth. Its migration drops only the obsolete `oauth.keys` and
`oauth.issuance_state` tables and the old code-audience compatibility trigger.
Client registrations and client secrets are retained. Older authorization codes
cannot be redeemed, and refresh families without an epoch are revoked; see
[OAuth sign-ins end once on upgrade](#oauth-sign-ins-end-once-on-upgrade).

Old OAuth access and ID tokens are no longer supported by the updated Cloud.
Clients need another authorization to obtain Core-issued tokens. No supported
OAuth grant type, PKCE, dynamic
registration, consent or resource-binding feature is removed. Clients using
discovery do not need a new client ID or secret. A client that manually pins
signing keys must load Core's keys from the unchanged public JWKS URL. An
external client's cached old keys are not remotely erased by this update.

The combined `/.well-known/cloud-identity-jwks.json` endpoint is removed.
Current applications use the separate session and invocation JWKS endpoints.
Do not restart old binaries against this schema. Restoring removed signing
material requires the pre-upgrade database backup; there is no signing-mode
rollback switch.

Scheduled AI/chat tasks without a stored mandate no longer acquire one during
background execution. Admission marks them `needs_attention`; the owner must
delete and recreate them. Existing mandated tasks are unaffected. This removes
the system-migration authority path, including the obsolete Mail variant.

## Conversation files use one namespace

See [Conversation files use one namespace](/en/docs/reference/migrations-applications#conversation-files-use-one-namespace).

## Server helpers

See [Server helpers](/en/docs/reference/migrations-operations#server-helpers).

## Access inputs

`getEffectivePermission()` still accepts `userId`, `userGroups`, and
`serviceAccountId`.

Pass `subject` instead.

```ts
await getEffectivePermission({
  accessIds,
  subject: c.get("accessSubject"),
});
```

`userGroups` is ignored. Cloud resolves direct and nested membership from the
authoritative platform tables.

See [Authorization](/en/docs/identity/authorization).

## Encoded JSON metadata upgrade

See [Encoded JSON metadata upgrade](/en/docs/reference/migrations-ai#encoded-json-metadata-upgrade).

## Notification email uses outgoing mail

See [Notification email uses outgoing mail](/en/docs/reference/migrations-operations#notification-email-uses-outgoing-mail).

## Notification delivery upgrade

See [Notification delivery upgrade](/en/docs/reference/migrations-operations#notification-delivery-upgrade).

## Notifications

See [Notifications](/en/docs/reference/migrations-operations#notifications).

## UI

See [UI](/en/docs/reference/migrations-platform#ui).

## Shared utilities

See [Shared utilities](/en/docs/reference/migrations-platform#shared-utilities).

## AI names

See [AI names](/en/docs/reference/migrations-ai#ai-names).

## Remove compatibility code safely

See [Remove compatibility code safely](/en/docs/reference/migrations-ai#remove-compatibility-code-safely).

## Help moves to Postgres

See [Help moves to Postgres](/en/docs/reference/migrations-applications#help-moves-to-postgres).

## Workspace mobile navigation

See [Workspace mobile navigation](/en/docs/reference/migrations-frontend#workspace-mobile-navigation).

## Capability protocol 2

See [Capability protocol 2](/en/docs/reference/migrations-platform#capability-protocol-2).

## Application keyboard shortcuts

See [Application keyboard shortcuts](/en/docs/reference/migrations-frontend#application-keyboard-shortcuts).

## Outgoing mail sender profiles

See [Outgoing mail sender profiles](/en/docs/reference/migrations-applications#outgoing-mail-sender-profiles).

## AI model classes

See [AI model classes](/en/docs/reference/migrations-ai#ai-model-classes).

## Project and Skill service authorization context

Project and Skill services and their AI tool factories now require
`AiResourceContext` from `@k2b/cloud/ai`. Replace bare `AccessSubject` arguments
with `{ actor, accessSubject }` from the authenticated request or capability
context. Pass that same context as `subject` when creating a resource. Keep the
original machine actor, including its scopes; do not construct a user actor to
represent a machine credential. Keep the resolved `RequestAuthority` argument
or list option on Skill calls so app-entry checks retain the credential's scope
and effective roles. Anonymous read paths may pass `null`.

Credentials of the organization use their own grants within their credential
scopes. The account of an object uses a Skill that is shared with it, with `write` at most.
Projects stay closed to it. The account with which an app itself signs in uses only the
Skills that apps bring along, and no Project. See [Projects and Skills](/en/docs/ai/files-projects-and-personalization#reuse-shared-skills).

## Code account name lookup

`POST /api/resources/code-access/accounts` and `CodeAccessAccountsInputSchema`
are removed. Return Code names with the target's rights list through
`resolveDisplayNames` after the local permission check. See
[Code account handles](/en/docs/identity/code-service-account-handles).
