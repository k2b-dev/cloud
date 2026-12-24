### A Hidden List Captured Page Scroll Events

- **What happened:** Opening a contact on a phone made the hidden list subscribe to page scrolls. Returning to the list forced another layout to reconnect the original pane.
- **Root cause:** The list chose a scroll container before it checked whether it still had a box. A hidden pane can lose its scrollable overflow.
- **Error class:** A hidden component infers ownership from missing layout information.
- **Guard:** A browser test hides the scroll container, sends a page scroll, and checks that the list ignores it. The original offset and visible rows must return when the pane reappears.
