import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-dense-row-media.client";

// Dense rows (Chat's list, mockup chat-panel-v2 v7): a virtual row is exactly its declared slot, its second line cut
// to one line with "…", and the face of a row of two lines among people is 32 px, a person's and a place's alike, on
// the desktop, on the phone and in a column as narrow as the side panel. A list of things alone keeps its marks.
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-dense-row-media.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/** The desktop, the phone, and a column of the side panel's width on a desktop window. */
const places = [
  { name: "1440", viewport: 1440, root: "" },
  { name: "390", viewport: 390, root: "" },
  { name: "panel", viewport: 1440, root: "#root{right:auto;width:400px}" },
] as const;

const withPage = async (place: (typeof places)[number], form: Window["__denseForm"], run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width: place.viewport, height: 800 } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.route("https://dense.test/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="de"><head><style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}.ti{display:inline-block;width:1em;height:1em}${place.root}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
      }),
    );
    await page.goto("https://dense.test/");
    await page.evaluate((form) => {
      window.__denseForm = form;
    }, form);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** Each row's height, its slot's, its face, where its title starts and how its second line is set. */
const rows = (page: Page) =>
  page.locator(".k2-row").evaluateAll((elements) =>
    elements.map((row) => {
      const box = row.getBoundingClientRect();
      const face = row.querySelector(".k2-row-lead > :is(.k2-mk, .k2-av)")!.getBoundingClientRect();
      const line = row.querySelector<HTMLElement>(".k2-row-l2")!;
      const style = getComputedStyle(line);
      return {
        height: box.height,
        slot: row.parentElement!.classList.contains("k2-virtual-item") ? row.parentElement!.getBoundingClientRect().height : null,
        face: [face.width, face.height],
        faceInside: face.top >= box.top && face.bottom <= box.bottom,
        title: row.querySelector(".k2-row-title")!.getBoundingClientRect().left - box.left,
        line: line.getBoundingClientRect().height,
        lineInside: line.getBoundingClientRect().bottom <= box.bottom,
        cut: style.whiteSpace === "nowrap" && style.textOverflow === "ellipsis" && style.overflow === "hidden",
        longer: line.scrollWidth > line.clientWidth,
      };
    }),
  );

for (const place of places) {
  for (const form of ["virtual", "virtual-marked"] as const)
    test(`${place.name}: every row of a ${form} list of two lines is its slot, with one second line and a face of 32`, async () => {
      await withPage(place, form, async (page) => {
        const found = await rows(page);
        console.info("dense", form, place.name, JSON.stringify(found));
        expect(found).toHaveLength(6);
        // the declared slot of two lines: 52 px and its line; a marked list keeps a mark's 56 px on the phone
        const slot = form === "virtual-marked" && place.name === "390" ? 56 : 53;
        for (const row of found) {
          expect(row.slot).toBe(slot);
          expect(row.height).toBe(slot);
          expect(row.face).toEqual([32, 32]);
          expect(row.faceInside).toBe(true);
          expect(row.line).toBe(16);
          expect(row.lineInside).toBe(true);
          expect(row.cut).toBe(true);
        }
        // a code without a break is longer than the line, and so is the sentence beside a narrow column: both are cut at
        // its end; on the desktop the sentence fits
        const sentence = place.name !== "1440";
        expect(found.map((row) => row.longer)).toEqual([sentence, true, false, false, sentence, true]);
        // every name starts on one edge, a person's and a place's
        expect(new Set(found.map((row) => row.title)).size).toBe(1);
      });
    });

  test(`${place.name}: in a list of people and places, every face of a row of two lines is 32`, async () => {
    await withPage(place, "mixed", async (page) => {
      const found = await rows(page);
      console.info("dense mixed", place.name, JSON.stringify(found));
      expect(found).toHaveLength(6);
      for (const row of found) {
        expect(row.face).toEqual([32, 32]);
        expect(row.faceInside).toBe(true);
      }
      expect(new Set(found.map((row) => row.title)).size).toBe(1);
      // rows whose words fit keep the height of two lines and their line (52 + 1, as a virtual slot): no place's mark
      // grows them to the phone's 56
      expect([found[2]!.height, found[3]!.height]).toEqual([53, 53]);
    });
  });

  test(`${place.name}: a team of one line and a person of two keep one size and one edge`, async () => {
    await withPage(place, "share", async (page) => {
      const found = await page.locator(".k2-row").evaluateAll((elements) =>
        elements.map((row) => {
          const face = row.querySelector(".k2-row-lead > :is(.k2-mk, .k2-av)")!.getBoundingClientRect();
          return { face: [face.width, face.height], title: row.querySelector(".k2-row-title")!.getBoundingClientRect().left };
        }),
      );
      // a list with a row of one line is no dense list: the person takes the marks' size (24, 40 on the phone)
      const size = place.name === "390" ? 40 : 24;
      expect(found.map((row) => row.face)).toEqual([
        [size, size],
        [size, size],
      ]);
      expect(new Set(found.map((row) => Math.round(row.title))).size).toBe(1);
    });
  });

  test(`${place.name}: a list of things alone keeps its marks`, async () => {
    await withPage(place, "things", async (page) => {
      const found = await rows(page);
      const size = place.name === "390" ? 40 : 24;
      expect(found.map((row) => row.face)).toEqual([
        [size, size],
        [size, size],
      ]);
    });
  });
}
