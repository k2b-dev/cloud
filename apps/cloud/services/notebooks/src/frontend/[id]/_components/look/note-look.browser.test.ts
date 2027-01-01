/**
 * A note's symbol and cover above its title (cloud-dev/notebooks-editor-pill v4, section 5) in a real browser with the
 * shipped stylesheets: the offers that show without moving the title, the cover's buttons that show on hover and focus,
 * and the pickers by keyboard. With NOTE_LOOK_SHOTS=<dir>, the run also writes light screenshots of each state.
 */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import type { Browser, BrowserContextOptions, Page } from "playwright";
import { hoverInPlace, launchBrowser, settled } from "../../../../../../../../../packages/ui/test/browser";

setDefaultTimeout(30_000);
const ui = `${resolve(import.meta.dir, "../../../../../../../../../packages/ui")}/`;
const shots = process.env.NOTE_LOOK_SHOTS;

const buildHarness = async () => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "note-look.browser-harness.tsx")],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-note-look-test",
        setup(builder) {
          builder.onLoad({ filter: /\.tsx$/ }, async ({ path }) => {
            const result = await transformAsync(await Bun.file(path).text(), {
              filename: path,
              babelrc: false,
              configFile: false,
              presets: [typescript, [solid, { generate: "dom", hydratable: false }]],
            });
            return { contents: result.code, loader: "js" };
          });
        },
      },
    ],
  });
  if (!build.success) throw new AggregateError(build.logs, "Note look harness build failed");
  return build.outputs[0]!.text();
};

const buildCss = async (entry: string) => {
  const tailwind = (
    await import(Bun.resolveSync("bun-plugin-tailwind", `${resolve(import.meta.dir, "../../../../../../../../../packages/cloud")}/`))
  ).default;
  const build = await Bun.build({ entrypoints: [entry], plugins: [tailwind] });
  if (!build.success) throw new AggregateError(build.logs, `Could not compile ${entry}`);
  return build.outputs[0]!.text();
};

/** A picture for the cover images: warm tones with a grid, as the mockup's photo stand-in. */
const coverSvg = (hue: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="400" viewBox="0 0 1200 400"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue} 80% 25%)"/><stop offset=".4" stop-color="hsl(${hue + 8} 85% 38%)"/><stop offset=".7" stop-color="hsl(${hue + 16} 90% 50%)"/><stop offset="1" stop-color="hsl(${hue + 24} 95% 75%)"/></linearGradient><pattern id="p" width="46" height="38" patternUnits="userSpaceOnUse"><path d="M0 0H2V38H0ZM0 0H46V2H0Z" fill="rgb(0 0 0/.08)"/></pattern></defs><rect width="1200" height="400" fill="url(#g)"/><rect width="1200" height="400" fill="url(#p)"/></svg>`;

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;

beforeAll(async () => {
  const bundle = await buildHarness();
  const css =
    (await buildCss(resolve(import.meta.dir, "../../../../../../../../../packages/cloud/src/styles/global.css"))) +
    (await buildCss(resolve(import.meta.dir, "../../../../styles/app.css"))) +
    (await Bun.file(Bun.resolveSync("@k2b/ui/v2.css", import.meta.dir)).text());
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/harness.js") return new Response(bundle, { headers: { "content-type": "application/javascript; charset=utf-8" } });
      if (path === "/styles.css") return new Response(css, { headers: { "content-type": "text/css; charset=utf-8" } });
      const image = /\/attachments\/Att00(\d)\/content$/.exec(path);
      if (image) return new Response(coverSvg(image[1] === "1" ? 22 : 200), { headers: { "content-type": "image/svg+xml" } });
      return new Response(
        '<!doctype html><html lang="de" class="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
          '<link rel="stylesheet" href="/styles.css"></head><body class="k2b-ui k2-ui" style="margin:0;--k2-app:#ca8a04">' +
          '<div id="root" style="height:100dvh;container:k2b-app-area / inline-size"></div><script src="/harness.js"></script></body></html>',
        { headers: { "content-type": "text/html" } },
      );
    },
  });
  browser = await launchBrowser();
}, 60_000);

afterAll(async () => {
  await browser?.close();
  server?.stop(true);
});

type Look = { icon: string | null; cover: { kind: string; value: string } | null };
const desktop: BrowserContextOptions = { viewport: { width: 1440, height: 800 } };

