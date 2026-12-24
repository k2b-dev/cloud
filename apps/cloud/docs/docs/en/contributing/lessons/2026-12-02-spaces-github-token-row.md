### A settings row stretched its chip and indented its buttons

- **What happened:** in a Space's settings, "Save token" stood 20 px inside its field's column, with a line under it. The "No token" chip was a gray band across the whole column.
- **Root cause:** the row put its buttons in a `Bar`, which brings an edge and a line of its own. The value's column is a flex column, and it stretched every chip in it.
- **Error class:** a part or a layout default that brings an edge or a width of its own into a ported column.
- **Guard:** `PortRow` takes what stands under a value as `note` and `deeds`, which start on the column and keep their own width. `settings.browser.test.ts` measures the field, the chip and the buttons against the column on the desktop and the phone, in English and German, with and without a token. It also checks the "was" chip of a changed value.
