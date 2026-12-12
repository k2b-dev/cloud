### A trash page bound must not depend on shared-runner speed

- **What happened:** An unrelated change failed the trash browser test when WebKit exceeded its 1,652 ms navigation-to-rows limit. The limit had already been raised after an earlier false failure.
- **Root cause:** The asserted time starts at navigation and includes the intercepted shell response, stylesheet work, harness module loading, fixture construction and component rendering. Browser launch and harness compilation happen before navigation; there is no database seeding in this fixture. The limit came from a CI sample maximum plus 10%, rather than a product deadline.
- **Error class:** A performance guard treats shared-runner variation as a product regression.
- **Guard:** The thousand-drafts case in `trash.browser.test.ts` asserts all 100 expected row names, the server total, next-page cursor, absence of loading placeholders, one stylesheet and no initial or scroll-triggered API read. It still checks layout and the last row below the viewport. Navigation and render marks remain diagnostic; the existing test timeout still catches a page that never completes.
