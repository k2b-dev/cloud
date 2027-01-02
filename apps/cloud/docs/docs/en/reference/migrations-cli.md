---
title: CLI migrations
navTitle: CLI migrations
section: Reference
order: 1256
description: Apply the cli migrations required by the deployed release.
tags: [deprecations, migrations, compatibility]
updated: 2026-12-28
---

# CLI migrations

Continue from [Deprecations and migrations](/en/docs/reference/deprecations-and-migrations).

## Mail replies from capabilities and the CLI quote the original message

`mail.draft.create`, `cld mail reply`, and `cld mail draft create` now quote the
message a reply or reply all answers after the signature, as Mail's composer
does. Before, they quoted only on request. An explicit choice still wins:
`quoteSource: null` or `--no-quote` leaves the original out. A body that quotes
on its own (a Markdown `>` line or an HTML blockquote outside code blocks)
keeps the whole original out. An original without text, or one the person
cannot read, adds nothing. Capabilities date the quote in the installation's
time zone (`app.timezone`, UTC without one), the CLI in the local time zone.
The REST API keeps its default of no quote.

If an integration pastes the original into the body in another form, such as
an `-----Original Message-----` block, pass `quoteSource: null` or
`--no-quote`, or the history goes along twice. A retried create with an
idempotency key from before this change, or with another locale, now carries a
quote and answers with an idempotency conflict; use a new key. Very long
originals can fail at send with `tooLarge`, as they already do in the composer.

## Pulse requires ClickHouse and starts empty

Pulse now needs an operator-provided ClickHouse data store. Measurements go to
one database per base; Postgres keeps control data. This update **deletes all
existing Pulse data without confirmation**: bases, members and access entries,
sources, source tokens, measurements, dashboards, and saved queries. There is
no migration of that data. Other Cloud apps keep their data.

The query DSL, dashboard DSL, explorer, signal catalog, resource browsing, and
public dashboards are removed. SQL questions and new dashboards follow in the
next releases. In a base, a notice replaces the removed views: **Dashboards and
questions are coming back**, with **Go to sources**. Sources, ingest, and
scrapes are available now.

Before updating:

1. Export or copy any configuration, dashboard definitions, or saved queries
   you want to keep while the old version still runs. **There is no export
   path for old measurements.** Back up the old Postgres database and keys if
   you need to recover the old installation; that backup is not an import into
   the new Pulse.
