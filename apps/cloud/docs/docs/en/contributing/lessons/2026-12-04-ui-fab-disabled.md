### A disabled floating main action let the page show through

- **What happened:** On the phone, a disabled `Workspace primary` was half transparent, so the rows under it showed through the button.
- **Root cause:** The floating button shares the `.k2-btn` class, and `.k2-btn:disabled { opacity: 0.5 }` dims every disabled button; a button that floats over content needs an opaque disabled look, which `.k2-fab` did not have. It also copied `Button`'s markup by hand, so `busy` never reached it.
- **Error class:** A shared dimmed state meant for buttons in the flow applied to a button that floats over other content.
- **Guard:** `fab-disabled.browser.test.ts` checks that the disabled floating button is opaque, on the quiet surface and keeps its shadow, in Chromium and WebKit; the floating button now renders through `Button`, so its states come from the one component.
