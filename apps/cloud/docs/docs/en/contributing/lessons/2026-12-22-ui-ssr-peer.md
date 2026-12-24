### The UI package excluded the SSR version it shipped with

- **What happened:** The release proposed `@k2b/ssr` 0.26.0 with `@k2b/ui` 0.75.0. The dependency check rejected this pair despite a successful test with local archives.
- **Root cause:** Release Please updated only the development dependency. The peer range ended at `0.25.x`, which lacks `LinkProps.beforeNavigate`. The consumer test installed an explicit archive and bypassed peer resolution.
- **Error class:** A published peer range excludes a dependency that ships in the same release.
- **Guard:** The `node-workspace` plugin now updates workspace peers. The `dependencies` rule checks the proposal. The packed UI consumer checks the peer range in the archive against the SSR version it actually installed.
