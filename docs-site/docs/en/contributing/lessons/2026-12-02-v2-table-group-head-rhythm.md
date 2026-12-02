### Table group heads used the column-head height

- **What happened:** Grouped tables had no extra air before their group labels, unlike grouped lists.
- **Root cause:** Plain, grid and phone table group heads reused the 36 px column-head height and zero vertical padding.
- **Error class:** A structural heading inherited the geometry of a different role.
- **Guard:** `group-action.browser.test.ts` pins the 43 px height and 16/6 padding in plain, grid and phone tables, with a quiet action present and absent. Shared group tokens keep loading bars on the same geometry.
