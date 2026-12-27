import { beforeAll, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { browserName } from "./browser";
import { type BuiltList, buildList, ownFolder, withPage } from "./virtual-list.browser-harness";
import { timeScroll } from "./virtual-list-scroll.browser-harness";

let reference: BuiltList;
const together = Number(process.env.TOGETHER);
const steps = Number(process.env.STEPS);
const pairs = Number(process.env.PAIRS);
const out: unknown[] = [];
beforeAll(async () => {
  reference = await buildList(process.env.VIRTUAL_LIST_REFERENCE!);
  console.info(ownFolder, cpus()[0]?.model, cpus().length);
}, 60000);

test("clock", async () => {
  for (const headers of [{}, { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" }])
    await withPage({ mode: "list", initial: 50, total: 50 }, async (page) => {
      await page.route("https://clock.test/**", (route) => route.fulfill({ contentType: "text/html", body: "<p>x", headers }));
      await page.goto("https://clock.test/");
      console.info("clock", browserName, JSON.stringify(headers), JSON.stringify(await page.evaluate(() => {
        const seen = new Set<number>();
        const end = Date.now() + 200;
        while (Date.now() < end) seen.add(performance.now());
        const all = [...seen];
        return { isolated: crossOriginIsolated, count: all.length, first: all.slice(0, 5), smallest: Math.min(...all.slice(1).map((at, index) => at - all[index]!)) };
      })));
    }).catch((error) => console.info("clock failed", String(error)));
}, 30000);

for (const width of [1440, 390])
  for (const mode of ["list", "table"] as const)
    test(`${mode} ${width}`, async () => {
      for (let pair = 0; pair < pairs; pair++) {
        const sides = [0, 1];
        if (pair % 2) sides.reverse();
        const times: number[][] = [];
        for (const side of sides) times[side] = await timeScroll(reference, mode, width, steps, together);
        out.push({ browserName, cpu: cpus()[0]?.model, mode, width, pair, steps, together, times });
        writeFileSync(process.env.OUT!, JSON.stringify(out));
        console.info(mode, width, pair, times.map((side) => (side.reduce((a, b) => a + b, 0) / steps).toFixed(3)).join(" "));
      }
    }, 1200000);
