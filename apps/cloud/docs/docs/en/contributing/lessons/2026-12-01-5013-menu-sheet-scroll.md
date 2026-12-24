### A phone menu must survive the press that opens it

- **What happened:** WebKit could close a phone menu sheet inside a native auto popover before its template item was clicked, reporting an inert or detached menu item. Desktop interaction worked.
- **Root cause:** Menu sheets lacked the existing dialog and popover guard against programmatic viewport scrolling. Separately, a mouse press opened the sheet over its trigger before release; a release past the drag-selection threshold could then dismiss it. The closing menu itself became inert. Both paths predate the confirm's overlay parent rule.
- **Error class:** Opening or focusing a sheet is mistaken for a user dismissal gesture.
- **Guard:** `native-popover.browser.test.ts` exercises a populated reactive menu at 1440 px and 390 px with touch, including scrolling an item into view, holding a mouse press while the sheet covers its trigger, and synchronous or pending menu actions followed by confirm, cancel and Escape. It checks clickability, draft retention and focus return in Chromium and WebKit. Phone menu triggers open on release, and menu sheets reuse the existing scroll guard.
