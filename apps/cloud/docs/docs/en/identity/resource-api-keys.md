---
title: Resource API keys
navTitle: Resource API keys
section: Identity and access
order: 350
description: Create API keys for one application resource without bypassing resource authorization.
tags: [identity, service-accounts, api-keys]
updated: 2026-12-27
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
| `resource_bound` | An API key at one app resource | Explicit grants to the key's account, and public grants |
| `agent`, `standalone` | An agent; `standalone` for accounts created before agents existed | Explicit grants to the agent |
| `code` | A service account, the account that Code runs as | Explicit grants to that account, and reading what is public |

Personal API keys use the `user_delegated` kind and resource API keys the
`resource_bound` kind. Agents are created by an administrator; see
[Agents](/en/docs/identity/service-accounts).

Do not combine the person's grants with the key's own grants.
See [Resource authorization](/en/docs/identity/authorization#limit-resource-bound-credentials)
for the complete binding, grant, and scope check.

## Create a resource API key

A resource API key gives an integration access to one application resource. The
key can also enter other applications that are open to all signed-in people. There
it gets only what is public or shared with its account.

Each create, list, and revoke route requires a user-backed actor with `admin`
permission on that resource.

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

Several keys can share the account. Each key scope can only lower the stable
grant. Creating or revoking a key does not reconcile the grant.

Before creating a key, load the selected account and verify its exact binding:

```ts
const account = await serviceAccounts.get({ id: serviceAccountId });

if (
  !account ||
  account.status !== "active" ||
  account.kind !== "resource_bound" ||
  account.appId !== "inventory" ||
  account.resourceType !== "item" ||
  account.resourceId !== item.id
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

List keys with resource filters:

```ts
const page = await serviceAccountCredentials.listOverview({
  pagination: { page: 1, perPage: 100 },
  filter: {
    serviceAccountKind: "resource_bound",
    credentialStatus: "active",
    appId: "inventory",
    resourceType: "item",
    resourceId: item.id,
  },
});
```

Map each credential's scopes to one `PermissionLevel` before returning it to
`ResourceApiKeys`. Use the highest recognized value: `admin`, then `write`,
then `read`, otherwise `none`.

Before revoking a credential, load its overview and verify that it belongs to
the requested resource. `revoke()` only checks the credential ID and current
status.

```ts
const credential = await serviceAccountCredentials.getOverview({
  id: credentialId,
});

if (
  !credential ||
  credential.serviceAccount.kind !== "resource_bound" ||
  credential.serviceAccount.appId !== "inventory" ||
  credential.serviceAccount.resourceType !== "item" ||
  credential.serviceAccount.resourceId !== item.id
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

Every request made with the key must match its exact `appId`, `resourceType`,
and `resourceId`. Resolve the service-account grant and cap it with the
credential scope. Scopes never create access.

Your application can also receive the key of a resource of another application,
because [app access](/en/docs/identity/app-access) does not depend on the
binding. Compare `appId` before you use `resourceId`, and require a person with
`auth.requireUser()` for personal data.

Use the canonical
[resource-credential authorization recipe](/en/docs/identity/authorization#limit-resource-bound-credentials)
in the service with a context created from the verified authority.

## Add the API-key UI

Use `ResourceApiKeys` in the resource's admin-only settings surface:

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
only the resource-bound entries that `ResourceApiKeys` manages:

```tsx
<PermissionEditor
  initialEntries={entries.filter((entry) => entry.serviceAccountKind !== "resource_bound")}
  grantAccess={grantAccess}
  updateAccess={updateAccess}
  revokeAccess={revokeAccess}
/>
```

Agents stay visible with their kind, because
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
