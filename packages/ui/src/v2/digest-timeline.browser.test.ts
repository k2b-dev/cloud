import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-digest-timeline.client";
import { measureV2Layout } from "./testing";

// An activity timeline (`Digest timeline`, test/v2-digest-timeline.client.tsx), as the My work mockup's side column
// draws it (XP #4711): 28 px faces joined by a 1 px line from one face to the next, none after the last; the sentence
// beside the face, the time before the place under it. A plain activity keeps its 24 px faces without a line.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-digest-timeline.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, dark: boolean, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"${dark ? ' data-theme="dark"' : ""}><div id="root"></div></body></html>`,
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

const timeline = (page: Page) =>
  page.evaluate(() => {
    const [joined, plain] = [...document.querySelectorAll<HTMLElement>('[data-k2-part="Digest"]')];
    const read = (digest: HTMLElement) =>
      [...digest.querySelectorAll<HTMLElement>(":scope > .k2-row")].map((row) => {
        const face = row.querySelector<HTMLElement>(".k2-row-lead > .k2-av")!.getBoundingClientRect();
        const line = getComputedStyle(row, "::before");
        const box = row.getBoundingClientRect();
        const drawn = line.content !== "none" && line.display !== "none";
        return {
          face: {
            size: `${Math.round(face.width)}x${Math.round(face.height)}`,
            centre: face.left + face.width / 2,
            top: face.top,
            bottom: face.bottom,
          },
          line: drawn
            ? {
                width: line.width,
                centre: box.left + Number.parseFloat(line.left) + Number.parseFloat(line.width) / 2,
                top: box.top + Number.parseFloat(line.top),
                bottom: box.bottom - Number.parseFloat(line.bottom),
              }
            : null,
          sentenceTop: row.querySelector<HTMLElement>(".k2-row-l1")!.getBoundingClientRect().top,
          meta: row.querySelector<HTMLElement>(".k2-row-l2")!.textContent,
          sentence: row.querySelector<HTMLElement>(".k2-row-l1")!.textContent,
        };
      });
    return { joined: read(joined!), plain: read(plain!) };
  });

for (const width of [390, 1024, 1440])
  for (const dark of [false, true])
    test(`at ${width}${dark ? " in dark" : ""} a timeline joins its 28 px faces by a line, none after the last; time before place`, async () => {
      await withPage(width, dark, async (page) => {
        const { joined, plain } = await timeline(page);
        expect(joined.map((entry) => entry.meta)).toEqual(["vor 8 Min. · Messe 2026", "vor 25 Min. · Planung", "Gestern, 16:20 · Ideen"]);
        expect(joined[0]!.sentence).toContain("Kim Beispiel hat");
        for (const [index, entry] of joined.entries()) {
          expect(entry.face.size).toBe("28x28");
          // the sentence starts on the face's top
          expect(Math.abs(entry.sentenceTop - entry.face.top)).toBeLessThanOrEqual(4);
          const next = joined[index + 1];
          if (!next) {
            expect(entry.line).toBeNull();
            continue;
          }
          // a line under the face down to the next one, through the faces' middle, touching neither
          expect(entry.line?.width).toBe("1px");
          expect(Math.abs(entry.line!.centre - entry.face.centre)).toBeLessThanOrEqual(0.5);
          expect(entry.line!.top).toBeGreaterThanOrEqual(entry.face.bottom);
          expect(entry.line!.top - entry.face.bottom).toBeLessThanOrEqual(4);
          expect(entry.line!.bottom).toBeLessThanOrEqual(next.face.top);
          expect(next.face.top - entry.line!.bottom).toBeLessThanOrEqual(4);
        }
        // the plain activity stays as it was: 24 px faces, no line
        for (const entry of plain) {
          expect(entry.face.size).toBe("24x24");
          expect(entry.line).toBeNull();
        }
        expect((await measureV2Layout(page)).problems).toEqual([]);
      });
    });
