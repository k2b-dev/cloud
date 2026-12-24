### Names shifted when a virtual table loaded the next page

- **What happened:** A desktop table reserved 24 pixels for a 20-pixel avatar. The name moved four pixels to the left when the next page arrived.
- **Root cause:** The loading row inherited the avatar size from a list. Letting the leading column size itself still left the avatar at the larger size.
- **Error class:** A loading state inherits dimensions from a different layout.
- **Guard:** `virtual-list.browser.test.ts` compares the avatar bounds, the start of the name, and the row height against a loaded row in one- and two-line desktop tables and on a phone.
