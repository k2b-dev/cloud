### A Grids page's "…" stayed in its head on the phone instead of the phone bar

- **What happened:** On the phone, the Grids v2 base home and record kept their "…" in the page head. The Cloud shell's phone bar showed only the search and "Apps", unlike Spaces and Assistant, which put the page's "…" beside the search.
- **Root cause:** `GridsV2Frame` gave `V2WorkspaceNavigation` no `menu`, so the page never marked itself for the shell. The record's "…" stands in `RecordHead actions` and the base home's in its own canvas head. The `Menu hosted` rule of `@k2b/ui` only let a "…" at the end of a head `Bar` leave the head.
- **Error class:** A shared phone contract (`V2WorkspaceNavigation menu` with `Menu hosted`) that covers one head shape, which apps with another head shape silently skip.
- **Guard:** `phone-page-menu.render.test.tsx` checks the server's mark and the carried entries. `phone-page-menu.browser.test.ts` checks, in Chromium and WebKit, exactly one "…" at 390 px (in the shell's bar, opening the page's actions, with "Apps" visible) and the unchanged head at 1440 px. Without the two hiding rules it fails at 390 px with a second "…".
