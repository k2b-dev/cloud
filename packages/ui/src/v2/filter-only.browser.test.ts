import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { sentVsLive } from "../../test/sent-vs-live";
import { bundleV2Entry } from "../../test/v2-bundle";

// FilterBar statements="only": what is set, in the row of a page that offers its filters elsewhere.
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
let browser: Browser;
let client: string;
let render: typeof import("../../test/v2-filter-only.server").render;
beforeAll(async () => {
  const server = await bundleV2Entry("v2-filter-only.server.tsx", "ssr");
  ({ render } = await import(`data:text/javascript;base64,${Buffer.from(server).toString("base64")}`));
  [browser, client] = await Promise.all([launchBrowser(), bundleV2Entry("v2-filter-only.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const open = async (search: string, width: number, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 800 }, reducedMotion: "reduce" });
  const errors = pageErrors(page);
  page.setDefaultTimeout(3000);
  try {
    const { html, script } = render(search);
    await page.route("https://only.test/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en"><head><meta charset="utf-8">${script}
          <style>${css} .ti { display: inline-block; width: 1em; height: 1em; }</style></head>
          <body class="k2-ui"><div id="root">${html}</div></body></html>`,
      }),
    );
    await page.goto(`https://only.test/${search}`);
    await page.evaluate(() => Reflect.set(window, "__k2Sent", document.getElementById("root")!.cloneNode(true)));
    await page.addScriptTag({ content: client });
    await page.locator("body[data-hydrated]").waitFor();
    await settled(page);
    expect(await page.evaluate(sentVsLive)).toEqual([]);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};
const written = (page: Page) => page.locator("output").textContent();
const words = (page: Page) => page.locator("#row").innerText();
const isFocused = (page: Page, name: string) =>
  page.getByRole("button", { name }).evaluate((element) => element === document.activeElement);

for (const width of [1440, 390, 320])
  test(
    `${width}: every statement stands whole with its ×, then Reset and the count, and nothing adds a filter`,
    () =>
      open("?kind=event&status=todo,progress,review", width, async (page) => {
        expect((await words(page)).split("\n").join(" ").replace(/\s+/g, " ")).toBe(
          "3 late Kind is Events and Status is To do, In progress or Waiting for review Reset 7 events",
        );
        expect(
          await page.getByRole("button", { name: /filter/i }).evaluateAll((all) => all.map((button) => button.getAttribute("aria-label"))),
        ).toEqual([
          "Edit filter Kind is Events",
          "Remove filter Kind",
          "Edit filter Status is To do, In progress or Waiting for review",
          "Remove filter Status",
        ]);
        // Nothing is a live region: the page says what changed.
        expect(await page.locator("#row [role=status]").count()).toBe(0);
        const outside = await page.locator("#row :is(a, button, .k2-fbar-results)").evaluateAll((parts, width) => {
          return parts.filter((part) => {
            const { left, right, height } = part.getBoundingClientRect();
            return left < 0 || right > width || height === 0;
          }).length;
        }, width);
        expect(outside).toBe(0);
      }),
    20_000,
  );

test(
  "a narrow row of a wide page wraps between its parts",
  () =>
    open("?kind=event&status=todo&width=300", 1440, async (page) => {
      const tops = await page.locator("#row .k2-stmt").evaluateAll((all) => all.map((one) => one.getBoundingClientRect().top));
      expect(tops[1]!).toBeGreaterThan(tops[0]!);
    }),
  20_000,
);

test("the row stays while its last statement is being changed, on a wide page and on a phone", async () => {
  for (const width of [1440, 390])
    await open("?status=todo", width, async (page) => {
      await page.getByRole("button", { name: "Edit filter Status is To do" }).click();
      const todo = page.getByRole("option", { name: "To do" });
      await todo.click();
      await page.waitForFunction(() => document.querySelector("output")!.textContent === "");
      await settled(page);
      expect([await todo.isVisible(), await page.locator("#row").count()]).toEqual([true, 1]);
      await page.getByRole("option", { name: "In progress" }).click();
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Edit filter Status is In progress" }).click();
      expect(await written(page)).toBe("status=progress");
      await page.getByRole("option", { name: "In progress" }).click();
      await page.keyboard.press("Escape");
      await page.locator("#row").waitFor({ state: "detached" });
    });
}, 30_000);

test(
  "the focus goes from a removed statement to the next one, or to the one before",
  () =>
    open("?kind=event&status=todo", 1440, async (page) => {
      await page.getByRole("button", { name: "Remove filter Status" }).focus();
      await page.keyboard.press("Enter");
      await page.getByRole("button", { name: "Remove filter Status" }).waitFor({ state: "detached" });
      expect([await written(page), await isFocused(page, "Edit filter Kind is Events")]).toEqual(["kind=event", true]);
    }),
  20_000,
);
