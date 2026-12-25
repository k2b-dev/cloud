### A panel closed as soon as a dialog opened from it

- **What happened:** A person typed into a UI v2 popover and pressed a button in it that asks a question or opens the file chooser. The popover closed at once, and its input was lost, whatever the person answered ([#6704](https://github.com/k2b-dev/cloud/issues/6704)).
- **Root cause:** `@ui-sdk/core` closes a popover when the focus moves out of it. It makes an exception only for a layer whose trigger stands in the popover. A dialog opened from code has no trigger, so the focus it took counted as leaving for the page. The browser had no part in it: the popover is a `manual` one, which it never closes by itself.
- **Error class:** A surface takes any loss of focus for the person leaving, also when a modal surface above it took the focus.
- **Guard:** `usePopover` refuses to close on lost focus while a modal layer stands above it (`belowModal` in `packages/ui/src/internal/open-layers.ts`). `dialog-from-popover.browser.test.ts` opens each kind of dialog from a popover, and checks that the popover still closes when the focus goes to the page. `choose-files.browser.test.ts` does the same with the real file chooser.
