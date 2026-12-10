### Embedded controls share the field's edge and focus

- **What happened:** An inline lookup search was inset from its label and neighbouring inputs. Focusing a calendar action drew a second frame inside the focused date field.
- **Root cause:** Overlay search margins also applied inside fields, and embedded icon buttons inherited the standalone button focus style.
- **Error class:** Container geometry and focus styles applied without accounting for embedded controls.
- **Guard:** The date-disabled browser suite checks lookup alignment and the field's single focus ring at desktop and phone widths; dialog lookup tests protect overlay spacing.
