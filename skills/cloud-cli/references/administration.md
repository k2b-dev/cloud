# Administrator operations

- The agent MUST use the `cld login` profile of the selected administrator. The default `read write` scopes cover diagnostics and routine settings.
- Cloud checks the administrator role on every request. Scopes never make a standalone OAuth client an administrator.
- Resource permissions still apply. Diagnostics need no separate grant.
- The agent MUST read `cld admin reference` first. `cld admin diagnose --json` is the first diagnostic.

## Maintenance mode

| Command | Effect |
| --- | --- |
| `cld admin maintenance on [--message <text>] [--until <HH:MM\|ISO>] [--quiesce\|--no-quiesce]` | Switches the whole Cloud into maintenance. |
| `cld admin maintenance until <time>` | Sets the planned end. |
| `cld admin maintenance off` | Ends maintenance and resumes background work. |
| `cld admin maintenance status` | Shows the state. |
| `cld admin maintenance bypass` | Prints a personal link for the administrator who runs it. |

- The agent MUST ask the administrator before it switches maintenance on. Every other Cloud user then sees only the maintenance page.
- `--quiesce` also stops background work in every application. Before a migration or a backup, the agent MUST poll `status --json` until `quiet.quiet` equals `quiet.total`.
- While maintenance is on, every other command exits with code `75` and names the reason. Code `75` with "restarting or unavailable" means that one application is starting.
- The bypass link lets its administrator see the Cloud during maintenance. The agent MUST give it only to that administrator and MUST NOT paste it into chats, issues, or logs.

## Agent API keys

```bash
cld admin agents keys create "Release agent" --name automation
cld admin agents keys create "Release agent" --name models --models --expires <ISO time>
cld admin agents keys list "Release agent"
cld admin agents keys revoke "Release agent" <key-id> --yes
```

- The agent account is named by its ID or its exact name.
- Creation prints the token once. The agent MUST store stdout securely.
- A full key acts as its account. No scope flags exist. `--models` limits a key to AI models.
- `list` shows metadata and the access `full`, `models`, or `legacy, limited`. A `legacy, limited` key keeps its limits. A new key and a revocation replace it. `--page` and `--per-page` page the list.
- An OAuth client from `cld admin agents create` includes the `admin` scope.

## Settings and secrets

```bash
cld admin settings list --app gateway-ops --json
cld admin settings show gateway.nats_admin_access --app gateway-ops --json
cld admin settings set gateway.webhook_allowed_targets --app gateway-ops \
  --value '["monitoring.example"]' --yes
cld admin settings set gateway.nats_admin_access --app gateway-ops \
  --from ./private-access.json --yes
```

- `list` and `show` print types and presence, never values.
- `--value` accepts non-secret JSON. A secret setting requires JSON in a private file or on stdin (`--from -`). The agent MUST NOT put a secret in an argument.
- The agent MUST confirm the exact key and its owner before `--yes`.
- The agent MUST use `--replace-unreadable` only for an approved replacement of the whole value.
- A change of the NATS servers discards the stored broker access.
- Where a structured command exists, the agent MUST use it: `admin rail` (navigation), `admin geo`, `admin ai projects`, `admin logs retention`, `admin weather config`, `filesv2 admin configuration`, `admin proxy-auth`, and `pulse admin`. A named JSON setter takes `--from <file|->` and `--yes`.
- Outgoing mail, AI, OAuth, application keys, application domains, accounts, and network settings have their own flags. The agent MUST read the command help and the reference before a write.

## AI models

- The commands are `cld admin ai providers list|show|add|update|delete|test|key|models`, `cld admin ai models list|show|add|update|delete`, `cld admin ai variants add|update|delete`, `cld admin ai classes show`, and `cld admin ai classes set <slot> <variant-id|none>`.
- The slots are `fast`, `balanced`, `thorough`, `maximum`, `vision`, and `audio`.
- Every mutation requires `--yes`. JSON passes through `--input-file` or stdin. Keys pass through `--key-file`.
- The agent MUST read the current revision before a change. HTTP `409` means that the agent MUST reconcile with the current object.
- Delete JSON MUST include `revision`, the assignment replacements, `retarget`, and `retargetTo`.
- The agent MUST inspect usage first and MUST preserve data boundaries.
- The `--model` option of an Assistant project accepts a class or a variant ID.

## Explicit approval for dangerous actions

These actions need the `admin` scope: application access repair, unredacted Sync payload or error content and Sync recovery, app-event mutations, Pulse store backend operations, Pulse base recovery and deletion, and Files machine provisioning and grants.

```bash
cld login admin-step-up --server https://cloud.example --device --ttl 15m \
  --scope 'openid profile email offline_access read write admin'
cld --profile admin-step-up admin sync --help
cld logout admin-step-up
```

- The agent MUST get the `admin` scope only for an action that the administrator authorized.
- The agent MUST relay the printed code and the approval URL. The administrator approves in their own browser. `--user` cannot issue `admin`.
- The agent MUST select the temporary profile explicitly for the approved action, MUST keep the normal `--yes` confirmation, and MUST log out the profile after the action.
