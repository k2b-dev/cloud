### The Grids base home drew every place, and its places past the first screen could not be reached

- **What happened:** The home of a base with 1,000 tables held 14,498 elements in its body; its document was ready after about 1,510 ms in Chromium and 2,505 ms in WebKit. While measuring the fix, scrolling the home moved nothing: the places below the first screen, and the last changes under them at 1024 and 390 px, could not be reached.
- **Root cause:** The ported places table (`frame/BaseHome.tsx`) rendered every place of every group. Its body stands in a `Canvas` with `height="fill"`, whose contract says the drawing scrolls itself; the port's root (`.gp-home`) did not, so the Canvas cut it off. The fixtures of the screen tests fit one screen, so no test scrolled.
- **Error class:** An unbounded list in a screen body, and a fill Canvas whose drawing does not scroll itself.
- **Guard:** Each group of the home shows the sidebar's 12 places (`NAV_GROUP_LIMIT`) and a "N weitere" row that shows the next 100. The frame test asserts fewer than 400 body elements for the base with 1,000 tables, and it scrolls the home to its last place and checks that the column heads stay at the top.
