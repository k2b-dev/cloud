# CLI plugins

The host handles authentication, profiles, plugins, skill targets, updates and help. Application commands come from plugins. Use the caller's `--profile NAME` before `plugins`.

| Source | Scope | Install |
| --- | --- | --- |
| Served module and reference | Installing profile | `cld plugins install NAME` |
| Package from a directory, `.tgz` or `npm:` | All profiles | `cld plugins install SOURCE` |

Plugins execute inside `cld` with access to credentials. Verify the source before installation.

## Inspect

`cld plugins list --json` shows one profile plus package plugins. `list --all` includes all profiles. Package plugins have a null profile in JSON and `*` in text.

| Status | Meaning |
| --- | --- |
| `available` | The Cloud serves the plugin. It is not installed. |
| `ok` | Installed and current, or a package with a stored bundle. |
| `update available` | The served version or digest differs, or the digest check did not complete. |
| `not served` | The installed module is absent from the returned list. |
| `unknown` | No served list was available. Check stderr. |
| `shadowed` | A built-in command takes precedence over a package plugin. |
| `incompatible` | A package directory in a format that `cld` refuses. Check for a served plugin of the same name before removal. |
| `error` | A package record points to a missing store entry. A new install from its source repairs it. |

Use full names. Short names can be inactive because of conflicts or a missing served list.

## Update

- `cld plugins update [NAME ...]` updates installed served plugins for one profile. `--all` spans all profiles even with `--profile`. Use it only for an explicitly requested update across profiles.
- Check every result. With `--all` other profiles can succeed after one fails. A failed result sets exit code `1`. A `not served` result alone does not.
- A `403` can indicate missing OAuth `read` scope, application access restrictions or a guest excluded by `cli.plugins.access`. Report the failure. Do not retry with another account.

## References and permalinks

- `cld <module> reference <file>` with an unknown file lists the available files.
- A resource `permalink` uses the path `/open/<type>/~<encoded-id>` on the selected server. Keep the `~` prefix.
- Share the returned URL unchanged. It grants no access. Missing or inaccessible destinations can return 404.

## Skill targets

- Inspect `cld skills list`. Add a directory only on request. For example, `cld skills add ~/.agents/skills` writes the `cloud-cli` folder there.
- Plugin changes and CLI updates can refresh configured targets. Check warnings. Run `cld skills sync` to refresh them explicitly.
- Report when no skill target was chosen. With the user's approval, `cld skills sync --yes` selects `~/.agents/skills` if no choice was recorded. After an explicit empty choice, use `skills add` with approval.

## Package plugins

- Install a trusted local directory, archive or pinned npm package. Check the package, version, source, module name and references. Without a terminal installation needs `--yes`. Pass it only after confirmation.
- Reinstall the approved source to update a package plugin. Resolve name conflicts before installation. Never remove another profile's plugin to free a name.
- `cld plugins run NAME ...` can reach a plugin hidden by a built-in command.
