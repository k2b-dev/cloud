# Access controls

Cloud provides three focused components for resource access:

- `PermissionEditor` edits direct grants;
- `EntitySearch` selects one principal;
- `ResourceApiKeys` manages resource-bound machine credentials.

The application owns the resource id, permission checks, and server mutations. Cloud identity remains authoritative for principals and credentials.

## Use the access components

Use `PermissionEditor` for a complete sharing surface. Use `EntitySearch` alone when a workflow needs to choose one user, group, service account, or audience without editing grants.

Use `ResourceApiKeys` for integrations that need machine access to one resource. Do not create or reveal credentials in `PermissionEditor`.

`ResourceApiKeys` renders one section with a [detail panel section](/en/ui/layout/detail-panel) heading: a key icon, the title, the description, and the Add button at the trailing edge. Below a settings group title it reads one level down. Placed directly in a `DetailPanel.Body`, it gets the panel's flat frame like every other section, so do not wrap it or add a heading of your own.

## Import

```tsx
import {
  PermissionEditor,
  ResourceApiKeys,
  type ResourceApiKey,
  type ResourceApiKeyPermissionOption,
} from "@k2b/cloud/access/ui";
import {
  EntitySearch,
  type EntitySearchPrincipal,
} from "@k2b/cloud/account/ui";
```

## Edit direct grants

Pass stored grants through `initialEntries`. Close over the current resource id in `grantAccess`, `updateAccess`, and `revokeAccess`.

The editor updates its local list only after a callback succeeds. `canEdit={false}` keeps the list read-only.

`allowedLevels` controls the offered permission levels and their labels. The first level is granted when a principal is added. The user can then change it from the entry row.

A level with a `scope` applies to a narrower part of the resource that the application defines, such as the conversations assigned to a person. It sits in the same menu as the whole-resource levels; give it a label that names the part and, when the label is not enough, a short `description`.

Service accounts and agents are included by default. Set `allowServiceAccounts={false}` only for a documented user-backed workflow. Public access remains opt-in through `allowPublic`.

The authenticated audience is labeled “All signed-in people” (“Alle
angemeldeten Personen”). It includes guests and credentials acting for a
person. Its description names the selected level and explains that agents
and service accounts need their own grant. The app-access editor also names
guests explicitly. Existing audience counts keep their counting contract.

Authorization still belongs in the service. Rendering an editor does not grant the current actor permission to change access.

## Select a principal

`EntitySearch` includes no principal kinds by default. Enable only the kinds the workflow accepts.

Users and groups can be limited by provider. Existing ids can be excluded. Real directory searches begin after two characters and use the Cloud accounts endpoint.

The accounts endpoint scopes discovery to the current account before applying
those component filters. Full user accounts can search the directory. Guest
accounts can find only themselves and their direct or recursively inherited
groups; group results do not reveal members. Anonymous callers and userless
service accounts cannot search identities.

The include and exclude props refine that server-authorized result. They are
presentation controls, not authorization boundaries.
Relationship-scoped account searches remain available only to full user
accounts.

`onSelect` receives a discriminated `EntitySearchPrincipal`.

## Manage resource API keys

Pass existing credentials through `initialKeys`. Implement `createKey` and `revokeKey` with the application service for the current resource.

`createKey` returns the stored credential and the plain token. The component shows the token once. It cannot recover it later.

Use `permissionOptions` to limit and explain the levels supported by the resource.

## Accessibility

Permission labels must describe capability, not color. Principal rows and destructive actions already use buttons; keep custom permission labels specific and short.

A group row's “Members” toggle is a disclosure button: `aria-expanded` reflects the list, `aria-controls` names it, and its accessible name adds the group name to the visible label. When “Show more” or “Try again” finishes, keyboard focus continues on the next page button, the completed list, or the retry button, and a failed load is announced as an alert.

The API-key creation flow must explain that the token is shown once.

## Runtime

These components are interactive and require browser code.

`PermissionEditor` and `EntitySearch` query Cloud identity in the browser. A group row in `PermissionEditor` also loads the first page of its members from Accounts, with the viewer's directory visibility, and shows the count and the list when the viewer expands it. API-key creation and revocation call the application callbacks. Server-side authorization must run again in every callback target.

## Example

```tsx
<PermissionEditor
  initialEntries={entries}
  allowPublic
  allowedLevels={[
    { level: "read", label: "View" },
    { level: "write", label: "Edit" },
    { level: "admin", label: "Manage" },
  ]}
  grantAccess={(principal, permission) =>
    access.grant(resourceId, principal, permission)
  }
  updateAccess={(accessId, permission) =>
    access.update(resourceId, accessId, permission)
  }
  revokeAccess={(accessId) =>
    access.revoke(resourceId, accessId)
  }
/>
```

For a dialog that saves permissions with other fields, callbacks may update a
local draft. `grantAccess` receives an optional third argument containing the
selected principal's `displayName`; keep it on the draft `AccessEntry` so newly
selected users and groups remain recognizable. It is presentation metadata,
not an authorization input. Commit the draft through the owning resource
service when the whole form is saved; cancelling must discard it.

## Code service accounts

To propose a grant in the shared access dialog, pass `pendingEntries` with
`{ principal, permission, scope?, display }`, using the exported
`PendingAccessEntry` type. Keep stored entries separate. The dialog seeds its
ordinary draft after loading and shows eligible proposals in the existing change
summary, preserving explicit stored denials. Opening, cancelling and discarding write nothing; only Save invokes
the owning application's callbacks. Both dialog versions share this behavior.
See [proposed grants](/en/docs/identity/authorization#start-with-proposed-grants)
for merging, retry and allowed-level rules.

A supplied `code` service account uses ordinary grant, update and revoke
callbacks. Carry `serviceAccountKind: "code"` in selected display metadata and
stored rows. The editor offers View and Edit for that row and draft, filters
out Manage, and explains that anyone editing the Code acts with this right.
The general directory does not discover these accounts by name. Target-scoped
identifier search belongs to the authorized identity lookup, not this control.

For a resource share, pass `target: { type, id }` to `openAccessDialog` or
`PermissionEditor`. The platform adds the service-account handle flow by
default. Core checks current Manage on the target and limits lookups; names never
find Code accounts. Read-only editors have no lookup controls. The target's
server supplies display names using its checked permission; see
[Code account handles](/en/docs/identity/code-service-account-handles).
