### A mouse could shrink the Markdown toolbar on a touch screen

- **What happened:** Attaching a mouse could reduce each formatting button from 44 to 24 pixels in height.
- **Root cause:** The bar followed the primary pointer. A device can still accept touch input when the mouse is primary.
- **Error class:** A change of input device alters the size of controls on a hybrid screen.
- **Guard:** The touch target contract checks both dimensions under `any-pointer: coarse`. The phone layout test also compares the editor and its neighbours before and after the browser applies the text size rules.
