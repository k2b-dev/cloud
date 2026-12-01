import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import tailwind from "bun-plugin-tailwind";
import type { Browser } from "playwright";
import { launchBrowser, settled } from "../../../ui/test/browser";

const ui = resolve(import.meta.dir, "../../../ui");
let browser: Browser;
let harness: string;
let css: string;
beforeAll(async () => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "mobile-navigation.browser-harness.tsx")],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "mobile-navigation-test",
        setup(builder) {
          builder.onLoad({ filter: /\.tsx$/ }, async ({ path }) => {
            const result = await transformAsync(await Bun.file(path).text(), {
              filename: path,
              babelrc: false,
              configFile: false,
              presets: [typescript, [solid, { generate: "dom", hydratable: false }]],
            });
            if (!result?.code) throw new Error(`Could not compile ${path}`);
            return { contents: result.code, loader: "js" };
          });
        },
      },
    ],
  });
  if (!build.success) throw new AggregateError(build.logs, "Could not build the mobile navigation harness");
  harness = await build.outputs[0]!.text();
  const styles = await Bun.build({ entrypoints: [resolve(import.meta.dir, "../../../../styles.css")], plugins: [tailwind] });
  if (!styles.success) throw new AggregateError(styles.logs, "Could not compile the global stylesheet");
  css = await styles.outputs[0]!.text();
  browser = await launchBrowser();
}, 60_000);
afterAll(async () => {
  await browser?.close();
});

