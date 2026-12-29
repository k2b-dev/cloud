---
title: Monorepo development
navTitle: Monorepo development
section: Operations
order: 1110
description: Develop a built-in application inside the Cloud monorepo.
tags: [development, monorepo, docker]
updated: 2026-12-25
---

# Monorepo development

Use the monorepo when you change the platform or a built-in application.

Docker Compose runs infrastructure and application services. Source folders are
mounted into the containers. Restart the affected services after edits, as
described below.

## JSON Schema pattern correction

The workspace pins a Zod importer patch under `patches/` so capability and event
patterns keep Unicode semantics, including `\p{…}` property escapes. Install
with `bun install --frozen-lockfile` and rebuild affected images to include it;
copying an older `node_modules` directory does not apply dependency patches.
Registration payloads and schema hashes are unchanged.

Capability compilation also checks Unicode regex syntax independently of the
installed Zod version. A provider with an invalid pattern now fails at startup
with its operation and schema path, before Core can omit that operation. Fix
legacy identity escapes or character ranges in the named declaration and use
Unicode (`u`) regular expressions. Valid existing patterns need no migration.

## Start the core stack

```bash
bun install --frozen-lockfile
bun run dev
```

Open `http://localhost:3000`.

The local administrator login is `/auth/login?method=admin` with token
`dev-admin`.

`bun run dev` starts Postgres, Valkey, a second Valkey for integration tests, a persistent single-node NATS JetStream server, Geo, Filegate, Gotenberg, and ClickHouse in the
background. It then stays in the foreground and runs the gateway, Gateway Ops,
Core, Dashboard, Accounts, Assistant, and the Cloud app shell (`app-pwa`).

Use `bun run dev:full` only when you need every optional application.

Code checks, tests and runs need the separate `runner` profile. Before starting
it, load the supplied AppArmor profile on the Docker host and enroll its app
key as described in [Scaling runners](/en/docs/operations/code-runner).
Docker refuses to start the runner when the named profile is missing.

`bun run dev:down` removes the application stack but keeps the infrastructure
available for quick restarts. Stop the infrastructure too with
`bun run dev:down --infra` when it is no longer needed.

| Root command | What it does |
| --- | --- |
| `bun run dev` | Start the infrastructure and the core services |
| `bun run dev:full` | Start the infrastructure, core, and every optional application |
| `bun run dev:down` | Remove the application stack, keep the infrastructure |
| `bun run dev:instance start\|check\|remove` | Give the checkout a stack of its own, check the code it runs, or delete it |
| `bun run dev:seed`, `dev:record` | Load made-up data, record a page of the running stack |
| `bun run dev:start`, `dev:stop`, `dev:restart`, `dev:rebuild` | Manage individual applications |
| `bun run dev:logs`, `dev:status`, `dev:help` | Inspect the stack and list commands |
| `bun run dev:cld -- <args>` | Run the checkout's CLI against the local gateway |
| `bun run check` | Repository rules, formatting, and every package typecheck |
| `bun run format` | Format the workspace |
| `bun run test [--integration] [--shard n/m]` | Run tests; see [Testing](/en/docs/contributing/testing) |
| `bun run release:preflight` | Check a running fleet against a release; see [Build and deploy](/en/docs/operations/build-and-deploy) |

## Keep one stack per checkout

