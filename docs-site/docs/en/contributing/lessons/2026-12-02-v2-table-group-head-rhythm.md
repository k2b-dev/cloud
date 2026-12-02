### Table group heads used the column-head height

- **What happened:** Grouped tables had no extra air before their group labels, unlike grouped lists.
- **Root cause:** Plain, grid and phone table group heads reused the 36 px column-head height and zero vertical padding. A state Chip in a group head also retained its standard 24 px height: 16 + 24 + 6 grew the head to 46 px. The group head now gives that Chip its 20 px text slot.
- **Error class:** A structural heading inherited the geometry of a different role.
- **Guard:** `group-action.browser.test.ts` pins the 43 px height and 16/6 padding in plain, grid and phone tables, with a quiet action present and absent. The Fibel screen regression checks the real-font table at both widths and both pixel densities, while the independent selectable-row guard retains 52 px data rows. The 43 px group pin cites look.md rule 6 and #5059 item 32, which supersede the older 36 px mockup value. Shared group tokens keep loading bars on the same geometry.
