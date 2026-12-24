### A new address kept the previous view on screen

- **What happened:** Switching from waiting approvals to Code left the completion check on screen until reload.
- **Root cause:** Both destinations had a truthy view key. The conditional reused the first view when the key changed.
- **Error class:** A view boundary tests presence when the identity of the selected view matters.
- **Guard:** The Assistant browser suite checks the visible panes after a click, Back and Forward without reloading.
