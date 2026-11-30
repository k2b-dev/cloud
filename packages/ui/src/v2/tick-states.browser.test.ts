import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-tick-states.client";
import { measureV2Layout } from "./testing";

// The states of a task's tick (Row tick, test/v2-tick-states.client.tsx): `disabled` shows the state to a reader and
// takes no change; `saving` shows a turning ring around the face while the change is on its way and takes no second
// one; every face keeps its 18 px, so nothing moves between the states; with less motion the ring stands still.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-tick-states.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, reduced: boolean, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  if (reduced) await page.emulateMedia({ reducedMotion: "reduce" });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const faces = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>(".k2-tick")].map((tick) => {
      const face = tick.querySelector<HTMLElement>(".k2-tick-face")!;
      const box = tick.querySelector<HTMLInputElement>("input")!;
      const ring = getComputedStyle(face, "::after");
      return {
        size: `${face.offsetWidth}x${face.offsetHeight}`,
        disabled: box.disabled,
        busy: box.getAttribute("aria-busy"),
        dim: Number(getComputedStyle(face).opacity) < 1,
        ring: ring.content !== "none" && ring.content !== "normal",
        turns: ring.animationName !== "none",
      };
    }),
  );

for (const width of [1440, 1024, 390])
  test(`${width} px: a reader's tick takes no change, a saving tick turns and takes no second one; nothing moves`, async () => {
    await withPage(width, false, async (page) => {
      expect(await faces(page)).toEqual([
        { size: "18x18", disabled: false, busy: null, dim: false, ring: false, turns: false },
        { size: "18x18", disabled: true, busy: null, dim: true, ring: false, turns: false },
        { size: "18x18", disabled: true, busy: null, dim: true, ring: false, turns: false },
        { size: "18x18", disabled: false, busy: "true", dim: false, ring: true, turns: true },
      ]);
      // a press on each: only the open task asks for a change
      for (const name of ["Agenda für den Partnertag entwerfen", "Vertrag unterschreiben lassen", "Namensschilder bestellen"])
        await page.getByRole("checkbox", { name }).click({ force: true });
      await settled(page);
      expect(await page.evaluate(() => window.__k2TickAsked)).toEqual(["open:true"]);
      expect((await measureV2Layout(page)).problems).toEqual([]);
    });
  }, 20_000);

test("less motion: the saving ring stands still", async () => {
  await withPage(1440, true, async (page) => {
    expect((await faces(page)).at(-1)).toEqual({ size: "18x18", disabled: false, busy: "true", dim: false, ring: true, turns: false });
  });
}, 20_000);
