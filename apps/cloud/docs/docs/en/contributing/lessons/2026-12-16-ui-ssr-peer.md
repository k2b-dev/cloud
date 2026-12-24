### The UI peer range excluded the SSR version in the release proposal

- **What happened:** The dependency check rejected the proposed pairing of `@k2b/ui` 0.74.0 with `@k2b/ssr` 0.25.0.
- **Root cause:** Release Please updated the exact development dependency on SSR. The separate peer range still ended at 0.24.x.
- **Error class:** A published peer range excludes a dependency that ships in the same release.
- **Guard:** Run the `dependencies` check against the release proposal. When SSR moves to a new minor version, check the packed UI consumer with that SSR build and widen the peer range on the main branch before merging the proposal.
