// Explicit entry point: nightly runs this file; ordinary unit discovery excludes test fixtures.
import { test } from "bun:test";
import { withPage } from "./virtual-list.browser-harness";
import { checkVirtualScrollBudget } from "./virtual-list-scroll.browser-harness";

for (const width of [1440, 390])
  for (const mode of ["list", "table"] as const)
    test(`${mode} ${width}: 2,000 real frames fit the scroll budget`, async () => {
      await withPage({ mode, initial: 50, total: 10000 }, (page) => checkVirtualScrollBudget(page, mode, width, "real"), width);
    }, 120_000);
