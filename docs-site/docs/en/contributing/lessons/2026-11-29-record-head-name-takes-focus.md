### A detail's title could not take focus

- **What happened:** A keyboard flow that opens a detail (J/K in a list, Back on the phone) is meant to move focus to the new detail's title. In a v2 detail pane, `focus()` on the `RecordHead` name did nothing. Focus stayed on the list, and a screen reader did not say what had opened. An app could only work around it by setting `tabindex="-1"` on the part itself.
- **Root cause:** `RecordHead` rendered its name as an `h1` without `tabindex`. A heading is not focusable, so a script cannot put focus there (#4547).
- **Error class:** A part that names what opened, with no focus target. A flow that moves focus needs a target the library owns, otherwise each app patches the part.
- **Guard:** The `RecordHead` name has `tabindex="-1"`: a script can focus it, and the Tab key passes it by. As no control it draws no focus ring. `packages/ui/src/v2/record-head.browser.test.ts` focuses the name, with and without its line, and checks focus, `tabIndex` and the missing ring. The record and detail page names it as the focus target after a detail opens.
