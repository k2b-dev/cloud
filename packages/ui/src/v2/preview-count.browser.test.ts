import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled, waitInPage } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-preview-count.client";

// A `Preview` says how many photos there are on the corner across from its type: inside the picture, apart from the
// type, and read with its name.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-preview-count.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, cases: string[], run: (page: Page) => Promise<void>, dark = false) => {
  const page = await browser.newPage();
  const errors = pageErrors(page);
  try {
    await page.route("https://preview-count.test/**", async (route) => {
      // one picture never arrives, one is no picture
      if (route.request().url().endsWith("/broken.png")) await route.fulfill({ contentType: "image/png", body: "no picture" });
    });
    await page.setContent(
      `<!doctype html><html lang="en"${dark ? ' class="dark"' : ""}><head><meta charset="utf-8"><style>${css}</style><script>window.__k2PreviewCount = ${JSON.stringify({ width, cases })};</script></head><body class="k2-ui"><div id="root"></div></body></html>`,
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

for (const width of [320, 120]) {
  test(`at ${width} px the type and the count stay inside the picture, apart from each other`, async () => {
    await withPage(width, [...withBoth, "busy"], async (page) => {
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
    });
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

test("the count is 12 px at weight 500 in white on the ground of the type, the same in light and dark", async () => {
  const styles = (page: Page) =>
    page.locator("[data-case]").evaluateAll((elements) =>
      elements.map((element) => {
        const count = getComputedStyle(element.querySelector(".k2-preview-count")!);
        const kind = getComputedStyle(element.querySelector(".k2-mk-kind")!);
        return [count.fontSize, count.fontWeight, count.color, count.backgroundColor, kind.backgroundColor];
      }),
    );
  const seen: string[][][] = [];
  for (const dark of [false, true])
    await withPage(320, ["busy-kind", "no-colour"], async (page) => void seen.push(await styles(page)), dark);
  const [light, dark] = seen as [string[][], string[][]];
  for (const [size, weight, color, ground, kind] of light) {
    expect([size, weight, color]).toEqual(["12px", "500", "rgb(255, 255, 255)"]);
    expect(ground).toBe(kind!);
  }
  // with a colour one family in dark mode too; without one the count keeps its dark ground
  expect(dark[0]![3]).toBe(dark[0]![4]!);
  expect(dark.map((style) => style.slice(0, 4))).toEqual(light.map((style) => style.slice(0, 4)));
});
