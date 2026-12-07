import { expect, test } from "bun:test";
import { measureBar, measureTabs, settleTabs } from "./fold-measure";
import { prepaint, prepaintScript } from "./fold-prepaint";

// The page's script is the text of its functions (`Function.toString`): each of them must stand on its own, naming
// nothing of the module it comes from, or the page that runs it throws before its first paint. The browser tests
// (space-head-ssr, space-head-widths) run it in a page; this checks its text alone.

test("the page's script is one expression that runs with no module around it", () => {
  const script = prepaintScript();
  // a page whose script finds no element around it does nothing
  const run = new Function("document", script);
  expect(() => run({ currentScript: null })).not.toThrow();
});

test("the measuring functions name no import and no helper of a bundler", () => {
  for (const part of [prepaint, measureBar, measureTabs, settleTabs]) {
    const text = String(part);
    expect({ name: part.name, imports: /\b(require|import|__\w+|_[a-z]\w*\$\w*)\s*\(/.test(text) }).toEqual({
      name: part.name,
      imports: false,
    });
  }
});
