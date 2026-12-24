### A scrolling task tray keeps each name whole

- **What happened:** Calendar tray names ended mid-word, such as “Vertrag Stadtwerke g…”, although the tray already scrolled horizontally.
- **Root cause:** A fixed chip width and CSS ellipsis clipped names inside a strip that could otherwise give each entry its content width.
- **Error class:** A local width cap hides identifying text despite an available overflow container.
- **Guard:** The tray browser suite measures rendered text against its entry at 1440 and 390 px, including long names, umlauts and one word wider than the phone. It compares SSR and hydrated geometry, checks page containment, and scrolls both ends of the long word into view.
