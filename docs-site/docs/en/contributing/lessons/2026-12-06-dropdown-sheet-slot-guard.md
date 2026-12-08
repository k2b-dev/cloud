### Check menu slots across sheet and popover owners

- **What happened:** A menu could create reactive slots during a phone tap or share one rendered node between its sheet and desktop popover.
- **Root cause:** Reading slot-bearing items before the sheet rendered lost its owner; caching the resulting JSX reused nodes across surfaces.
- **Error class:** Reactive slot construction outside its rendering owner and DOM node reuse between surfaces.
- **Guard:** The Dropdown browser test opens a phone sheet with reactive badge, glyph and note slots, checks their disposal, then widens to a desktop popover and checks updated content with no ownerless report.
