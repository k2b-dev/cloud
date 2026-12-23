### Files lost work or hid a failure where an action ended halfway

- **What happened:** Leaving the page stopped uploads without a question. Closing the share dialog lost a link that appears only once. Restoring a second file while the first was still running did nothing. A failed read of favorites or recent files looked like an empty list. One unreadable PDF blocked the extraction from the others.
- **Root cause:** Each view handled the good end of an action only. Several rows shared one mutation, which drops a second call. A caught error became an empty list. A dialog could close before its result arrived.
- **Error class:** An unfinished or failed step that the page treats like a finished one. The same class covers views that take a part for the whole: a page of a list counted as the total, a link searched only among the first results, and days counted in steps of 24 hours.
- **Guard:** Browser and behavior tests of Files now hold a request open or let it fail, and act in between: they press Escape while a share is created, restore two entries at once, leave the page during an upload, and fail one of two PDFs. A failed read is `null` in the page data and never an empty list. Every upload queue must say how it asks before the person leaves, because `confirmLeave` is a required part of its adapter.

### Actions that only one width or one input could reach

- **What happened:** Administrators could not add a machine or a template on a phone. The arrow keys skipped **Parent folder** and **Trash** in the grid. On a touch screen the details button of a file was invisible.
- **Root cause:** The head of a page hides its button on a phone, and the floating button was missing. The grid listed only the entries a person can select. The details button appeared only on hover.
- **Error class:** An action tested at one width and with one input.
- **Guard:** The browser tests of the administration open these dialogs at 1440 and 390 pixels. The selection tests reach every tile with the arrow keys and tap the details button without a hover.
