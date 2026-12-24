### A page swap between a v1 and a v2 page would keep the wrong body

- **What happened:** An app that serves v1 and v2 pages under one swap scope, such as Files during its move to `@k2b/ui` v2, could swap from a v1 page to a v2 page. The swap keeps the document's body, and only a v2 page's body carries the app's v2 inks, so the arriving page would show the colours of the page before it until a reload.
- **Root cause:** `Layout ui="v2"` changes the document body (`page.appUi`), which lies outside the swapped column, but the kept shell's signature did not name the UI generation.
- **Error class:** A layout option that changes the document outside `data-nav-root` is missing from the page-swap signature.
- **Guard:** The signature names `ui`, and `packages/cloud/src/ssr/Layout.render.test.tsx` checks that a v1 and a v2 page of one app sign different shells while two v2 pages sign the same. Every new layout option that writes outside the column belongs in the signature or in `data-nav-attributes`.