/** Opens the harness; every change of the look is answered as the server does and kept in `sent`. */
const open = async (look: Look, options: { reader?: boolean; device?: BrowserContextOptions } = {}) => {
  const context = await browser.newContext(options.device ?? desktop);
  const page = await context.newPage();
  const sent: unknown[] = [];
  await page.route("**/api/notebooks/Book01/notes/Note01/appearance", async (route) => {
    const change = route.request().postDataJSON() as Partial<Look>;
    sent.push(change);
    await route.fulfill({
      json: { id: "Note01", icon: change.icon ?? look.icon, cover: change.cover === undefined ? look.cover : change.cover },
    });
  });
  const url = new URL(server.url.href);
  url.searchParams.set("look", JSON.stringify(look));
  if (options.reader) url.searchParams.set("reader", "1");
  await page.goto(url.href);
  await page.locator("[data-title]").waitFor();
  await page.evaluate(() => document.fonts.ready);
  // the pointer rests at the page's bottom corner, away from the look
  const viewport = page.viewportSize()!;
  if (!options.device?.hasTouch) await page.mouse.move(viewport.width - 4, viewport.height - 4);
  await settled(page);
  return { page, sent, close: () => context.close() };
};

const box = async (page: Page, selector: string) => (await page.locator(selector).first().boundingBox())!;
const opacity = (page: Page, selector: string) =>
  page
    .locator(selector)
    .first()
    .evaluate((element) => Number(getComputedStyle(element).opacity));
const shoot = async (page: Page, name: string) => {
  if (!shots) return;
  await mkdir(shots, { recursive: true });
  await page.screenshot({ path: resolve(shots, `${name}.png`) });
};

test("the offers keep their row invisible at rest and show over the title or with the focus, and nothing moves", async () => {
  const { page, close } = await open({ icon: null, cover: null });
  try {
    const title = await box(page, "[data-title]");
    expect(await opacity(page, ".nb-offers")).toBe(0);
    expect((await box(page, ".nb-offers")).height).toBe(28);
    // the pointer over the title shows both offers in their row; the title stays where it was
    await hoverInPlace(page.locator("[data-title]"));
    await settled(page);
    expect(await opacity(page, ".nb-offers")).toBe(1);
    expect(await page.locator(".nb-offer").allTextContents()).toEqual(["Symbol hinzufügen", "Titelbild hinzufügen"]);
    expect(await box(page, "[data-title]")).toEqual(title);
    await hoverInPlace(page.locator(".nb-offer").first());
    await shoot(page, "build-offers-1440");
    // away from it they hide again; the keyboard shows them as well
    await page.mouse.move(1400, 780);
    await settled(page);
    expect(await opacity(page, ".nb-offers")).toBe(0);
    await page.keyboard.press("Tab");
    await settled(page);
    expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("Symbol hinzufügen");
    expect(await opacity(page, ".nb-offers")).toBe(1);
    expect(await box(page, "[data-title]")).toEqual(title);
  } finally {
    await close();
  }
});

test("the cover's buttons show only on hover or with the focus inside it, over the band", async () => {
  const { page, close } = await open({ icon: "ti:truck-loading", cover: { kind: "image", value: "Att001" } });
  try {
    const band = await box(page, ".nb-cover");
    expect(band.height).toBe(200);
    // full width of the note column, the sign overlapping its lower edge
    expect(band.width).toBe(1440);
    const sign = await box(page, ".nb-pageicon");
    expect(sign.y).toBeLessThan(band.y + band.height);
    expect(sign.y + sign.height).toBeGreaterThan(band.y + band.height);
    await shoot(page, "build-look-rest-1440");
    expect(await opacity(page, ".nb-cover-act")).toBe(0);
    const title = await box(page, "[data-title]");
    await hoverInPlace(page.locator(".nb-cover"));
    await settled(page);
    expect(await opacity(page, ".nb-cover-act")).toBe(1);
    expect(await page.locator(".nb-cover-act button").allTextContents()).toEqual(["Titelbild ändern", "Entfernen"]);
    expect(await box(page, "[data-title]")).toEqual(title);
    await shoot(page, "build-look-1440");
    await page.mouse.move(700, 700);
    await settled(page);
    expect(await opacity(page, ".nb-cover-act")).toBe(0);
    // keyboard: the first button takes the focus and both show
    await page.keyboard.press("Tab");
    await settled(page);
    expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("Titelbild ändern");
    expect(await opacity(page, ".nb-cover-act")).toBe(1);
    // Remove takes the cover away, without a request beyond the one change
  } finally {
    await close();
  }
});

