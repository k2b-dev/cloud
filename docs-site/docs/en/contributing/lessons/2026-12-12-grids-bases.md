### keep base navigation available from nested pages

- **What happened:** Load missing switcher options in the shared Grids frame and offer a retry. Open the page assistant from the creation link and take a single table action straight to its dialog. Simplify the base overview and use shared settings, palette and disclosure controls with recovery for failed reads.
- **Root cause:** Nested pages omitted the base list and the home page ignored the page creation request. The switcher silently fell back to the current base.
- **Error class:** Incomplete navigation state
- **Guard:** Browser tests fail and retry a nested switcher read, follow the page creation intent once, check the single table action and verify the settings after a live restore.
