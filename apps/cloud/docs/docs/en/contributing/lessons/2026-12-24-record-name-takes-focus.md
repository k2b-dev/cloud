### The name of an opened detail could not take focus

- **What happened:** A keyboard flow that opens a detail should move the focus to the name of the new detail, so a screen reader says what opened. `focus()` on the name of a `RecordHead` did nothing, and the focus stayed in the list.
- **Root cause:** The name is a heading without `tabindex`. A browser does not focus such an element, and it reports no error.
- **Error class:** A part names what opened but offers no focus target, so each application needs its own workaround.
- **Guard:** The name of every form of `RecordHead` has `tabindex="-1"` and the attribute `data-k2-name`, the documented target. `packages/ui/src/v2/record-name-focus.browser.test.ts` opens a detail by click and by Enter in three forms of the head at 1440 and 390 px, and checks that the name has the focus, draws no ring and is no stop of the Tab key.