test("the phone menu uses each app's accent for its active row, switcher icon and current check", async () => {
  const colors: string[] = [];
  for (const accent of ["#eab308", "#008f4c"]) {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    try {
      const html =
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head>` +
        `<body class="k2b-ui"><script id="cloud-shell-data" type="application/json">${JSON.stringify({ accent })}</script>` +
        '<div id="workspace"></div><span id="fallback" class="app-accent-scope" style="color:var(--ui-app-accent-text)"></span></body></html>';
      await page.route("http://localhost/mobile-navigation", (route) => route.fulfill({ contentType: "text/html", body: html }));
      await page.goto("http://localhost/mobile-navigation");
      await page.addScriptTag({ content: harness });
      await page.getByRole("button", { name: "Open menu", exact: true }).tap();
      await page.locator("dialog .k2b-navigation").waitFor({ state: "visible" });
      const result = await page.evaluate(() => {
        const navigation = document.querySelector("dialog .k2b-navigation")!;
        const scope = navigation.closest<HTMLElement>(".app-accent-scope")!;
        const probe = document.createElement("span");
        probe.style.color = "var(--ui-app-accent-text)";
        scope.append(probe);
        const color = (element: Element) => getComputedStyle(element).color;
        return {
          accent: scope.style.getPropertyValue("--app-accent"),
          canvas: Boolean(scope.closest(".cloud-app-canvas")),
          expected: color(probe),
          fallback: color(document.getElementById("fallback")!),
          active: color(navigation.querySelector('[aria-current="page"] .k2b-navigation__copy > span')!),
          icon: color(navigation.querySelector(".k2b-sidebar-switcher__icon")!),
          check: color(navigation.querySelector('.k2b-sidebar-switcher__option[aria-current="true"] .k2b-dropdown__check')!),
        };
      });
      expect(result.accent).toBe(accent);
      expect(result.canvas).toBe(false);
      expect(result.active).toBe(result.expected);
      expect(result.icon).toBe(result.expected);
      expect(result.check).toBe(result.expected);
      expect(result.expected).not.toBe(result.fallback);
      colors.push(result.expected);
    } finally {
      await page.close();
    }
  }
  expect(colors[0]).not.toBe(colors[1]);
}, 20_000);

// A fold without a symbol ("Mehr") among folders with one keeps the symbol's place, so its words start on the folders'
// edge (Mail on the phone, image 08: "Mehr" stood 27 px further out).
test("in the phone menu a row without a symbol starts its words on the edge of the rows beside it", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  try {
    const html =
      `<!doctype html><html lang="de" data-folds><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style>` +
      // icons take one em without their font, as the icon font draws them
      "<style>.ti { display: inline-block; width: 1em; height: 1em; }</style></head>" +
      '<body class="k2b-ui"><div id="workspace"></div></body></html>';
    await page.route("http://localhost/mobile-navigation", (route) => route.fulfill({ contentType: "text/html", body: html }));
    await page.goto("http://localhost/mobile-navigation");
    await page.addScriptTag({ content: harness });
    await page.getByRole("button", { name: "Open menu", exact: true }).tap();
    await page.locator("dialog .k2b-navigation").waitFor({ state: "visible" });
    await settled(page);
    const edges = await page.evaluate(() =>
      Object.fromEntries(
        [...document.querySelectorAll("dialog .k2b-navigation__copy")].map((copy) => [
          copy.textContent?.trim(),
          Math.round(copy.getBoundingClientRect().left),
        ]),
      ),
    );
    expect(edges.Mehr).toBe(edges.Posteingang);
    expect(edges.Lieferanten).toBe(edges.Posteingang);
  } finally {
    await page.close();
  }
}, 20_000);

// Touch browsers keep :hover after a tap. A fold changes its contents, never its resting background (#5072).
for (const touch of [true, false])
  test(`v2 phone navigation: ${touch ? "a tap leaves no hover background" : "a mouse still shows the hover background"}`, async () => {
    const page = await browser.newPage({ viewport: { width: touch ? 390 : 1440, height: 844 }, hasTouch: touch, isMobile: touch });
    try {
      await page.route("http://localhost/mobile-navigation", (route) =>
        route.fulfill({
          contentType: "text/html",
          body:
            `<!doctype html><html lang="de" data-folds><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head>` +
            '<body class="k2b-ui"><div id="workspace"></div></body></html>',
        }),
      );
      await page.goto("http://localhost/mobile-navigation");
      await page.addScriptTag({ content: harness });
      const open = page.getByRole("button", { name: "Open menu", exact: true });
      await (touch ? open.tap() : open.click());
      const more = page.getByRole("button", { name: "Mehr", exact: true });
      await more.waitFor();
      await settled(page);
      const background = () => more.evaluate((element) => getComputedStyle(element).backgroundColor);
      const resting = await background();
      expect(await page.evaluate(() => matchMedia("(hover: hover) and (pointer: fine)").matches)).toBe(!touch);
      if (touch) {
        await more.tap();
        await page.getByRole("link", { name: "Spam", exact: true }).waitFor();
        await settled(page);
        expect(await background()).toBe(resting);
      } else {
        await more.hover();
        await settled(page);
        expect(await background()).not.toBe(resting);
        await page.mouse.move(0, 0);
        await settled(page);
        expect(await background()).toBe(resting);
      }
    } finally {
      await page.close();
    }
  }, 20_000);

// On a v2 page whose head has its own search, the phone bar's search button opens that search; the global search
// stays one tap away as the sheet's first entry, "Search everywhere". Other pages keep the bar's global search and
// show no such entry.
for (const own of [true, false])
  test(`390 px: the app menu ${own ? "leads with Search everywhere, which opens the global search" : "has no Search everywhere"} ${own ? "on a page with its own search" : "on other pages"}`, async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    try {
      // a signed-in v2 page's head search as Layout and @k2b/ui/v2 render it
      const head = own
        ? '<main data-k2-host-search><div data-slot="head"><div class="k2-bar"><div class="k2-bar-end"><span data-k2-part="Input" data-search><input type="search" aria-label="Suchen"></span></div></div></div></main>'
        : "";
      const html =
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style>` +
        "<style>.ti { display: inline-block; width: 1em; height: 1em; }</style></head>" +
        `<body class="k2b-ui">${head}<div id="workspace"></div></body></html>`;
      await page.route("http://localhost/mobile-navigation", (route) => route.fulfill({ contentType: "text/html", body: html }));
      await page.goto("http://localhost/mobile-navigation");
      // the phone bar's search button offers the global search to the shell (`window.cloud.openGlobalSearch`)
      await page.evaluate(() => {
        window.cloud = {
          openGlobalSearch: () => {
            document.documentElement.dataset.searched = "";
          },
        };
      });
      await page.addScriptTag({ content: harness });
      await page.getByRole("button", { name: "Open menu", exact: true }).tap();
      await page.locator("dialog .k2b-navigation").waitFor({ state: "visible" });
      await settled(page);
      const everywhere = page.getByRole("button", { name: "Search everywhere", exact: true });
      expect(await everywhere.count()).toBe(own ? 1 : 0);
      if (!own) return;
      // the first entry of the sheet's body, above the app menu
      const first = await page.evaluate(() => {
        const body = document.querySelector("dialog .k2b-panel-dialog__body")!;
        return body.querySelector("button, a[href]")?.textContent?.trim();
      });
      expect(first).toBe("Search everywhere");
      await everywhere.tap();
      await page.waitForFunction(() => document.documentElement.dataset.searched !== undefined);
      expect(await page.locator("dialog .k2b-navigation").count()).toBe(0);
    } finally {
      await page.close();
    }
  }, 20_000);
