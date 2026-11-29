import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { Page } from "playwright";

export type AxeOptions = {
  /** The element to check; the whole document by default. */
  root?: string;
  /**
   * Rules to leave out, each with its reason in the test. A page made for a test has no landmarks or level-one
   * heading of its own, so `region` and `page-has-heading-one` are left out unless `page` is set.
   */
  disable?: readonly string[];
  /** The page is a whole page (a route, not a fixture): its landmarks and its level-one heading are checked too. */
  page?: boolean;
};

/** WCAG 2.0 and 2.1, levels A and AA: the bar every Cloud screen meets. */
const tags = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const fixtureOnly = ["region", "page-has-heading-one"];

let source: string | undefined;
/** axe-core's browser build, read once from the consumer's own axe-core (an optional peer dependency, as Playwright). */
const axeSource = () => {
  source ??= readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
  return source;
};

type AxeResult = { violations: { id: string; impact?: string | null; help: string; nodes: { target: unknown[] }[] }[] };

/**
 * The WCAG 2.1 A and AA violations axe-core finds on the page as it stands, one readable line each:
 * `id (impact): help — n× target, target`. Empty when the page passes, so a test reads
 * `expect(await axeViolations(page)).toEqual([])`. Run it at each width a test measures (1440, 1024, 390), after the
 * page settled, as `measureV2Layout` does.
 */
export async function axeViolations(page: Page, options: AxeOptions = {}): Promise<string[]> {
  if (!(await page.evaluate(() => "axe" in window))) await page.addScriptTag({ content: axeSource() });
  const disabled = [...(options.page ? [] : fixtureOnly), ...(options.disable ?? [])];
  const result = (await page.evaluate(
    async ({ root, tags, disabled }) => {
      const axe = (window as unknown as { axe: { run: (context: Element | Document, options: object) => Promise<unknown> } }).axe;
      const context = root ? document.querySelector(root) : document;
      if (!context) throw new Error(`axeViolations: no element matches ${root}`);
      return axe.run(context, {
        runOnly: { type: "tag", values: tags },
        rules: Object.fromEntries(disabled.map((id) => [id, { enabled: false }])),
      });
    },
    { root: options.root ?? null, tags, disabled },
  )) as AxeResult;
  return result.violations.map((found) => {
    const targets = found.nodes.map((node) => node.target.join(" ")).slice(0, 3);
    const more = found.nodes.length > 3 ? ", …" : "";
    return `${found.id} (${found.impact ?? "unknown"}): ${found.help} — ${found.nodes.length}× ${targets.join(", ")}${more}`;
  });
}
