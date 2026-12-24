### A form's or a section's buttons drew a second line under the section

- **What happened:** In a Space's settings and in an open item's details, two lines stood 8 px apart under Save, under "+ Task" and under "Post comment"; the maintainer had reported the same double line before.
- **Root cause:** Spaces put a `Bar` inside a `Section`. A Bar draws its own bottom line, and a Section draws one at its end, so a Bar as the Section's last part doubled the end line, and a Bar between rows drew a line inside the section.
- **Error class:** A part that draws its own line nested in a container that draws one at the same edge.
- **Guard:** `settings-live.behavior.test.tsx` finds no `.k2-sec > .k2-bar:last-child` in the settings, and `space-screen.browser.test.ts` finds no `Bar` inside any `Section` of an open item, usual and worst case. A form's buttons follow their Section in a Bar; a way to more rows is the Section's `more`.
