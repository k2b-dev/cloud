import { expect, test } from "bun:test";
import { resolve } from "node:path";

/**
 * A bar and the content it controls belong together, so no line separates them (layout R4, "no line under the head"):
 * the Files bar over the code, the list of all Code under its head, and the runs' head and filter bar over the runs.
 * Lines stay where they separate what does not belong together, such as sections, a table's head or the tabs.
 */
const BARS = {
  "code-project.port.css": [".cp-fbar", ".cp-bar"],
  "code-project-runs.port.css": [".cp-lhead", ".cp-rfbar"],
};

test("the Code page's bars draw no line or shadow toward the content they control, at any width", async () => {
  for (const [file, selectors] of Object.entries(BARS)) {
    const css = await Bun.file(resolve(import.meta.dir, file)).text();
    for (const selector of selectors) {
      // Every rule for the bar itself, also inside media queries; rules for its children (`.cp-fbar .cp-path`) differ.
      const rules = [...css.matchAll(new RegExp(`(?:^|[\\s,}])${selector.replace(".", "\\.")}\\s*\\{([^}]*)\\}`, "g"))];
      expect(rules.length, `${file} ${selector}`).toBeGreaterThan(0);
      for (const [, body] of rules) expect(body, `${file} ${selector}`).not.toMatch(/border(-bottom)?\s*:|border-bottom-|box-shadow\s*:/);
    }
  }
});
