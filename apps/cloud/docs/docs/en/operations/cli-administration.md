---
title: Administer Cloud through the CLI
navTitle: CLI administration
section: Operations
order: 1166
description: Read administrator diagnostics, configure settings, and approve dangerous actions through cld.
tags: [cli, administration, security, operations]
updated: 2026-12-30
---

# Administer Cloud through the CLI

Use a person's normal `cld login` profile to administer Cloud. The default
OAuth scopes are `read write`. The person must currently have the administrator
role: Cloud checks it for each request, including forwarded app operations.
A program that uses that profile has the same authority as the person. OAuth clients
of a service account do not acquire the administrator role through scopes.
Another OAuth client that a person signs in to can read administration only
with `read` or `admin`; `openid profile email` alone does not open it.

When updating an installation that uses [Assistant in editors](/en/docs/ai/editors),
update both `cld` and its Assistant plugin, then restart the editor's Cloud
connection. The CLI host now distinguishes rejected or expired credentials
from temporary refresh and maintenance failures. Older hosts remain usable,
but their unclassified reconnect failures keep retrying until Stop.

## Read diagnostics

Core provides `GET /api/identity` for clients that need to know whose account
the current credential belongs to. This additive contract requires an updated Core;
older servers can return `404`, or `403 app_access_denied` for credentials
without Core access. It does not change existing login or permission
rules. See [Request identity](/en/docs/identity/authentication#read-your-current-identity).

```bash
cld admin diagnose --json
cld admin apps status pulse --json
cld admin settings status --env --json
cld admin capabilities executions list --query 'window=24h&limit=20' --json
cld admin telemetry browser --json
cld admin retention show --json
cld pulse admin policy get --json
```

NATS, Sync, app events, Core app status, environment status and Pulse admin
reads accept `read` or `admin` scope plus the current role. Sync dead-letter
OAuth reads redact payload previews, reasons and raw errors without explicit `admin`
scope. Schedule error text and metadata follow the same rule. Existing app and
resource restrictions remain. Read the selected module's reference before
using its commands: `cld admin reference` and `cld pulse reference`.

## Switch maintenance mode

`cld admin maintenance on|until|off|status` switches the whole Cloud into
maintenance and back; `on --quiesce` also lets background work in every app go
quiet, and `on --no-quiesce` resumes it while maintenance stays; see
[Maintenance mode](/en/docs/operations/maintenance-mode).
While it is on, other `cld` commands print one sentence and exit with code
`75`. `cld admin maintenance bypass` prints a personal link that shows you
the Cloud during the maintenance.

## Discover and configure settings

```bash
cld admin settings list --json
cld admin settings list --app gateway-ops --json
cld admin settings show gateway.nats_admin_access --app gateway-ops --json
cld admin settings set gateway.webhook_allowed_targets --app gateway-ops \
  --value '["monitoring.example"]' --yes
cld admin settings set gateway.nats_admin_access --app gateway-ops \
  --from ./private-access.json --yes
```

The inventory and `settings show` return type, presence and readability, never
stored, default or effective values. `--value` accepts non-secret JSON only.
Write a secret as a JSON string in a private file, or pass JSON on stdin with
`--from -`; never put it in an argument. Use `--replace-unreadable` only when
explicitly replacing the whole unreadable value.

Core settings include AI execution limits and network allowlists. For app
settings, select the owner with `--app`. Gateway Ops, Notebooks, Grids and
Chat use their owning setting APIs. Environment-backed app settings use the
authenticated owner process. Settings that require a custom write path use
the owner’s named command and its connection preflight. The former Assistant
Studio settings and administration commands have been retired. NATS server changes still discard saved broker
access; configure the matching access again afterward.

Use `admin settings apply --from <file|-> --yes` for a validated Core bulk
update, and `admin settings reset <key> --yes` to restore a default. The
`admin settings legacy list|delete` commands inspect and remove obsolete
entries. Connection checks use `admin settings test pdf|storage|freeipa --yes`;
`admin ai enrichment run --yes` starts enrichment. Checks and triggers have
effects and require confirmation. On success they print `ok: true`, a message
such as `Object written, read and deleted`, and the check's details; on failure
the command fails with the server's message.

Structured configuration uses named commands so the same validation and
side effects as the UI run:

| Area | Command group |
| --- | --- |
| Navigation | `admin rail show\|set` |
| Geo | `admin geo status\|usage`, `geo key set\|remove`, `geo budget set` |
| Log retention | `admin logs retention show\|set` |
| Weather | `admin weather config set\|reset` |
| Files | `filesv2 admin configuration get\|set\|reset` |
| Files machine storage and grants | `admin files machines list\|create`, `machines grants list\|grant\|revoke` |
| Contacts administration and recovery | `admin contacts list`, `contacts access list\|grant\|set\|revoke` |
| Spaces administration and recovery | `admin spaces list`, `spaces access list\|grant\|set\|revoke`, `spaces delete` |
| Chat health | `admin chat status` |
| Proxy Auth | `admin proxy-auth` |
| Pulse policy, limits and targets | `pulse admin` |

The new named JSON setters use `--from <file|-> --yes`; Assistant uses
`--input-file` or `--stdin` with `--yes`. Read `--help` for arguments and
`cld api-docs` for the owning API's input fields. Existing outgoing-mail,
AI model/quota, OAuth client, app key/domain and account commands continue
to use their documented input flags. Configuration changes are audited
without recording submitted secret values.

## Give an agent a manager again

Shared agents go on when people leave. If no person who can sign in has "Manage" at an agent any
more, directly or through a group, nobody can change it. An administrator then gives one person
"Manage":

```bash
cld admin agents list --unmanaged
cld admin agents add-manager <agent-id> --user <person> --yes
```

The list shows the name, the ID and the kind of each agent, and nothing of its chats,
instructions or grants. Somebody who is locked or has expired does not count as a manager.
`add-manager` works only while nobody manages the agent. Otherwise it answers that the agent
has managers and that one of them can add somebody. You can name yourself. Each use leaves the
entry `agent.manager.add` in the audit log, with the administrator, the person and the agent.

## Approve a dangerous action

Explicit `admin` scope is still required for app access repair, Sync recovery
and unredacted dead-letter content,
app-event mutations, Pulse store credentials/check/setup SQL, Pulse base
recovery and orphan deletion, Files machine provisioning/grants. These can change authority, recover or
delete work, contact privileged backends, or expose sensitive setup material.

For an authorized action, create a short-lived profile using browser or device
approval. Keep your usual profile for normal work:

```bash
cld login admin-step-up --server https://cloud.example --device --ttl 15m \
  --scope 'openid profile email offline_access read write admin'
cld --profile admin-step-up admin sync --help
cld logout admin-step-up
```

Approve the displayed code as the administrator. `--user` (Cloud Login)
refuses `admin` scope. Scope approval never replaces a current role or resource
permission, and actions still require their normal CLI confirmation.

## Upgrade note

After updating the Assistant CLI module, restart your editors. Terminal and
editor sessions now share local execution claims and undelivered results in
the OS user's state folder. Keep that folder when recovering a chat. An older
`cld` process running alongside the new version does not use these claims and
can still repeat a local call. See [Assistant in editors](/en/docs/ai/editors#continue-a-session)
for recovery limits and unknown outcomes.

Update Core, OAuth, Gateway Ops and the affected applications together, then
update the installed CLI modules with `cld plugins update --all`. Existing
normal logins retain their scopes and gain the corrected administrator read
and routine configuration behavior. OAuth's migration allows the first-party
Cloud CLI to request `admin` explicitly; it does not add it to default logins.
Custom OAuth clients keep their own approved scope ceiling.

Update scripts to pass `--yes` for domain add/set/check, Files configuration
set, Pulse store set/check/setup-sql, policy set, base limits and target changes,
and AI provider add/update. Use a file or stdin for provider secrets.
Secret inputs must never be copied into arguments.

Application authors must expose every administrator setting through a CLI
command using the owning service. The repository's `admin-cli-settings` check
guards declared settings, including custom setters; a new setting without
CLI coverage fails the gate.

## A Code write succeeds but the CLI rejects its response

If Code submission succeeds on the server but the CLI reports unknown response
fields, read the saved review or version state before repeating the write.
The current Core CLI and authoring API share their response schemas. Check
`cld plugins list --profile <profile>` and refresh the installed module with
`cld plugins update --profile <profile>`. Operators must serve the CLI bundle
built from the same application revision as the API; updating a local plugin
cannot repair an outdated bundle on the server. A failed client parse may
leave `code.json` at its previous base version even though the new version
was saved.
