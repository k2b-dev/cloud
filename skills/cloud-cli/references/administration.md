# Administrator operations

Use `cld --profile NAME` for the approved administrator. Commands below omit the caller flag for brevity. Read `cld admin reference` and the command's `--help`. Start diagnostics with `cld admin diagnose --json`.

The default login includes `read` and `write` for routine diagnostics and settings. Cloud checks the current administrator role. OAuth scopes alone cannot give a service account that role.

## Maintenance mode

- Get explicit authorization before `cld admin maintenance on`. It affects the whole installation. `--until` announces a planned end. End maintenance explicitly with `cld admin maintenance off`.
- For work requiring a quiet installation use `on --quiesce`. Poll `cld admin maintenance status --json` with a deadline. Verify `active`, `quiesce` and `quiet.quiet === quiet.total` for the expected applications. Stop if reports are missing.
- `on --no-quiesce` resumes background work while maintenance stays active. Token renewal and maintenance commands remain available. Blocked application requests can cause exit `75`.
- Treat the personal link from `cld admin maintenance bypass` as a secret. Deliver only to the requesting administrator through an approved private channel. Never paste it into chat, issues or logs.

## Service accounts and API keys

- `cld --profile ADMIN admin service-accounts create NAME --profile DESTINATION --yes` creates an account of the organization and stores its client credentials. Confirm the name and destination first. Check `cld profile list` for conflicts. Use a fresh destination.
- The client requests `admin` scope. Grant resource access separately. If provisioning fails, check `cld admin service-accounts list --json` before retrying.
- `cld admin service-accounts keys create ACCOUNT --name NAME` prints a token once. Route stdout to approved secret storage. The key has no scopes: it can do what the grants of its account allow.
- `cld admin service-accounts keys list --json` lists every API key with its account and owner. Name an account to see only its keys. Confirm the owner before `keys revoke ACCOUNT KEY_ID --yes`.
- `disable ACCOUNT --yes` stops every key, secret and token of the account at once. For an account of a person or an object, pass the ID. It refuses the account with which an app signs in (use `cld admin app-credentials disable APP --yes`) and an account of Code (stop the Code under **Administration → Code**). `enable` brings back no revoked or expired key. An account that waits for its app cannot be enabled by hand. If its object is gone or in the trash, its app deletes it after the update.

## Agents that nobody manages

- `cld admin agents list --unmanaged --json` lists the shared agents at which no person who can sign in has "Manage". It shows `id`, `name` and `kind`, and nothing of their content.
- `cld admin agents add-manager AGENT_ID --user PERSON --yes` gives one person "Manage". Get explicit authorization that names the agent and the person. The audit log keeps every use.
- HTTP 409 means that somebody manages the agent. Ask one of its managers to add the person. There is no way around it for an administrator.

## Settings and secrets

- Inspect `cld admin settings list` and `cld admin settings show KEY` for types and presence. They omit values. Use `--app ID` for application settings. Omit it for the platform catalog.
- Use the owning structured command where available. Otherwise, `cld admin settings set KEY` replaces the whole value. Confirm the owner and key before `--yes`.
- Use `--value` only for non-secret JSON. Pass secret JSON with `--from FILE` from a private file or `--from -` from stdin. Never put secrets in arguments.
- Use `--replace-unreadable` only for an approved replacement of the entire unreadable value.
- Changing `gateway.nats_admin_servers` clears `gateway.nats_admin_access`. Confirm that matching system-account access can be configured again before changing the server list. Restore that access afterward.

## AI models

- The command groups are `cld admin ai providers`, `models`, `variants`, and `classes`.
- Inspect slots with `cld admin ai classes show`. Assign one with `cld admin ai classes set SLOT VARIANT_ID --yes`. Use `none` to clear it.
- Changes in these groups require `--yes`. Use `--input-file` or `--stdin` for JSON and `--key-file` or `--stdin` for provider keys.
- Read the current revision before editing. Reconcile HTTP 409 with the current object.
- Inspect usage before deletion. Include `revision`, `replacements`, `retarget` and `retargetTo` in the delete document.

## Elevated profile for dangerous actions

Some operations require explicit `admin` scope, including Sync recovery and application access repair. Obtain it only for the authorized operation.

1. Record the selected profile marked `*` in `cld profile list`. Choose an unused name for the temporary login. Substitute the approved server URL and profile names below.
2. Run `cld login TEMP --server URL --device --ttl 15m --no-plugins --scope 'openid profile email offline_access read write admin'`. Login selects the new profile.
3. Check `cld --profile TEMP plugins list`. Verify the Cloud serves the required module. For Sync, run `cld --profile TEMP plugins install admin` and `cld --profile TEMP admin sync --help`. Stop on conflicts or failure. Leave package plugins alone.
4. Use `cld --profile TEMP` for the approved operation with its normal confirmation flags.
5. After login always clean up, including on failure. Run `cld logout --profile TEMP` and `cld profile use PREVIOUS`. Check revocation warnings. Never use `cld logout TEMP`. A positional name is ignored.
