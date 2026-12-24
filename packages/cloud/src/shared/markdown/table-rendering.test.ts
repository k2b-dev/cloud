import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { markdown } from "./index";

describe("markdown tables", () => {
  test("renders the shared table structure and column alignment", () => {
    const html = markdown.renderSync(`| Item | Amount |
|---|---:|
| Flour | 400 |`);

    expect(html).toContain('<div class="md-table-wrap">');
    expect(html).toContain('<table class="md-table">');
    expect(html).toContain('class="md-table-cell md-align-right"');
    expect(html).toContain('<span class="md-table-cell">Flour</span>');
  });

  test("preserves formula and summary-row semantics", () => {
    const html = markdown.renderSync(`| Item | Amount |
|---|---:|
| Flour | 400 |
| Total | =SUM(Amount) |`);

    expect(html).toContain('class="md-table-total-row"');
    expect(html).toContain("md-formula-ok md-align-right");
    expect(html).toContain("ti-math-function");
    expect(html).toContain(">400</span>");
  });

  test("sums a decimal comma and shows the text a formula cannot read", () => {
    const table = (cell: string) => markdown.renderSync(`| Amount |\n|---:|\n| 89,40 |\n| ${cell} |\n| =SUM(Amount) |`);
    expect(table("1.234,50")).toContain("</i>1323.9</span>");
    const failed = table("10-20");
    expect(failed).toContain("⚠ =SUM(Amount): 10-20?</span>");
    expect(failed).toContain('title="&quot;10-20&quot; in column &quot;Amount&quot;, row 2, is not one number"');
  });

  test("keeps email rendering isolated from default formula, math and table presentation", () => {
    const source = "| Item | Amount | Formula |\n| :--- | :---: | ---: |\n| Flour | 400 | =SUM(Amount) |";
    const baseline = markdown.renderSync(source);
    for (const render of [markdown.renderSync, markdown.render]) {
      const email = render(source, { links: "plain", output: "email" });
      expect(email).toContain('<th align="center">Amount</th>');
      expect(email).toContain('<td align="right">=SUM(Amount)</td>');
      expect(email).not.toMatch(/md-table|md-formula|ti-math-function/);
      expect(markdown.renderSync(source)).toBe(baseline);
      expect(render(source)).toBe(baseline);
      expect(render("~~removed~~", { output: "email" })).toContain("<del>removed</del>");
      expect(render("~~removed~~")).not.toContain("<del>");
      expect(render("$x$", { output: "email" })).toBe("<p>$x$</p>\n");
      expect(render("$x$")).toContain("katex");
    }
    expect(baseline).toContain("md-formula-ok");
    expect(baseline).toContain(">400</span>");
  });

  test("keeps the table frame content-height driven", () => {
    const styles = readFileSync(resolve(import.meta.dir, "../../styles/utilities-markdown-table.css"), "utf8");
    const wrapper = styles.slice(styles.indexOf(".md-table-wrap"), styles.indexOf(".md-table {"));

    expect(wrapper).toContain("overflow: clip");
    expect(wrapper).not.toContain("overflow-x");
    // Cells wrap overlong words only when they would overflow: `anywhere` would
    // shrink a column's minimum to one character and break every word.
    const cell = styles.slice(styles.indexOf(".md-table-cell {"), styles.indexOf(".dark .md-table-cell"));
    expect(cell).toContain("overflow-wrap: break-word");
    expect(cell).not.toContain("overflow-wrap: anywhere");
  });
});
