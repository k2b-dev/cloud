### Template changes must reach their contract and picker tests

- **What happened:** Adding the overdue invoices page and dunning-status table left the invoice checker's route list, the template dialog's example counts and the base directory's integration expectations outdated.
- **Root cause:** The native runtime and template schema tests covered the added page and table, but the independent checker, picker and base directory assertions still described the previous template.
- **Error class:** A shipped template changes while its contract and presentation fixtures drift.
- **Guard:** The invoice cases in `packages/cloud/src/code/checker.test.ts` pin every route and localized title. The template-card case in `packages/grids/src/frontend/v2/bases/bases.browser.test.ts` checks the dunning-status table, its uniqueness rule and the actual example counts on desktop and phone; run it in Chromium and WebKit when changing the template summary. The invoice publication and localized HTTP creation cases in `packages/grids/src/v2/bases.integration.test.ts` pin every table, including an empty dunning-status table; run that integration file when changing the template schema.
