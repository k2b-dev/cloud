---
"@k2b/ui": minor
"@k2b/cloud": minor
---

`FileName` shows the name of a file in one line and keeps its extension readable: a long name gives way in its middle. A media tile takes `fileName` for the same, and `menu` for further actions behind a "…", with their keys. `Menu` accepts `phoneOnly`, the counterpart of `wideOnly`. A row, a tile, or a sidebar entry whose icon is `loader-2` turns it. `Pane` takes `below`, a row under the column for what comes and goes by itself. Nothing at the bottom of the window covers it, and toasts stand above it. The `ref` of a `Table` has `focus`, which focuses a loaded row and does not scroll. On the phone, `reveal` also works while the page still loads. `V2WorkspaceNavigation` accepts `filter`, so the phone menu shows the search of the sidebar's entries. `isRequestCredentialCurrent` also takes the context of a page.
