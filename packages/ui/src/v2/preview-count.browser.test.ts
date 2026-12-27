import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled, waitInPage } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-preview-count.client";

// A `Preview` says how many photos there are on the corner across from its type: inside the picture, apart from the
// type, and read with its name.

let css: string;
let browser: Browser;
let client: string;
beforeAll(async () => {
  // the sheet as Core builds it: the build rewrites some selectors, such as `:dir()`
  const [sheet, script, launched] = await Promise.all([
    Bun.build({ entrypoints: [resolve(import.meta.dir, "v2.css")], minify: true }),
    bundleV2Entry("v2-preview-count.client.tsx", "dom"),
    launchBrowser(),
  ]);
  [css, client, browser] = [await sheet.outputs[0]!.text(), script, launched];
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/**
 * The reading direction: right to left for the whole page or only the element around the previews, or left to right
 * again for that element inside a right-to-left page. The language is English, except on the page around the
 * left-to-right element: the build's stand-in for `:dir(rtl)` asks for the language.
 */
const directions = {
  ltr: {},
  page: { page: "rtl" },
  part: { part: "rtl" },
  "ltr-part": { page: "rtl", part: "ltr", lang: "ar" },
} satisfies Record<string, { page?: string; part?: string; lang?: string }>;
type Options = { dark?: boolean; dir?: keyof typeof directions };
const withPage = async (width: number, cases: string[], run: (page: Page) => Promise<void>, { dark, dir = "ltr" }: Options = {}) => {
  const { page: pageDir, part: partDir, lang = "en" }: { page?: string; part?: string; lang?: string } = directions[dir];
  const page = await browser.newPage();
  const errors = pageErrors(page);
  try {
    await page.route("https://preview-count.test/**", async (route) => {
      // one picture never arrives, one is no picture
      if (route.request().url().endsWith("/broken.png")) await route.fulfill({ contentType: "image/png", body: "no picture" });
    });
    await page.setContent(
      `<!doctype html><html lang="${lang}"${dark ? ' class="dark"' : ""}${pageDir ? ` dir="${pageDir}"` : ""}><head><meta charset="utf-8"><style>${css}</style><script>window.__k2PreviewCount = ${JSON.stringify({ width, cases })};</script></head><body class="k2-ui"><div id="root"${partDir ? ` dir="${partDir}"` : ""}></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await waitInPage(page, "every picture arrived or failed", () =>
      [...document.querySelectorAll(".k2-preview")].every(
        (preview) => preview.getAttribute("data-image") !== "" || preview.querySelector("img")?.getAttribute("src")?.endsWith("/slow.png"),
      ),
    );
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const corners = (page: Page) =>
  page.locator("[data-case]").evaluateAll((elements) =>
    elements.map((element) => {
      const preview = element.querySelector(".k2-preview")!;
      const corner = (selector: string) => {
        const part = preview.querySelector<HTMLElement>(selector);
        if (!part) return null;
        const { left, right, top, bottom } = part.getBoundingClientRect();
        return { left, right, top, bottom, cut: part.scrollWidth > part.clientWidth };
      };
      const { left, right, top, bottom } = preview.getBoundingClientRect();
      return {
        name: element.getAttribute("data-case")!,
        picture: { left, right, top, bottom },
        kind: corner(".k2-mk-kind"),
        count: corner(".k2-preview-count"),
      };
    }),
  );

const withBoth = ["busy-kind", "no-colour", "long-count", "long-kind", "long-both", "none", "loading", "failed"];

for (const width of [320, 120])
  for (const dir of ["ltr", "page", "part", "ltr-part"] as const) {
    test(`at ${width} px, direction ${dir}: the type and the count stay inside the picture, apart from each other`, async () => {
      const layout = async (page: Page) => {
        for (const { name, picture, kind, count } of await corners(page)) {
          // bottom right
          expect(picture.right - count!.right, name).toBeCloseTo(8, 0);
          expect(picture.bottom - count!.bottom, name).toBeCloseTo(8, 0);
          expect(count!.left, name).toBeGreaterThanOrEqual(picture.left + 8 - 0.5);
          expect(count!.top, name).toBeGreaterThanOrEqual(picture.top);
          if (!kind) continue;
          expect(kind.left - picture.left, name).toBeCloseTo(8, 0);
          // side by side, or the type on a line of its own above the count
          const beside = kind.bottom > count!.top;
          if (beside) {
            expect(picture.bottom - kind.bottom, name).toBeCloseTo(8, 0);
            expect(count!.left - kind.right, name).toBeGreaterThanOrEqual(8 - 0.5);
          } else expect(count!.top - kind.bottom, name).toBeGreaterThanOrEqual(4 - 0.5);
          expect(kind.right, name).toBeLessThanOrEqual(picture.right - 8 + 0.5);
          expect(kind.top, name).toBeGreaterThanOrEqual(picture.top);
          // only words wider than the picture are cut, never the shorter ones beside them
          const wider =
            width === 320
              ? { kind: ["long-kind"], count: ["long-count"] }
              : { kind: ["long-kind", "long-both"], count: ["long-count", "long-both"] };
          expect([kind.cut, count!.cut], name).toEqual([wider.kind.includes(name), wider.count.includes(name)]);
          if (name === "busy-kind") expect(beside, name).toBe(width === 320);
        }
      };
      await withPage(width, [...withBoth, "busy"], layout, { dir });
    });
  }

/** Where the first and the last character of each label stand, from its left edge, and the label's width. */
const ends = (page: Page, selector: string) =>
  page.locator(selector).evaluateAll((labels) =>
    labels.map((label) => {
      const text = label.firstChild as Text;
      const box = label.getBoundingClientRect();
      const at = (index: number) => {
        const range = document.createRange();
        range.setStart(text, index);
        range.setEnd(text, index + 1);
        return Math.round(range.getBoundingClientRect().left - box.left);
      };
      return { words: text.data, first: at(0), last: at(text.length - 1), width: box.width };
    }),
  );

for (const dir of ["page", "part", "ltr-part"] as const) {
  test(`direction ${dir}: a number reads in its own order, and a long one keeps its beginning`, async () => {
    await withPage(
      320,
      ["busy-kind", "plus", "long-count"],
      async (page) => {
        const [photos, plus, long] = await ends(page, ".k2-preview-count");
        for (const { words, first, last } of [photos!, plus!]) expect(first, words).toBeLessThan(last);
        // the padding of 6 px, then its first figure: the ellipsis takes the end, never the beginning
        expect(long!.first).toBe(6);
      },
      { dir },
    );
  });
}

for (const dir of ["ltr", "page", "part", "ltr-part"] as const) {
  test(`direction ${dir}: the type reads the same with and without a number, in the direction around it`, async () => {
    await withPage(
      320,
      ["plus-kind", "plus-alone"],
      async (page) => {
        const [both, alone] = await ends(page, ".k2-mk-kind");
        expect(both).toEqual(alone!);
        // "+12" turns around right to left, as it does without a number
        expect(alone!.first > alone!.last).toBe(dir === "page" || dir === "part");
      },
      { dir },
    );
  });
}

test("the count stays while the picture loads or fails, leaves with the empty caption, and is read with the label", async () => {
  await withPage(320, ["busy-kind", "none", "loading", "failed", "empty"], async (page) => {
    for (const name of ["busy-kind", "none", "loading", "failed"]) {
      const preview = page.locator(`[data-case="${name}"]`);
      expect(await preview.getByRole("img", { name: "Oak table · 6 photos", exact: true }).count(), name).toBe(1);
      expect(await preview.locator(".k2-preview-count").innerText(), name).toBe("6 photos");
    }
    const empty = page.locator('[data-case="empty"]');
    expect(await empty.getByRole("img", { name: "Oak table · No photo yet", exact: true }).count()).toBe(1);
    expect(await empty.locator(".k2-preview-count").count()).toBe(0);
  });
});

const looks = (page: Page) =>
  page.locator("[data-case]").evaluateAll((elements) =>
    elements.map((element) => {
      const look = (selector: string) => {
        const part = element.querySelector(selector);
        if (!part) return null;
        const style = getComputedStyle(part);
        const { fontSize, fontWeight, color, backgroundColor, borderRadius } = style;
        return [fontSize, fontWeight, color, backgroundColor, borderRadius];
      };
      return { name: element.getAttribute("data-case")!, kind: look(".k2-mk-kind"), count: look(".k2-preview-count") };
    }),
  );

const white = "rgb(255, 255, 255)";
const ground = "rgba(20, 22, 27, 0.72)";
// the colour of the previews with one, which the type takes on its own
const rose = "rgb(190, 24, 93)";

test("both labels have white words on one dark ground with 6 px corners, in light and dark, with or without a colour", async () => {
  for (const dark of [false, true])
    await withPage(
      320,
      ["white-kind", "busy-kind", "no-colour"],
      async (page) => {
        for (const { name, kind, count } of await looks(page)) {
          expect(count, name).toEqual(["12px", "500", white, ground, "6px"]);
          // the type keeps the size of its words
          expect(kind, name).toEqual(["10px", "600", white, ground, "6px"]);
        }
      },
      { dark },
    );
});

test("the type takes that ground only while a number is shown; without one it stands as before", async () => {
  await withPage(320, ["busy-kind", "kind-only"], async (page) => {
    const [both, alone] = await looks(page);
    expect(both!.kind![3]).toBe(ground);
    expect(alone!.count).toBeNull();
    // the preview's own colour, its corners of 4 px, and the label directly in the picture
    expect(alone!.kind).toEqual(["10px", "600", white, rose, "4px"]);
    expect(await page.locator('[data-case="kind-only"] .k2-preview > .k2-mk-kind').count()).toBe(1);
  });
});