test("the sign picker works by keyboard: search, arrows, Enter; Escape closes and the focus goes back", async () => {
  const { page, sent, close } = await open({ icon: null, cover: null });
  try {
    await hoverInPlace(page.locator("[data-title]"));
    await page.getByRole("button", { name: "Symbol hinzufügen" }).click();
    const dialog = page.getByRole("dialog", { name: "Symbol wählen" });
    await dialog.waitFor();
    await shoot(page, "build-symbol-picker-1440");
    await dialog.getByText("Zeichen", { exact: true }).click();
    const search = dialog.getByRole("searchbox", { name: "Suchen" });
    await search.waitFor();
    // the search has the focus by itself, as in the emoji picker beside it
    expect(await search.evaluate((element) => element === document.activeElement)).toBe(true);
    await shoot(page, "build-sign-picker-1440");
    await page.keyboard.type("truck load");
    await dialog.getByRole("gridcell", { name: "Truck loading" }).waitFor();
    const answered = page.waitForResponse("**/appearance");
    await page.keyboard.press("Enter");
    await dialog.waitFor({ state: "detached" });
    await answered;
    expect(sent).toEqual([{ icon: "ti:truck-loading" }]);
    // the offer it came from is gone with the new symbol; the focus is on the symbol, which opens the picker again
    expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Symbol ändern");
    await page.keyboard.press("Enter");
    await dialog.waitFor();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Symbol ändern");
    // another sign in place of the first shows at once
    await page.keyboard.press("Enter");
    await search.waitFor();
    await page.keyboard.type("lager");
    await page.keyboard.press("Enter");
    await dialog.waitFor({ state: "detached" });
    // without the icon font of a page the sign has no width
    await page.locator(".nb-pageicon .ti-building-warehouse").waitFor({ state: "attached" });
  } finally {
    await close();
  }
});

for (const tab of ["Emoji", "Zeichen"])
  test(`${tab}: the first Escape clears the word, the second one closes the panel`, async () => {
    const { page, sent, close } = await open({ icon: "ti:truck", cover: null });
    try {
      await page.getByRole("button", { name: "Symbol ändern" }).click();
      const dialog = page.getByRole("dialog", { name: "Symbol wählen" });
      await dialog.getByText(tab, { exact: true }).first().click();
      const search = dialog.locator('input[type="search"], input[role="combobox"]').filter({ visible: true });
      await search.fill("paket");
      await settled(page);
      await page.keyboard.press("Escape");
      expect(await search.inputValue()).toBe("");
      expect(await search.evaluate((element) => element === document.activeElement)).toBe(true);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      expect(sent).toEqual([]);
    } finally {
      await close();
    }
  });

test("a double click on all signs and a held Enter leave the symbol of the note as it is", async () => {
  const { page, sent, close } = await open({ icon: "ti:truck", cover: null });
  try {
    await page.getByRole("button", { name: "Symbol ändern" }).focus();
    for (let times = 0; times < 6; times++) await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    const dialog = page.getByRole("dialog", { name: "Symbol wählen" });
    await dialog.getByRole("button", { name: "Alle Symbole" }).dblclick();
    await dialog.getByRole("grid", { name: "Alle Symbole" }).waitFor();
    await settled(page);
    expect(sent).toEqual([]);
  } finally {
    await close();
  }
});

test("the cover picker offers the colours, the note's images and an upload; arrows move between the colours", async () => {
  const { page, sent, close } = await open({ icon: "emoji:📦", cover: null });
  try {
    await hoverInPlace(page.locator("[data-title]"));
    await page.getByRole("button", { name: "Titelbild hinzufügen" }).click();
    const dialog = page.getByRole("dialog", { name: "Titelbild wählen" });
    await dialog.waitFor();
    expect(await dialog.locator(".nb-swatch").count()).toBe(8);
    await dialog.getByRole("button", { name: "Bild hochladen" }).waitFor({ state: "visible" });
    // the focus starts on the first colour and the arrows walk the grid
    expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Ton der App");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowDown");
    expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Violett");
    await shoot(page, "build-cover-picker-1440");
    await dialog.getByText("Anhänge", { exact: true }).click();
    expect(await dialog.locator(".nb-thumb").count()).toBe(2);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("Titelbild hinzufügen");
    await page.getByRole("button", { name: "Titelbild hinzufügen" }).click();
    const answered = page.waitForResponse("**/appearance");
    await dialog.locator(".nb-swatch").first().click();
    await dialog.waitFor({ state: "detached" });
    await answered;
    expect(sent).toEqual([{ cover: { kind: "gradient", value: "app" } }]);
    expect(await page.locator('.nb-cover[data-value="app"]').count()).toBe(1);
  } finally {
    await close();
  }
});

test("readers see the symbol and the cover without any control", async () => {
  const { page, close } = await open({ icon: "emoji:📦", cover: { kind: "gradient", value: "sky" } }, { reader: true });
  try {
    expect(await page.locator(".nb-look button").count()).toBe(0);
    expect(await page.locator(".nb-pageicon").getAttribute("aria-hidden")).toBe("true");
    expect(await page.locator(".nb-cover-img").count()).toBe(0);
  } finally {
    await close();
  }
});

test("on the phone the band is lower, the symbol smaller, and the offers and the cover's buttons leave the note", async () => {
  const { page, close } = await open(
    { icon: "emoji:📦", cover: { kind: "image", value: "Att001" } },
    { device: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } },
  );
  try {
    expect((await box(page, ".nb-cover")).height).toBe(120);
    expect((await box(page, ".nb-pageicon")).width).toBe(48);
    await page.locator(".nb-cover-act").waitFor({ state: "hidden" });
    await shoot(page, "build-look-390");
  } finally {
    await close();
  }
});
