### Read a component's props in its scope, not in its handlers

- **What happened:** The v1 `Dropdown`, `Toolbar` and `FilterChip` of `@k2b/ui` made memos outside any owner in many app tests: a click, a key, a resize or a menu action read a prop such as `open`, `disabled`, `moreItems` or `value`.
- **Root cause:** Solid compiles a prop that its owner writes as a condition (`disabled={!ready() || busy()}`) into a getter that makes a memo on each read. Read in a handler or an observer, outside any owner, that memo is never disposed and Solid warns.
- **Error class:** A component reads a reactive prop where no owner exists: in an event handler, an observer callback, or after an await.
- **Guard:** The ratchet in `packages/ui/test/ownerless-known.txt`. Ten test files that these three components alone made fail left the list, so a new memo there fails their test. Each component now reads such props once, through a memo of its own scope, and its handlers read that memo.
