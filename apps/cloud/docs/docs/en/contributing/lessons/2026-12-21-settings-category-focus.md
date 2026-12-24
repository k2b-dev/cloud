### Changing the available settings categories moved focus out of the form

- **What happened:** A newly available category took over the form when it appeared before the default category. Removing the active tab could leave keyboard focus on the document body.
- **Root cause:** The default selection followed the first position in the list. The dialog also lost its focus target when the selected category disappeared.
- **Error class:** A changing list uses position for selection and keeps references to controls that have left the page.
- **Guard:** `v2-settings-dialog.browser.test.ts` adds and removes categories on desktop and phone. It checks which control has focus, which changes still participate in Save, and whether the same input keeps its value, scroll position and error.
