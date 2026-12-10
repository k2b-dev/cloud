### Table text stood above its mark and a group menu came before its actions

- **What happened:** Text beside a table mark stood 2 px above its centre. With selection enabled it also stood above the neighbouring column. A group placed its more menu before its named actions.
- **Root cause:** A 24 px mark enlarged the lead cell while its words kept a 20 px line. Plain tables also derived every cell's padding from the mark's height. Group rendered its menu before its actions.
- **Error class:** Mixed content sizes shifted a shared text baseline; equivalent head controls used inconsistent order.
- **Guard:** `table-mark-centre.browser.test.ts` measures text against 24 and 32 px marks and neighbouring columns, with and without selection, in Chromium and WebKit. `v2-group-menu-order.behavior.test.tsx` checks action/menu order and operation in plain and folded groups.
