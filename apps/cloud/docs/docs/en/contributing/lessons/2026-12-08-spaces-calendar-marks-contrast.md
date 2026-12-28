### Spaces calendar dots and rings were too faint in one theme

- **What happened:** In the Spaces calendar, the dots of further tags and people, the month and year dots, the phone agenda's day dots and a task's ring drew a stored color as it is. A dark person color such as `#3730a3` almost disappeared on the dark surface, and a light tag color such as `#22c55e` on the light one (#4536).
- **Root cause:** Event fills and edges in `@k2b/ui` adjust to the theme, but small marks took the raw stored hex. Only person marks had a theme step (`personMarkColorOf`), and only where an app used it.
- **Error class:** A mark drawn in a stored data color without a theme step, so its contrast against the surface depends on the color someone picked.
- **Guard:** `markColorOf` in `@k2b/ui` gives every stored hex a `light-dark()` pair that keeps 4.5:1 against either surface, so a dot keeps 3:1 also on a tinted event fill. `mark-color.test.ts` checks the pair for light, dark and mid colors. `calendar-colors-choice.browser-suite.ts` measures every dot and ring against what it sits on, in both themes, by tag and by person, on desktop and phone. It failed on the code before the fix.
