import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import type {} from "../../test/v2-avatar-counts.client";
import { bundleV2Entry } from "../../test/v2-bundle";
import { measureV2Layout } from "./testing";

// A stack's "+n" is as wide as its digits: "+1", "+9", "+36" and "+999" stand whole inside their stack, beside the
// faces that fit, in a wide place and down to a narrow one; the room comes from the props alone (the server sends it).

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html, body { margin: 0; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-avatar-counts.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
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

for (const width of [1440, 390])
  test(`at ${width} px every "+n" stands whole in its stack and its place, beside the faces that fit`, async () => {
    await withPage(width, async (page) => {
      const found = await page.locator("[data-room]").evaluateAll((places) =>
        places.map((place) => {
          const stack = place.querySelector<HTMLElement>(".k2-avs")!;
          const own = stack.getBoundingClientRect();
          const room = place.getBoundingClientRect();
          const faces = [...stack.querySelectorAll<HTMLElement>(".k2-av")].filter((face) => face.checkVisibility());
          const counts = [...stack.querySelectorAll<HTMLElement>(".k2-avs-rest")].filter((count) => count.checkVisibility());
          const people = Number(place.getAttribute("data-people"));
          const inside = (box: DOMRect) => box.left >= own.left - 0.5 && box.right <= own.right + 0.5 && box.right <= room.right + 0.5;
          return {
            place: place.getAttribute("data-room"),
            faces: faces.length,
            count: counts.map((count) => count.textContent),
            // the count says how many do not show, and it and the faces stand whole inside the stack and its place
            right: counts.length === 0 ? faces.length === people || people === 0 : counts[0]!.textContent === `+${people - faces.length}`,
            inside: [...faces, ...counts].every((element) => inside(element.getBoundingClientRect())),
            whole: faces.every((face) => face.getBoundingClientRect().width === 20),
          };
        }),
      );
      expect(found.filter((stack) => !stack.right || !stack.inside || !stack.whole)).toEqual([]);
      // in a wide place the stack shows the faces it may, and never a count beside everyone
      expect(found.filter((stack) => stack.place?.endsWith("@ 240")).map((stack) => `${stack.faces} ${stack.count.join("")}`)).toEqual([
        "3 +1",
        "3 +9",
        "3 +36",
        "3 +999",
        "5 +999",
        "4 ",
        "2 ",
        "3 +237",
      ]);
      const layout = await measureV2Layout(page, { root: "#root" });
      expect([...layout.out, ...layout.cut]).toEqual([]);
    });
  });
