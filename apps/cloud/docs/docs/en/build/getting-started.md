---
title: Your first Cloud application
navTitle: First application
section: Build an app
order: 110
description: Build an inventory service with Bun. Verify that GET /api/inventory/health returns a status of ok through the Cloud gateway.
tags: [applications, getting-started, standalone]
updated: 2026-12-24
---

# Your first Cloud application

Build a small inventory API in its own repository. First call the service directly to check that it runs. Then send the same request through the Cloud gateway to verify routing.

## Prepare a standalone project

Install [Bun](https://bun.sh/) and create a repository:

```bash
mkdir cloud-inventory
cd cloud-inventory
bun init -y
mkdir -p src
```

Add the Cloud package and its public peer dependencies:

```bash
bun add @k2b/cloud 'hono@^4.12.25' 'solid-js@^1.9.10' 'zod@^4.3.4'
bun add --dev @types/bun typescript
```

Keep these version ranges. Without them Bun installs the newest major versions
of Hono and SolidJS, which Cloud does not support.

Pin `@k2b/cloud` to the version used by the target Cloud deployment
before committing the lockfile. An application and its platform must agree on
their public runtime contracts. For which package versions your installation
allows, and what to update first, see
[Roll out a release](/en/docs/operations/build-and-deploy#roll-out-a-release).

Create `tsconfig.json`:

```json
{
  "compilerOptions": {
    "lib": ["ESNext", "DOM", "DOM.AsyncIterable"],
    "target": "ESNext",
    "module": "Preserve",
    "moduleDetection": "force",
    "moduleResolution": "bundler",
    "allowImportingTsExtensions": true,
    "verbatimModuleSyntax": true,
    "noEmit": true,
    "strict": true,
    "skipLibCheck": true,
    "noUncheckedIndexedAccess": true,
    "jsx": "preserve",
    "jsxImportSource": "solid-js"
  },
  "include": ["src/**/*.ts", "src/**/*.tsx"]
}
```

`@k2b/cloud` ships TypeScript and TSX sources, so the two `jsx` options are
needed even for an application without pages.

The application imports only published package entry points. It does not need
the Cloud source repository, workspace aliases, or another application package.

## Declare the service boundary

Create `src/config.ts`:

```ts
import { defineApp } from "@k2b/cloud";

export const app = defineApp({
  id: "inventory",
  name: "Inventory",
  icon: "ti ti-packages",
  description: "Track stock and warehouse movements.",
  baseUrl: "http://inventory:3000",
  routes: ["/api/inventory"],
});
```

The declaration is the service's public platform identity:

- `id` remains stable across releases;
- `baseUrl` is the private address the gateway can reach;
- `routes` contains only prefixes the service actually handles.

This API-only application declares no page, asset, or administration prefix.
See [Define an application](/en/docs/build/define-app) for every declaration
option and [Routes and discovery](/en/docs/build/routing) for prefix ownership.

## Handle one request

Create `src/index.ts`:

```ts
import { Hono } from "hono";
import { app } from "./config";

const router = new Hono().get("/api/inventory/health", (c) =>
  c.json({
    app: app.meta.id,
    status: "ok",
  }),
);

export default await app.start({
  fetch: router.fetch,
});
```

`defineApp()` does not create routes. Hono owns request matching and the
application passes its final Fetch handler to `app.start()`.

This public health endpoint needs no caller identity or platform settings. Add
[request middleware](/en/docs/server/middleware) when a route needs request
context, authentication, settings, logging, or rate limits.

## Verify the process directly

Use an initialized Cloud development deployment. Configure `DATABASE_URL`,
`REDIS_URL`, `NATS_SERVERS`, `SYNC_NAMESPACE` and `APP_SECRET` for that deployment,
then start the application. Shared platform tables are required even when the
application has no domain schema. See
[Deployment requirements](/en/docs/operations/deployment-requirements).

```bash
bun src/index.ts
```

In another terminal, request the application directly:

```bash
curl http://127.0.0.1:3000/api/inventory/health
```

The response is:

```json
{
  "app": "inventory",
  "status": "ok"
}
```

This check proves the public package, application declaration, Hono router, and
process startup. It does not prove gateway routing, shared identity, or other
platform services.

## Connect the application to Cloud

Run the application on the same private network as the target Cloud deployment.
The deployment must provide:

- a gateway and Core;
- Valkey through `REDIS_URL`;
- NATS JetStream through `NATS_SERVERS`, with the deployment's `SYNC_NAMESPACE`;
- the deployment-wide `APP_SECRET`;
- initialized Postgres through `DATABASE_URL`;
- any optional platform service the application uses.

The hostname and port in `baseUrl` must resolve from the gateway. After the
application starts, call the same route through the public gateway origin:

```bash
curl https://cloud.example/api/inventory/health
```

A gateway `502` means no usable live service owns the prefix. A `404` means the
gateway reached the application but Hono did not match the path. Follow the
[route diagnosis](/en/docs/build/routing#diagnose-an-unreachable-route) before
adding application logic.

Do not expose the application container as a second public origin. The gateway
is the public boundary for routing, identity, and platform-wide policy.

## Grow by responsibility

The first version needs only two files:

```text
src/
├── config.ts
└── index.ts
```

Add a file or directory only when that responsibility exists:

```text
src/
├── config.ts
├── index.ts
├── contracts.ts
├── migrate.ts
├── api/
├── data/
├── service/
└── frontend/
```

| Path | Responsibility |
| --- | --- |
| `config.ts` | Application identity and declarative platform integrations |
| `index.ts` | Middleware order, route mounting, and `app.start()` |
| `contracts.ts` | Input and output schemas shared across boundaries |
| `migrate.ts` | Idempotent application-schema changes |
| `api/` | HTTP transport |
| `data/` | Queries and repositories |
| `service/` | Domain rules |
| `frontend/` | SSR pages and interactive islands |

Keep business rules and persistence out of route handlers. Domain services
receive explicit inputs instead of a Hono context.

## Continue by capability

- [Protect routes and resources](/en/docs/identity).
- [Define typed HTTP APIs](/en/docs/server/http).
- [Store domain data](/en/docs/data/postgres-queries).
- [Add SSR pages](/en/docs/frontend/ssr-pages-and-routing).
- [Declare settings](/en/docs/platform/settings).
- [Run setup and background work](/en/docs/build/lifecycle).
- [Build and deploy the application](/en/docs/operations/build-and-deploy).

For a working example with a user interface, start from the [Cloud app starter](https://github.com/k2b-dev/cloud-app-starter). Choose **Use this template** on GitHub and follow its README to connect SSR, live updates, permissions and notifications to your development stack.

## Work with a coding agent

Install the `cloud-dev` and `cloud-ui` Agent Skills from your project directory
with Bun:

```bash
bunx skills add k2b-dev/cloud --skill cloud-dev --skill cloud-ui
```

The `--skill` options select only the development skills, not `cloud-cli`.
`cloud-dev` holds the server contract, `cloud-ui` the page and browser contract.
Add `--global` to install them for your user instead of the current project.

The skills supply stable application boundaries for standalone and built-in
Cloud applications and route the agent to current documentation instead of
duplicating API details.

The agent searches and reads this documentation with plain HTTP requests, so it
needs no further setup. [llms.txt](https://cloud.k2b.dev/llms.txt) names the
routes.

To give it MCP tools instead, configure a streamable HTTP MCP server named
`cloud-dev-mcp` at `https://cloud.k2b.dev/_fibel/mcp`, then restart the agent
session. The **Agents** dialog in the documentation footer shows the commands.
