### Field buttons lost their visible names and covered links counted as visible

- **What happened:** A required file dropzone failed two axe rules. The layout check also reported collisions between actions in a rolled pane head and a link behind it.
- **Root cause:** Field buttons inherited input attributes that replaced their visible text and set an unsupported required state. The overlap check clipped content at scroll boundaries but missed the opaque head.
- **Error class:** A shared helper assumes every control has the same role or every box inside a scroll area is visible.
- **Guard:** `button-field-aria.browser.test.ts` runs both axe rules at 1440 and 390 px and checks the file hint and error. `measure-v2-layout.browser.test.ts` scrolls a link behind a rolled head and requires real collisions in the head and the visible content to remain detectable.
