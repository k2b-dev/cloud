import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-notice-deeds.client";
import { measureV2Layout } from "./testing";

// A notice with four deeds (`Notice deeds`, test/v2-notice-deeds.client.tsx, approved proposal A): the deeds stand on
// a line of their own under the words, on their edge, all of one height and one type, the first framed and the others
// quiet on its baseline; on a phone two to a line, the lines of one height and one gap. The band has as much room
// above and below as at its side, and room before the note that follows.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-notice-deeds.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

type Case = Window["__k2NoticeCase"];
const withPage = async (width: number, run: (page: Page) => Promise<void>, which?: Case, warnings: string[] = []) => {
  const phone = width < 1024;
  const context = await browser.newContext({ viewport: { width, height: 800 }, isMobile: phone, hasTouch: phone });
  const page = await context.newPage();
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  page.on("console", (message) => {
    if (message.type() === "warning") warnings.push(message.text());
  });
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    if (which) await page.evaluate((value) => Object.assign(window, { __k2NoticeCase: value }), which);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

/** The band's room, where the words and the deeds stand, and each deed's box, type and look. */
const read = (page: Page) =>
  page.evaluate(() => {
    const band = document.querySelector<HTMLElement>(".k2-notice")!;
    const style = getComputedStyle(band);
    const words = band.querySelector(".k2-notice-text")!.getBoundingClientRect();
    const deeds = [...band.querySelectorAll<HTMLElement>(".k2-notice-deeds > .k2-btn")].map((deed) => {
      const box = deed.getBoundingClientRect();
      const look = getComputedStyle(deed);
      const label = deed.querySelector<HTMLElement>(".k2-btn-label")!;
      return {
        left: Math.round(box.left),
        top: Math.round(box.top),
        height: Math.round(box.height),
        lines: Math.round(label.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(label).lineHeight)),
        font: `${look.fontSize} ${look.fontWeight}`,
        framed: look.borderTopColor !== "rgba(0, 0, 0, 0)" && look.borderTopStyle !== "none",
      };
    });
    const next = document.querySelector(".k2-notice + .k2-text")!.getBoundingClientRect();
    return {
      roomTop: Math.round(Number.parseFloat(style.paddingTop)),
      roomSide: Math.round(Number.parseFloat(style.paddingLeft)),
      roomBottom: Math.round(Number.parseFloat(style.paddingBottom)),
      wordsLeft: Math.round(words.left),
      deeds,
      gapToNext: Math.round(next.top - band.getBoundingClientRect().bottom),
    };
  });

for (const width of [1440, 390])
  test(`${width} px: four deeds under the words on their edge, of one size, the first framed; room above as at the side`, async () => {
    await withPage(width, async (page) => {
      const found = await read(page);
      expect(found.roomTop).toBe(found.roomSide);
      expect(found.roomBottom).toBe(found.roomSide);
      expect(found.gapToNext).toBeGreaterThanOrEqual(16);
      expect(found.deeds.map((deed) => deed.framed)).toEqual([true, false, false, false]);
      // one size: the deeds of one line share one height (a name that wraps makes its deed taller, 320 px below)
      expect(new Set(found.deeds.filter((deed) => deed.lines === 1).map((deed) => deed.height)).size).toBe(1);
      expect(new Set(found.deeds.map((deed) => deed.font)).size).toBe(1);
      // the framed deed starts on the words' edge, and the first deed of each line too
      const lines = [...new Set(found.deeds.map((deed) => deed.top))];
      for (const top of lines)
        expect(Math.min(...found.deeds.filter((deed) => deed.top === top).map((deed) => deed.left))).toBe(found.wordsLeft);
      if (width < 1024) {
        // two to a line; on a touch screen the lines stand 16 px apart, so the areas of their deeds do not overlap
        expect(lines.length).toBe(2);
        expect(found.deeds.filter((deed) => deed.top === lines[0]).length).toBe(2);
        const first = found.deeds.filter((deed) => deed.top === lines[0]);
        expect(lines[1]! - lines[0]!).toBe(Math.max(...first.map((deed) => deed.height)) + 16);
      } else expect(lines.length).toBe(1);
      expect((await measureV2Layout(page, { root: ".k2-ws" })).problems).toEqual([]);
    });
  });

test("1440 px: each deed does its own deed", async () => {
  await withPage(1440, async (page) => {
    for (const name of ["Erneut versuchen", "In diesem Tab bearbeiten", "Text kopieren", "Verwerfen"])
      await page.getByRole("button", { name, exact: true }).click();
    expect(await page.evaluate(() => window.__k2NoticeDeeds)).toEqual([
      "Erneut versuchen",
      "In diesem Tab bearbeiten",
      "Text kopieren",
      "Verwerfen",
    ]);
  });
});

