### A folder listing kept entries that its sibling readers left out

- **What happened:** On FreeIPA storages, the Files folder listing returned entries the person could not read, while the file chooser and the search below a folder left them out.
- **Root cause:** `list()` in `packages/filesv2/src/service/index.ts` computed each entry's permissions but kept every child; `folder()` and the search skipped an entry without read access, and the listing did not share that rule.
- **Error class:** One visibility rule repeated in several readers of the same data, with one reader missing it.
- **Guard:** `files.integration.test.ts` lists a folder with an unreadable entry on its first and on a later page, through the service, the browser's listing API, the old folder page and the `entry.search` capability, and finds the entry in none of them.
