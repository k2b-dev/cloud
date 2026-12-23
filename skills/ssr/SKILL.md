---
name: ssr
description: Build apps with @k2b/ssr, the minimal SolidJS islands SSR framework for Bun. Use when creating pages, islands, client components, templates, opt-in @k2b/ssr/nav progressive navigation and server-rendered page swaps, or adapter setup with Hono, Bun, or Elysia, and when troubleshooting SSR asset loading, source maps, caching, dev reload connections, serialization, client re-render behavior, island error fallbacks, or enhanced same-origin links.
---

# @k2b/ssr User Guide

Use this skill when building with `@k2b/ssr`.

`@k2b/ssr` replaces the deprecated `@valentinkolb/ssr` package. The API and
subpaths are unchanged; migrate dependencies and imports by replacing the
scope.

The source lives in `packages/ssr` of the
[Cloud repository](https://github.com/k2b-dev/cloud); report issues there.
Cloud applications combine it with `@k2b/cloud/ssr`; follow the `cloud-ui`
skill for them.

## Read These When Needed

- `createConfig()` options, Hono `basePath`, the Bun and Elysia adapters, and development reload: [Configuration and adapters](references/configuration.md)
- Island error boundaries, `errorFallback`, and the `ssr:island-error` event: [Island errors](references/island-errors.md)
- For progressive links, existing queries (`createNavigation`), page swaps and unsaved input (`protectUnsavedInput`, `onBeforeLeave`) with `@k2b/ssr/nav`, read [Navigation](references/navigation.md).

## Quick Start

### Config

```ts
import { createConfig } from "@k2b/ssr";
import { createSSRHandler, routes } from "@k2b/ssr/hono";

type PageOptions = {
  title?: string;
  description?: string;
};

export const { config, plugin, html } = createConfig<PageOptions>({
  dev: process.env.NODE_ENV === "development",
  rootDir: import.meta.dir,
  template: ({ body, scripts, title, description }) => `<!doctype html>
  <html lang="en">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <title>${title ?? "App"}</title>
      ${description ? `<meta name="description" content="${description}">` : ""}
    </head>
    <body>${body}${scripts}</body>
  </html>`,
});

export const ssr = createSSRHandler(html);
export { routes };
```

### Hono server

```ts
import { Hono } from "hono";
import { config, routes } from "../config";
import Home from "./components/Home";

export default new Hono()
  .route("/_ssr", routes(config))
  .get("/", ...Home);
```

### Dev preload

```ts
import { plugin } from "../config";

Bun.plugin(plugin());
```

### Production build

```ts
import { plugin } from "../config";

await Bun.build({
  entrypoints: ["src/server.tsx"],
  outdir: "dist",
  target: "bun",
  plugins: [plugin()],
});
```

## Component Conventions

| Extension | Behavior |
|---|---|
| `*.island.tsx` | server-rendered, then client re-rendered |
| `*.client.tsx` | client-only wrapper, no SSR HTML body |
| `*.tsx` | server-only |

Rules:

- use `export default` for islands and client components
- use an island or client component in JSX by the name it was imported as: the transform wraps only those usages, so a variable that holds it (`const Island = flag ? A : B; <Island />`) renders server HTML without the island wrapper, and nothing runs in the browser; write each one out (`flag ? <A {...props} /> : <B {...props} />`)
- props must be `seroval`-serializable
- island/client modules must not import other island/client modules, directly, through plain modules, as named imports, or with a literal dynamic `import()`; an island must also not import itself back through plain modules. The build fails and names the files; a computed `import()` path is not detected. Type-only imports are fine. Move the shared component into a plain `.tsx` module and keep the island/client file as a thin re-export: `export { default } from "./Inner";`.
- do not load a package's re-export entry (a barrel such as `@k2b/ui`) with `import()` when other browser code imports it statically: the barrel then keeps every re-export, and islands that import it statically keep unused modules in their first load. Import a small module on demand that re-exports only the needed names, such as `export { toast } from "@k2b/ui";`. The build warns and names the files but still succeeds; an entry that re-exports a single module may load on demand.

`seroval` supports more than JSON, including values like `Date`, `RegExp`, `Map`, and `Set`, but still excludes functions, DOM nodes, and arbitrary class instances.

## Island Prop Boundary

Island and client component props cross a server-to-browser serialization boundary.
Props travel as JSON data in a comment, the wrapper's first child
(`<!--ssr-props:{…}-->`), and are never evaluated, so island props do not need
`'unsafe-eval'` in a Content Security Policy.

Do not pass functions, callbacks, event handlers, Solid signals/stores, DOM nodes, or class instances as props to `*.island.tsx` or `*.client.tsx` components. Props are serialized with `seroval`, so these values will fail at render time.

Bad:

```tsx
<Counter onChange={(value) => save(value)} />
```

Good:

```tsx
<Counter initial={count} />
```

Put interactive behavior inside the island/client component. For server effects, pass serializable data such as IDs, URLs, action names, or initial state, then call an API route, submit a form, or update client state from inside the island.

## Island lifetime

An island lives until the document unloads or the framework disposes the content
around it. Disposal runs every Solid `onCleanup` and effect cleanup, including
those of an error fallback. Use `onCleanup` to remove global listeners, clear
timers, and release subscriptions.

Just before cleanup, the wrapper dispatches a bubbling `ssr:island-dispose`
event. Code that renders outside the wrapper, such as a portal, can close what
the island opened. Disposal closes every open `@k2b/ui` dialog.

## Island Error Boundaries

Every island and client component instance is mounted in its own error
boundary by default. Do not add a root `ErrorBoundary` to each island just for
protection. Read [Island errors](references/island-errors.md) before changing
fallbacks or error reporting.

## Pages

`ssr()` page handlers return a synchronous render function, not already-created JSX:

```tsx
export default ssr(async (c) => {
  c.get("page").title = "Home";
  const data = await loadData();

  return () => <Home data={data} />;
});
```

Use the handler body for async work, redirects, and page metadata. Keep JSX creation inside the returned render function so Solid SSR primitives such as `createUniqueId()` run inside `renderToString()`.

### v0.9.0 Breaking Change

For migrations, check for the old direct-JSX style from v0.8.x and earlier:

```tsx
// before v0.9.0
export default ssr(async () => <Page />);
app.get("/", () => html(<Page />));
```

Convert it to render functions:

```tsx
// v0.9.0+
export default ssr(async () => () => <Page />);
app.get("/", () => html(() => <Page />));
```

Do async data loading before the returned render function:

```tsx
export default ssr(async (c) => {
  const data = await loadData();
  return () => <Page data={data} />;
});
```

Do not return an async render function. The render function is called by `renderToString()` and must synchronously create JSX.

## TypeScript Settings

```json
{
  "compilerOptions": {
    "lib": ["ESNext", "DOM"],
    "jsx": "preserve",
    "jsxImportSource": "solid-js",
    "moduleResolution": "bundler"
  }
}
```

## Common Pitfalls

- missing `rootDir` in a monorepo leads to missing island discovery
- missing SSR route mounting leads to 404s for island chunks
- `Missing .../_ssr/manifest.json` means the production island build is incomplete: rebuild with the same `@k2b/ssr` version and ship the whole `_ssr` directory next to the server bundle
- placing `${scripts}` outside the rendered HTML body can break client loading
- returning direct JSX from `ssr()` is invalid; return `() => <Page />`
- passing callbacks or event handlers as island/client props fails because props must be serialized
- expecting route matching or client loaders from `@k2b/ssr/nav` leads to stale server data; it enhances anchors after client state is handled, or swaps whole server pages when the host opts in (see [Navigation](references/navigation.md))
- using `nav.push()` without reconciling `popstate` leaves island state stale after Back/Forward; use `listenPopState()`
- relying on `beforeunload` alone loses unsaved input on a page swap; use `protectUnsavedInput()`, which asks before swaps and document loads
- importing server-only modules into islands or client components can break browser bundling
- a nested island/client build error means shared code belongs in a plain `.tsx` module; lazy-load that module instead of an island
- named exports for islands/clients are not supported
- islands are re-rendered, not hydrated: mounting replaces the server HTML inside an island, so scroll there is lost; focus moves to the element at the same place in the new markup, and text the person typed into a text field or textarea (recorded by the listener `html()` writes at the start of `<body>`; keep `body` before island markup in custom templates) moves to the same field (tag, type, `name`, `aria-label`, place) with one `input` event (`inputType: "insertReplacementText"`) and `change`; a disabled, read-only, missing, client-only or later rendered (`lazy`, `Suspense`) field drops it; an island with an input method composition in progress mounts after `compositionend`; markup that differs between server and client shifts the page
- calling `reset()` inside an `ssr:island-error` listener retries immediately, so a component that keeps failing loops; keep `reset` for a user action or a bounded, delayed retry
