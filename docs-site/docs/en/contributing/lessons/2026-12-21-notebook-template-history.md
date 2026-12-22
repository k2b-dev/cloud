### The notebook template dialog could open before its address changed

- **What happened:** Reloading just after choosing a template could lose the choice. After creation, WebKit could briefly enable the buttons again while the form was closing.
- **Root cause:** The card started a second navigation to record the template. The form relied on the request ending at the same time as the browser left the page.
- **Error class:** A dialog and its history entry change in separate transitions.
- **Guard:** A browser test reads the address when the dialog first appears, then checks reload, Back, and closing the form. Another holds the new document back and checks that the departing form stays busy.
