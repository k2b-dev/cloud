---
title: Build and deploy
navTitle: Build and deploy
section: Operations
order: 1130
description: Build a standalone application image and connect it to a Cloud deployment.
tags: [build, docker, deployment]
updated: 2027-01-02
---

# Build and deploy

The Cloud build creates one self-contained Bun bundle for one application.

It emits the server, Solid island chunks, application CSS, static assets, and
optional application-specific build output.

The build and development preload scripts preserve every `color-mix()` value
in application CSS, including multiple variable-based mixes in one rule.
See [Mix semantic colors](/en/docs/frontend/styling-and-accessibility#mix-semantic-colors).

## Remove the retired Help catalog

Core setup now permanently removes the unused `help.corpora` and
`help.documents` tables and the empty `help` schema. Keep your normal database
backup before upgrading and retire application versions from before
`cloud-v0.87.0`. No manual SQL is required. See
[In-app Help removal](/en/docs/operations/in-app-help-removal#remove-the-unused-catalog)
for rollback requirements and recovery if a dependency or lock blocks setup.

## Present resources in Assistant

Resource results add an optional provider revision and a `frame` semantic link
to the capability contract. Deploy Core and Assistant with the matching Cloud
package before enabling providers that return these new fields; older strict
consumers may reject them. Deploy Mail's matching image to expose its authorized
draft composer frame. This feature needs no new configuration, grant, database
conversion or send endpoint. Existing `.eml` files remain previews; drafts keep
their existing Mail identity, permissions and send/undo behavior. `PanelLayout`
now passes the registered app accent to v1 provider pages too; v2 scope and inks
remain opt-in. No application-owned accent wrapper is needed.

## Roll out account sources

Deploy Core before applications built with the updated Cloud package. Core
adds account and group source, external identity and status fields at startup.
Core is the built-in source; FreeIPA remains connected and managed as before.
No configuration change or manual data conversion is required.

The migration locks the account, group and FreeIPA mirror tables until its
transaction commits. It pauses the existing group access-change trigger during
the source backfill, then restores it before writers resume; filling these
fields does not change memberships or grants. Each statement has a ten-second
timeout. Each lock wait is limited to two seconds; an attempt can wait up to six
seconds for the three table locks, plus two seconds for the advisory lock. The
migration retries up to eight times with backoff and logs the lock holders. If
all attempts fail, resolve the blocking operation reported in the log and restart Core. The
migration rolls back as a whole and can be retried. A restart after a successful
upgrade skips the expansion without locking these tables.

Older application versions can continue reading and writing `provider` and
the FreeIPA mirror during a rolling upgrade. `provider` remains an ordinary
compatibility column; database triggers keep it consistent with `source`.
Use emergency sign-in after all Core instances are upgraded; an older Core can
change a locked FreeIPA admin's source and status during rollout.
Account IDs, group IDs, Linux identities and group relationships stay intact.
Back up the database before upgrading through your normal deployment process.

## Use subscription connection status

Rebuild and deploy applications adopting the optional `connected` live
subscription handler with the updated Cloud package. Existing `caughtUp`
handlers keep their behavior; no server protocol or database change is needed.
See [Realtime UI](/en/docs/frontend/realtime-ui).

## Roll out chat queue holds

Rebuild and restart applications that use the AI chat runtime with the updated
Cloud package together. The additive startup migration creates
`ai.conversations.queue_held_at`. Older workers do not enforce this hold and
must not remain running alongside updated workers. No manual backfill is needed.

The hold survives restarts. After a person stops a response, queued messages
wait until the person sends one explicitly or sends a new message. See
[Chat runtime and streaming](/en/docs/ai/chat-runtime-and-streaming).

## Enable an application's AI primary colour

Rebuild and deploy applications that declare
[`appearance.primary: "ai"`](/en/docs/build/define-app#use-the-ai-primary-colour)
with the matching Cloud and `@k2b/ui` packages. The application emits the
primary scope; the UI stylesheet supplies the AI colours. Deploy Core with
the matching shared stylesheet so that an AI app follows its primary colour.

The existing registry appearance metadata carries the optional field. No
database migration or operator configuration is needed. Applications that
omit it keep blue.

## Roll out app status providers

Deploy Core first. Its additive startup migration creates `core.known_apps`,
with one retained registry snapshot and reporting-provider references per app.
No configuration or backfill is required. Core's existing registry watcher
records live apps; apps already offline appear through retained Core data or
provider discovery. Core cannot reconstruct metadata it never observed.

Deploy Gateway Ops with the matching Cloud package next. It registers the
`appStatus` capability role. Existing telemetry and gateway registrations stay
in place, including the older app-removal API. Other monitoring applications
can provide the same role through
[App status providers](/en/docs/platform/app-status).

Hiding an offline app preserves its keys, grants, and event subscriptions.
If a reporting provider is unavailable, removal fails visibly and the app
stays listed. A later live lease restores a hidden listing automatically.

## Updating sharing controls

Applications rebuilt with the current Cloud package include service accounts
and agents in their shared permission picker and access CLI by default. Deploy
the rebuilt applications to update these surfaces; existing grants do not
change. Update Core before the consuming applications to provide the directory
kind and status filters. The permission editor searches active accounts for new
grants and keeps existing grant rows visible. An application with a documented
user-backed workflow can keep `allowServiceAccounts={false}`. See
[resource authorization](/en/docs/identity/authorization).

### Roll out local machine group membership

Deploy Core first and let its canonical migration create
`auth.service_account_groups`. Then deploy Accounts and rebuild/redeploy
applications using the new Cloud access resolver. The shared resolver queries
this table for machine subjects; consumers require the Core migration even
before the first machine member is added.

The updated applications resolve local group grants for active standalone
and agent accounts. Spaces assignee eligibility and group coverage include
these members. Existing memberships and grants are preserved. IPA groups, directory
visibility, human group management, resource bindings, and credential scope
limits keep their existing rules.

## Build a standalone application

```bash
NODE_ENV=production APP_ID=inventory \
APP_DIR=. \
bun run node_modules/@k2b/cloud/scripts/build.ts
```

The output is written to `dist/`:

```text
dist/
├── server.js
├── _ssr/
│   ├── manifest.json
│   ├── <island>.js      English build
│   └── de/
│       └── <island>.js  German build
├── assets/
├── cli/
│   └── inventory/
│       ├── cli.js
│       ├── manifest.json
│       └── references/
└── public/
    └── inventory/
        └── app.css
```

Run it with:

```bash
cd dist
bun server.js
```

The server bundle does not need root `node_modules` at runtime. Native workers
are shipped under `dist/canvas/` only when their caller survives bundling, with
their own `node_modules` dependency closure for the build OS, CPU, and libc.
Copy the whole directory into the runtime image and keep build and runtime
platforms aligned. Print image preparation adds sharp's libvips (about 18 MB);
the build runs the packaged image worker once to verify native loading. See
[Prepare images for print](/en/docs/platform/pdf-and-templates#prepare-images-for-print).

Cloud maintainers building an application from the monorepo use the same build
contract through the checked-out script:

```bash
NODE_ENV=production APP_ID=inventory bun run packages/cloud/scripts/build.ts
```

That repository path is not an application API. Standalone builds always use
the script shipped by their pinned package version.

The generated server entry initializes platform connections before importing
application code, then exports the application's default server. The development
preload uses the same initializer before loading `src/config`. See
[Platform start and connections](/en/docs/build/platform-start).

## Add build output

Place browser assets in `public/`. The build copies them to
`dist/public/<app-id>/`.

Keep files the server reads at runtime, such as document templates or seed
data, in `src/assets/`. The build copies that directory to `dist/assets/`, and
`appAssetPath` from `@k2b/cloud/server` resolves a file inside it from the
source tree and from the bundle alike:

```ts
import { appAssetPath } from "@k2b/cloud/server";

const template = Bun.file(appAssetPath("templates", "empty.odt"));
```

Do not locate server-side files relative to `import.meta.url`: the bundle
flattens every module into `dist/server.js`, so such paths only work from the
source tree.

Import Cloud connections with `import { sql, redis } from "@k2b/cloud"`.
Import other Bun built-ins statically. The
minified server bundle breaks `await import("bun")`: it runs from source but
throws a `ReferenceError` in the built image.

The build bundles each module declared in `defineApp({ cli })` into one
self-contained `dist/cli/<name>/cli.js`, copies its skill references, and
writes a `manifest.json` with the SHA-512 of every file. It imports each
bundle once and fails when its module name differs from the declaration. See
[Application CLI modules](/en/docs/platform/cli-modules#serve-a-module-from-the-application).
Every built-in application serves its module this way, and Core serves
`account`, `admin`, `apps`, and `capabilities`; the `cld` binary contains no
application module. A `cld` release therefore works against a Cloud that
serves plugins, and users install them with `cld plugins install --all`.

Add `scripts/build-extras.ts` only when the application must generate another
artifact. The build sets `WORKSPACE_ROOT` and `DIST_DIR` before importing it.

The build precompresses supported static files with Brotli and gzip.

The application's `app.css` and `favicon.svg` URLs carry `?v=<content hash>`.
Core minifies the workspace-wide `global.css` during the production build. The template
preloads the three regular text faces, and the bold and mono faces for a page that opens with such text; Tabler icons request their font through CSS when
used.

The shared stylesheets (`fonts.css`, `tabler-icons.css`, and `global.css`)
carry Core's registered release. URLs stay the same across restarts, and all
applications use the same shared stylesheet URLs. Core's `/branding/favicon`
keeps its unversioned URL.

Core's icon stylesheet and the stylesheet of the Code page kit reference each
Tabler WOFF2 file of the icon preset at
`/public/fonts/tabler-icons-<sha256>.woff2`. The font is divided into about
fifty files, and a browser loads only those whose icons a page shows. The
stylesheet itself holds a small font with empty glyphs, so the place of an icon
stays empty until its file is there. Each
filename hashes the font bytes; production
serves them with immutable cache headers. The existing verified Cloud app asset
catalog includes these fonts and their SHA-256, so a warm service worker can
serve them after the HTTP cache is cleared. Once a page of the Cloud app has
loaded, the service worker also fetches the font files that the page did not
need, so an icon that a person first meets without a network still appears. A
page that did not come through the worker, such as the very first one, loads
these files itself, because WebKit does not ask the worker for its fonts.

`/public/fonts/tabler-icons-complete.woff2` holds the complete font under the
same address in every version. A browser asks for it only when a versioned file
fails: a Cloud page or a Code page that stays open across an update may ask for
a file that the new version no longer has. Styles that a browser kept from an
older version name `/public/tabler-icons.woff2`, which holds the same font.
Core serves both with `no-cache` and an ETag, and the verified catalog excludes
them.

In production, these files use `immutable` only when the requested version
matches the serving process's version. Other requests use `no-cache` with an
ETag: revalidation takes one round trip and sends no body if the file is
unchanged. Images built with the default `CLOUD_RELEASE=local` link the shared
stylesheets without a version, so browsers revalidate them on each page.
Set `CLOUD_RELEASE` to one immutable `sha-<commit>` value per build.

During the first upgrade to a Cloud version with this behavior, stop every
old instance of Core and of each application before a new instance receives
traffic. Use stop-then-start, such as the Compose default or the Kubernetes
`Recreate` strategy, because a rolling or surge update overlaps old and new
instances even with one replica. An old instance answers every `/public` file
`immutable`, also under a version that names the new build. A browser that
gets the old file this way keeps it until the file changes in a later release.
Later upgrades can roll, because new instances answer only their own versions
`immutable`.

Island URLs are `/inventory/_ssr/<content-hash>/<island>.js`. The hash covers
built island JavaScript, so it stays stable across restarts and releases that
do not change the application's island code, preserving browser caches. Build
from a fixed path, such as the Docker `WORKDIR`, because lazy chunk names
depend on it. The islands build once per catalog language: the English build
stays flat in `dist/_ssr/`, the German one in `dist/_ssr/de/` under its own
hash, and each page loads the build of its request language. The island build
therefore takes about twice as long and `_ssr` holds about twice the files. A
person who changes the language gets the other build on the next page load;
both builds stay cacheable side by side. The SSR adapter serves compressed
siblings. Copy the whole `_ssr` directory into the image, including its
subdirectories and the build output `dist/_ssr/manifest.json`. The server fails with a clear
error when `_ssr` exists without the manifest. The production inline loader
preloads rendered islands' shared static imports after the page's stylesheets.
It creates modulepreload links at runtime so the HTML preload scanner does not
compete with first paint.
Rebuild affected application images when updating SSR so entry modules and lazy
chunks come from the same build.

## Know what a first visit loads

A browser that opens a page for the first time does not wait for the complete
stylesheets. The server takes the finished page, picks the rules of
`tabler-icons.css`, the application's `app.css`, and `global.css` that can
match something in it, and sends them inside the page. The page appears once,
when its visible part has arrived, so nothing in it moves. The data of the
islands comes after that part. On a very slow connection, the page shows after
three seconds what is there. The person can read the page and use its links and
forms before any script runs. After that the browser loads the complete
stylesheets, and then the scripts. Once all stylesheets are there, they replace
the small styles in one step, and only then the scripts start.

An application needs no code for this. Its production build writes
`dist/first-styles.json`, which names the classes that each rule of its
stylesheet needs. Copy this file into the image beside `server.js`; the
Dockerfile below copies the whole `dist` directory. At startup the application
asks Core for the same list of the shared stylesheets, at
`/_internal/first-styles` inside the installation.

The server leaves out a rule only when the page holds none of the classes that
the rule needs. It sends the complete stylesheets first, as on every later
visit, when it cannot know this for sure:

- the application or Core was built before this existed, or runs in development;
- the releases do not match, such as while an update rolls out;
- the page writes a class with a character reference that the server does not
  read, such as `&nbsp;`;
- the application's stylesheet contains `@import` or `@namespace`;
- the page links `v2.css` in place of `global.css`.

After the switch the browser keeps Core's release in the cookie `cloud.styles`
for a year. While the cookie names the current release, every page links its
complete stylesheets in its head. After an update of Core, the next page is a
first visit again. Without JavaScript a page always links them.

If a complete stylesheet does not arrive, the page keeps the small styles and
asks again, after one second at first and every 30 seconds at last. Its scripts
wait until then.

## Build a standalone image

A standalone repository can keep the dependency, build, and runtime stages in
one Dockerfile:

```dockerfile
FROM oven/bun:1 AS dependencies
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

FROM dependencies AS build
COPY . .
RUN APP_ID=inventory APP_DIR=/app \
  bun run node_modules/@k2b/cloud/scripts/build.ts

FROM oven/bun:1-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/dist/ ./
EXPOSE 3000
CMD ["bun", "server.js"]
```

Build it on macOS or Linux with the same Linux runtime:

```bash
docker build -t inventory:local .
```

Cloud's own Dockerfile, `apps/cloud/Dockerfile`, additionally accepts an
application ID, the Cloud version, and a release label. Run the build in the top
folder of the repository:

```bash
docker build \
  -f apps/cloud/Dockerfile \
  --build-arg APP_ID=inventory \
  --build-arg CLOUD_VERSION=0.8.0 \
  --build-arg CLOUD_RELEASE=sha-0123456789ab \
  -t cloud-app-inventory:local \
  .
```

| Build argument  | Default       | Set by release builds to      | Visible at runtime as                                   |
| --------------- | ------------- | ----------------------------- | ------------------------------------------------------- |
| `CLOUD_VERSION` | `0.0.0-local` | the release version (`X.Y.Z`) | `version` in `/_cloud/ready` and the app registration   |
| `CLOUD_RELEASE` | `local`       | the immutable `sha-<commit>`  | `release` in `/_cloud/ready` and the app registration   |

Both values are baked into the bundle and exported as `CLOUD_VERSION` and
`CLOUD_RELEASE` environment variables of the runtime image.

The final image contains only the bundle and Bun runtime. It listens on port
3000.

The monorepo Dockerfiles take the Bun base images and the Dockerfile frontend
from the public mirror `ghcr.io/k2b-dev/mirror`, pinned to the same digests as
on Docker Hub. A build from source needs no Docker Hub or GitHub login, but it
must be able to reach `ghcr.io`.

## Container architectures

Published Cloud container images support `linux/amd64` only. This includes
every application, the documentation website, and Cloud Login. Tags remain
image indexes with build provenance and SBOMs.

Before upgrading an ARM host, build the images from the release's source for
that host, or stay on an earlier release that provides `linux/arm64` images.
Existing ARM64 images remain available under their previous release tags.
ARM container builds are no longer built or tested in Cloud's CI.

The `cld` CLI still ships all four binaries: `darwin_arm64`, `darwin_x64`,
`linux_arm64`, and `linux_x64`. ARM clients can connect to an AMD64 deployment.

## Deploy the service

First select the required services, secrets and feature integrations in
[Deployment requirements](/en/docs/operations/deployment-requirements).
That reference includes every built-in app and the fresh-install startup order.

Run every application on the private Cloud network.

Give it:

- `DATABASE_URL`;
- `REDIS_URL`;
- `NATS_SERVERS` and the installation's `SYNC_NAMESPACE`;
- the deployment-wide `APP_SECRET`;
- the public `APP_URL` for initial setup.

Configure product integrations through saved application settings. FreeIPA,
Filegate and Mail provider environment bootstrap is not supported. The gateway
has a smaller environment; use its row in Deployment requirements.

Core additionally requires the Core-only
`CLOUD_IDENTITY_KEY_ENCRYPTION_KEY`. Do not add that variable to the shared
application environment. All other applications obtain public verification
keys from Core and keep no shared signing secret.

Apps calling Core's workload or mandate broker also need
`CLOUD_CORE_INTERNAL_ORIGIN`. Core automatically delivers and rotates their
app-bound `identity:invoke` credentials.
`CLOUD_APP_CREDENTIAL` is only an explicit host-run override. OAuth instead needs
`CLOUD_CORE_INTERNAL_ORIGIN` and `CLOUD_OAUTH_BROKER_SECRET`; inject that same
broker secret only into Core and OAuth. It requires no admin provisioning. See
[Runtime configuration](/en/docs/operations/runtime-configuration) for
provisioning requirements, Compose input names, and optional private JWKS origins.

Inject secrets into the appropriate container at runtime. Do not bake them into
Dockerfile `ENV` instructions or pass them as build arguments.

Do not expose the application directly. The gateway discovers its registered
prefixes and proxies public traffic.

### Update resource access management

Rebuilt Spaces, Notebooks, and Contacts accept access-management calls from
standalone accounts and agents with the resource's admin permission and a
matching credential scope. Personal API-key management retains its existing
user requirement. These route changes require no application schema migration.

## Choose an image tag

Every Cloud release publishes one complete image set under
`ghcr.io/k2b-dev/cloud-<image>:vX.Y.Z`. The GitHub release for `cloud-vX.Y.Z`
carries `release.json`, which lists each image with its digest. Deploy by the
`vX.Y.Z` tag or, for a fully reproducible rollout, by the digests from that
file.

| Tag | Meaning | Use |
| --- | --- | --- |
| `vX.Y.Z` | One released Cloud version; the same tag on every image in the set | Production |
| `sha-<12 commit>` | A build of a commit on `main`; not a release | Staging and pre-release verification |

`main` and `latest` tags do not exist. The former `cloud-<image>-v*` per-app
tags are gone; all images of one installation carry the same Cloud version.

The Cloud platform's production Compose requires one `CLOUD_IMAGE_TAG` for its
runtime image set. A separately released application uses its own immutable
image tag while remaining on the same private network.

The merge queue of `main` runs Grids certification when a change touches Grids or a shared
path, such as `packages/cloud/`: the full Grids and shared workflow
tests with PostgreSQL, NATS JetStream, Valkey and real PDF rendering. A change only
to `packages/ui`, which Grids also uses, does not start it there. The nightly run
repeats the certification on `main`. A pull request runs it only when it changes
Grids or needs everything, so a green pull request alone does not prove that the
certification passed. See
[Which tests run when](/en/docs/contributing/testing-ci#which-tests-run-when).
A [fix merged from a security advisory](/en/docs/contributing/release-process#release-a-fix-merged-from-a-security-advisory)
does not go through the merge queue. The certification does not replace the
operator's backup restoration and process recovery checks.

See [Release process](/en/docs/contributing/release-process) for how versions
and tags are produced.

## Chat shared items after the upgrade

Chat's startup migration adds empty `refs` and `links` columns and two indexes
on messages. Existing messages keep empty arrays; older links are not backfilled.
No configuration or external resource fetch is required.

`POST /api/chat/conversations/:conversation/messages` accepts up to 10 Cloud
resource refs (`{ type, id }`), removes duplicates and preserves their order.
A body of `""` is accepted with at least one ref or attachment. Refs identify resources;
clients resolve each card with the reader's session. Sharing grants no access
to the referenced resource. Message responses and live message events always
include `refs`, including an empty array for messages without refs. A retry
with the same `clientId` returns the stored content with the caller's current
reactions. Message responses and live message events also include the
message's `clientId` (`null` for system messages), so the sending client can
replace its pending send when the live event arrives before the response.

`GET /api/chat/conversations/:conversation/shared` requires chat read access.
It returns `{ items, nextCursor }`, with up to 30 items, newest message first.
Within each message, refs precede links, then attachments in upload order.
Each item contains `kind` (`element`, `link`, `image`, or `document`),
`ref`, `url`, or `attachment`, plus `messageId`, `seq`, `thread`, `author`,
and `createdAt`. `thread` is `null` for General.

Use `kind=all|elements|links|images|documents` (default `all`) and optionally
`thread=<thread ID>|general`. Without `thread`, the list covers the whole chat.
Images and documents come from visible messages; unsent uploads are excluded.
Unknown threads and chats the reader cannot access return 404. Pass `nextCursor` unchanged as `cursor`
with the same filters; `null` marks the end. Invalid queries return 400.

New messages retain up to 20 distinct absolute HTTP/HTTPS links from Markdown
links, autolinks and bare URLs. URLs longer than 2,048 characters are excluded.
The shared list reads the messages themselves, so deleting a message removes
its items from subsequent reads.

## Chat quoted passages after the upgrade

Chat's startup migration adds a `quotes` column (default `[]`) and one index on
messages. No configuration is required.

`POST /api/chat/conversations/:conversation/messages` accepts optional
`quotes`: up to 10 entries `{ message, text }`, where `message` is a message ID
in the same chat. Together the texts hold at most 20,000 Unicode code points;
the same passage of the same message counts once. A quoted message that is
missing, deleted, not a text message, or in a thread the sender cannot read
returns 404. The quoted messages and a `replyTo` must share one thread, and the
new message goes to that thread. Sources from several threads return 404, like
a missing message. A different `thread` returns 400 when the sender can read it,
otherwise 404. The words of `text` must occur in the message as a reader
sees it (its plain text without Markdown marks), whitespace aside; otherwise
the request returns 400. Chat stores that passage of the message with the
message's own spacing, not the sent `text`.

Message responses and live message events include `quotes`: each entry is
`{ id, author, text }`, a snapshot taken when the message was sent. An edit of the
quoted message keeps the snapshot while the new text still holds its words.
An edit that takes them away, or deletion, turns its entries into
`{ deleted: true }` in the same transaction. Each quoting message then gets a
new `rev` of its own, so clients that follow `/changes` drop the old words.
Deleting a quoting message removes its quotes with its text. Messages from
before the upgrade return an empty list.

## Chat message attachments after the upgrade

Chat's startup migration adds `chat.attachments`; no new configuration or
external storage service is needed. Back up this table with the Chat database.
Message and conversation deletion also delete their attachments.

1. Upload one `file` with multipart `POST /api/chat/conversations/:conversation/attachments`.
   Optionally include a `thread` ID. Upload requires the same conversation and
   thread access as sending, including container write and item-reader access
   in a system chat. Archived threads reject uploads.
2. Send the returned short IDs in the message's optional `attachments` array.
   Include at most 10 unique IDs, all unsent, uploaded by the same access subject,
   and in that conversation. A different, already sent, or unavailable ID returns
   400 `INVALID_ATTACHMENT`. Binding and message insertion commit together.
   A `clientId` retry returns the original message and attachments.
3. Read bytes with `GET /api/chat/conversations/:conversation/attachments/:attachment`.
   The caller needs current message visibility. Before sending, only the
   uploader can download the file. Unavailable attachments return 404.
4. Discard an upload removed before sending with
   `DELETE /api/chat/conversations/:conversation/attachments/:attachment`. Only
   the uploader's own unsent file is deleted, so it stops counting toward the
   pending limit; a sent file or another person's upload stays, and every
   answer is `{ "success": true }`.

Each file is limited to 10 MiB, with 20 pending uploads per access subject per
conversation (409 `ATTACHMENT_LIMIT`). Uploads are limited to 20 per subject
per minute across conversations; 429 includes `Retry-After`. Oversized files
return 413 `ATTACHMENT_TOO_LARGE`, including early rejection when the declared
request exceeds 10 MiB plus 64 KiB of multipart overhead. Filenames and MIME
types are limited to 255 characters. The existing 15-minute Chat maintenance
removes at most 100 unsent uploads older than 24 hours per run.

Every message response, history snapshot, live message and available reply quote includes
`attachments: [{ id, name, mimeType, size, kind, width?, height?, href }]` in
upload order. `size` is the stored byte count. `kind` is `image` or `file`.
Supported image previews are PNG, JPEG, WebP and GIF, identified from bytes;
images include positive pixel dimensions. Uploads use the shared
[image metadata filter](/en/docs/platform/image-upload-privacy); unreadable
image containers return 422 `MALFORMED_IMAGE`. Other content is a document.
Empty-text list previews use the reader's locale: “Photo” / “Foto” or
“File: name” / “Datei: name”.

Downloads stream in bounded slices. Raster images use their image MIME type and
an inline filename; other files use `application/octet-stream` and an attachment
filename. Responses include `nosniff`, a sandbox Content Security Policy and
`Cache-Control: private, no-store`. Active document formats are never inline.

`kind=images` and `kind=documents` in the shared list filter attachment items;
`kind=all` includes both alongside refs and links. Attachment items contain
`{ kind: "image" | "document", attachment, messageId, seq, thread, author, createdAt }`.
The opaque cursor covers all 40 possible positions within one message: 10 refs,
20 links and 10 attachments. Keep the same filters when continuing a page.

## Chat channels after the upgrade

The Chat API supports channels with a name, purpose, and discovery audience.
The operator setting `chat.discoverable_authenticated` defaults to `true`.
Disable it to remove discovery through the “all signed-in accounts” audience;
existing subscriptions keep their membership. This audience includes guests
and service accounts. No new database migration is required for channels.

In Chat, **New chat** asks first whether to start a chat or create a channel, and a picture shows the difference: only
its members see a chat, others find a channel and read everything in it. A chat takes people, groups and service
accounts from one field. A channel needs a name, a purpose and at least one group (or everyone with a Cloud account),
and has one permission for everyone who joins: **Read** unless its creator chooses **Read and write**. To give one group
another permission, change it later under **Discoverability**. The installed Cloud app keeps its own form, with a
permission for each entry, and starts with **Read** as well.

To create a channel through the API, include `discovery` in `POST /api/chat/conversations`:
an array of `{ principal, permission }` entries. A principal is
`{ type: "group", groupId }` or `{ type: "authenticated" }`; permission is
`read` or `write`. The audience supports up to 100 distinct entries.
`GET /api/chat/channels/options` returns `allowAuthenticated`.
Creation requires a user-backed account, and guests cannot name groups.

`GET /api/chat/channels` accepts a search term `q` and an opaque `cursor`.
It returns up to 50 channels in name order as `{ items, nextCursor }`.
Conversation responses include `channel` and `member`, so clients can show
whether a channel is already subscribed. `POST /api/chat/conversations/:conversation/join`
subscribes with the audience's permission. The existing `leave` operation
unsubscribes; its response adds `canRejoin`, which says whether the channel's
audience still lets the person subscribe again. Joining and leaving publish membership hints without adding
subscription messages to the timeline.
Leaving with a successor requires effective `admin` permission, including the
credential's scope limit.

Managers read and replace the audience through `GET` and `PUT`
`/api/chat/conversations/:conversation/discovery`. A replacement accepts
`{ entries, name?, purpose?, revision? }`; changing entries writes a `discovery_changed`
system message. `revision` comes from the `GET` response; when the stored
audience changed since then, the replacement answers `DISCOVERY_CHANGED`
(HTTP 409) and changes nothing. Send only `name` or `purpose` when they change. Empty entries remove discovery while keeping members.
Channels require a nonempty name and purpose. Channels cannot create threads,
and chats with existing threads cannot become channels (`THREADS_UNAVAILABLE`).

Member inputs also accept `{ type: "service_account", serviceAccountId }`.
Standalone and agent accounts can read, write, and manage according to their
membership. Resource-bound accounts can be added to their own conversation.
Member responses include `serviceAccountKind`; an active standalone or agent
manager can receive management when another member leaves.

## AI runtime upgrade to Nessi 5

Cloud pins `@k2b/nessi` 5.0.0. Upgrade the platform, Core, workers, and apps
calling the AI runtime together. Mixed workers can apply different spending
rules. Save a consistent database backup and matching images before changing
versions. Restoring the matching backup and images together is the recovery
path if an upgrade fails.

The quota migration adds an opaque request ID, a unique index for new IDs,
cache writes, provider amounts and currencies, and automation attribution.
It preserves prior entries and price snapshots. Older records keep a null
request ID. The owner and attempt indexes build concurrently. Allow for the
unique index build during startup. Keep historical Code counters and turn
receipts. Cloud excludes their outstanding holds from the opening balance.

Review [AI usage](/en/docs/ai/usage-and-feedback) and
[Code budgets](/en/docs/operations/code-policy#set-execution-budgets).
The next call stops when the known charges reach the limit. No funds are
held for in-flight calls, which can exceed a limit. The installation's
accounting unit applies to the existing Code budget values. The upgrade
does not convert amounts. Clients reading `code.ai` now use `spent`, `limit`
and `unit`.

Drain running turns and inspect pending
approvals and client actions before replacing workers. Upgrade all workers
together. Older workers cannot replay the retained instructions of a new
intra-task checkpoint. Keep the pre-upgrade backup and the matching worker
images together for recovery. Existing messages remain readable and require
no schema backfill or configuration change. Older calls lack execution
start evidence: an approved unsafe call whose execution is uncertain ends as
`not_returned` rather than running again. Reconcile its external effect before
asking for a new attempt. A safe replay policy must still describe an
idempotent operation.
Live approval waits consume the tool's timeout. Long approval waits use
Cloud's durable suspension and resume.

New calls persist their replay policy and an atomic start mark. Tool call IDs
are scoped at the provider boundary, so separate requests cannot collide in
Cloud's durable tool and approval records. Provider
`turnId` values are opaque attempt IDs; use Cloud's durable turn or Nessi's
`loopId` for logical correlation. Usage snapshots replace earlier snapshots
within a request; resumed invocation usage excludes historical requests, while
Cloud displays the cumulative durable turn. Quota bookings remain per actual
provider call.

Compaction now requires `stop` and nonempty text before archiving context.
Unknown finish reasons, filters, duplicate tool IDs, failed streams, and
incomplete tool arguments cannot authorize tool execution. Nessi bounds stream
records and tool argument text to 8,388,608 characters per response. Large
responses can therefore fail before tool execution. Steering resets Nessi's
per-prompt turn limit; Cloud's durable turn and inference budgets still apply.
Tool-result truncation includes its omission marker within the configured
character limit. It changes only provider context; stored results retain their
full content.

Cloud already uses the System One decision adapter and schema-only structured
output, so the removed Cloudflare decision adapter and legacy structured-tool
options need no operator migration. Application authors should keep using
Cloud's AI entry points for central accounting. See
[Chat turns and recovery](/en/docs/ai/chat-turns-and-recovery) and
[Usage and feedback](/en/docs/ai/usage-and-feedback).

## AI provider upgrade: nessi 0.15

For model profiles retained from before nessi 0.15, these earlier provider
changes still apply:

- Anthropic's default output budget increases from 1,024 to 8,192 tokens when no
  `maxOutputTokens` is configured. Quota reservations use the new default. Set an
  explicit profile limit if the installation needs a smaller output budget.
- Gemini output-token usage includes thinking tokens, which can increase
  recorded reference costs and consume cost allowances sooner.
- Truncated or interrupted provider streams end the chat loop as errors instead
  of being stored as complete answers.

Model profiles also accept a thinking level and extra provider parameters.
vLLM and OpenAI-compatible chat profiles can use encrypted, write-only HTTP
headers. Existing profiles preserve their provider defaults when the new fields
are unset. Extra parameters apply to helper calls too; review their scope before
using them to change thinking behavior. See
[Models and providers](/en/docs/ai/models-and-providers#set-the-thinking-level)
for validation limits, provider mappings and CLI commands.

## Assistant Skills after the upgrade

Apps now ship their own Assistant Skills; Core no longer contains built-in
Skill templates. The first Core start of this release links the installed
built-in Skills to their apps: `cloud-mail` to Mail,
`cloud-notebooks` to Notebooks, `cloud-contacts` to Contacts, `cloud-spaces` to
Spaces, `cloud-weather` to Weather, and `cloud-assistant`,
`skill-creator`, `assistant-code-mode`, and `assistant-data-analysis` to
Assistant. It keeps Skill IDs, access, personal **Enabled** settings, and
administrator changes, and does not recreate deleted ones. It creates no
duplicates and can run again safely.

The migration removes the old seed table, so this is a one-way step for Core.
Once a Core of this release has started, do not start a Core of an older
release against that database, also not by restarting an old replica during the
rollout: it would install the deleted built-in Skills again, open to everyone
signed in. To go back, restore the database backup taken before the upgrade.

Each app installs or updates its Skills when it starts with the new release. Until
then, its Skills are not offered to Assistant. An app that does not run offers
no Skills. Afterwards, open **Administration > AI Skills**:

- **App update available** marks a customized Skill whose app ships different
  content. Compare it and reset it to the app version if you want the update.
- **Name in use** marks an app Skill whose name an existing Skill already has,
  for example a built-in Skill installed before templates were linked. Select
  **Use existing Skill** to link it to the app and keep its content.
- **App Skills not installed** lists app Skills that were deleted.
  **Restore** installs them again.

App Skills are offered only to people who may open the app, by the same rule
as app access. Guests no longer see the Skills of apps that require a full account,
such as Mail, Contacts, Spaces, and Weather. See
[Ship Assistant Skills](/en/docs/platform/assistant-skills#who-can-use-an-app-skill).

### Update Project and Skill service callers

Rebuild Core, Assistant, and custom applications that call Project or Skill
services against the same Cloud package before deploying their images. Service
calls now pass `AiResourceContext` with both `actor` and `accessSubject`; HTTP
request shapes stay the same. This change requires no database migration.
See the [service migration](/en/docs/reference/deprecations-and-migrations#project-and-skill-service-authorization-context).

## Enable panel providers

Applications can declare panel providers through optional `panel` registry metadata.
During a mixed rollout, pages served by an application built against an older `@k2b/cloud` show no slot; they ignore the
new field.

Keep same-origin iframes allowed on provider routes. An operator's reverse
proxy or security headers must not set `X-Frame-Options: DENY` or a
`frame-ancestors` policy that blocks `'self'`. The provider remains responsible
for authorization: panel visibility grants no route or resource access.
Blocked framing prevents a provider from becoming ready; the slot shows **The panel
did not load** with **Try again**.
See [Offer a panel](/en/docs/platform/panels).

Chat and Assistant now register their existing workspaces as panel providers.
Assistant's conversation recovery uses the current Core AI API. Core's normal
AI migration adds the owner-bound `ai.conversation_creations` request ledger and
a submitted-draft lookup index on `ai.messages`; no manual configuration is
required. Keep this ledger when backing up or restoring AI data: deleted
conversations retain their request tombstone so replay cannot create a replacement.
Update Core before enabling the new Assistant consumer.

Editable providers can register the synchronous `onPanelBeforeLeave` guard
from `@k2b/cloud/browser/panel`. Updated hosts keep a guarded provider mounted
when it reports unsaved work; the provider owns saving and recovery. Deploy
the host and editable provider against this contract together. Older hosts
do not consult the guard. It does not replace application persistence or
guarantee recovery after browser termination.

### Panel context consent after the upgrade

The panel runtime now supplies place context through the first iframe URL and
subsequent same-origin messages. Providers served by Core need no consent;
every other provider receives context only after the person allows it. Older
application images do not report or receive this context. Rebuild applications
that use the new `Layout.context` or provider helpers against this runtime.

Core's normal migrations create `auth.panel_context_consent` before startup
completes; no manual migration or configuration step is needed. The
idempotent `panel-context-consent` migration adds one row per user and provider
app ID, holding `allowed`, `revision`, and `updated_at`. It preserves existing answers and
deletes a person's rows when their `auth.users` account is deleted. Include
this table in the existing Core database backup policy. The table stores
answers only, never resource refs or page context.

Keep provider `Referrer-Policy: same-origin` responses intact, and keep query
strings out of proxy logs and error reports. See the
[panel context contract](/en/docs/platform/panels#page-context).

## Roll out a release

Update Core first, then the applications. An application uses `@k2b/cloud` and
`@k2b/ui` of the release that Core runs, or of an earlier one, never of a later
one. With a later one, tables and dialogs can lose their shape, and buttons
cannot be pressed. The file `release.json` of each
[Cloud release](https://github.com/k2b-dev/cloud/releases) names the package
versions of that release under `npm`.

Before starting the production runner service, install the matching release's
AppArmor policy on every runner host and place its seccomp file at the path
configured in Compose. Coordinate Core and runner upgrades; see
[runner host prerequisites](/en/docs/operations/code-runner).

The production files are in `apps/cloud/deploy`. Run the `docker compose`
commands of these guides in that folder, or in your own copy of it with `.env` and
`secrets/` next to `compose.prod.yml`. An installation from before this folder
existed first follows
[Move to the new deployment folder](/en/docs/operations/deployment-upgrades#move-to-the-new-deployment-folder).

Render and inspect the deployment before changing platform containers:

```bash
export CLOUD_IMAGE_TAG=v0.8.0
docker compose -f compose.prod.yml config
docker compose -f compose.prod.yml ps --all
docker compose -f compose.prod.yml pull
```

On an upgrade, `ps --all` must list your existing containers. An empty list means
that Compose uses another project name than your installation, and a start would
create a second, empty one. Set `COMPOSE_PROJECT_NAME` in `.env` to the name that
`docker compose ls --all` shows. In a checkout,
[a command looks for the same mistake](/en/docs/operations/deployment-upgrades#check-the-installation-before-you-start-it).

Pull every image successfully before stopping or recreating services. For the
Sync v5 to v6 boundary (Redis to NATS JetStream), stop the complete old runtime
before starting the new release set.

The production Compose file is an application template, not a complete host
installation. Copy `.env.prod.example` to a protected `.env` in the same folder,
replace the example values, and supply persistent infrastructure and the existing Traefik
network before using it. Keep rendered Compose output private because it
contains resolved secrets. Follow the fresh-install order in Deployment
requirements for Core initialization, administrator sign-in, and app setup.

`bun run release:preflight` checks an already running fleet against the selected
release; it cannot pass before a fresh installation starts or while an older
release is still running. It needs `CLOUD_IMAGE_TAG`, `SYNC_NAMESPACE`,
`CLOUD_CORE_URL` (reachable Core origin) and `CLOUD_ADMIN_TOKEN` (an authorized
administrator bearer credential). Supply these through the process environment;
do not confuse that API credential with Core's temporary `ADMIN_LOGIN_TOKEN`
used on the sign-in page. `bun run release:preflight` also reads
`apps/cloud/deploy/.env`, or the `.env` beside the first file that you name with
`--compose`. If you adapt Compose, adapt the preflight's Compose
target and expected service inventory too.

Set `CLOUD_IMAGE_TAG` to the same value as in the deployment: a release tag
`vX.Y.Z`, or an immutable `sha-<commit>` tag. The preflight compares that tag
with the Cloud images in Compose, with the running Cloud containers and with
what each app reports: its version for `vX.Y.Z`, its build for `sha-<commit>`.
Images pinned by digest pass the image check. Postgres, NATS and other
services in the same Compose project keep their own versions and are not
compared.

## Check the rollout

After deployment:

1. confirm that the process stays running;
2. confirm that the application appears in gateway health;
3. inspect skipped or duplicate route warnings;
4. request one route through the gateway;
5. verify migrations and background workers;
6. verify Core identity key readiness and the internal JWKS response;
7. confirm the app reports its expected release and Sync version in Admin → Apps;
8. for a platform release, run `bun run release:preflight`;
9. stop one application instance and confirm registry cleanup.

See [Identity key operations](/en/docs/operations/identity-key-operations) for
normal signing-key rotation, KEK rewrap, and emergency revocation.

See [Runtime configuration](/en/docs/operations/runtime-configuration) before
setting container values.

### Assistant runtime assets

Assistant packages its chat runner worker, prelude and lazy CSV, sheet, finance
and PDF-reader chunks. The document stylesheet and fonts support PDF generation
through Gotenberg. Studio frames and local browser hosts have been retired; the
Assistant image needs no Chromium or production Playwright package.

Before upgrading an existing installation, follow [Studio retirement](/en/docs/operations/studio-retirement).

## Update theme preferences

Rebuild application images to receive the Automatic theme preference and its
head script. Existing `theme=light` and `theme=dark` cookies retain their
meaning. People without a saved choice follow their device's appearance.
Every Cloud page now also sets a functional `color-scheme` cookie (`light` or
`dark`, path `/`, one year, `SameSite=Lax`, `Secure` on HTTPS). It tells the
server the device's last appearance and holds no personal data. Add it to the
cookie list in your privacy notice if you keep one.
No data migration or configuration change is required. See
[Follow the person's theme](/en/docs/frontend/styling-and-accessibility#follow-the-persons-theme).

## Deploy App-PWA support

Applications can declare one independent [App-PWA](/en/docs/frontend/app-pwa)
under `/app/<id>/<surface>/`. Deploy the gateway with App-PWA support before
applications that declare `installable`; older gateways do not enforce its
worker and path boundaries. Registry readers on the new runtime validate the
complete declaration. A malformed declaration makes that application
unavailable through the gateway until its configuration is corrected.

The gateway now reserves `/app/<id>` and every descendant for app `<id>`,
including prefixes published by older applications. A root or ancestor fallback
cannot answer for a missing or rejected owner. Check custom deployments for
foreign claims in that namespace before upgrading and move those routes to
the owning application. Existing `/pwa` parts keep their own routing contract.

Only a declared App-PWA's exact `sw.js`, the Cloud mobile app's `/pwa/sw.js`,
and Core's existing `/service-worker.js` can load as service-worker scripts.
Custom workers at other paths are refused. Only Core's exact root push worker
keeps `Service-Worker-Allowed`; generated App-PWA workers cannot broaden their
scope. Path scopes do not isolate scripts from other trusted code on the
same origin, and these guards do not remove workers already installed by an
older deployment.

Build each declaring application with the standard `scripts/build.ts`, or use
`preload.ts` during development, from its pinned Cloud package. Ship the
complete `dist/public` directory: it includes both themes of its generated
PNG icons. Rendering runs in the existing bounded Linux native-worker process
during the build, not in the application server. An unknown Tabler icon or a
failed renderer fails the build. No new runtime service or environment variable
is required.

Verify the public manifest, icon, and `sw.js` below the declared scope without
a session cookie. The manifest's `id`, `start_url`, and `scope` must all equal
the neutral trailing-slash path. Verify that a different worker URL is refused,
and that `Service-Worker-Allowed` is absent from the generated worker response.

Use HTTPS and preserve service-worker request headers through any external
proxy. The generated worker keeps no private offline cache. A failed navigation
shows a neutral document; API calls and writes still need a network. Updated
workers wait until all windows of that installation close, so a deployment does
not replace a running customer page. Installation, Safari storage separation,
and Home Screen behavior still need verification on the target devices.

### Paired App-PWA devices and visits

Applications that opt into [App-PWA sessions](/en/docs/identity/app-pwa-sessions)
run their service's `setup()` in the normal application startup lifecycle. The
reserved `_cloud_pwa_*` tables live in that application's Postgres schema and
need the same backup coverage as its domain data. Pairing secrets are stored
as hashes. This contract supports the platform's PostgreSQL 15–17 range.

Configure the existing canonical public Cloud URL as HTTPS. The service uses
that origin for QR validation and same-origin requests, even when the upstream
request arrives over internal HTTP. Forward the `Origin`, `Cookie`, and
`X-App-Pwa-CSRF` headers unchanged through the trusted gateway. The application
must expose its explicit guest routes while keeping staff operations subject
to current web-session and application authorization.

The device can live at most 12 hours. Its initiating web session and owner
validity can shorten that lifetime. Customer visits last at most 60 minutes,
with a 15-minute idle deadline; status traffic does not renew them. Logout,
authority invalidation and device revocation close access to its visits.
Revocation and domain completion serialize in Postgres. Audit records include
app, owner, device and visit identifiers, without QR or signature content.

Applications can register a shared device once. `setup()` adds the
`_cloud_pwa_registrations` table and a nullable `registration_id` column; both
changes are additive. A registered browser keeps a persistent guest cookie for
up to 400 days but holds no authority on its own. Each use still follows the
12-hour and web-session rules above. Takeovers and unregistrations are audited
as `app_pwa.registration.*`. To retire a lost or stolen device, unregister it
in the application's staff screen. Taking a device over requires the
six-digit presence code it shows. A registration whose browser is gone can no
longer be taken over and stays listed as free: revoke such orphaned
registrations.

During a rolling upgrade, an older application replica does not know
registrations. It never grants access through them, but registered devices can
lose their registration:

- A bootstrap on an older replica rewrites the guest cookie as a session cookie,
  even while a use is running. The registration is lost the next time the PWA
  restarts.
- Without a running use, an older replica's bootstrap issues a new browser
  credential at once.
- A registration QR claimed on an older replica pairs an ordinary device and
  creates no registration.

Finish the rollout before registering devices. Rolling back to an older
version loses all registrations in practice, and the `registrations/*` staff
routes return 404. The rows remain until a later upgrade, but their devices
must be registered again.

Guest operations hold authority locks only for their bounded request
transaction. Category-policy reads also hold a shared settings-table lock, and
local device resource operations hold shared permission-table locks, so policy
or grant writes can briefly wait for the command. Handlers must finish within
the existing request budget and keep external work outside this transaction.
A timeout or database failure returns a recoverable error rather than a
successful completion.

Cancelling an active transaction can open one short-lived control connection
with the same configured database identity. Include these connections in the
Postgres connection budget. The database role must retain permission to cancel
its own backends; no superuser permission is required.

Use a separate browser profile without an employee sign-in on shared devices.
Installing under another path does not create a separate origin. The example
and this release do not migrate existing application share links or change
Cloud mobile-app pairing.
## Chat reactions after the upgrade

Chat's additive startup migration creates the message reaction table and indexes.
Existing messages have no reactions. No configuration or backfill is needed.
Reactions apply to every chat, including channels and named or archived threads.

Anyone who can read a text message can react, including read-only members,
channel audience readers, guests and service accounts. Credentials also need
`write` or `admin` scope: reacting writes the reader's own state, so a
read-scoped token cannot react. Resource grants still need only `read`.
User-delegated credentials react as their person; other service and agent
credentials react as their service account. Reacting does not join a channel.

Use these endpoints below `/api/chat/conversations/:conversation/messages/:message`:

| Method and path | Result |
| --- | --- |
| `PUT /reactions/:emoji` | Add your reaction; 204 with no body |
| `DELETE /reactions/:emoji` | Remove your reaction; 204 with no body |
| `GET /reactions` | `{ items: [{ emoji, count, own, people }] }` |

URL-encode the emoji path segment. Each reaction is one Unicode emoji grapheme,
validated with `Intl.Segmenter` and Unicode pictographic or regional-indicator
properties, including ZWJ sequences, skin tones, flags and keycaps. It must fit
in 32 UTF-8 bytes; invalid input returns 400. Each principal can hold at most
20 different emoji on one message, the product budget for one picker row group.
A message can carry at most 50 distinct emoji, the reaction bar's budget for
two wrapped lines. Exceeding these limits returns 409 with
`REACTION_PERSON_LIMIT` or `REACTION_MESSAGE_LIMIT`. Remove a reaction before
adding another. Repeated adds or removes preserve the same state and revision.
Reactions share the existing send limits: 10 writes per principal and chat in
10 seconds and 60 per principal in 60 seconds. A limit returns 429 with
`Retry-After`; retry after that many seconds.

Groups are ordered by their first remaining reaction. `own` refers to the
caller's access subject; `people` contains up to 10 display names, newest
reaction first, with the standard principal-label fallback and no account IDs.
History, snapshots, single-message reads, send responses and changes include
`reactions: [{ emoji, count, own }]`, or an empty array. Pages load their reaction
summaries in one grouped query. Unavailable chats or messages, including system
and deleted messages, return the same `NOT_FOUND` 404 as message reads.

A changed reaction advances the message and conversation revisions. Changes
reads therefore include that message again. One conversation live hint carries
`{ type: "reactions", conversationId, messageId, rev }`; consumers fetch
`GET /reactions` for their own projection. Message live events carry no
viewer-specific reactions. The browser store updates optimistically, restores
failed changes and throws the failure for the caller to display. It fetches
once per loaded message in a live batch and ignores older revisions.

Reactions leave read state, unread counts, sidebar order and notifications
unchanged. Leaving a chat preserves the principal and display name on existing
reactions; deleting the message removes them.

## Mobile app runtime updates

Rebuild Core, the `pwa` shell, and applications with mobile parts to receive
restart recovery, account-scoped local drafts, and safe foreground updates.
The existing keepalive reports registered build identities; each page compares
its own build and Core's shared-asset build. Publish a distinct release label
for each build, including independently deployed parts. Unnamed `local` and
`development` builds do not trigger update reloads. A temporarily absent
registry entry does not trigger a reload.

The manifest keeps its `/pwa/` id and changes its start URL to `/pwa/?launch`.
Browsers decide when installed apps adopt manifest changes; installations that
retain the old start URL may need reinstalling to resume with a still-valid
session. The last-page cookie is functional, scoped to `/pwa/`, and contains no
credentials. Include it in an operator-maintained cookie notice. The service
worker still stores no pages, code, or API responses. No database migration or
new environment variable is required. See
[Pages in the mobile app](/en/docs/frontend/mobile-app-pages).

## Standalone speedtest image

The release image set includes `cloud-speedtest`, an optional service without Cloud dependencies. It is not part of the application Compose stack. See [Run a speedtest server](/en/docs/operations/speedtest-server) for ingress, anonymous IP budgets, optional UDP, scripts and changed result definitions. Provisioning the default hostname is a separate operator task.
