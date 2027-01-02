---
name: cloud-cli
description: Use cld to operate an installed Cloud. Select a profile, sign in, inspect plugins, read API and command references, work with application data or administer Cloud.
---

# Cloud CLI

## 1. Scope

Use this skill for installed commands. Use `cloud-dev` to implement a module. Each plugin supplies a module and its Markdown reference. One application can serve several modules.

## 2. Choose the caller

- Use the intended profile explicitly. The examples below abbreviate `cld --profile NAME` to `cld` for module commands. Put the caller's flag before the module. A later `--profile` can name a destination.
- Start with `cld profile list` and `cld --profile NAME auth status --json`. Check the server, credential kind and expiry. This reads local configuration only.
- Check for unintended `CLD_CONFIG`, `CLD_SERVER` or `CLD_TOKEN` overrides without printing secrets. A token override can change the caller even with an explicit profile.
- For a person, `cld account whoami --json` reads the user account. To verify the actual actor, including a service account, use an authenticated client for `GET /api/identity`. Check `kind`, `id` and, for service accounts, `serviceAccountOwner` and `serviceAccountAccess`.
- Never infer authority from a profile name or a decoded token. If identity matters and cannot be verified, stop before writing. Ask for missing access on the intended account. Never switch profiles to bypass a denial.
- For a missing personal login, follow [Sign-in and profiles](references/sign-in.md). Use `cld login NAME --server URL --no-plugins` with the appropriate sign-in option. Never replace the credential of a service account with a personal login.

## 3. Find the command

- Inspect `cld plugins list --json`. Check the profile, source and status. Install only a needed, trusted, available module with `cld plugins install MODULE`. Package plugins run across profiles. Follow [CLI plugins](references/plugins.md) for conflicts, updates and skill targets.
- Use `cld apps list --json` for accessible applications. Narrow with `--search TEXT`. Installed plugins and accessible applications can differ.
- Before a write or an unfamiliar operation read `cld MODULE reference`, `cld MODULE help` and `cld MODULE COMMAND --help`. Use the full module name. Read linked files with `cld MODULE reference FILE`.
- Look up exact verbs, addresses and flags. Some modules use `ls`, others `list`. Only use container paths or mirror files where documented. Use returned IDs for ambiguous names. Ask before a write if the target remains unclear.

## 4. Read and write safely

- Read the current object before editing. Check for an existing destination before creating. Use the current hash or revision where available. On conflict, reread and reconcile.
- Use `--json` for a complete structured result. Use `--jsonl` for streams where supported. Check stderr and the exit code. Follow pagination before claiming a complete list.
- Share the returned `permalink` when present. Never construct resource URLs.
- Use the command's file or stdin option for multiline or structured content. Prepare uploads in their final format. Never invent missing values.
- Get explicit authorization for destructive changes and access revocation. Check the command's confirmation flags. Some writes run without `--yes`.
- Never ask for a password, cookie or token. Relay only the login URL and code or the Cloud Login comparison code to the intended person.
- Install or remove a package plugin only on explicit request for that package or source.

## 5. Check the outcome

- Exit `0` means the command reported success. Check individual results and warnings. For example, login can succeed even if plugin installation fails.
- Exit `1` can mean failure or partial success. An interrupted connection or timeout leaves the outcome uncertain.
- Exit `75` means one request received a recognized gateway `maintenance` or `app_unavailable` response. Earlier writes in the same command may already have succeeded. Wait, inspect their outcome before repeating a write and bound retries. After any uncertain write, reconcile the state first. A failed follow-up read does not undo a successful change.

## 6. Common tasks

| Task | Read first |
| --- | --- |
| Write a note | `cld notebooks reference markdown.md`. Check the destination with `cld notebooks stat NOTE`. For edits read `cld notebooks cat NOTE --json`. Use `--if-content-hash` for replacement or `--if-block-hash` for a block edit. |
| Review, answer, or accept comments on the text of a note | `cld notebooks reference comments.md` |
| Write or send mail | `cld mail reference compose.md` |
| Replace a file | `cld filesv2 reference`. Read `cld filesv2 stat REMOTE` and use `cld filesv2 put LOCAL REMOTE --replace --expected-revision REV`. |
| Import CSV rows | `cld grids reference`. Convert each row to JSON for `cld grids records create BASE TABLE --body-file FILE`. |
| Query Pulse measurements, configure alerts, or set up sources | `cld pulse reference`, then `cld pulse reference sql.md`, `cld pulse reference alerts.md`, or `cld pulse reference ingest.md` |
| Give a program access to one object, such as a contact book, or replace its API key | `cld service-accounts reference`. Use `--out FILE` so the key never appears in the output. |
| Configure Assistant projects, knowledge, Skills or memories | `cld assistant reference how-it-works.md` and `cld assistant reference` |

## 7. References

- Read [Administrator operations](references/administration.md) before administration. Check the owning module's reference, including `accounts`, `oauth` or `ipa-hosts` where applicable.
- Core declares `account`, `admin`, `apps`, `capabilities`, `code`, `events` and `service-accounts`. Use `capabilities` for generic Queries and Actions and `api-docs` for live API documentation where available.

## 8. Application access

- Check whether `access` manages application admission or grants on a resource. Fixed application rules have no editable list.
- Where the module exposes application access, use `access list` without a resource argument. Listing and changing grants require management rights. `access search-principals QUERY` uses the caller's directory access and returns only visible principals.
- `access grant` and `access set` take `--permission use` or `--permission manage`. For revocation use `access revoke --access-id ID --yes` after checking the entry.
- `--service-account NAME_OR_ID` on `access grant` and `access set` finds the caller's own service accounts too. Only the person who owns an account can add it, only where access was shared with them so that they manage it, and it never gets the right to manage. Everybody else gets one refusal that does not say whether the account exists. An account that acts with all rights of its person gets no entry.
- `access list` shows the owner of such an account (`serviceAccountOwnerName` in JSON) to whoever manages the access. `(paused)`, or `atRest: true` in JSON, means that the entry gives nothing now, because the owner no longer manages access there. If the owner manages it another way now, `access set --access-id ID` by the owner makes the entry count again; for somebody else it changes only the level.
- `access list` leaves out service accounts that belong to an object or an app and says how many. They can have access too, also from another object. `--include-service-accounts` shows them; JSON always has all.

## 9. Installed modules

Configured skill targets receive this table on sync. Profile `*` marks a package plugin. The Start column gives the reference path. Check the live plugin list if sync failed.

<!-- cld:modules -->
No module is installed for any profile yet. `cld plugins install --all` installs the modules of the current profile's Cloud and fills this table.
<!-- /cld:modules -->
