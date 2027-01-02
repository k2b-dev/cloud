# Venue CLI

## What Venue is

Venue manages staffed places with public opening status, shift signup, public page content, and visitor feedback.

Use `cld venue` to operate venues that the signed-in user can access. Select the venue first when several commands belong to the same venue.

## Select and inspect a venue

```bash
cld venue list --json
cld venue use "Cafe Counter"
cld venue get --json
cld venue status --json
```

Resource objects in JSON/JSONL output carry `permalink`, an absolute Cloud link to share with the person; never build Cloud URLs yourself.

Commands accept a six-character venue ID, exact slug, or exact name. Direct resource IDs are always the short IDs shown by `cld venue list`; legacy UUIDs are rejected. A slug is discovery metadata and does not become the stored default or a URL identity. If an ID, slug, and name resolve to different venues, the command stops as ambiguous. `cld venue list` reads every page of the venue list, and a slug or name is searched for on the server, so a venue is found however many venues you can access. The configured default venue stores the short ID and is used when a command allows the venue to be omitted.

Venue, opening-rule, date-override, shift-template, assignment, and public-section IDs follow Cloud's short public-resource convention. A dated shift is a virtual occurrence: identify it by its venue ID, template ID, and date rather than treating its rendered calendar key as a resource ID.

Weekly shifts and one-off shifts use the same IDs and signup path. In `cld venue shifts list`, `recurring` is `yes` for weekly shifts and `no` for one-off shifts. JSON keeps the full template: `template.date` is `null` for weekly shifts or the one-off date. A one-off appears only on that date.

See [Public resource identifiers](/en/docs/data/public-resource-identifiers) for the platform-wide identity contract.

## Opening rules, public sections, and shifts

```bash
cld venue opening-rules list "Cafe Counter" --json
cld venue opening-rules create "Cafe Counter" --weekday 1 --start 11:00 --end 18:00
cld venue sections list "Cafe Counter" --json
cld venue shifts list "Cafe Counter" --json
```

With read permission, `cld venue get` returns `"feedback": null` and no feedback entries, and `cld venue sections list` lists only the sections the public page shows. Staff (`write`) and admin see visitor feedback and drafts. The `visibility` column says `public` or `draft`; a draft (`"enabled": false` in JSON) is not on the public page.

Creating a public section requires a section kind, title, and JSON content. Read `cld venue sections create --help` first, then pass multiline JSON with `--content-file` or `--stdin`. A links section takes `{"links": [{"label": "…", "href": "…"}]}`; every `href` must be an `https:`, `http:`, `mailto:`, or `tel:` address or a path on the same Cloud starting with `/`, or the command fails with 400. A venue stores at most 12 sections and 60 menu items in all its menus together, drafts included; a create or update past either limit fails with 422 and code `PUBLIC_SECTION_LIMIT` or `MENU_ITEM_LIMIT` and changes nothing, while an update that adds no menu item always saves. A menu item's `image` is a WebP, PNG, JPEG, or GIF data URL of at most 256 KiB, which the save stores as a public file and replaces with its permanent address, or such an address of this venue; anyone who has the address can open the image. An item saved again unchanged keeps an image address it already had. Another address on an item the save adds or changes, and any other image value, fail with 422 and code `MENU_IMAGE_INVALID`; without a configured object store, a new image fails with 503 and code `storage_not_configured`. `cld venue sections update` changes only the flags you pass: a draft stays a draft and every section keeps its position unless you pass `--enabled`, `--disabled`, or `--position`.

```bash
cld venue sections update "Cafe Counter" <section-id> --title "Winter hours"
cld venue sections update "Cafe Counter" <section-id> --enabled
```

Inspect shift assignments before cancelling one; `cld venue shifts cancel <venue> <assignment-id> --yes` is destructive. Read and staff users cancel only their own assignments; admins can also remove other people from a shift, as in the workspace.

## Venue access and service accounts

```bash
cld venue access list "Cafe Counter" --json
cld venue access grant "Cafe Counter" --group "Staff" --permission write
cld venue access grant "Cafe Counter" --service-account "Release bot" --permission read
cld service-accounts ls venue.venue <venue-id>
cld service-accounts add venue.venue <venue-id> --name "Display" --level read --out display.key
```

A program gets a service account of the venue, with its own API key and its own level. These commands are a plugin of their own: install it with `cld plugins install service-accounts`. `cld service-accounts --help` lists the commands; they need the ID of the venue from `cld venue list`. Only a person who manages the venue can use them, signed in with the `admin` scope: `cld login <profile> --scope 'openid profile email offline_access read write admin'`. A service account cannot, whatever its level. A personal API key can list the accounts, change their name and level, and create one with `--no-key`, but it cannot create, replace, or delete a key or delete an account. An API key is shown once, so store it immediately. The key of `add` ends after 90 days unless you pass `--expires` with a date or `never`. `replace-key` without `--expires` keeps the end of the old key, also if it never ends; after a key that has ended it is 90 days. `cld service-accounts rm … --yes` deletes the account with its key and all its access. Use `access set` for an idempotent direct grant. `--service-account` takes a service account ID or exact name; `search-principals --kind service_account` finds service accounts of the organization by name. `access list` shows their grants. It leaves out the service accounts that belong to an object or an app, also those of another venue that can use this one; `--include-service-accounts` shows them all with type `resource-bound`. The account of Code is always in the table, with type `service account`, and `--json` always returns every entry. Only the person who owns a service account with rights of its own can add it, by ID or exact name, and for everybody else it does not exist. Everybody who manages the venue sees the owner in `access list`, can change the level to `read` or `write`, and can remove the grant. This grant rests on the entry through which this person had `admin`. While that entry does not give them `admin`, the grant is paused: it gives no access, but the account can still read what is public. It counts again when the same entry gives them `admin` again. If that entry is deleted, the grant is deleted too: the person grants the access again. They do the same if they now have `admin` through another entry.

A service account with a grant of its own works like a person with the same grant, whoever it belongs to: it lists the venues it was granted and reads their dashboards. Through a public grant, the account of an object, the account of a person with rights of its own, and Code only read, also if the grant allows `write`. The one exception is the account with which an application itself signs in: a grant to it gives it nothing, and it uses only what is public. A service account can also read the public status of a venue whose public page is on. Changing a venue's settings, hours, templates, sections, or access, or deleting the venue, needs an `admin` grant. An API key of a venue has no scopes, so only the grant of its account counts. A sign-in that carries scopes, such as one with an OAuth client or `cld login`, has them as an upper limit on top: without the `admin` scope it gets `403` for these changes, also with an `admin` grant. Creating venues and signing up for or cancelling shifts stay limited to people and to API keys that act for a person. Deleting a venue ends its service accounts everywhere. Read the matching revoke or delete command help before removing a section, an opening rule, a shift assignment, or an entire venue.

## Complete command catalogue

Run `cld venue <command> --help` for flags and argument order.

| Area | Commands |
| --- | --- |
| Venue | `list`, `use`, `get`, `status`, `create`, `update`, `delete` |
| Opening rules | `opening-rules list`, `opening-rules create`, `opening-rules delete` |
| Public sections | `sections list`, `sections create`, `sections update`, `sections delete` |
| Shifts | `shifts list`, `shifts cancel` |
| Access | `access list`, `access grant`, `access set`, `access revoke`, `access search-principals` |
