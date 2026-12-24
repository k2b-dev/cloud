### A field and its action both showed keyboard focus

- **What happened:** Tabbing to a password toggle left a second ring around the field. Part of the focus ring on a split button disappeared at the seam. Some fields and disclosures lost their rings in forced colors.
- **Root cause:** The wrapper matched any focused descendant. Adjacent buttons painted over each other, and forced colors suppressed shadows.
- **Error class:** A visual focus indicator fails to identify the active control.
- **Guard:** Browser tests move focus between text, tags and buttons, check both halves of a split button, and verify system outlines for inputs and disclosures in forced colors.
