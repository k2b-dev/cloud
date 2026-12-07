### Template changes must reach their contract and picker tests

- **What happened:** Adding the overdue invoices page and dunning-status table left the invoice checker's route list and the template dialog's example-count expectation outdated.
- **Root cause:** The native runtime and template schema tests covered the added page and table, but the independent checker and picker assertions still described the previous template.
- **Error class:** A shipped template changes while its contract and presentation fixtures drift.
- **Guard:** The invoice cases in `packages/cloud/src/code/checker.test.ts` pin every route and localized title. The template-card case in `packages/grids/src/frontend/v2/bases/bases.browser.test.ts` checks the dunning-status table, its uniqueness rule and the actual example counts on desktop and phone; run it in Chromium and WebKit when changing the template summary.
