import { afterAll, beforeAll, test } from "bun:test";
import { cpus } from "node:os";
import { launchHookMs, settled } from "../../../../../../../../packages/ui/test/browser";
import { V } from "../../../../../../../../packages/ui/tmp-variants";
import { WERKSTATT_BASE } from "../_fixtures/bases";
import { buildV2Browser, openV2, origin, startV2Browser, stopV2Browser, v2BuildMs, wide } from "../v2.browser-fixture";

beforeAll(buildV2Browser, v2BuildMs);
beforeAll(() => startV2Browser(), launchHookMs);
afterAll(stopV2Browser);
test("letter", async () => {
  const only = ["main", "now unmarked", "now"];
  const { context, tab } = await openV2(
    wide,
    `/app/grids/${WERKSTATT_BASE.id}/-/sql?worst`,
    async (tab) => {
      await tab.route(`${origin}/api/grids/bases/**`, (r) => r.fulfill({ json: { items: [], total: 0, next: null } }));
    },
    { title: "SQL-Konsole", headTitle: "page" },
  );
  const css = await tab.evaluate(() =>
    [...document.querySelectorAll("style")].map((s) => s.textContent ?? "").reduce((a, b) => (a.length > b.length ? a : b)),
  );
  console.log("cpu", cpus()[0]?.model, "css", css.length, "elements", await tab.evaluate(() => document.querySelectorAll("*").length));
  const sheets = Object.fromEntries(only.map((n) => [n, V[n]!(css)]));
  const out: Record<string, string[]> = {};
  for (let pass = 0; pass < 5; pass++)
    for (const [name, text] of Object.entries(sheets)) {
      await tab.evaluate((text) => {
        const s = [...document.querySelectorAll("style")].reduce((a, b) =>
          (a.textContent ?? "").length > (b.textContent ?? "").length ? a : b,
        );
        s.textContent = text;
        void document.body.offsetHeight;
      }, text);
      await settled(tab);
      const times = await tab.getByRole("searchbox", { name: "Tabelle oder Feld", exact: true }).evaluate((el) => {
        const input = el as HTMLInputElement;
        const res: string[] = [];
        for (const v of ["f", "", "e", ""]) {
          const s = performance.now();
          input.value = v;
          input.dispatchEvent(new InputEvent("input", { bubbles: true, data: v }));
          const event = performance.now() - s;
          void document.body.offsetHeight;
          res.push(`${event.toFixed(0)}/${(performance.now() - s).toFixed(0)}`);
        }
        return res;
      });
      out[name] ??= [];
      out[name].push(times[0]!, times[2]!);
      out[`${name} clear`] ??= [];
      out[`${name} clear`]!.push(times[1]!, times[3]!);
    }
  for (const [n, r] of Object.entries(out)) console.log("LETTER event/with layout ms", n.padEnd(18), r.join(" "));
  await context.close();
}, 600_000);