/** Where each deed stands against the band's inner edges, and whether its name is cut and still whole in its title. */
const deedsIn = (page: Page) =>
  page.evaluate(() => {
    const band = document.querySelector<HTMLElement>(".k2-notice")!;
    const box = band.getBoundingClientRect();
    const style = getComputedStyle(band);
    const inner = { left: box.left + Number.parseFloat(style.paddingLeft), right: box.right - Number.parseFloat(style.paddingRight) };
    const words = band.querySelector(".k2-notice-text")!.getBoundingClientRect();
    return {
      inner,
      wordsLeft: Math.round(words.left),
      wordsBottom: Math.round(words.bottom),
      page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      deeds: [...band.querySelectorAll<HTMLElement>(".k2-notice-deeds > .k2-btn")].map((deed) => {
        const at = deed.getBoundingClientRect();
        const label = deed.querySelector<HTMLElement>(".k2-btn-label")!;
        return {
          left: Math.round(at.left),
          right: Math.round(at.right),
          top: Math.round(at.top),
          height: Math.round(at.height),
          lines: Math.round(label.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(label).lineHeight)),
          cut: label.scrollHeight > label.clientHeight + 1 || label.scrollWidth > label.clientWidth + 1,
          title: deed.getAttribute("data-k2-tip"),
          name: label.textContent,
        };
      }),
    };
  });

test("320 px: long names wrap to two lines and stay whole; the deed grows with them from its height, nothing runs past", async () => {
  await withPage(
    320,
    async (page) => {
      const found = await deedsIn(page);
      expect(found.page).toBe(0);
      for (const deed of found.deeds) {
        expect({ deed: deed.name, inside: deed.left >= found.inner.left - 0.5 && deed.right <= found.inner.right + 0.5 }).toEqual({
          deed: deed.name,
          inside: true,
        });
        // whole: never cut, at most two lines
        expect({ deed: deed.name, cut: deed.cut, lines: deed.lines <= 2 }).toEqual({ deed: deed.name, cut: false, lines: true });
        expect(deed.height).toBeGreaterThanOrEqual(28);
      }
      // a name of two lines makes its deed taller; one of one line keeps 28 px
      expect(found.deeds.some((deed) => deed.lines === 2)).toBe(true);
      for (const deed of found.deeds.filter((one) => one.lines === 1)) expect(deed.height).toBe(28);
    },
    "long",
  );
});

test("320 px: a name longer than two lines ends in \u2026 on its second line, and its title and its name say it whole", async () => {
  await withPage(
    320,
    async (page) => {
      const found = await deedsIn(page);
      expect(found.page).toBe(0);
      const longest = "Änderungen in diesem Browser wiederherstellen";
      const deed = found.deeds.find((one) => one.name === longest)!;
      expect({ cut: deed.cut, lines: deed.lines, title: deed.title }).toEqual({ cut: true, lines: 2, title: longest });
      await page.getByRole("button", { name: longest, exact: true }).waitFor();
    },
    "overlong",
  );
});

for (const which of ["short", "long"] as const)
  test(`390 px: ${which} names stand two to a line, in two columns`, async () => {
    await withPage(
      390,
      async (page) => {
        const found = await deedsIn(page);
        const lines = [...new Set(found.deeds.map((deed) => deed.top))];
        expect(lines.length).toBe(2);
        for (const top of lines) expect(found.deeds.filter((deed) => deed.top === top).length).toBe(2);
        // the second column starts at one place on both lines, one gap after the wider deed of the first column
        expect(found.deeds[1]!.left).toBe(found.deeds[3]!.left);
        expect(Math.abs(found.deeds[1]!.left - Math.max(found.deeds[0]!.right, found.deeds[2]!.right) - 16)).toBeLessThanOrEqual(1);
        expect(found.page).toBe(0);
      },
      which,
    );
  });

for (const width of [1440, 390])
  test(`${width} px: without a sign the deeds stand on a line of their own under the words, from the inner edge`, async () => {
    await withPage(
      width,
      async (page) => {
        const found = await deedsIn(page);
        expect(found.wordsLeft).toBe(Math.round(found.inner.left));
        expect(Math.min(...found.deeds.map((deed) => deed.left))).toBe(found.wordsLeft);
        for (const deed of found.deeds) expect(deed.top).toBeGreaterThan(found.wordsBottom);
      },
      "bare",
    );
  });

test("1440 px: deeds beside a primary say once in development that the deeds replace it", async () => {
  const warnings: string[] = [];
  await withPage(
    1440,
    async (page) => {
      // all-forms: the primary is not in the page in any form, the deeds replace it
      expect(await page.getByRole("button", { name: "Neu laden" }).count()).toBe(0);
    },
    "beside",
    warnings,
  );
  expect(warnings.filter((text) => text.startsWith("Notice: `deeds` replace"))).toHaveLength(1);
});
