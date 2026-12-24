# Cloud CLI

`cld` is the command line program for a [Cloud](../README.md) installation. People,
scripts, and coding agents use it to read and change what is in Cloud. It is part of
the [k2b monorepo](../../../README.md).

## Install

Install the standalone binary and, when prompted, the Cloud CLI agent skill from
any Cloud instance:

```bash
curl -fsSL https://cloud.example.com/cli | sh
cld login --server https://cloud.example.com
```

The installer places `cld` in `~/.local/bin`, verifies SHA-256 checksums, and
verifies their signature with Cosign 2.4.2 or newer when it is available. It
asks whether `cld` should write the `cloud-cli` agent skill to
`~/.agents/skills` and also to `~/.claude/skills` for Claude Code; `cld skills`
manages these targets later. The skill carries the references of every module
a profile has installed, per version, and `cld` rewrites it on every plugin
change and update. Run `cld update` to install the latest CLI release without
changing profiles or OAuth credentials.

Useful installer flags:

```bash
curl -fsSL https://cloud.example.com/cli | sh -s -- --yes
curl -fsSL https://cloud.example.com/cli | sh -s -- --no-skills
curl -fsSL https://cloud.example.com/cli | sh -s -- --claude-symlink
```

On a machine without a browser, such as a server reached over SSH, sign in
with a code instead. Open the printed URL on your laptop or phone, sign in,
and approve the code:

```bash
cld login --server https://cloud.example.com --device
```

To approve the sign-in on your phone instead, use `--user <username-or-email>`.
cld shows a code; compare it in Cloud Login and confirm:

```bash
cld login portal --server https://cloud.example.com --user alice --ttl 8h
```

`--ttl` ends any login after a duration such as `30m`, `8h`, or `2d` (a number
without a unit means seconds). Cloud may shorten it; cld prints the actual end,
and `cld auth status` shows it later. Without `--ttl`, a `--user` login lasts
the Cloud's session length, and browser and `--device` logins last 90 days.

In an SSH session or with `--no-open`, the normal `cld login` suggests
`--device`. Run `cld login --help` for all options.

Run it from the workspace without installing a binary:

```bash
bun run apps/cloud/cli/src/index.ts --server http://localhost:3000 --token cld_... notebooks ls
```

## Plugins

Every Cloud application serves its `cld` commands as a plugin, the built-in
ones included; `cld` itself has only `login`, `profile`, `plugins`, `update`,
and `help`. Each profile installs and locks the versions its Cloud serves:

```bash
cld plugins list
cld plugins install --all
cld plugins update --all
cld plugins remove inventory
cld notebooks reference
```

Package plugins install for every profile from a path, a `.tgz`, or
`npm:<package>`. Authors build them with
`bun run node_modules/@k2b/cloud/scripts/cli-pack.ts`. Both sources use the same
verified bundle with skill references and live in
`~/.config/cloud/cld/plugins/store/<digest>/`. Global package records are in
`plugins/packages.json`; old-format packages are refused.
`cld <module> reference [file]` works for every installed module. Package modules
appear with profile `*` in the skill table, which syncs after install and
removal. Both run unsandboxed with your Cloud credentials. See
[Application CLI modules](../docs/docs/en/platform/cli-modules.md) for
the manifest and the security model.

## Profiles

Profiles live in `~/.config/cloud/cld/config.json` by default. The directory is
written with `0700` and the config file with `0600`.
OAuth credentials stay bound to the profile's Cloud server. To move a profile
to another server, run `cld login <profile> --server <url>` instead of
overriding `--server` or `CLD_SERVER` on an existing OAuth profile.
Interactive login always uses Cloud's protected first-party `cloud-cli` OAuth
client. Dynamic registration is reserved for external clients that Cloud does
not know in advance.
The server value must be an `https://` origin without credentials, a path,
query parameters, or a fragment. Local development may use `http://` only on
the exact `localhost`, `127.0.0.1`, or `::1` loopback hosts.
Re-login replaces and remotely revokes the previous refresh grant. `cld
logout` revokes the current grant and removes its local or fd0-backed refresh
token reference. `cld profile rm <name>` signs a profile out the same way,
deletes it with its plugin lock and rewrites the agent skill. Published plugin
bundles remain in the shared store so other config files can still use them. It asks first (or needs `--yes` without a
terminal) and refuses the current profile while other profiles exist.

```bash
bun run apps/cloud/cli/src/index.ts profile set \
  --server http://localhost:3000 \
  --token cld_...

bun run apps/cloud/cli/src/index.ts notebooks ls
```

Token lookup order:

1. `--token`
2. `CLD_TOKEN`
3. `--token-file`
4. `--fd0`
5. `--token-command`
6. the selected profile's token provider

fd0 example:

```bash
bun run apps/cloud/cli/src/index.ts profile set local \
  --server http://localhost:3000 \
  --fd0 cloud-local-token \
  --fd0-scope example
```

## Notebooks

After `cld plugins install notebooks` for the profile:

```bash
bun run apps/cloud/cli/src/index.ts notebooks ls
bun run apps/cloud/cli/src/index.ts notebooks tree <notebook>
bun run apps/cloud/cli/src/index.ts notebooks search "query" --notebook <notebook>
bun run apps/cloud/cli/src/index.ts notebooks cat <notebook>:<path> --numbered
bun run apps/cloud/cli/src/index.ts notebooks edit <notebook>:<path> --dry-run --insert-after-line 1 --content "New line"
bun run apps/cloud/cli/src/index.ts notebooks pull <notebook> ./mirror
```