The development commands name the Compose project after the folder of the
checkout: a checkout in `cloud` runs as project `cloud`. A worktree in another
folder is a project of its own, with its own containers and volumes, so its
commands never change or remove the stack of the first checkout. The two stacks
have the same ports and container names. Stop one with
`bun run dev:down --infra` before you start the other, or
[run a second stack beside the first](#run-a-second-stack-beside-the-first). To
choose another name, set `COMPOSE_PROJECT_NAME` in your shell or in the checkout's
`.env`.

The two files, `apps/cloud/compose.yml` for the infrastructure and
`apps/cloud/compose.dev.yml` for the applications, have no name of their own. When
you call Compose directly, run it in the top folder and pass the name with `-p`:

```bash
docker compose -f apps/cloud/compose.yml -p cloud ps
```

Without a name, Compose stops with an error. In the commands on this page,
replace `cloud` with the folder name of your checkout. Compose does not read the
checkout's `.env` in a direct call. If you have one, add `--env-file .env` before a
command that starts containers. If `COMPOSE_PROJECT_NAME` is in it, as after
`bun run dev:instance start`, always add it and leave out `-p`.

## Change host ports

The development stack publishes every port on `127.0.0.1` only. Other machines
cannot reach it; for remote access, use an SSH tunnel or a reverse proxy.

If another Postgres, Valkey, NATS, or ClickHouse already uses its default port on the same
host, move the host port before `bun run dev`. Set the variables in your shell
or in a `.env` in the top folder of the checkout. Bun reads it there, and the
development commands pass it to Compose:

```bash
CLOUD_DEV_POSTGRES_PORT=55432
CLOUD_DEV_VALKEY_PORT=56379
CLOUD_DEV_TEST_VALKEY_PORT=56380
CLOUD_DEV_NATS_PORT=54222
CLOUD_DEV_CLICKHOUSE_PORT=58123
```

The defaults are `5432`, `6379`, `6380`, `4222`, and `8123`. Containers still talk to each
other on the default ports, so only host-side clients change: use the new ports
in `DATABASE_URL`, `REDIS_URL`, `NATS_SERVERS`, and the `CLOUD_TEST_*` URLs.

The other published ports move the same way: `CLOUD_DEV_PORT` (gateway, `3000`),
`CLOUD_DEV_NATS_MONITOR_PORT` (`8222`), `CLOUD_DEV_FILEGATE_PORT` (`4000`),
`CLOUD_DEV_GOTENBERG_PORT` (`3001`), and `CLOUD_DEV_COLLABORA_PORT` (`9980`).
With another gateway port, also set `APP_URL` to `http://localhost:<port>`.
Filegate uses its port inside the network too, such as `http://filegate:4100`.

## Run a second stack beside the first

```bash
bun run dev:instance start notebooks   # with gateway, core and dashboard
bun run dev:instance remove            # only this stack, with its volumes and images
```

`start` writes a project name, a prefix for the container names, and free ports to
the checkout's `.env`, so each instance needs its own checkout. The
[`verify-cloud`](https://github.com/k2b-dev/cloud/blob/main/skills/verify-cloud/SKILL.md)
skill shows how to try a change on such a stack.

## Serve the stack under another address

When the stack is reached through a reverse proxy or tunnel, for example
`https://cloud.dev.example`, set that address as `APP_URL` in the checkout's
`.env` before `bun run dev`. Cloud uses it for links, OAuth redirects, and the
same-origin checks on sign-in; with the default `localhost:3000`, signing in
through the other address fails when the terms are accepted. Development
Filegate also accepts browser requests from this origin. `bun run test` keeps
`.env` away from tests; see [Testing](/en/docs/contributing/testing#run-integration-tests).

```bash
APP_URL=https://cloud.dev.example
```

## Test the Cloud app on a device

On iPad, test Safari's **Share → Add to Home Screen** steps before JavaScript
runs, then pair the installed app. When pairing on the same iPad, copy the
link from **App → Pair a device** on the web and paste it into the app.

The Cloud app is unreleased. Its shell (`app-pwa`) runs in the core development
stack, while `apps/cloud/deploy/compose.prod.yml` starts it only with the `unreleased` profile.

A device cannot reach `localhost`, and browsers install apps and register
service workers only over HTTPS. To try the app on a device:

1. Serve the stack through an HTTPS reverse proxy or tunnel, as described in
   [Serve the stack under another address](#serve-the-stack-under-another-address).
2. Make sure the `app.url` setting is that HTTPS address. `APP_URL` sets it
   only while no value is stored; otherwise, change the URL in
   Administration → Settings. Pairing and renewal accept only requests whose
   `Origin` is this address.
3. Use the same address on the computer and on the device. Pair the device from
   `/me/security` on the computer, or open `/pwa/` on the device to install the app
   first.

## Connect Pulse to development ClickHouse

`apps/cloud/compose.yml` runs ClickHouse 26.9.19.9 with its own
`pulse_clickhouse_data` volume. `ensureInfra()` prepares `.local/clickhouse/`
with mode `0700` and creates `credentials.env` (admin credentials) and
`pulse_service.password` once, both mode `0600`. Existing values are never
overwritten or printed. To prepare just these files, use
`bun scripts/dev-clickhouse.ts` (`--help` explains it).

Once the stack and Pulse are running and the workspace CLI is signed in as a
Cloud admin, run the setup once. The client inherits `CLICKHOUSE_USER` and
`CLICKHOUSE_PASSWORD` inside the container, so the admin password is absent
from shell arguments and host output:

```bash
set -o pipefail
bun run dev:cld -- pulse admin store setup-sql --password-file .local/clickhouse/pulse_service.password |
  docker compose -f apps/cloud/compose.yml -p cloud exec -T clickhouse clickhouse-client --multiquery
bun run dev:cld -- pulse admin store set --url http://clickhouse:8123 --password-file .local/clickhouse/pulse_service.password
bun run dev:cld -- pulse admin store check
```

The address saved by Pulse uses the container network. Host-side integration
tests use loopback instead. Load the local admin credentials into an admin URL
without printing them (leave shell tracing off):

```bash
set +x
set -a
. ./.local/clickhouse/credentials.env
set +a
export CLOUD_TEST_CLICKHOUSE_URL="http://${CLICKHOUSE_USER}:${CLICKHOUSE_PASSWORD}@127.0.0.1:${CLOUD_DEV_CLICKHOUSE_PORT:-8123}"
unset CLICKHOUSE_USER CLICKHOUSE_PASSWORD CLICKHOUSE_DEFAULT_ACCESS_MANAGEMENT
bun run test --integration --filter apps/cloud/services/pulse
unset CLOUD_TEST_CLICKHOUSE_URL
```

The fixture uses `pulsetest_<8 hex>_` per process, not the saved `pulse_`
connection. It removes only that namespace's databases and access objects.
Connecting is optional in this release; existing Pulse features stay on Postgres.

## Test Filegate locally

Development infrastructure includes Filegate 7.1.0 for Files (`filesv2`) development.
To prepare its backend token and configuration and start only Filegate:

```bash
bun scripts/dev-filegate.ts
docker compose -f apps/cloud/compose.yml -p cloud up -d --no-deps --wait filegate
docker compose -f apps/cloud/compose.yml -p cloud exec filegate /app/filegate status
```

Use `http://filegate:4000` from Cloud containers and `http://127.0.0.1:4000`
from the host. Direct transfer leases use the latter address. Open Cloud at
`http://localhost:3000` so its cookies do not share Filegate's host; ports alone
do not isolate cookies. Browser CORS permits `http://localhost:3000`,
`http://127.0.0.1:3000`, and the origin of `APP_URL`. Only the loopback
interface publishes Filegate's port, so previews and transfers work only in a
browser on the development machine.

The configuration is generated in the Git-ignored `.local/filegate/conf.yaml`,
with its digest in `.local/filegate/conf.env`. Filegate reads the
configuration only on start. When it changes, for example after a new
`APP_URL`, the next `docker compose up` recreates the container, whether you
run it yourself or `bun run dev` runs it.

The backend token is stored in the Git-ignored `.local/filegate/token` file
with mode `0600`. Repeated setup retains it. Supply it only to the application
backend; never include it in browser code or public links.

| Root | Container path | Index | Version history | Managed | Unix execution |
| --- | --- | --- | --- | --- | --- |
| `cloud` | `/data/cloud` | On | On | On | Off |
| `freeipa` | `/data/freeipa` | Off | Off | Off | On |

Each root and Filegate's state have separate persistent Docker volumes.
The `freeipa` root is local test storage, not an NFS mount or a FreeIPA server.
Both capability combinations are deliberate test fixtures, not provider rules.
Because `cloud` is indexed and managed, Filegate reports stable file IDs
(`stableIds`) for it; `freeipa` has none. The volumes need no migration when
the image changes; the next `docker compose up` recreates the container.
The daemon limits individual test uploads to 1 GiB.

This development container runs as root with only `CHOWN`, `DAC_OVERRIDE`,
`FOWNER`, `FSETID`, `SETUID`, and `SETGID` capabilities to test Unix execution,
numeric ownership, setgid, and POSIX ACLs. It is not a production privilege
recommendation or proof of NFS behavior.
The published image uses `linux/amd64`; Docker Desktop uses emulation on ARM.

## Test Collabora locally

Development infrastructure also includes Collabora Online (CODE) for Files
document editing. It listens on `http://localhost:9980` for browsers, while
Collabora itself reaches Cloud through the `gateway` service name. Point
Files at it with the administrator CLI:

```bash
bun run dev:cld -- filesv2 admin configuration get --json > filesv2.json
# add to filesv2.json:
#   "collabora": { "url": "http://localhost:9980", "internalUrl": "http://collabora:9980",
#                  "wopiOrigin": "http://gateway:3000", "documentFormat": "odf" }
bun run dev:cld -- filesv2 admin configuration set --input-file filesv2.json --json
```

The container allows `gateway:3000` as WOPI host and `localhost:3000` as frame
ancestor, runs without TLS and without the jail mount helper, and has the
welcome dialog, admin console and AI features disabled. These are development
settings, not production ones.

## Work on one application

```bash
bun run dev:start grids
bun run dev:logs grids
bun run dev:status grids
```

| Command | Result |
| --- | --- |
| `dev:start <app...>` | Starts existing images and waits until the applications are ready |
| `dev:stop <app...>` | Stops containers without removing them |
| `dev:restart <app...>` | Reloads mounted source with existing images and waits until ready |
| `dev:restart --running` | Reloads running Cloud services one at a time with existing images |
| `dev:rebuild <app...>` | Rebuilds applications and waits until they are ready |
| `dev:logs <app>` | Follows one application log |
| `dev:status [app]` | Shows stack or application status |
| `dev:help` | Lists commands and application names |
| `dev:down` | Removes the development stack |

Run these commands in the checkout whose folders the running stack mounts. In
another worktree, run the tests there and `docker build` for a changed image, or
give it [a stack of its own](#run-a-second-stack-beside-the-first).

Development containers do not watch the bind-mounted source tree. Refresh only
the boundary changed by the task:

| Changed source | Refresh |
| --- | --- |
| `apps/cloud/services/<app>/src` | Restart the owning application |
| `apps/cloud/services/gateway/src` | Restart `gateway` and `gateway-ops` |
| `packages/cloud/src` or `packages/cloud/scripts` | Restart all running Cloud services |
| `packages/ui/src`, `packages/ssr/src`, or `packages/stdlib/src` | Rebuild only the consumers needed for the task |
| Dependencies, package manifests, or Dockerfiles | Rebuild affected applications |

`dev:restart` recreates containers with their existing image so current mounts
and Compose commands apply, then waits for direct readiness. It never builds an
image. `dev:restart --running` does not include Postgres, Valkey, or the other
infrastructure services because those use the separate infrastructure Compose
file. It restarts services one at a time to bound startup CPU and memory.

A command that exits successfully has observed each requested application's
direct `/_cloud/ready` endpoint. `dev:status` reports `ready`, `starting`, or
`unhealthy`; a merely running container is not considered ready.

## Use the current CLI

Run the CLI from this checkout when testing the development server:

```bash
bun run dev:cld -- apps list --json
bun run dev:cld -- notebooks ls
```

The alias executes `apps/cloud/cli/src/index.ts` and targets
`http://localhost:3000` by default. Pass another `--server` when the development
gateway uses a different origin.

The development CLI keeps its own configuration under `.local/cld/` in the
checkout: profiles, sign-ins, plugins, and locks. It never reads or changes the
installed `cld` configuration, and it writes no agent skill until you add a
target with `bun run dev:cld -- skills add <directory>`. Sign in once with
`bun run dev:cld -- login`. In the browser that opens, use the local
administrator login with token `dev-admin` described above. Delete `.local/cld/` to start over.

Do not use an installed `cld` for development verification because its release
may lag behind the checkout. Use the installed CLI when operating a deployed
Cloud installation.

## Test app sign-in locally

Use the development Cloud at `http://localhost:3000` and the authenticator at
`http://localhost:4178`. Configure only your development instance:

```bash
bun run dev:cld -- admin app-sign-in config get --json
bun run dev:cld -- admin app-sign-in config set --config '{"enabled":true,"origin":"http://localhost:4178","adminPairing":false}' --yes
```

Reuse the authenticator server if it is running, or start it with
`bun run --cwd apps/cloud/pwas/pwa-auth dev`. Follow [Pair a device](/en/docs/accounts/devices#pair-a-device)
and [Sign in with the app](/en/docs/accounts/app-sign-in#sign-in-with-the-app).
Use a separate browser profile for the login being approved, and keep your
working recovery method.

Use `localhost`, not a numeric IP, for passkey development. A phone's
`localhost` does not reach your laptop: phone testing needs reachable HTTPS
addresses for both websites. The development PWA does not register a service
worker; use a production build to check installation and offline startup.

## Preview documentation links locally

The documentation development server uses Bun hot reloading. After startup,
transient source errors keep the last working HTTP handler available until a
successful reload. The UI build marker still gates initial asset loading.

Start or refresh the local Fibel server from `apps/cloud/docs/compose.yml` and point
your development Cloud at it:

```bash
docker compose -f apps/cloud/docs/compose.yml up --build -d --wait --renew-anon-volumes
bun run dev:cld -- admin documentation set --url http://localhost:4187 --yes
```

`--renew-anon-volumes` replaces the container's `node_modules` volume, so a
dependency update takes effect instead of the previous install being reused.

Reload Administration and open a **Documentation** link. Use the actual Fibel
port if it differs. This address works only for browsers on the development
machine. See [local documentation](/en/docs/contributing/document-cloud-core-changes#use-the-local-documentation)
for server and agent setup.

## Manage dependencies

Declare every dependency in the workspace that imports it. The isolated Bun
linker intentionally prevents one package from relying on another package's
installation.

Shared versions live in the root workspace catalog and private packages refer
to them with `catalog:`. Keep one-off dependencies exact in the owning package.
Published packages use concrete versions because their npm artifacts must not
contain workspace catalog references; their peer dependencies remain explicit
compatibility ranges.

`bun install` applies the three-day release-age gate when it resolves a new npm
version. The first-party `@k2b/fibel`, `@k2b/filegate`, `@k2b/nessi`,
`@k2b/rsql`, `@k2b/stdlib`, and `@k2b/sync` packages are the exceptions so a
coordinated Cloud update can use a new trusted release immediately; Cloud's own
packages take `@k2b/stdlib` from the workspace, and the exception remains for
other first-party packages that depend on it, such as `@k2b/fibel`. `@k2b/ssr`,
`@k2b/stdlib`, and `@k2b/ui` are workspace packages and never come from npm here. Dependency lifecycle scripts are denied by
default. Add no trusted package without verifying why its install script is
required.

Commit the updated `bun.lock` with the manifest change; `bun run check`
verifies both. See [Dependency policy](/en/docs/contributing/dependency-policy)
for root overrides and patches.

## Use one Compose network

The development files use the implicit Compose project name, the folder name of
the checkout. In the standard checkout, that name is `cloud`.

Applications resolve infrastructure by name inside the project's network. A
`-p` value on a single Compose command can put services on different networks.
Set the project name for the whole checkout, as `bun run dev:instance` does.

Only the gateway publishes a host port. Do not publish each application.

## Configure local NATS accounts

`bun run dev` prepares three NATS accounts under `.local/nats` before starting
infrastructure:

- `DEV` holds the application streams. Applications connect without
  credentials.
- `TEST` holds the streams of integration tests. Tests authenticate with
  `.local/nats/test.creds`. The account may reserve at most 50 GiB of
  JetStream storage: enough for four parallel integration runs at their peak
  of about 8 GiB each, plus the streams of a killed test process. Test runs, and
  the streams they leave behind, therefore cannot exhaust the storage of
  `DEV`.
- `$SYS` serves the Gateway Ops diagnostics. Its seed is mounted only in
  Gateway Ops.

NATS enables JetStream only when the `TEST` limit fits into its storage, by
default 75% of the free disk space of its volume at startup. Keep about
67 GiB free for Docker; otherwise the NATS container stops with
`insufficient storage resources available`.

The seeds and `test.creds` stay outside Git. Before invoking infrastructure
Compose directly, run `bun apps/cloud/services/gateway-ops/scripts/dev-nats.ts`.

Application streams used to live in the global `$G` account. The first start
of the NATS container with these accounts moves the existing JetStream store
into `DEV`, so the streams keep their data.

## Add a built-in application

A new application has three source inputs: its folder under
`apps/cloud/services`, its service in `scripts/templates/compose.dev.yml`,
and its service in `scripts/templates/compose.prod.yml`. The root `package.json`
lists every folder there as a workspace. Run
`bun scripts/generate-app-deployments.ts` and include the generated Compose
files and development key fixtures in the change. The generator preserves
existing development identities and creates fixtures for new workspace apps;
no manual seed, public key or fingerprint is needed. Image names, the release
set, and the CI matrix derive from `scripts/workspace.ts`; the `app-set`
check in `bun run check` fails when the workspace and generated files disagree.

The development service needs:

- any application-owned image settings;
- the generated bootstrap environment and secret mount;
- the Cloud source and script mounts;
- its own source mount;
- the shared stylesheet;
- the Cloud preload script and Bun start command.

An HTTP application registers itself at startup. The gateway discovers it from
the shared registry.

An application that is built on `main` before its release gets
`profiles: ["unreleased"]` on its production template service. Its image is
built and published, but a plain `docker compose up`, the release smoke, and
the upgrade preflight leave it out. Compose starts it only with
`--profile unreleased` or when the command names the service, and both are
for test installations. Until its release it has no row in the
deployment requirements and no catalog page. Chat (`app-chat`) is unreleased
this way; in development it is an optional application, so start it with
`bun run dev:start chat` or `bun run dev:full`. The Cloud app (`app-pwa`) is
unreleased the same way but starts with the default development stack. The
pull request that releases the application removes the profile line.

An application that no installation should get before a switch, not even a test
installation, goes on the list `unreleasedWorkspaces` in `scripts/workspace.ts`
instead. It runs in development only: the generator leaves its service and its
key out of the production Compose file, no image is built for it, and the
public API reference does not show it. Its ID is not reserved either, so an
operator's own app that uses the name keeps running. The `app-set` check fails
while such an application is missing in development, or appears in production,
among the release images, or in the list of reserved IDs.

Its service stays in both templates. The pull request that releases it takes it
off the list, runs the generator again, and runs
`bun scripts/check.ts app-set --fix`, which reserves the ID. From then on, another
app with this package name no longer starts, so that pull request is a
[breaking change](/en/docs/contributing/release-process#describe-the-change).

A worker without HTTP routes should be a separate service. It should not
register application routes.

## Run checks

```bash
bun run check
bun run test
```

Before a pull request, the focused package checks below are usually enough;
see [What CI runs](/en/docs/contributing/testing#what-ci-runs).

`bun run check` runs the repository rules under `scripts/checks/` (dependencies,
import boundaries, package cycles, service API contracts, localization,
capability presentation, CSS architecture, access editor mounting
(`access-editor-mounts`), the application set,
formatting) and every package typecheck.
A new rule is one module under `scripts/checks/`.

Typecheck runs on TypeScript 7, which has no stable compiler API before 7.1.
Code that parses or checks TypeScript source, such as these rules, imports
`@typescript/typescript6`; the main `typescript` entry exports only its
version. The `typescript` package also no longer contains the `tsserver` that
an editor's workspace TypeScript version used. Use an editor with TypeScript 7
support, such as the TypeScript 7 extension for VS Code, so its diagnostics
match `bun run check`.

The root test command runs every workspace in a separate process. It uses each
package's `test` script when one exists, preserving package-specific builds
and preloads. Workspaces without a test script and root-owned tests still run
in isolated Bun test processes. Each workspace's `*.behavior.test.*` files run
in one more process with browser conditions and the Solid DOM preload; see
[Testing](/en/docs/contributing/testing#write-behavior-tests).

For a focused package:

```bash
bun run --cwd apps/cloud/services/grids typecheck
bun run test --filter apps/cloud/services/grids
```

See [Frontend testing](/en/docs/frontend/testing) for browser-facing checks.

### Run integration checks

Integration suites gate themselves on `CLOUD_TEST_*` variables through
`scripts/fixtures/test-infra.ts`. Without them, `bun run test` skips the
integration files and reports which ones. With them, the suites run and fail
loudly when a target is unreachable:

```bash
CLOUD_TEST_DATABASE_URL='postgres://postgres:postgres@127.0.0.1:5432/cloud_{checkout}_test' \
CLOUD_TEST_NATS_SERVERS=nats://127.0.0.1:4222 \
CLOUD_TEST_NATS_CREDS_FILE=/path/to/cloud/.local/nats/test.creds \
CLOUD_TEST_VALKEY_URL=redis://127.0.0.1:6380 \
bun run test --integration
```

`CLOUD_TEST_NATS_CREDS_FILE` puts the tests into the `TEST` account
([Configure local NATS accounts](#configure-local-nats-accounts)). It must be
the absolute path of `.local/nats/test.creds` in the checkout that runs the
development stack, also when the tests run from a worktree. Without it, a test
connection lands in `DEV`, and the fixture refuses to run.

`CLOUD_TEST_VALKEY_URL` points at the tests' own Valkey on port `6380`, not at
the applications' Valkey on `6379`. Cache keys such as `settings:<key>` carry
no namespace, so a shared instance would mix the running stack's cached
settings, for example `app.url`, with the tests' values. The test Valkey keeps
no data across restarts.

If you [changed the host ports](#change-host-ports), use them in these URLs.
The expanded database name must end in `_test`; the fixture refuses anything
else so a run can never touch the development database. `{checkout}` gives
each worktree its own database, so forward-only migrations from one branch
do not change another branch's test schema. `bun run test --integration`
creates the database if missing before applying migrations; the PostgreSQL
role needs permission to create databases. See
[Run integration tests](/en/docs/contributing/testing#run-integration-tests)
for the database name token rules.

Files (`filesv2`), Grids PDF rendering, and Assistant chat suites additionally read
`CLOUD_TEST_FILEGATE_URL`, `CLOUD_TEST_GOTENBERG_URL`, and `CLOUD_TEST_RSQL_URL`.
[Testing](/en/docs/contributing/testing) lists every variable and what the pull
request gate and the nightly run execute.

Mail's initial schema comes from `apps/cloud/services/mail/src/schema.sql` and records
`1 (baseline)`. The account-assignment upgrade also records the compatibility
marker `2 (principal_assignees)`. The previous baseline-only image refuses this
marker at startup; stop every older Mail process before migrating. See the
[Mail assignment cutover](/en/docs/operations/mail-assignee-cutover) for preflight,
verification and recovery.

The removed 1..126 migration chain remains unsupported. Unknown legacy or
newer histories are refused before additions run. A schema-history error on an
upgraded installation is not a reason to drop the schema or remove its markers.

### Run Sync integration checks

The Compose cluster exposes NATS on `127.0.0.1:4222` (or `CLOUD_DEV_NATS_PORT`) and monitoring on
`127.0.0.1:8222`. Host-side clients set `NATS_IGNORE_CLUSTER_UPDATES=true` so
they keep using the reachable seed address. Containers use the three
`ipa_nats_1` through `ipa_nats_3` addresses instead.

After a dependency change, run `bun install --frozen-lockfile` and rebuild the
affected applications. Restarting mounted source alone does not refresh the
container's installed packages. Verify `/_cloud/ready`, an actual application
route, and background job or schedule execution. A container marked healthy
is only the first check.

With the full development stack running, verify the fleet inventory, Sync
resources, schedules, authorization, and admin pages over HTTP:

```bash
docker exec app-core bun apps/cloud/services/core/scripts/sync-dev-smoke.ts
```

This local-only check creates a temporary test account and session and removes
them afterward. It does not invoke application jobs or provider operations.

For isolated broker recovery, run
`packages/cloud/scripts/sync-recovery-smoke.ts` with `prepare`, then `recover`
using the same unique `--namespace cloud-recovery-smoke-<suffix>`.
Leave NATS running across the printed minute boundary. The check verifies a
retained job, a missed scheduled tick, and their acknowledgments, then removes
its own broker resources. It can bracket a full application restart, but does
not replace recovery tests for each application's domain work.

## K2B package and image migration

The repository is now `k2b-dev/cloud`. Update an existing checkout with
`git remote set-url origin https://github.com/k2b-dev/cloud.git`.

Application releases use `@k2b/cloud`. When migrating an existing application,
update its package dependency and all Cloud import prefixes together.
`@k2b/ui` has its own package and independent release cycle.

Cloud-owned production images use `ghcr.io/k2b-dev/cloud-*`. Deploy one
complete release with `CLOUD_IMAGE_TAG=vX.Y.Z`; retain the previous image
digests until the upgraded installation is verified. External Filegate and Geo
images keep their own repositories and release paths.

The CLI installer and updater verify releases signed by
`k2b-dev/cloud/.github/workflows/release.yml`. No CLI GitHub releases existed
under the former repository owner at transfer time.

## Single-node development JetStream

The local stack uses `ipa_nats_1` with `SYNC_REPLICAS=1`. Production keeps the
platform default of three replicas. Set the same replica count on every process
in one installation. A different replica count does not migrate existing streams;
Sync reports configuration drift rather than silently rewriting durable state.

Before moving an existing three-node dev installation, stop the application
fleet, back up all streams with their consumers, and restore into the new
`ipa_nats_data` volume with one replica. Convert explicitly replicated consumer
configurations to one replica as well. Preserve stream metadata, sequences and
durable consumer acknowledgment state; verify before restarting applications.
The old `ipa_nats_1_data`, `ipa_nats_2_data`, and `ipa_nats_3_data` volumes must
remain available until migration verification succeeds. Do not use `down -v`.
Use a separate three-node cluster for replication and failover tests.

## Application-scoped SSR builds

Development and production build islands from two SSR component roots: the
selected app's `src/` and Cloud's framework `src/`. The build scripts resolve `APP_DIR` before
loading the app configuration. The workspace root stays the base for island IDs
and development assets. Other apps and UI test fixtures are not scanned.
Production builds no longer compile every app and then discard unrelated island
entries. Imported dependencies still participate in the selected app's bundle.

An SSR dependency update requires rebuilding affected application images;
restarting source-mounted containers alone keeps their old installed dependency.

## App launcher in global search

The shell now adds app entries from each request's authorized navigation
catalog, including Administration for administrators. Application aliases reuse
`searchLinks` at `nav.href`; there is no new environment setting, service or
data migration. Deploy the shared Cloud package and application declarations
together through the normal image release. Destination routes continue to
enforce their own authorization. See [Universal search](/en/docs/platform/search).

## Workflow inference budgets

Workflow AI uses `ai.workflow_attempt_timeout_ms` and
`ai.workflow_queue_timeout_ms` (both 60,000 ms by default). Keep these budgets
consistent across workers. Queue overload rejects new work; failed run details
provide the recovery path after capacity recovers. The queue deadline includes
application downtime: pending tasks older than the queue budget fail visibly on
restart and require a workflow retry. Graceful shutdown requeues interrupted
attempts before draining the worker.

The reject-on-full policy uses the new `cloud.workflow-ai.v2` Sync resource,
because an existing discard-oldest stream cannot change that policy in place.
On upgrade, Postgres recovery submits pending tasks to the new resource and
expires missing deliveries visibly. Drain old workers before starting v2 workers:
legacy workers do not maintain the database heartbeat, so mixed versions can
expire healthy legacy attempts. Then remove the legacy
`cloud.workflow-ai` resource through the installation's NATS administration;
retain its diagnostics until every associated Postgres task is terminal. Do not
delete pending domain tasks to clear a queue.

`mail.workflow_ai_body_max_chars` defaults to 20,000, the long-input pilot budget.
The complete request still has to fit the existing 100,000-byte JSONB limit.
Increasing the body allowance does not bypass that storage constraint. Oversize
messages require narrower workflow input or manual inspection, followed by retry;
the stored mail remains intact.

`ai.workflow_budget` is an admin text setting containing JSON. Its default is
`{"maxStepsPerSource":2,"tasksPerMinute":10,"burst":20,"sourcesPer24Hours":2000,"scopeConcurrent":1,"globalConcurrent":4}`.
Restart all AI workers after changing `globalConcurrent`; other budget fields apply to new work. Postgres serializes short admission
transactions across replicas; reservations count queued and running work.
Capacity and rate admission rejections use bounded workflow retries; source and
daily limits are terminal. Exhaustion remains visible in run details. The rolling ledger
survives deletion of a workflow run and is pruned after 24 hours. Failed or
canceled tasks release their logical source slot; minute/day accounting stays
charged. Non-message Mail runs use the run identity as source, within the same
mailbox and installation budget. Successful
cache entries live with their source task, rather than acquiring a second
retention policy.

The defaults are a pilot operating budget, not a measured production SLA: two
steps allow classification and optional extraction; the benchmark exercised four
concurrent calls. The mailbox minute/day limits constrain spend and isolate a
burst until real arrival rates and configured prices justify a change. Existing
priced background cost stops still apply. Check run details for the stable
capacity, rate, daily, source and provider failure codes, then inspect or retry
messages. Exhausted capacity/rate retries retain their AI error code with
`details.retryExhausted: true`; a large backfill may require another retry.
`--retry-failed --recompute-ai` deliberately bypasses successful-result
reuse while preserving every admission limit and permission check.

The shared Workflow AI consumer also uses the registry budget’s `globalConcurrent`
value as its global NATS in-flight bound and each process's worker concurrency,
including unscoped callers. This prevents one slow call from blocking other
admitted work behind a serial worker. Changing
that resource setting requires the same deliberate Sync migration as other
durable consumer configuration changes.

## Regenerate deployment templates

Compose app environment and secret mounts are generated from the environment
registry and workspace. Edit service configuration in
`scripts/templates/compose.dev.yml` or `scripts/templates/compose.prod.yml`,
then run:

```bash
bun scripts/generate-app-deployments.ts
bun scripts/generate-config-docs.ts
```

The configuration check verifies both outputs. Full startup and the shared
single-app startup helper prepare development key files before Compose
recreates any app, including newly added workspace apps; Core enrolls them after its
migration and before application readiness. See the
[development installation](/en/docs/operations/app-key-upgrade#development-installation)
for database identity and fixture restrictions.
