# Administrator operations

- The agent MUST use the `cld login` profile of the selected administrator. The default `read write` scopes cover diagnostics and routine settings.
- Cloud checks the administrator role on every request. Scopes never make a standalone OAuth client an administrator.
- The agent MUST read `cld admin reference` before an administration command. `cld admin <command> --help` lists the flags.
- `cld admin diagnose --json` is the first diagnostic.

## Maintenance mode

- The agent MUST ask the administrator before `cld admin maintenance on`. Every other Cloud user then sees only the maintenance page.
- `--quiesce` also stops background work in every application. Before a migration or a backup, the agent MUST poll `cld admin maintenance status --json` until `quiet.quiet` equals `quiet.total`.
- While maintenance is on, a command that calls an application exits with code `75`. Local commands, token renewal, and the `cld admin maintenance` commands stay available.
- `cld admin maintenance bypass` prints a personal link for the administrator who runs it. The agent MUST give it only to that administrator and MUST NOT paste it into chats, issues, or logs.

## Agent accounts and API keys

- `cld --profile <administrator> admin agents create <name> --profile <destination> --yes` creates an agent account. The `--profile` before `admin` selects the caller. The `--profile` after `create` names the local profile that receives the client credentials.
- The agent MUST run this command only after the administrator approved the name and the destination profile.
- The OAuth client of an agent account includes the `admin` scope.
- `cld admin agents keys create` prints the token once. The agent MUST store stdout securely.
- A full key acts as its account. No scope flags exist. `--models` limits a key to AI models.

## Settings and secrets

- `cld admin settings list` and `show` print types and presence, never values.
- `set --value` accepts non-secret JSON. A secret setting requires JSON in a private file (`--from <file>`) or on stdin (`--from -`). The agent MUST NOT put a secret in an argument.
- The agent MUST confirm the exact key and its owning application (`--app`) before `--yes`.
- The agent MUST use `--replace-unreadable` only for an approved replacement of the whole value.
- A change of the NATS servers discards the stored broker access.
- Where `cld admin reference` lists a structured command for a setting, the agent MUST use that command and MUST read its help before a write.

## AI models

- The command groups are `cld admin ai providers`, `models`, `variants`, and `classes`.
- `cld admin ai classes show` lists the slots and their variants. `cld admin ai classes set <slot> <variant-id|none>` assigns one variant.
- Every mutation requires `--yes`. JSON passes through `--input-file` or stdin. Keys pass through `--key-file`.
- The agent MUST read the current revision before a change. After HTTP `409`, the agent MUST reconcile with the current object.
- A delete document MUST include `revision`, the assignment replacements, `retarget`, and `retargetTo`. The agent MUST inspect usage first.

## Elevated profile for dangerous actions

Some actions need the `admin` scope, such as Sync recovery and application access repair. `cld admin reference` names them.

```bash
cld profile list
cld login step-up-1 --server https://cloud.example --device --ttl 15m \
  --scope 'openid profile email offline_access read write admin'
cld --profile step-up-1 plugins list
cld --profile step-up-1 plugins install admin
cld --profile step-up-1 admin sync --help
cld logout --profile step-up-1
cld profile use <previous profile>
```

- The agent MUST get the `admin` scope only for an action that the administrator authorized.
- The agent MUST first note the selected profile, which `cld profile list` marks with `*`. `cld login` makes the new profile the selected profile.
- The agent MUST use a profile name that `cld profile list` does not show.
- The agent MUST verify the Cloud-served `admin` module of the profile before use. After a conflict or a failed install, it MUST stop and clean up. It MUST NOT remove a package plugin.
- The agent MUST pass `--profile <name>` for the approved action and MUST keep the normal `--yes` confirmation.
- After the action, also after a failure, the agent MUST run `cld logout --profile <name>` and then `cld profile use <previous profile>`.
- `cld logout <name>` ignores the name and signs out the selected profile. The agent MUST NOT use that form.
