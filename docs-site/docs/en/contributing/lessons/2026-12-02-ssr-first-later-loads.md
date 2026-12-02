### Later-load placeholders must preserve the result's geometry

- **What happened:** Loading mockups could lose rows, lead slots, columns or reserved bands without a warning; replacing them with content moved the page.
- **Root cause:** The screenshot checks measured only marked downstream anchors. They did not compare row counts, row heights, column positions, lead sizes or band geometry with the loaded scene.
- **Error class:** Incomplete loading geometry and client-side first loads for server-renderable data.
- **Guard:** `packages/ui/scripts/mockup-shoot.browser.test.ts` exercises fewer rows, a changed row height, a missing lead slot, a changed column width and an unreserved band. `mockup/shoot.mjs` warns on marked later-load geometry differences above 1 px. The SSR-first rule is documented in Islands and the UI skill; the repository check and application sweep remain pending in #5101.
