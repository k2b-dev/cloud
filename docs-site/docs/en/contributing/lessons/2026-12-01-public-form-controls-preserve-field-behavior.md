### A visitor form migration must preserve every field kind

- **What happened:** The v2 visitor form omitted the stylesheet of its existing rich controls, replaced Markdown editing with a textarea, and offered no way to clear an optional choice.
- **Root cause:** Verification covered the simple mockup fields while the public form contract also supports rich field types and date-time values.
- **Error class:** A presentation migration drops behavior outside the representative fixture.
- **Guard:** The public browser test selects and clears a choice and submits a zoned date-time through the shared control. The route contract keeps legacy island styles for rich fields, including fields inside inline-created records; the existing Markdown editor remains in use.
