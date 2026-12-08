### Tinted rows lost their dividers

- **What happened:** Selected and current rows broke the continuous rhythm of list and table dividers.
- **Root cause:** A state selector made the bottom border transparent while preserving its width.
- **Error class:** A visual state overrides a shared structural boundary.
- **Guard:** `packages/ui/src/v2/lines.browser.test.ts` checks that current and selected rows retain the same quiet divider as ordinary rows in light and dark themes.
