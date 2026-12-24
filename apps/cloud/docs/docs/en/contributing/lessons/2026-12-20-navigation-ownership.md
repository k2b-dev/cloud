### A menu outside the page shell waited for a view capture

- **What happened:** A link in a menu rendered in a portal could delay a read even though the page had disabled view transitions.
- **Root cause:** Enhanced links looked only at their ancestors. The shell can be a sibling of the menu.
- **Error class:** A document-wide navigation preference depends on where a control happens to render.
- **Guard:** `packages/ssr/test/browser/nav.browser.test.ts` mounts the shell and menu in separate branches and checks that the read starts immediately. The `app-navigation` check keeps built-in pages on the same navigation helpers.
