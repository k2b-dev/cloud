### A navigation fold must follow the current descendant, not model object identity

- **What happened:** A fold hid a current page nested more than one level below it, and refreshing navigation counts could reopen a manually closed fold.
- **Root cause:** NavFold checked only direct children and reran its opening effect for newly allocated items even when the current page had not changed.
- **Error class:** Derived navigation state tracks a shallow snapshot or object identity instead of the stable identity of the current descendant.
- **Guard:** `navfold-active.browser.test.ts` checks nested ancestors in server markup, unchanged geometry across hydration, manual closure through count refreshes, reopening for another current descendant and unrelated fold state in Chromium and WebKit. `server-markup.test.ts` also checks the initial expanded ancestors.
