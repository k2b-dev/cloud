<p align="center">
  <img src="https://raw.githubusercontent.com/k2b-dev/cloud/main/packages/cloud/public/logo.svg" alt="Cloud" width="96" height="96">
</p>

<h1 align="center">@k2b/cloud</h1>

<p align="center">
  <em>TypeScript library for building apps that run on Cloud.</em>
</p>

[Cloud](https://github.com/k2b-dev/cloud/blob/main/apps/cloud/README.md) is an application platform that runs on infrastructure you operate. Every app is its own Bun container behind a shared gateway. `@k2b/cloud` connects your app to it and gives it the shared session, settings, search, logging, email, live updates, and admin pages.

The package is developed in the [k2b monorepo](https://github.com/k2b-dev/cloud).

## Install

```bash
bun add @k2b/cloud
```

The package is published as `.ts` source. It is intended for **Bun** consumers.

## Quick start

```ts
// src/config.ts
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

```ts
// src/index.ts
import { Hono } from "hono";
import { app } from "./config";

const router = new Hono().get("/api/inventory/health", (c) => c.json({ app: app.meta.id, status: "ok" }));

export default await app.start({ fetch: router.fetch });
```

`routes` lists the URL prefixes the app serves, such as `/api/<id>` and `/app/<id>`. At startup the app registers itself through NATS, and the gateway sends matching requests to `baseUrl`. [Your first Cloud application](https://github.com/k2b-dev/cloud/blob/main/apps/cloud/docs/docs/en/build/getting-started.md) continues from here and shows how to connect the app to a Cloud.

## Public building blocks

| Import | Use for |
|---|---|
| `@k2b/cloud` | `defineApp`, common types |
| `@k2b/cloud/server` | server context, auth, route helpers |
| `@k2b/cloud/browser` | typed browser client |
| `@k2b/cloud/services` | settings, logging, notifications, search |
| `@k2b/cloud/contracts` | shared public contracts |
| `@k2b/cloud/ssr` | Cloud SSR helpers and islands |
| `@k2b/cloud/workflows` | durable, inspectable application workflows |
| `@k2b/cloud/ai` | AI and tool-calling contracts |
| `@k2b/cloud/cli` | application CLI commands |
| `@k2b/cloud/config` | documented configuration helpers |
| `@k2b/ui` | Portable UI components and application layouts |
| `@k2b/stdlib/solid` | owner-local queries, mutations, and interaction primitives |
| `@k2b/ssr` | portable SolidJS SSR, islands, and navigation |
| `@k2b/sync` | distributed coordination, jobs, queues, and schedulers |
| `@k2b/cloud/access/ui` | Cloud access and resource-key controls |
| `@k2b/cloud/account/ui` | Cloud account selectors and avatars |
| `@k2b/cloud/ai/ui` | Cloud AI protocol adapters |
| `@k2b/cloud/styles/global.css` | base Tailwind stylesheet |

## Documentation

- **[Your first Cloud application](https://github.com/k2b-dev/cloud/blob/main/apps/cloud/docs/docs/en/build/getting-started.md)**: standalone project setup and a verified API endpoint
- **[Cloud documentation](https://cloud.k2b.dev/en/docs)**: every public contract, and deployment guidance
- **[Cloud app starter](https://github.com/k2b-dev/cloud-app-starter)**: a to-do app to copy

## Security

Report a vulnerability privately through
[GitHub Security Advisories](https://github.com/k2b-dev/cloud/security/advisories/new),
never in a public issue. Security fixes appear in this package's changelog,
and a published advisory names the first patched version. See the
[security policy](https://github.com/k2b-dev/cloud/blob/main/SECURITY.md).

## License

GNU Affero General Public License v3.0 or later.

Commercial use, hosting, modification, and redistribution are permitted under
the AGPL. If you modify Cloud and let users interact with it over a network,
you must provide those users access to the corresponding source code under the
same license.

Separate commercial licenses for proprietary, reseller, managed-service,
white-label, or embedded product use are available by contacting the maintainer.

See the [LICENSE](https://github.com/k2b-dev/cloud/blob/main/LICENSE) file.
