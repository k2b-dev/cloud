### A long list of preview states widened the guide

- **What happened:** At 320 pixels the list and table guide expanded to 809 pixels. Links in a wrapped breadcrumb sat only 22 pixels apart. The PWA also loaded twice and could lose an early selection.
- **Root cause:** A flex item kept the full width of every option. A breadcrumb used the text height as its entire target. The server and the interactive island each started their own document.
- **Error class:** A preview escapes its layout or loses state when the page becomes interactive.
- **Guard:** Browser tests check link heights, page width, and toolbar at 320 and 768 pixels. They count requests for the PWA and keep a selection and signature visible across device changes.
