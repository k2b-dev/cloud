import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors } from "../../test/browser";
import { demoBundle, openDemo, serverMarkup } from "../../test/v2-behavior/harness";

const css =
  (await Bun.file(new URL("v2.css", import.meta.url)).text()) + "html,body{margin:0}.ti{display:inline-block;width:1em;height:1em}";
let browser: Browser;
let bundle: string;
let markup: string;
beforeAll(async () => {
  [browser, bundle, markup] = await Promise.all([launchBrowser(), demoBundle("../v2-filter-quick"), serverMarkup("../v2-filter-quick")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const long = "1.284 fehlgeschlagene Übertragungen ansehen";

// every part of the search line that can be seen, per case
const lines = () =>
  [...document.querySelectorAll<HTMLElement>("[data-case]")].map((root) => {
    const line = root.querySelector<HTMLElement>(".k2-fbar-line")!;
    const box = (element: Element) => element.getBoundingClientRect();
    const seen = [...line.querySelectorAll<HTMLElement>("input, button, a, .k2-text")].filter((part) => box(part).width > 0);
    const search = box(line.querySelector(".k2-fbar-search")!);
    const quick = line.querySelector<HTMLElement>(".k2-fbar-shortcut")!;
    const parts = [...quick.querySelectorAll<HTMLElement>("button, a, .k2-text")].filter((part) => box(part).width > 0);
    const words = quick.querySelector<HTMLElement>(".k2-btn-label:not(.k2-order *), .k2-chip-text, .k2-text");
    return {
      case: root.dataset.case!,
      overflow: root.scrollWidth - root.clientWidth,
      beyond: seen.filter((part) => box(part).right > box(line).right + 0.5).length,
      oneLine: seen.every((part) => Math.abs(box(part).top + box(part).height / 2 - (search.top + search.height / 2)) <= 1.5),
      search: search.width,
      parts: parts.length,
      heights: parts.filter((part) => part.matches("button, a")).map((part) => box(part).height),
      cut: Boolean(words && words.scrollWidth > words.clientWidth && getComputedStyle(words).textOverflow === "ellipsis"),
    };
  });

const open = async (width: number, touch: boolean, run: (page: Page) => Promise<void>) => {
  const page = await openDemo(browser, bundle, css, {
    markup,
    width,
    touch,
    head: ['document.documentElement.classList.add("k2-ui")'],
    before: `window.__server = (${lines.toString()})()`,
  });
  const errors = pageErrors(page);
  try {
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const counts = { button: 1, group: 1, both: 2, long: 1, "long-both": 2, link: 1, chip: 1, "chip-link": 1, count: 3 };

for (const [width, touch] of [
  [320, false],
  [320, true],
  [390, false],
  [390, true],
  [767, false],
  [768, false],
] as const)
  test(`${width}${touch ? " touch" : ""}: the quick filter of a two-row bar stays in the search line`, async () => {
    await open(width, touch, async (page) => {
      const found = await page.evaluate(lines);
      expect(Object.fromEntries(found.map((each) => [each.case, each.parts]))).toEqual(counts);
      for (const each of found) {
        // from 768 px the bar has its wide form, where words beside a grouping button keep their width
        if (width >= 768 && ["long-both", "count"].includes(each.case)) continue;
        expect({ case: each.case, overflow: each.overflow, beyond: each.beyond, oneLine: each.oneLine }).toEqual({
          case: each.case,
          overflow: 0,
          beyond: 0,
          oneLine: true,
        });
        expect(each.search).toBeGreaterThanOrEqual(96);
        if (touch) expect(each.heights.filter((height) => height < 44)).toEqual([]);
      }
      // the words are cut only where the search field already has its least width
      for (const each of found.filter((one) => one.cut)) expect(each.search).toBeLessThanOrEqual(97);
      if (width === 320) expect(found.find((one) => one.case === "long")!.cut).toBe(true);
      if (width >= 767) expect(found.filter((one) => one.cut)).toEqual([]);
      // the server's page is the page the script keeps
      expect(await page.evaluate(() => (window as unknown as { __server: unknown }).__server)).toEqual(found);
    });
  }, 30_000);

test("a cut quick filter keeps its whole name and is reached after the filter button", async () => {
  await open(320, false, async (page) => {
    const bar = page.locator('[data-case="long"]');
    const quick = bar.getByRole("button", { name: long, exact: true });
    await bar.locator(".k2-fbar-fold button").focus();
    await page.keyboard.press("Tab");
    expect(await quick.evaluate((element) => element === document.activeElement)).toBe(true);
    await page.keyboard.press("Enter");
    expect(await quick.getAttribute("aria-pressed")).toBe("false");
    for (const [name, role] of [
      ["link", "link"],
      ["chip", "button"],
      ["chip-link", "link"],
    ] as const)
      expect(await page.locator(`[data-case="${name}"]`).getByRole(role, { name: long, exact: true }).count()).toBe(1);
  });
}, 30_000);
