### Chat loaded an extra workspace on the web

- **What happened:** The chat page and side panel each exceeded their initial JavaScript budget.
- **Root cause:** The conversation controller imported the PWA workspace directly. Shared label and list functions also imported that frame through their component modules.
- **Error class:** A shared controller loads a presentation that only one entry uses.
- **Guard:** `ChatWorkspace.bundle.test.ts` checks the static imports of all 3 entries and measures their production preload sizes.
