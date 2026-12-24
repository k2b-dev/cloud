### A v2 dialog opened from a modal dialog took no input

- **What happened:** The shared v2 access dialog opened from an app's v1 settings dialog showed, but its search field stayed empty when typed into and its buttons took no clicks; the same held for the question before a removal.
- **Root cause:** `openAccessDialog` of `@k2b/cloud/access/v2` and `confirm` of `@k2b/ui/v2` mounted their own host at the end of `<body>`. A `<dialog>` shown with `showModal()` makes everything outside it inert, so the new dialog stood outside the modal that opened it.
- **Error class:** An overlay that mounts its own host outside an open modal dialog.
- **Guard:** `overlayParent()` of `@k2b/ui/v2` gives such hosts the topmost open modal dialog; the browser test "opened from a modal dialog, it takes input, asks before a removal and saves" in `AccessDialogV2.browser.test.ts` fails when the host goes back to `<body>`.
