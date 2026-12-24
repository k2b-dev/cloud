# Cloud website

This is the source of [cloud.k2b.dev](https://cloud.k2b.dev/en), the website and
documentation for [Cloud](../README.md) and `@k2b/ui`. It is part of the
[k2b monorepo](../../../README.md). One Bun service serves these addresses:

- `/en` — marketing homepage
- `/en/docs` — Fibel developer documentation
- `/en/ui` — live examples imported from the Cloud UI source
- `/en/apps` — app overviews, user guides and automation examples
- `/en/apps/<id>/api` — read-only HTTP reference generated from the app router
- `/en/apps/api` — search across all app APIs and download OpenAPI contracts
- `/en/code` — write automations and pages with feat/code
- `/health` — container health endpoint

From the repository root, start the same Linux container on macOS or Linux:

```bash
bun run --cwd apps/cloud/docs dev:docker
```

Development defaults to [http://localhost:4187/en](http://localhost:4187/en).
The command returns after `/health` is ready. The container rebuilds the local
Cloud UI stylesheet when it starts, and Bun reloads it when mounted TypeScript
or component source changes. Run `bun run --cwd apps/cloud/docs dev:docker` again to re-index Markdown;
the cached image is reused and the command waits for the replacement container.

```bash
bun run --cwd apps/cloud/docs dev:docker:logs
bun run --cwd apps/cloud/docs dev:docker:down
```

Set `FIBEL_PORT=4199` on the start command when port `4187` is occupied.

The development and production builds export OpenAPI from the application
configurations and bare API routers in isolated Bun processes. No installation or
credentials are needed. Rebuild after changing an application route or its
schema. The same document powers the reference and the download at
`/assets/generated/openapi/<app-id>.json`.

In the API reference, start a search with an uppercase HTTP method to filter
by method, for example `POST items`. Other words match names, paths, tags and
operation IDs. Route links open in the list or alongside it, depending on the
available width.

Fibel owns the header, sidebar, and footer for Markdown, UI examples, and API
pages. Use `navParent` when a topic and its children have different URL paths.
Only the current topic exposes its children. The site supplies names, order,
and icons in page metadata. For an example, see [page metadata](plugins/page-metadata.ts).

The [API collection](src/api/pages.ts) passes the exported contracts to
`openApiPages` from `@k2b/fibel/openapi`. A reader can inspect a route or
copy TypeScript and cURL. The reference never requests credentials or sends
requests to the documented API.

Production builds require `CLOUD_DOCS_SITE_URL`. Set it to the public origin,
without a trailing path, so canonical links, social metadata, `robots.txt`, and
the sitemap use absolute URLs. The intended public origin is
[https://cloud.k2b.dev](https://cloud.k2b.dev), with the documentation MCP at
`https://cloud.k2b.dev/_fibel/mcp`.

```bash
bun run typecheck
CLOUD_DOCS_SITE_URL=https://cloud.k2b.dev bun run build
CLOUD_DOCS_SITE_URL=https://cloud.k2b.dev bun run start
```

Build the deployable container from the repository root:

```bash
docker build \
  --build-arg CLOUD_DOCS_SITE_URL=https://cloud.k2b.dev \
  -f apps/cloud/docs/Dockerfile \
  -t cloud-website .
docker run --rm \
  -e CLOUD_DOCS_SITE_URL=https://cloud.k2b.dev \
  -p 3000:3000 \
  cloud-website
```

## Write an app page

Start with `apps-content/en/<id>.md`. Explain what the app does and link to
the first task. Keep the link to deployment requirements on this overview.
For a worked example, see [Spaces](apps-content/en/spaces.md).

- Use `<id>/guide.md` for everyday tasks. Start with one visible result and
  explain how to recover from common mistakes.
- Use `<id>/automation.md` for scripts, feat/code, and capabilities. Include a
  safe way to test an example before running it against real data.
- The router supplies the API page. Link to its operations instead of copying
  schemas into the guide.

Add only pages that have useful content. Give the guide and automation pages
the same section as the overview and its order plus one and two, respectively.
The app navigation groups them automatically. Keep moved heading IDs so shared
links work, and update incoming links to point directly to the new pages.

## Release

SSR assets use a build-specific URL prefix. After deploying a new build, reload
already-open tabs if an island or lazy-loaded module fails to load. The server
only serves the current build; copying old assets into `dist` does not preserve
their previous URLs.

Run `bun run verify:docs` from this directory before releasing. This checks
the documentation, API reference, compiled examples, UI catalog, and website
build. Example sources live in `examples/cloud-docs` and use this package's
declared dependencies.

[Release process](./docs/en/contributing/release-process.md) covers npm setup, image publication,
and the checks required before exposing `cloud.k2b.dev`.
