### Empty calendar days took two rows each

- **What happened:** Each folded date or range had a heading between two lines and a separate shaded button below it. A single empty week took 104 px.
- **Root cause:** Folded rows reused the sticky heading and spacing of open days. The wheel also slowed and snapped at every folded row, so shortening the rows alone would make small scrolls snap back.
- **Error class:** Applying the layout and scroll behavior of expanded content to a collapsed row.
- **Guard:** `calendar-days.browser.test.ts` measures the full-width 44 px button on desktop and phone, opens it by keyboard and touch, and checks that scrolling past empty weeks stays free while open days still slow the wheel.