2. Provide a dedicated, single-node ClickHouse 26.9 or newer instance with its
   own volume. Prepare the setup script and service credentials as described
   in [Provide ClickHouse for Pulse](/en/docs/operations/deployment-requirements#provide-clickhouse-for-pulse).
   Connect it under **Administration → Pulse → Data store** on the updated
   Pulse before resuming collection. An older Pulse without this setup page
   cannot save the new connection in advance.
3. Stop all old Pulse replicas before starting the new version. The startup
   reset is automatic; replacing the image with an older one does not restore
   deleted data. Recreate bases, members, sources, and tokens after setup, and
   update each producer with its new credential.

`PULSE_SCRAPE_ALLOWED_TARGETS` is removed. Cloud administrators allow internal
scrape targets **per base** under **Administration → Pulse → Internal targets**
(**Verwaltung → Pulse → Interne Ziele** in German), or with
`cld pulse admin targets`. Transfer the intended exceptions to each recreated
base; the old environment variable has no effect.

The following CLI groups and commands are removed, without a current query replacement:

- `cld pulse query` (including saved-query operations) and `cld pulse dashboards`
  (including publishing and public links).
- `cld pulse resources`, `cld pulse inventory`, `cld pulse fields`, and
  `cld pulse capabilities`.
- The top-level data commands `cld pulse overview`, `cld pulse metrics`,
  `cld pulse states`, `cld pulse events`, and `cld pulse series`. There is no
  `cld pulse signals` command to replace them.

The removed capability IDs are `pulse.resource.search`, `pulse.resource.read`,
`pulse.metric.search`, `pulse.field.search`, `pulse.query.compile`,
`pulse.query.execute`, `pulse.saved_query.read`, and
`pulse.saved_query.execute`. Use `pulse.sql.run` for measurement queries.
The `cld pulse queries` group and the capabilities `pulse.saved_query.list`,
`pulse.base.saved_query.list`, `pulse.saved_query.save` and
`pulse.saved_query.delete` are also gone. Keep reusable SQL in a file and run
`cld pulse sql --base <base> --file <path>`.
Base/source discovery remains available. Agent writes use `base.create`,
`base.clear_data`, `base.delete`, and source-scoped `ingest.write`; see
[Pulse](/en/apps/pulse/automation#let-a-program-create-and-write-telemetry) for permissions
and approval requirements.
Update scripts, scheduled tasks, and agents that call the removed operations.

Refresh the Pulse CLI plugin for each profile with `cld plugins update pulse`.
The tokens of a source are
[service accounts of this source](/en/docs/reference/deprecations-and-migrations#service-accounts-of-a-pulse-base-and-its-sources)
now. `cld service-accounts add … --out <path>` writes a new key to a new file with mode `0600`.
Moving a metrics endpoint to another origin removes its bearer token unless a
replacement is supplied. Collectors can use an `Idempotency-Key` from the first
attempt for safe batch retries; see [Pulse](/en/apps/pulse/automation#send-a-batch-with-http-ingest).
## Package plugins ship as verified bundles

Package plugins now use the same verified manifest, bundled module, references,
and content-addressed store as plugins served by a Cloud application.
`cld <module> reference [file]` works for both sources. Package modules appear
with profile `*` in the generated agent skill table.

Packages with the old `cld.apiVersion` and `cld.entry` format are refused.
Existing `plugins/<id>/` directories are listed as `incompatible` and never
loaded. There is no compatibility path.

Authors re-pack from their package directory and republish the output:

```sh
bun run node_modules/@k2b/cloud/scripts/cli-pack.ts src/cli.ts --references references --out dist/plugin
npm publish dist/plugin
```

The references directory needs `index.md`. The pack script writes
`cld.manifest` in the output's `package.json`.

Users install the new package with `cld plugins install <source>`. To remove an
old installation, run `cld plugins remove <id>`. See
[Application CLI modules](/en/docs/platform/cli-modules).

## The cloud-cli skill comes from cld

`cld update` no longer downloads `cloud-cli-skill.tar.gz`; the core skill is
embedded in `cld`, and `cld` writes it together with the installed modules'
references to every target in `skills.targets`. `cld update --skills-dir <dir>`
now adds a target instead of choosing one for a single run, and
`--claude-symlink` adds `~/.claude/skills` as a target that receives a copy
instead of a symlink; an existing symlink there is replaced by the copy. The
installer's `--skills-dir`, `--no-skills`, and `--claude-symlink` keep their
meaning and register the targets through `cld skills add`. The release still
publishes `cloud-cli-skill.tar.gz` for `cld` versions before this change. See
[Application CLI modules](/en/docs/platform/cli-modules#write-the-skill-for-agents).

A config from `cld` 0.17 or earlier has no `skills` entry, because only the
first `cld login` asked for targets. Updating such an installation to 0.19
therefore wrote no skill, and `cld skills list` reports no target. `cld update`
and `cld skills sync` now ask once when the config has no `skills` entry;
`--yes` takes `~/.agents/skills`, and without a terminal they write nothing and
print the `cld skills add` command. To restore the skill, run
`cld skills add ~/.agents/skills` once, or `cld update --yes` once `cld` runs a
release with this change. A target list emptied with `cld skills remove` stays
empty.

## First-party CLI modules are served plugins

`cld` no longer bundles the application modules (`account`, `admin`, `apps`,
`capabilities`, `accounts`, `api-docs`, `assistant`, `contacts`, `faq`,
`filesv2`, `grids`, `ipa-hosts`, `mail`, `notebooks`, `oauth`, `pulse`,
`spaces`, `tools`, `venue`). Each Cloud serves them as plugins, and a profile
installs the versions of its Cloud: accept the offer after `cld login`, or run
`cld plugins install --all`. A Cloud released before its applications served
plugins offers none; upgrade the Cloud or keep the previous `cld` for it.
Scripts that ran `cld <module> …` on a fresh machine must install the module
first. `tools` needs a Cloud to install from as well. The `cloud-cli` skill
ships no application references any more; `cld <module> reference [file]`
prints them from the installed plugin. See
[Application CLI modules](/en/docs/platform/cli-modules#install-a-plugin).

## CLI plugin installation

`cld plugins install <name>` now installs the plugin that the current
profile's Cloud serves. An npm package needs the `npm:` prefix, for example
`cld plugins install npm:@example/inventory-cli@1.4.0`; a bare package name no
longer reaches the npm registry. Local paths and `.tgz` archives are unchanged.
`cld plugins list --json` returns one row per plugin with `profile`, `name`,
`app`, `installed`, `available`, `status`, and `source` instead of the package
plugin fields `id` and `package`. See
[Application CLI modules](/en/docs/platform/cli-modules#install-a-plugin).

## Grids CLI commands

The `cld grids` commands for bases, tables, and records use the shared `cld`
verbs. The old names are removed without aliases; scripts must switch to the
new names. Arguments, flags, and `--json` output are unchanged, and every base,
table, or record argument now also accepts an address such as
`<base>:<table>/<record id>`. See
[Grids](/en/apps/grids).

| Old command | New command |
| --- | --- |
| `list`, `bases list` | `bases ls` |
| `bases get`, `tables get`, `records get` | `bases show`, `tables show`, `records show` |
| `bases create`, `tables create`, `records create` | `bases add`, `tables add`, `records add` |
| `bases update`, `tables update`, `records update` | `bases set`, `tables set`, `records set` |
| `bases delete`, `tables delete`, `records delete` | `bases rm`, `tables rm`, `records rm` |
| `tables list`, `records list` | `tables ls`, `records ls` |

## Mail CLI commands

The everyday `cld mail` commands use the shared verbs and addresses. The old
names are removed without aliases; scripts must switch to the new names. A
mailbox is its ID or exact name, a folder is `<mailbox>:<path>` such as
`"Support:Projekte / 2025"`, and an ambiguous name or path fails with `409`
and lists its candidates. Triage commands take up to 50 conversation IDs as
arguments and act on the Inbox unless `--in <folder>` names another source
folder. Administration, provider, identity, automation, workflow, operator,
repair, and storage commands keep their names. See
[Mail](/en/apps/mail/automation#automate-mail-from-the-terminal).

| Old command | New command |
| --- | --- |
| `list` | `ls` |
| `conversation list [--folder <id>]` | `ls <mailbox>[:<folder path>]` |
| `conversation get` | `show <conversation>` |
| `message get` | `cat <message>` |
| `conversation assign --conversation <id>... --to <user>` | `assign <conversation>... --to <user>` |
| `conversation archive --source <folder-id>` | `archive <conversation>... [--in <folder>]` |
| `conversation move <conversation> <folder-id> --source <folder-id>` | `mv <conversation>... --to <folder> [--in <folder>]` |
| `conversation trash --source <folder-id>` | `rm <conversation>... --yes [--in <folder>]` |
| `conversation read`, `unread` | `read`, `unread <conversation>...` |
| `conversation star`, `unstar` | `flag`, `unflag <conversation>...` |
| `conversation tag add --conversation <id> --tag <id>` | `tag add <conversation>... --tag <tag>` |
| none | `tag rm <conversation>... --tag <tag>` |
| `conversation junk`, `not-spam --source <folder-id>` | `conversation junk`, `not-spam <conversation>... [--in <folder>]` |
| `conversation keyword add <conversation> <keyword> --source <folder-id>` | `conversation keyword add <conversation>... --keyword <keyword> [--in <folder>]` |
| `comment list`, `add`, `edit`, `delete` | `comments list`, `add`, `update`, `delete` |
| `send --identity --to --subject --body [--attach]` | `draft create ...`, `draft attachment add ...`, then `send <draft>` |
| `search --folder <name>` | `search --folder <path>`; a path matching several folders fails instead of searching all of them |

`send` now sends an existing draft instead of composing one. The new
`reply <conversation>` and `forward <conversation> --to <address>` create reply
and forward drafts from the latest message; `draft create --intent` still
works.

The Mail API adds `GET /api/mail/resolve?mailbox=<ref>[&folder=<ref>]`, which
resolves a mailbox ID or name and a folder ID or path, and answers `404` or
`409` with the candidates. No stored data changes.

## Files CLI commands

`cld filesv2` was rebuilt around shell-like verbs and file addresses. The old
command names are removed without aliases; scripts must switch to the new
names. Files are addressed as `<area>:/path` or by file ID instead of a base ID
followed by a path, `--path`, or `--to`. The area is `me`, a group's exact name
or ID, or a full area ID from `ls`; an ambiguous name fails with status 409 and
lists every candidate. Administrator commands use `--storage` instead of
`--area` and address directories as `<storage>/<users|groups>/<name>` or
`<storage>/archive/<archive-id>`. See
[Files](/en/apps/filesv2/automation#use-the-cli).

| Old command | New command |
| --- | --- |
| `bases list` | `ls` |
| `list <base> --path <path>` | `ls <area>:/<path>` |
| `stat <base> <path>` | `stat <file>` |
| `download <base> <path> --out <local>` | `get <file> [<local>]` |
| `archive <base> <path>... --out <local>` | `get <folder> [<local>]`, `zip <entry>... --out <local>` |
| `upload <base> <local> --to <path>` | `put <local> <file>` (`--parents` creates folders) |
| `mkdir <base> <path>` | `mkdir [-p] <folder>` |
| `rename <base> <path> <name>` | `mv <file> <new-file>` in the same folder |
| `move <base> <path>... --to <folder>` | `mv <entry>... <folder>/` |
| `copy <base> <path>... --to <folder> [--target-base <base>]` | `cp <entry>... <folder>` |
| `delete <base> <path>...` | `rm <entry>... --yes` |
| `search <base> <query> --path <path>` | `search <folder> <query>` |
| `trash list <base>`, `trash restore <base> <id>` | `trash list <area>`, `trash restore <area> <id>` |
| `versions list <base> <path>` | `versions list <file>` |
| `versions download <base> <path> <id> --out <local>` | `versions get <file> <id> <local>` |
| `versions restore <base> <path> <id>` | `versions restore <file> <id>` |
| `versions comment <base> <path> <id> <text>` | `versions update <file> <id> --comment <text>` |
| `shares create <base> <path>...` | `shares add <entry>...` |
| `shares revoke <id>` | `shares revoke <id> --yes` (unchanged name) |
| `favorites add\|remove <base> <path>` | `favorites add\|remove <entry>` |
| `documents create <base> <path>` | `documents create <file>` |
| `documents markdown <base> <path>` | `documents create <file> --kind markdown` |
| `edit-url <base> <path>` | `edit-url <file>` |
| `thumbnail <base> <path> --out <local>` | `thumbnail <file> <local>` |
| `templates get <id>` | `templates show <id>` |
| `templates use <id> <base> <path>` | `templates use <id> <file>` |
| `admin templates import <base> <path>` | `admin templates import <file>` |
| `admin … --area <cloud\|freeipa>` | `admin … --storage <cloud\|freeipa>` |
| `admin files list --area --kind --name\|--archive-id --path` | `admin files ls <directory>[:/<path>]` |
| `admin files download <path> … --out <local>` | `admin files get <directory>:/<path> <local>` |
| `admin files delete <path> …` | `admin files rm <directory>:/<path> --confirm-path … [--location-key …] --yes` |
| `admin versions list\|delete <path> …` | `admin versions list\|delete <directory>:/<path> …` |
| `admin directories archive\|retire\|delete <name> --area --kind` | `admin directories archive\|retire\|delete <storage>/<kind>/<name>` |
| `admin shares revoke <id>` | `admin shares revoke <id> --yes` (unchanged name) |

`tree` and `cat` are new. `recent`, `favorites list`, `shares list`,
`templates list`, and the remaining administrator commands keep their names.
The Files API adds `GET /api/filesv2/entries/:id`, which resolves a file ID
with the same access checks as a path. No stored data changes.

## Contacts CLI commands

`cld contacts` now uses the shared command verbs and addresses contacts by
ID or `<book>:<name>`. The old command names are removed without aliases;
scripts must switch to the new names. The `--book` and `--contact` flags and
the local default book (`use`, `current`) are gone: pass the book in every
address. `show --email <address>` finds a contact by email. Contact JSON input
is `--from <file|->` instead of `--json-input` and `--stdin`; note text is
`--from <file|->` or `--content <text>` instead of `--file` and `--stdin`.
Destructive commands need `--yes` without a terminal. See
[Contacts](/en/apps/contacts/automation#automate-contacts-from-the-terminal).

| Old command | New command |
| --- | --- |
| `books` | `ls` |
| `use`, `current` | removed; pass the book in every address |
| `book` | `show <book>:` |
| `create-book [--use]`, `update-book`, `delete-book` | `books add`, `books update`, `books delete` |
| `list` | `ls <book>` (`--q`, `--tag`) |
| `get` | `show <contact>`, `show --email <address>` |
| `create` | `add <book>[:<name>]` |
| `update` | `set <contact>` |
| `move --target-book` | `mv <contact> <book>` |
| `delete` | `rm <contact>` |
| `notes`, `note`, `update-note`, `delete-note` | `notes list`, `add`, `update`, `delete` |
| `tags`, `create-tag`, `update-tag`, `delete-tag` | `tags list <book>`, `tags add\|update\|delete <book>:<tag>` |
| `import-preview` | `import <book> --from <file\|-> --dry-run` |
| `--query` | `--q` |
| `--output` | `--out` |
| `--firstName`, `--per_page`, and other camelCase or snake_case aliases, `--parent-contact` | the kebab-case flag (`--first-name`, `--per-page`), `--parent` |

`import` without `--dry-run` now creates the previewed contacts, skipping
matches unless `--include-duplicates` is given. `search`, `tree`, `export`,
and the `access` group keep their names. The Contacts API adds
`GET /api/contacts/resolve`. No stored data changes.

## Notebooks CLI commands

`cld notebooks` was rebuilt around note addresses and a local Markdown mirror.
The old command names are removed without aliases; scripts must switch to the
new names. Notes are addressed as a note ID, `<notebook>:<path>`, or a file in
a pulled mirror instead of `--notebook` and `--note` flags, and the local
default notebook (`use`, `current`) is gone. Content input is `--from <file|->`
or `--content <text>` instead of `--file`, `--stdin`, and `--content`. See
[Notebooks](/en/apps/notebooks/automation#automate-notebooks-from-the-terminal).

| Old command | New command |
| --- | --- |
| `list` | `ls` |
| `use`, `current` | removed; pass the notebook in every address |
| `get` | `stat <notebook>:` |
| `notes` | `ls <notebook>[:<path>]` |
| `note`, `content`, `read` | `stat <note>`, `cat <note>` (`--json`, `--numbered`, `--blocks`) |
| `block` | `cat <note> --block <name>` |
| `create-note` | `write <notebook>:<path> [--parents]` |
| `edit --set-content` | `write <note>` |
| `move-note` | `mv <note> <target>` |
| `copy-note` | `cp <note> <notebook>[:<path>]` |
| `delete-note` | `rm <note>` |
| `lock-note` | `lock <note>` |
| `search --all`, `tag-notes` | `search [query] [--notebook] [--tags]` |
| `favorite`, `unfavorite`, `favorites` | `favorites add`, `favorites remove`, `favorites list` |
| `comments`, `add-comment`, `update-comment`, `delete-comment` | `discussion list`, `add`, `update`, `delete` (named `comments` until the page discussion moved) |
| `versions`, `version`, `restore-version` | `versions list`, `versions cat`, `versions restore --into` |
| `upload-attachment` | `attach <note> <file>` |
| `attachments`, `download-attachment`, `delete-attachment` | `attachments list`, `download`, `delete` |
| `attachment`, `attachment-usage` | `attachments list --json`, usage shown by `attachments delete` |
| `create-from-template` | `create <name> --template <id>` |
| `api-keys`, `create-api-key`, `revoke-api-key` | `api-keys list`, `create`, `revoke` |
| `snapshot`, `update-snapshot`, `snapshot-logs`, `run-snapshot` | `snapshots show`, `set`, `logs`, `run` |
| `--output-file` | `--out` |

`cld notebooks create` now creates an empty notebook without the welcome note;
the web UI still seeds it. The Notebooks API adds `GET /api/notebooks/notes/:noteId`,
`GET /api/notebooks/:id/outline`, and `GET /api/notebooks/:id/resolve`, and
`POST /api/notebooks/:id/notes` accepts `parentPath` and `createParents`. No
stored data changes.

## Spaces CLI commands

`cld spaces` now uses the shared `cld` verbs and item addresses. The old
command names are removed without aliases; scripts must switch to the new
names. An item is addressed as an item ID or `<space>:<title>` instead of a
leading space argument or `--space`, and the local default space (`use`,
`current`) is gone. Text input is `--from <file|->` instead of `--file` and
`--stdin`; `--page-size` is `--per-page`. See
[Spaces](/en/apps/spaces/automation#automate-spaces-from-the-terminal).

| Old command | New command |
| --- | --- |
| `list` | `ls` |
| `use`, `current` | removed; name the space in every address |
| `get [space]` | `show <space>:` |
| `create` | `create` (no `--use`) |
| `items [space]` | `ls <space>` |
| `items --assigned-to me`, `unassigned` | `ls <space> --mine`, `--unassigned` |
| `items --deadline`, `--activity inactive` | `ls <space> --due`, `--inactive`; new `--due-before` |
| `item [space] <item>` | `show <item>` |
| `add-item [space] <title> --column` | `add <space>:<title> [--column]` (defaults to the first column) |
| `update-item [space] <item>` | `set <item>` |
| `update-item --column` | `mv <item> <column>` |
| none | `rm <item> --yes`, `assign <item> <user\|me\|none>`, `due <item> <date\|none>` |
| `blockers`, `blocks` | `deps <item>` |
| `block <task> <blocker>` | `deps <task> --add <blocker>` |
| `unblock <task> <blocker>` | `deps <task> --rm <blocker>` |
| `comments` | `comments list` |
| `comment` | `comments add` (new `comments update`, `comments delete`) |
| `attachments` | `attachments list` |
| `add-attachment --file <path>` | `attachments add <item> <path>` |
| `download-attachment --output` | `attachments download <item> <attachment> --out` |
| `delete-attachment` | `attachments delete` |
| `checklist add --label <text>` | `checklist add <item> <text>` |
| `references remove` | `references delete` |
| `calendar --from --to` | `calendar <start> <end>` |
| `overlap --from --to --exclude-item` | `overlap <start> <end> --exclude <item>` |
| `activity`, `work`, `claim`, `release`, `progress`, `done`, `reopen`, `invitation context`, `invitation draft`, `access …` | unchanged names; the item is one address argument |
| `--file`, `--stdin` | `--from <file\|->` |
| `--page-size` | `--per-page` |

The Spaces API adds `GET /api/spaces/items/:itemId` and
`GET /api/spaces/resolve?space=&title=`; the item filter accepts
`deadlineBefore`, and assignable users include `uid`. No stored data changes.
