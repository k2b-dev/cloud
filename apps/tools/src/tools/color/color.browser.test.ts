import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { launchBrowser, pageErrors, settled } from "../../../../../packages/ui/test/browser";
import { staticFile } from "../../../scripts/static-files";

// The built color page in a real browser: what has to stand on one edge, measured to half a pixel.
const origin = "http://localhost:4300";
let site: string;
let browser: Awaited<ReturnType<typeof launchBrowser>>;

beforeAll(async () => {
  site = await mkdtemp(join(tmpdir(), "tools-color-browser-"));
  const build = Bun.spawn([process.execPath, resolve(import.meta.dir, "../../../scripts/build.ts"), "--outdir", site], {
    stdio: ["ignore", "ignore", "pipe"],
  });
  const [code, error] = await Promise.all([build.exited, new Response(build.stderr).text()]);
  if (code !== 0) throw new Error(error);
  browser = await launchBrowser();
}, 90_000);
afterAll(async () => {
  await browser?.close();
  await rm(site, { recursive: true, force: true });
});

const visit = async (width: number, locale: "de" | "en", run: (page: import("playwright").Page) => Promise<void>) => {
  const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
  try {
    const page = await context.newPage();
    const errors = pageErrors(page);
    await context.route("**/*", async (route) => {
      const response = await staticFile(site, new Request(route.request().url()));
      return route.fulfill({
        status: response.status,
        contentType: response.headers.get("content-type") ?? "text/html; charset=utf-8",
        body: Buffer.from(await response.arrayBuffer()),
      });
    });
    await page.goto(`${origin}/${locale}/color/`);
    await page.getByLabel("HEX").waitFor();
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

const near = (actual: number, expected: number, what: string) => expect(Math.abs(actual - expected), what).toBeLessThanOrEqual(0.5);

test("the color area shows its whole border on the text edge, and every field ends at one edge", async () => {
  for (const width of [320, 390, 768, 1024, 1440])
    await visit(width, "de", async (page) => {
      const measured = await page.evaluate(() => {
        const canvas = document.querySelector('[data-k2-part="Canvas"]')!;
        const area = canvas.firstElementChild!;
        const section = canvas.closest('[data-k2-part="Section"]')!;
        const style = getComputedStyle(area);
        // the text of the section's head: where the page's text starts, and as far from the other side as it starts
        const title = section.querySelector("h2")!.getBoundingClientRect();
        const left = title.left;
        const box = section.querySelector(".k2-facts")!.getBoundingClientRect();
        return {
          area: area.getBoundingClientRect().toJSON() as DOMRect,
          canvas: canvas.getBoundingClientRect().toJSON() as DOMRect,
          left,
          right: box.right - (left - box.left),
          borders: [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth],
          radii: [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius],
          fields: [...document.querySelectorAll(".k2-field .k2-input")].map((field) => field.getBoundingClientRect().right),
        };
      });
      const { area, canvas } = measured;
      // the canvas cuts what stands outside it: all of the area is inside, so its border and corners show
      expect(area.top, `${width} top`).toBeGreaterThanOrEqual(canvas.top - 0.5);
      expect(area.bottom, `${width} bottom`).toBeLessThanOrEqual(canvas.bottom + 0.5);
      expect(measured.borders, `${width} border`).toEqual(["1px", "1px", "1px", "1px"]);
      expect(measured.radii, `${width} corners`).toEqual(["8px", "8px", "8px", "8px"]);
      near(area.left, measured.left, `${width} left edge`);
      near(area.right, measured.right, `${width} right edge`);
      expect(measured.fields.length, `${width} fields`).toBe(4);
      for (const right of measured.fields) near(right, measured.fields[1]!, `${width} field edge`);
    });
}, 60_000);

test("a color says in words that small text is hard to read on it, and shows one number sign", async () => {
  for (const [locale, words] of [
    ["de", "kleiner Text ist schwer lesbar"],
    ["en", "small text is hard to read"],
  ] as const)
    await visit(390, locale, async (page) => {
      const facts = () => page.locator('[data-k2-part="Facts"] dd').allTextContents();
      const comma = locale === "de" ? "," : ".";
      expect(await facts()).toEqual([`3${comma}7 : 1 · ${words}`, `5${comma}7 : 1 · AA`]);
      // 4.498 : 1 on white is below 4.5 and is not shown as 4.5
      await page.getByLabel("HEX").fill("#777777");
      expect((await facts())[0]).toBe(`4${comma}4 : 1 · ${words}`);
      await page.getByLabel("HEX").fill("#000000");
      expect(await facts()).toEqual([`21${comma}0 : 1 · AAA`, `1${comma}0 : 1 · ${words}`]);
      // the one number sign stands in the value, which is what is copied
      expect(
        await page
          .locator(".k2-field", { has: page.getByLabel("HEX") })
          .locator(".ti-hash")
          .count(),
      ).toBe(0);
      expect(await page.getByLabel("HEX").inputValue()).toBe("#000000");
    });
}, 60_000);

test("a transparent color typed into the color field is taken without its transparency", async () => {
  await visit(1440, "en", async (page) => {
    const code = page.getByLabel(/Colou?r code/);
    await code.fill("rgba(255, 0, 0, 0.5)");
    await code.press("Enter");
    await page.waitForFunction(() => document.querySelector<HTMLInputElement>("input[placeholder='#000000']")?.value === "#ff0000");
    expect(await code.inputValue()).toBe("#ff0000");
    expect(await page.getByLabel("RGB").inputValue()).toBe("255, 0, 0");
    expect(await page.getByLabel("HSL").inputValue()).toBe("0, 100%, 50%");
  });
}, 60_000);
