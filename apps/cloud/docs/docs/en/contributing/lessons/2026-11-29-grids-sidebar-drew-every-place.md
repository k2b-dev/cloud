### The Grids sidebar drew every place, and a screen's time budget paid for it

- **What happened:** The documents screen of a base with 1,000 tables failed its WebKit time budget (#4744): it appeared after 1,540 ms against 1,500 ms. The 100 document rows were not the cost: 4,048 of the page's 5,673 elements belonged to the sidebar.
- **Root cause:** The shared sidebar of a base (`frame/grids-nav.ts`) listed every place of every group. A base with many tables carried them all into every one of its pages, on the server and in the first render. The screen tests measured the screen, so nobody counted the frame around it.
- **Error class:** An unbounded list in a shared frame. It costs every screen that uses the frame, and it shows up as a slow screen, not as a slow frame.
- **Second slip, caught in the merge queue:** the first fix showed the whole rest of a group with one press. In WebKit, drawing 988 sidebar rows at once blocked the page for more than 10 s, and the test's click timed out.
- **Guard:** Each sidebar group shows at most 12 places and a "N weitere" row (`NAV_GROUP_LIMIT`, derived from the rows one desktop sidebar shows at 900 px). Each press shows the next 100 (`NAV_GROUP_PAGE`), so the list stays bounded after a press too. The frame test asserts fewer than 200 sidebar elements for the base with 1,000 tables, and 112 places after one press.
