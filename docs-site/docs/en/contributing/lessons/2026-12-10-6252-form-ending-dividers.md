### A form ends without dividers before its own buttons

- **What happened:** A payment form showed two horizontal lines eight pixels apart above its save button.
- **Root cause:** The final Band and its enclosing Section both drew a bottom border. The section treated Pane.foot as a separate group, and a native form kept the band outside the section's direct-child border rules.
- **Error class:** Nested groups independently draw dividers at the same content boundary.
- **Guard:** The money input browser suite checks both borders in the actual form. Shared line tests cover direct and form-wrapped bands, retain separators between earlier groups, and check footer compositions at desktop and phone widths.
