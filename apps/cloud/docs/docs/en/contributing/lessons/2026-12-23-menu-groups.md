### Copy Cloud ID followed Delete in long menus

- **What happened:** A folder menu put the link after the trash action. Its detail menu lost the headings that could have guided people to sharing and moving.
- **Root cause:** The clipboard helper returned a separate section and the adapter converted sections into separators.
- **Error class:** A reusable action chose its own position and a second renderer discarded group names.
- **Guard:** UI-33, the `menu-groups` check and development warnings cover long menus. The Files browser test opens the same folder from its row, its context menu and its details. The shared UI test checks the group name, its left edge, its typography and the space around it on desktop and phone.
