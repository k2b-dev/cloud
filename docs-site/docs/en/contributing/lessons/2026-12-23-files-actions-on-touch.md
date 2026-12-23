### Actions that only one width or one input could reach

- **What happened:** Administrators could not add a machine or a template on a phone. On a touchscreen the details button of a file was invisible.
- **Root cause:** The head of a page hides its button on a phone, and the floating button was missing. The details button appeared only on hover.
- **Error class:** An action tested at one width and with one input.
- **Guard:** The browser tests of the administration open these dialogs at 1440 and 390 pixels. The selection tests tap the details button without a hover.
