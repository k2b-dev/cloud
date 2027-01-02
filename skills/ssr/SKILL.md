---
name: ssr
description: Build server pages, islands and client components with @k2b/ssr, SolidJS and Bun. Use for adapters, templates, assets, development reload, serialization, mount errors, progressive navigation, page swaps, pending state and unsaved input.
---

# @k2b/ssr

Use SolidJS and Bun. Install the matching peer for Hono or Elysia.
For Cloud applications also follow `cloud-ui` and use `@k2b/cloud/ssr`.

- [Configuration and adapters](references/configuration.md) covers builds, assets and development reload.
- [Navigation](references/navigation.md) covers `@k2b/ssr/nav`, native targets, query history, swaps and unsaved input.
- [Island errors](references/island-errors.md) covers fallback components, reporting and disposal.

## Standalone Hono example

Set TypeScript `jsx` to `"preserve"`, `jsxImportSource` to `"solid-js"`,
`moduleResolution` to `"bundler"` and include ESNext and DOM libraries.

```ts
// config.ts
import { createConfig } from "@k2b/ssr";
import { createSSRHandler } from "@k2b/ssr/hono";

export const { config, plugin, html } = createConfig<{ title?: string }>({
  dev: Bun.env.NODE_ENV === "development",
  rootDir: import.meta.dir,
  template: ({ title, body, scripts }) =>
    `<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${Bun.escapeHTML(title ?? "App")}</title></head>
    <body>${body}${scripts}</body></html>`,
});
export const ssr = createSSRHandler(html);
```

```tsx
// src/Counter.island.tsx
import { createSignal } from "solid-js";

export default function Counter(props: { initial: number }) {
  const [count, setCount] = createSignal(props.initial);
  return <button type="button" onClick={() => setCount(n => n + 1)}>{count()}</button>;
}
```

```tsx
// src/server.tsx
import { Hono } from "hono";
import { routes } from "@k2b/ssr/hono";
import { config, ssr } from "../config";
import Counter from "./Counter.island";

const home = ssr(c => {
  c.get("page").title = "Home";
  return () => <Counter initial={0} />;
});

export default new Hono().route("/_ssr", routes(config)).get("/", ...home);
```

Load and authorize data, set metadata and handle redirects in the handler.
Return a synchronous render function. Create JSX inside it so Solid runs inside
`renderToString`. Use `html(() => <Page />)` for direct rendering.

```ts
// preload.ts
import { plugin } from "./config";
Bun.plugin(plugin());
```

Run `NODE_ENV=development bun --watch --preload ./preload.ts src/server.tsx`.
For production use `NODE_ENV=production bun build.ts` and ship the whole output.

```ts
// build.ts
import { plugin } from "./config";
const build = await Bun.build({
  entrypoints: ["src/server.tsx"],
  outdir: "dist",
  target: "bun",
  plugins: [plugin()],
});
if (!build.success) throw new AggregateError(build.logs);
```

## Component boundaries

- `*.island.tsx` renders on the server and renders again in the browser.
  `*.client.tsx` produces an empty component body until the browser mounts it.
  Ordinary `*.tsx` modules run wherever imported.
- Default-export each entry. Use its direct default import as the JSX tag.
  Write `flag ? <A /> : <B />`. Assigning the component to another variable
  bypasses the wrapper transform.
- Never import an island or client entry from another entry, even indirectly.
  The build checks static and literal dynamic imports. Type-only imports are fine.
  Move shared code to plain modules. Keep server dependencies out of browser imports.
  Lazy-load a narrow module instead of a barrel also imported statically.
- Pass serializable attributes explicitly. Nested JSX children are absent from
  the serialized props. Keep browser interactions inside the entry.
- Pass compact snapshots. Share repeated records by ID. Leave callbacks, signals,
  DOM nodes and custom instances inside the island. Seroval supports dates, maps,
  sets and regular expressions. The wrapper's first child is an `ssr-props:`
  comment containing JSON data. Reading it needs no evaluation.
- Render the initial result on the server. Keep markup and data stable on mount.
  Preserve a failed server read too. Offer retry instead of repeating it on mount.
  Capture resources at creation and release those same resources in `onCleanup`.

## Mount and input

Mount replaces server markup. Scroll inside the wrapper can be lost; an area with
`data-scroll-preserve` keeps its place. Focus follows
the element at the same position. Mount waits for an active link press to end
and for `compositionend` during text composition.

Keep the template's `body` first inside `<body>`. Its listener records trusted
input before mount. Editable text, search, email, URL and telephone inputs and
textareas match by tag, type, name, `aria-label`, count and position among matches.
Missing, disabled, read-only or late fields cannot recover text. A textarea can
keep a restored draft and append typed additions. A changed value emits `input`
with `inputType: "insertReplacementText"`. An unfocused field also emits `change`.
For a focused field this waits for blur and an unchanged restored value.
