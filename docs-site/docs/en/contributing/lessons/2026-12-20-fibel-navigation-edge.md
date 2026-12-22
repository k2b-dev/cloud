### The Fibel sidebar left a strip of page background at the window edge

- **What happened:** A strip appeared beside the navigation on a tablet and grew on wide displays.
- **Root cause:** The reader centered the entire grid and added a gutter outside the sidebar.
- **Error class:** A reading width constraint also displaced the navigation.
- **Guard:** A browser test checks the sidebar position and inner spacing on UI and Docs pages from 1024 to 2560 pixels and the closed drawer on phones.
