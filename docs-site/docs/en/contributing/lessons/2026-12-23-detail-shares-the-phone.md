### An open task covered its own words and stood beside a second menu

- **What happened:** On a narrow window the pencil of a task's description lay over the last words of its first line, and the text grew from 14 to 16 px when the edit started. In the phone's bar the task's "…" stood beside the "…" of its Space. In the calendar's day view a short night event stood in Saturday's night, and Sunday right below said "Nothing planned", although the event ran until 01:30 on Sunday.
- **Root cause:** The room for the pencil was tied to a touch screen, so a narrow window with a mouse got none. The bar took the page's menu without asking what covers the page. The day's line spoke for the whole date, while the view starts the day at 06:00.
- **Error class:** Two parts that are right alone say or do something wrong beside each other.
- **Guard:** The description is measured at 1440, on a phone and at 390 px with a mouse: no line of text meets the pencil, and the text reads in the size of its field. The phone bar's test counts the menus of a page with an open detail. A date knows the entries in its hours before the day starts, and its line then says "Nothing planned from 06:00".
