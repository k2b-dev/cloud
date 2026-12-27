# Accounts CLI

## What Accounts is

Accounts is the shared identity and access app for Cloud users, groups, account requests, service accounts, notification batches, and audit history.

Use `cld accounts` for account and group administration. The commands available to the signed-in user depend on their Cloud roles; group managers can use the group operations they are allowed to manage.

## Users

```bash
cld accounts users list --search "ada" --json
cld accounts users list --role admin --login older-90d --sort login.asc
cld accounts users get ada.lovelace --json
cld accounts users create --provider local --email ada@example.org --given-name Ada --sn Lovelace --profile user
cld accounts users update ada.lovelace --display-name "Ada Lovelace"
```

`--email` is required for FreeIPA and guest accounts. A local full account may
omit it, and `users update --remove-email` may remove it, only while the
installation allows local accounts without email; otherwise the server rejects
the request. `users login-token` works for every local account, with or without
email, except the emergency `admin` account, which uses `ADMIN_LOGIN_TOKEN`.
`users send-login-link` needs a stored email address.

Local and FreeIPA accounts follow different rules. Stored admin access can only be changed for local full accounts:

```bash
cld accounts users set-admin ada.lovelace --enabled --yes
```

The command rejects FreeIPA and guest accounts. Manage FreeIPA administrator membership through its groups instead. Read the specific command help before changing provider, profile, expiry, passwords, or deleting an account.

## Sign-in devices

Administrators can list the devices that approve a user's app sign-ins and revoke a lost one:

```bash
cld accounts users devices list ada.lovelace --json
cld accounts users devices revoke ada.lovelace <device-id> --yes
```

The list shows active devices only. Revocation stops the device from approving sign-ins, leaves existing sessions signed in, and succeeds again for an already revoked device. The user is notified once, when Cloud can reach them. Any account-wide sign-out also revokes all of the user's devices, for example a provider change, demotion to a guest, FreeIPA synchronization, or a FreeIPA password reset from the sign-in page. `users reset-password` does not sign the user out and leaves their devices active; revoke a lost device explicitly. See [What revocation ends](/en/docs/operations/app-approval#what-revocation-ends).

## Devices in the Cloud app

The Cloud app is a preview and not released yet. Administrators can list the devices a user paired with it and remove a lost one:

```bash
cld accounts users app-devices list ada.lovelace --json
cld accounts users app-devices remove ada.lovelace <device-id> --yes
```

The list shows active devices only, with platform, pairing time and last use. Removal ends the device's app sessions at once; web sessions and sign-in devices stay as they are. Removing an already removed device succeeds again with `revoked: false`. Both commands need the administrator role. See [Remove an app device for someone](/en/docs/accounts/devices#remove-an-app-device-for-someone).

## Linux identities

These commands require an administrator. Global configuration and paginated
preview live under `cld admin linux`; inspect those before preparing accounts.

```bash
cld accounts users linux get alice --json
cld accounts users linux prepare alice --yes
cld accounts users linux update alice --home /home/alice --shell /bin/bash --yes
cld accounts groups make-posix team --yes
```

Only local full accounts can be prepared. Home and shell updates require both
paths and do not move files or renumber IDs. Group preparation uses the group's
provider: the reserved Cloud range for local groups, the existing FreeIPA
operation for IPA groups. This prepares identity metadata, not computer login,
sudo or shared storage. There is no implicit bulk backfill.

## Groups and requests

```bash
cld accounts groups list --search "Editors" --json
cld accounts groups create "Editors" --provider ipa --description "Content editors"
cld accounts groups members add "Editors" --user ada.lovelace --yes
cld accounts groups managers add "Editors" --user ada.lovelace --yes
cld accounts requests list --scope open --json
```

Group members and managers can be users or groups. A local group's members can also be active agents. Add or remove one by exact name or ID:

```bash
cld accounts groups members add "Local editors" --service-account "Publishing agent" --yes
cld accounts groups members list "Local editors" --type service_account --recursive
cld accounts groups members remove "Local editors" --service-account "Publishing agent" --yes
```

Machine members inherit resource grants through local parent groups, within their credential scopes. Membership creates no Linux or IPA identity and grants no installation role. IPA groups retain directory membership rules. Group management still requires a full user account with the appropriate manager or administrator authority.

Administrators see which groups contain a group, and which groups it contains, in levels around it:

```bash
cld accounts groups relations "Editors" --depth 3
cld accounts groups relations "Editors" --managers --all --json
```

Each level lists 10 groups unless `--all` is set; the next level continues only from the groups listed. A row marked `closes` leads back into a cycle; `already shown` is a group listed earlier. `--managers` adds which groups the starting group manages, which manage it, and a management cycle through it. Without a group, the command starts at the group with the most direct relations. Relations show group names and member counts, never member names; personal Linux groups are left out. Above 20,000 edges of one kind the command warns that cycles were checked only in part.

Resolve a group and principal first, because these changes affect access recursively. Denying a request and deleting a group both require explicit confirmation.

`groups list` excludes personal Linux groups, including JSON exports. The `--include-personal` switch is no longer supported, and exact group references do not resolve them. Inspect a user's primary GID with `users linux get <user> --json`. Use ordinary team groups for group-based integrations.

## Audit events and API keys

```bash
cld accounts audit list --days 30 --search "ada" --json
cld accounts service-accounts list --status active --json
cld accounts service-accounts list --kind agent --json
cld accounts service-accounts revoke <credential-id> --yes
```

Use audit events to understand a prior change before making a corrective one. When an API key, an agent or Code made a change, `actor.label` says so, such as `anna via Backup script`, and `actor.account` has the ID of that account. An entry without `actor.account` is older or was not made by a request. Revoke an API key only after confirming the exact credential ID and its owner. `--kind` takes the technical names: `user_delegated` for personal API keys, `resource_bound` for API keys at a resource, and `agent` or `standalone` for agents. The list shows API keys only, so an agent that uses just its OAuth client appears through `cld admin agents ls`.

## Complete command catalogue

Run `cld accounts <command> --help` for flags and argument order.

| Area | Commands |
| --- | --- |
| Users | `users list`, `users get`, `users create`, `users update`, `users set-admin`, `users set-profile`, `users set-provider`, `users demote-to-guest`, `users set-expiry`, `users reset-password`, `users login-token`, `users send-login-link`, `users delete` |
| User avatars | `users avatar get`, `users avatar set`, `users avatar remove` |
| Sign-in devices | `users devices list`, `users devices revoke` |
| Devices in the Cloud app | `users app-devices list`, `users app-devices remove` |
| Linux identities | `users linux get`, `users linux prepare`, `users linux update` |
| Groups | `groups list`, `groups get`, `groups create`, `groups update`, `groups make-posix`, `groups delete` |
| Group members | `groups members list`, `groups members add`, `groups members remove` |
| Group managers | `groups managers list`, `groups managers add`, `groups managers remove` |
| Account requests | `requests list`, `requests get`, `requests deny` |
| Audit | `audit list` |
| API keys | `service-accounts list`, `service-accounts revoke` |
