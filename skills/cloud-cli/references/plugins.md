# CLI plugins

`cld` itself only signs in, manages profiles and plugins, and updates. Every command of an application comes from a plugin.

| Source | Scope | Install |
| --- | --- | --- |
| Served plugin: every application of a Cloud serves one | The profile that installs it | `cld plugins install <name>` |
| Package plugin: a local path, a `.tgz`, or `npm:<package>` | Every profile | `cld plugins install <source>` |

- `cld` verifies the SHA-512 of every file and locks the installed version.
- A plugin runs inside `cld`, unsandboxed, with the Cloud credentials of the Cloud user.

## Inspect

```bash
cld plugins list --all --json
```

`cld plugins list` shows, per profile, the application, installed version, available version, status, and source of each plugin. It also refreshes the saved list of served modules.

| Status | Meaning |
| --- | --- |
| `available` | The Cloud serves the plugin. It is not installed. |
| `update available` | The Cloud serves another version. |
| `not served` | The Cloud does not serve an installed plugin. |
| `unknown` | The Cloud could not be reached. |
| `ok`, `shadowed` | A package plugin (profile `*`) that is active, or hidden by another command. |
| `incompatible` | A package directory in a format that `cld` refuses. The author packs it again. `cld plugins remove <id>` removes it. |
| `error` | A package record points to a missing store entry. A new install from its source repairs it. |

- The SHORT NAMES column shows aliases and shortcuts, with `(inactive)` for a conflict or a missing served list. JSON rows carry `alias`, `shortcuts`, and `inactive`.
- `cld help` lists the active modules of the current profile with their short names, such as `assistant (ai)`.
- The agent MUST use the full module name in commands that it runs or writes down.

## Install, update, and remove

```bash
cld plugins install mail
cld plugins install --all
cld plugins update
cld plugins update --all
cld plugins remove mail
```

- `update` covers every plugin of the current profile, or of the profile that `--profile` names. `update --all` covers every profile.
- A line `cld: <profile>: <reason>` means that only this profile failed. The other profiles update and the command exits with `1`.
- A `403` means that the operator allows plugins only for full accounts.
- After a failed profile or a `403`, the agent MUST tell the Cloud user the reason and MUST NOT retry.

## References and permalinks

```bash
cld mail reference
cld mail reference compose.md
```

- `reference` prints the entry page of an installed module. A file argument prints one linked file. An unknown file lists the available files.
- The same files are in this skill under `references/<module>/<version>/`.
- A `permalink` is an absolute `/open/<type>/~<encoded-id>` link on the server of the selected profile. The link needs the `~` prefix.
- A permalink opens the resource for everyone who can read it. Core checks access when the link is followed.

## Skill targets

```bash
cld skills list
cld skills add ~/.claude/skills
cld skills sync
```

- `cld` rewrites this skill in every target after each plugin change and each `cld update`.
- The agent MUST add a target only when the Cloud user asks for it.
- When `cld` reports that no skill target was chosen, the agent MUST tell the Cloud user. `cld skills sync --yes` writes the default `~/.agents/skills`. The agent MUST run it only after the Cloud user agrees.

## Package plugins

```bash
cld plugins install npm:@example/inventory-cli@1.4.0
cld plugins install ./inventory-cli-1.4.0.tgz
cld plugins install ./path/to/plugin-directory
cld plugins run inventory items list --json
cld plugins remove inventory
```

- `cld` prints the package, version, source, module name, and reference count and asks for confirmation. Without a terminal, it requires `--yes`.
- The agent MUST pass `--yes` only after the Cloud user confirmed these values.
- `cld plugins run <name> …` reaches a plugin also when a built-in command shadows it.
- A new install with `cld plugins install <source>` updates a package plugin.
- Plugins live in `~/.config/cloud/cld/plugins/`, or under `$XDG_CONFIG_HOME` when it is set.
