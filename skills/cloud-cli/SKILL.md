---
name: cloud-cli
description: Use the Cloud CLI (`cld`) to work with the content of a Cloud user from a terminal. Use this skill whenever an agent needs to use installed Cloud application commands, sign in or select a Cloud profile, choose safe CLI input/output, inspect Cloud API documentation, or complete Assistant, Contacts, Files, Grids, Mail, Notebooks, Pulse, Spaces, or Tools workflows.
---

# Cloud CLI

MUST, MUST NOT, SHOULD, and MAY have the meaning of RFC 2119. A sentence without one of these words states a fact.

## 1. Scope

- This skill owns the use of `cld` on an installed Cloud: sign-in, profiles, plugins, the command shape, and administration commands.
- The `cloud-dev` skill owns the contract for code that adds commands to `cld`.
- Each Cloud serves its own set of applications to each Cloud user.

## 2. Terms

- **Cloud user**: an end user of a running Cloud. The agent acts for the Cloud user of the selected profile. **administrator**: a Cloud user with the administrator role.
- **profile**: one stored sign-in to one Cloud.
- **module**: the commands of one application, `cld <module> …`. `<app>` in a command names the module of that application.
- **plugin**: the installable bundle that carries one module and its reference.
- **reference**: the Markdown documentation of one module, printed by `cld <module> reference`.

## 3. Command shape

All modules share one shape. The reference of a module is authoritative for its commands, JSON shapes, and content syntax.

- **Verbs**: `ls` lists. `show` or `stat` shows metadata. `cat` prints content. `add` or `write` creates. `set` or `edit` changes. `mv` moves or renames. `cp` copies. `rm` deletes.
- **Secondary resources**: a plural group with `list`, `add`, `update`, and `delete`, such as `comments list`.
- **Addresses**: an ID, `<container>:<path>` (container by ID or exact name), or a file path inside a local copy where the module keeps one.
- **Ambiguous name**: the command fails and lists every candidate as `path (id)`. `cld` guesses nothing.
- **Flags**: `--json` on every command. `--yes` for destructive or irreversible actions. `--from <file|->` for content. `--out <path>` for downloads.
- **Exit code `0`**: the command did everything.
- **Exit code `1`**: an error or a partial result, including `upstream_connection_closed`, `upstream_timeout`, and `gateway_resource_exhausted`.
- **Exit code `75`**: maintenance, or the application is unavailable.
- **Help**: `cld <app> help` and `cld <app> <command> --help` never run a command.

## 4. Start

1. Install the modules: `cld plugins install --all`, or `cld plugins install apps <module>` for the `apps` module and one more module. Without modules, `cld` has no application commands.
2. If `cld` reports no server or no sign-in, run `cld login --server <Cloud URL>` in the form that [Sign-in and profiles](references/sign-in.md) names for the machine. Then install the modules.
3. Run `cld apps list --json`. It lists the applications that the Cloud user can use. `--search <text>` narrows the list.
4. Run `cld <app> reference`, then `cld <app> help`, before an unfamiliar operation.

## 5. Rules for agents

- The agent MUST stay on the selected profile. It MAY pass `--profile <name>` only when the Cloud user names another Cloud.
- The agent MUST read content before it changes content.
- The agent MUST use the IDs that list or get commands return when a name is not unique. After an ambiguous name, it MUST retry with one listed ID.
- The agent MUST use `--json` when the next action depends on one complete response. It SHOULD use `--jsonl` on a list command to process items as a stream.
- The agent MUST share the `permalink` that resource objects carry. It MUST NOT build a Cloud URL.
- Before a write into an application, the agent MUST read the reference of that module. It MUST use only the syntax, commands, and flags that the reference lists.
- The agent MUST pass structured or multiline content through the file or stdin option of the command. A shell keeps `\n` inside quotes as two characters.
- Uploads such as `cld filesv2 put` and `cld notebooks attach` store bytes unchanged. The agent MUST create the file in its final format locally.
- The agent MUST ask the Cloud user for content that it does not have, such as names, figures, or dates. It MUST NOT invent data.
- The agent MUST NOT delete content, revoke access, or run another destructive action without an explicit request from the Cloud user.
- The agent MUST NOT ask for a password, a session cookie, or a token. On a machine without a browser, it MUST relay the printed code and URL to the Cloud user and MUST pass a `--ttl` that fits the task.
- After exit code `1`, the agent MUST check the outcome before it repeats a change. After exit code `75`, it MUST wait and retry.
- A profile that `cld admin agents create` wrote acts as that agent account. The agent MUST ask the Cloud user to grant missing access. It MUST NOT switch to the profile of the Cloud user.
- The agent MAY install a plugin that the Cloud serves when the task needs it.
- The agent MUST install or remove a package plugin (a path, a `.tgz`, or `npm:`) only when the Cloud user asks for that exact package or path.

