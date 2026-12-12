### Share details depended on the visible page

- **What happened:** Later links opened without details, extra paths were hidden, and dismissing creation could lose the URL.
- **Root cause:** The page searched only its first results, reused the preview limit for names, rounded hours into days and allowed dismissal before the response.
- **Error class:** Incomplete result handling across pages, calendars and pending operations.
- **Guard:** Files page tests open a later ID and check local expiry dates. Browser tests reveal all paths and try Escape while creating a link.
