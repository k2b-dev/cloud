import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle } from "../../test/v2-behavior/harness";
import type {} from "../../test/v2-recipes.entry";
import { measureV2Layout } from "./testing";

// A foot for the phone only (`Pane footPhoneOnly`) on the skill's recipe form-head-action.tsx, in Chromium and WebKit:
// on a wide screen "Speichern" stands in the head (`Button wideOnly`) and the foot is not drawn, so the workspace keeps
// no room or stack for it; on the phone the foot stands fixed at the bottom and the head's buttons give way. Each width
// shows the action once, also right after the window crosses 1024 px, because the stylesheet alone chooses.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
/** `CLOUD_PANE_FOOT_SHOTS=<dir>` also saves light pictures of the recipe at 1440 and 390 px. */
const shots = process.env.CLOUD_PANE_FOOT_SHOTS;
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let bundle: string;
beforeAll(async () => {
  [bundle, browser] = await Promise.all([demoBundle("../v2-recipes"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const open = async (width: number, run: (page: Page) => Promise<void>) => {
  const phone = width < 1024;
  const context = await browser.newContext({ viewport: { width, height: 800 }, isMobile: phone, hasTouch: phone });
  const page = await context.newPage();
  page.setDefaultTimeout(4000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: `window.__recipe = ${JSON.stringify({ name: "form-head-action.tsx" })};` });
    await page.addScriptTag({ content: bundle });
    await page.waitForFunction(() => window.__mounted === true);
    await page.locator("[data-k2-ws-live]").waitFor({ state: "attached" });
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

/** Where "Speichern" shows, the foot's box and place, and what the workspace keeps for a fixed foot. */
const read = (page: Page) =>
  page.evaluate(() => {
    const foot = document.querySelector<HTMLElement>('[data-slot="foot"]')!;
    const box = foot.getBoundingClientRect();
    const workspace = document.querySelector<HTMLElement>("[data-k2-workspace]")!;
    const shown = (button: Element) => button.checkVisibility() && button.getBoundingClientRect().width > 0;
    const saves = [...document.querySelectorAll(".k2-btn")].filter((button) => button.textContent?.trim() === "Speichern");
    return {
      // where each "Speichern" shows: in the page's head or in the foot
      saves: saves.filter(shown).map((button) => (foot.contains(button) ? "foot" : "head")),
      // the same for assistive technology, which reads what is drawn
      named: saves.filter((button) => button.checkVisibility()).length,
      foot: { drawn: foot.getClientRects().length > 0, position: getComputedStyle(foot).position, bottom: box.bottom },
      marked: foot.hasAttribute("data-foot-fixed"),
      window: window.innerHeight,
      room: getComputedStyle(workspace).getPropertyValue("--k2-foot-room").trim(),
      bar: getComputedStyle(workspace).getPropertyValue("--k2-stack-bar").trim(),
    };
  });

/** The same as `read`, in the first picture after the window changed its size, before anything of the page reacts. */
const firstFrame = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<{ saves: string[]; position: string }>((done) =>
        requestAnimationFrame(() => {
          const foot = document.querySelector<HTMLElement>('[data-slot="foot"]')!;
          const saves = [...document.querySelectorAll(".k2-btn")].filter(
            (button) => button.textContent?.trim() === "Speichern" && button.checkVisibility(),
          );
          done({ saves: saves.map((button) => (foot.contains(button) ? "foot" : "head")), position: getComputedStyle(foot).position });
        }),
      ),
  );

test("on a wide screen the action stands in the head and the foot is not drawn, nor kept room for", async () => {
  await open(1440, async (page) => {
    const wide = await read(page);
    expect(wide.saves).toEqual(["head"]);
    expect(wide.named).toBe(1);
    expect(wide.foot.drawn).toBe(false);
    expect(wide).toEqual(expect.objectContaining({ room: "", bar: "" }));
    // the column leaves no room under its end
    expect(await page.evaluate(() => getComputedStyle(document.querySelector(".k2-pane > .k2-scroll")!, "::after").content)).toBe("none");
    expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
    if (shots) await page.screenshot({ path: `${shots}/form-head-action-1440.png` });
  });
});

test("on the phone the action stands in the fixed foot and the head's buttons give way", async () => {
  await open(390, async (page) => {
    const phone = await read(page);
    expect(phone.saves).toEqual(["foot"]);
    expect(phone.named).toBe(1);
    expect(phone.foot.position).toBe("fixed");
    expect(Math.abs(phone.foot.bottom - phone.window)).toBeLessThanOrEqual(1);
    expect(phone.marked).toBe(true);
    expect(phone.room).not.toBe("");
    expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
    if (shots) await page.screenshot({ path: `${shots}/form-head-action-390.png` });
  });
});

test("across 1024 px both ways each width shows the action once, from the first picture on", async () => {
  await open(1440, async (page) => {
    // the server's mark that the foot may stand fixed holds at every width, so the phone needs nothing but the stylesheet
    expect((await read(page)).marked).toBe(true);
    for (const [width, place, position] of [
      [1023, "foot", "fixed"],
      [1024, "head", "static"],
      [390, "foot", "fixed"],
      [1440, "head", "static"],
    ] as const) {
      await page.setViewportSize({ width, height: 800 });
      const first = await firstFrame(page); // settled: the first frame after the resize is the subject
      expect(first.saves).toEqual([place]);
      if (place === "foot") expect(first.position).toBe(position);
      await settled(page);
      const now = await read(page);
      expect(now.saves).toEqual([place]);
      expect(now.foot.drawn).toBe(place === "foot");
      expect(now.marked).toBe(true);
      if (place === "head") expect(now).toEqual(expect.objectContaining({ room: "", bar: "" }));
    }
  });
});
