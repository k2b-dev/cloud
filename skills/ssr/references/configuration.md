# Configuration and adapters

Import `createConfig<T extends object = object>(options?: SsrOptions<T>): SsrResult<T>`
from `@k2b/ssr`. The result contains three members.

- `config: SsrConfig` has `dev: boolean`, `verbose?: boolean`, `rootDir?: string`,
  `basePath: string` and `ssrPath: string`.
- `plugin(): BunPlugin` provides the server transform and browser build.
- `html: HtmlFn<T>` takes `(render: RenderFn, options?: T) => Promise<Response>`.
  `RenderFn` is `() => JSX.Element`. Options default to an empty object.

## `SsrOptions<T>`

| Optional property | Meaning and default |
|---|---|
| `dev: boolean` | False. Enables development assets and tools when true. |
| `verbose: boolean` | Build logging defaults to `!dev`. |
| `rootDir: string` | Defaults to `process.cwd()`. Use a stable project root for IDs and development assets. |
| `componentRoots: readonly string[]` | Replaces the root scan. Paths can be absolute or relative to `rootDir`. Missing paths fail. An empty list selects nothing. Include shared packages only when they ship entries. |
| `basePath: string` | Empty by default. Start nonempty paths with `/`. Trailing slashes are removed. `ssrPath` appends `/_ssr`. |
| `external: string[]` | Exclude these modules from the browser bundle. |
| `devSourcemap: "none" \| "linked" \| "inline"` | Defaults to `"linked"`. |
| `errorFallback: string` | Absolute or root-relative module path. See [Island errors](island-errors.md). |
| `template: (ctx: { body: string; scripts: string } & T) => string \| Promise<string>` | The default HTML places body before scripts. Keep both in the body and reserve both option names. Escape custom values. |
| `variants: IslandVariants<T>` | Optional production builds. Development ignores this option. |

Provide all three members of `IslandVariants<T>`.

- `names: readonly string[]` must be nonempty and unique. Use lowercase letters
  and digits in groups separated by single hyphens.
- `select: (options: T) => string | undefined` chooses a build per render.
  Missing or unknown selections use the first build.
- `transform: (source: string, path: string, variant: string) => string | Promise<string>`
  rewrites browser sources including dependencies before the Solid transform.
  Return unrelated source unchanged. The server still uses the original code.

## Routes

Each adapter exports `routes(config: SsrConfig)`.

- `@k2b/ssr/hono` returns a Hono router. Mount it at `/_ssr` inside the app.
  For `basePath: "/docs"` mount that app at `/docs`.
  `createSSRHandler<T extends object>(html: HtmlFn<T>)` returns
  `ssr<E extends Env = Env>(...args: [...MiddlewareHandler<E>[], SsrHandler<E, T>])`.
  Spread its tuple `[MiddlewareHandler, ...MiddlewareHandler[], Handler]` into the route.
  The local `SsrHandler<E, T>` takes a Hono context of type
  `Context<E & { Variables: { page: Partial<T> } }>`. Set metadata on `c.get("page")`.
  It may return `RenderFn | Response | TypedResponse` or a promise of that union.
  Use an actual `Response` for pass-through.
- `@k2b/ssr/bun` returns `Record<string, (req: Request) => Response | Promise<Response>>`.
  Spread into `Bun.serve` routes. It uses `config.ssrPath` directly.
- `@k2b/ssr/elysia` returns an Elysia plugin. Use `new Elysia().use(routes(config))`.
  It also uses `config.ssrPath` directly.

## Assets and reload

Ship `_ssr/manifest.json` and the entire `_ssr` directory next to the server bundle.
The default build uses that directory. Other variants use `_ssr/<name>/`.
Adapters check the production asset version in the URL. The loader preloads
shared static imports for rendered entries and leaves dynamic imports lazy.
Production assets and hashed development chunks use immutable caching.
Stable development entries and their maps revalidate.

Development exposes `_ping` and `_reload` below `ssrPath`. The overlay uses a
reload stream while visible with auto reload enabled. Web Locks coordinate a
single visible owner per origin and SSR path. Without them each visible tab
can connect. A restored page can rejoin on `pageshow`.
