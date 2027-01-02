import { expect, test } from "bun:test";
import { measureBar, measureSteps, measureTabs, settleTabs } from "./fold-measure";
import { foldScript, prepaint } from "./fold-prepaint";
import { measureRowDeeds } from "./row-deed";

// The page's script is the text of its functions (`Function.toString`): each of them must stand on its own, naming
// nothing of the module it comes from, or the page that runs it throws before its first paint. The browser tests
// (space-head-ssr, space-head-widths, fold-prepaint) run it in a page; this checks its text alone.

test("the page's head script defines `k2Fold`, which does nothing with no workspace around its call", () => {
  const page: { k2Fold?: (scope: Element | null) => void } = {};
  new Function("self", foldScript)(page);
  expect(typeof page.k2Fold).toBe("function");
  expect(() => page.k2Fold?.(null)).not.toThrow();
});

test("the measuring functions name no import and no helper of a bundler", () => {
  for (const part of [prepaint, measureBar, measureTabs, settleTabs, measureSteps, measureRowDeeds]) {
    const text = String(part);
    expect({ name: part.name, imports: /\b(require|import|__\w+|_[a-z]\w*\$\w*)\s*\(/.test(text) }).toEqual({
      name: part.name,
      imports: false,
    });
  }
});