## 6. Common tasks

| Task | Start with |
| --- | --- |
| Develop Code in local files, check permissions, test or submit a version | `cld code reference`, then `cld code help`. Preserve `baseVersionId`. Use CI credentials only for checks, tests, and pushes. |
| Write a note with callouts, tasks, tables, formulas, charts, or data | `cld notebooks reference markdown.md`, then `cld notebooks write "<notebook>:<path>" --from note.md` |
| Review, answer, or accept comments on the text of a note | `cld notebooks reference comments.md`, then `cld notebooks comments list <note> --state open`. The page discussion is `cld notebooks discussion`. |
| Put a spreadsheet or document (`.ods`, `.xlsx`, `.odt`, `.docx`) into Files | Build it locally with LibreOffice, or build `.xlsx` and `.docx` with Python. `cld filesv2 reference` shows both. Then `cld filesv2 put`. |
| Write or send mail | `cld mail reference compose.md` |
| Import rows from a CSV file into a table | No import command exists. Write each row as a JSON object keyed by field name with `cld grids records create` (`cld grids reference`). |
| Query Pulse measurements, configure alerts, or set up sources | `cld pulse reference`, then `cld pulse reference sql.md`, `cld pulse reference alerts.md`, or `cld pulse reference ingest.md`. One base per query. SQL alert writes need approval. |
| Set up the Assistant: Projects, knowledge, references, Skills, or memories | `cld assistant reference how-it-works.md` first, then `cld assistant reference` |

## 7. References

- Every plugin ships the reference of its module. `cld <module> reference <file>` prints a linked file. The agent SHOULD read a linked file only when the operation needs it.
- A missing module answers `run cld plugins install <name>`.
- [Sign-in and profiles](references/sign-in.md) covers every sign-in form, `--ttl`, profiles, fd0 storage, and agent profiles.
- [CLI plugins](references/plugins.md) covers how to list, install, update, and remove plugins, references, permalinks, and skill targets.
- [Administrator operations](references/administration.md) covers the administrator profile, diagnostics, maintenance mode, agent API keys, settings, secret input, AI models, and the approval of dangerous actions. The agent MUST read it before an administration command.
- `cld apps reference` and `cld account reference` cover the two modules that every Cloud serves.
- `cld capabilities reference` covers generic typed Queries and Actions. `cld api-docs reference` covers the live HTTP APIs.
- `cld admin reference`, `cld accounts reference`, `cld oauth reference`, and `cld ipa-hosts reference` cover administration.

## 8. Application access

- An application with configurable access offers `cld <app> access list|grant|set|revoke`. The agent MUST read `cld <app> reference` and `cld <app> access --help` first.
- The commands manage who can use the application. They take no resource argument, accept `--permission use|manage`, and require a management grant.
- After an uncertain write, the agent MUST read `access list` before it retries.
- An application with a fixed rule has no editable list. Every built-in application has a fixed rule.

## 9. Installed modules

`cld` rewrites this table after every plugin install, update, and removal. The columns are Profile (`*` for package plugins), Module, Version, Summary, and Start. The Start file is the entry of the reference for that module and profile.

<!-- cld:modules -->
No module is installed for any profile yet. `cld plugins install --all` installs the modules of the current profile's Cloud and fills this table.
<!-- /cld:modules -->
