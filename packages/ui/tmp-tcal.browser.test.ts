import { afterAll, beforeAll, test } from "bun:test";
import { readFileSync } from "node:fs"; import { resolve } from "node:path";
import { launchHookMs, settled } from "./test/browser"; import { type CalendarPages, calendarPages } from "./test/time-calendar-page";
import { shippedV2Css, transparentIslands } from "./scripts/v2-island-css"; import { v2Parts } from "./scripts/v2-parts";
let pages: CalendarPages; beforeAll(async () => { pages = await calendarPages(); }, launchHookMs); afterAll(() => pages?.close());
test("tcal", async () => {
  const plain = readFileSync(resolve(import.meta.dir, "src/v2/v2.css"), "utf8"); const cal = readFileSync(resolve(import.meta.dir, "src/v2/time-calendar/time-calendar.css"), "utf8");
  const out: Record<string, string[]> = { main: [], now: [] };
  for (let pass = 0; pass < 3; pass++) for (const [name, css] of [["main", transparentIslands(plain, v2Parts())], ["now", shippedV2Css(plain)]] as const)
    await pages.open({ step: "week" } as never, { width: 1126, reducedMotion: "reduce" }, async (page) => {
      await page.evaluate((text) => { const s = document.createElement("style"); s.textContent = text; document.head.append(s); void document.body.offsetHeight; }, `${css}\n${cal}`);
      await settled(page);
      for (let i = 0; i < 3; i++) { out[name]!.push(await page.getByRole("button", { name: "Nächste Woche" }).evaluate(async (b) => {
        const s = performance.now(); let last = s, gap = 0; (b as HTMLElement).click(); void document.body.offsetHeight; const sync = performance.now() - s;
        while (last - s < 800) { await new Promise((r) => setTimeout(r, 0)); const t = performance.now(); gap = Math.max(gap, t - last); last = t; }
        return `${sync.toFixed(0)}/${gap.toFixed(0)}`; })); await settled(page); }
    });
  console.log("TCAL step with layout / longest hold in ms:", JSON.stringify(out));
}, 120_000);
