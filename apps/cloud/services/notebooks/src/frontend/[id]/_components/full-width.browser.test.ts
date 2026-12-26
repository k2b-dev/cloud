import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import tailwind from "bun-plugin-tailwind";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, settled } from "../../../../../../../../packages/ui/test/browser";
import { renderNotebookBook } from "../../../lib/book-renderer";
import type { FullWidthHarness } from "./full-width.browser-harness";
import { pinPageClock } from "./pin-page-clock.browser-fixture";

// Each fixture types its browser window locally; other harnesses use the same property.
declare const window: { harness: FullWidthHarness };

const prose =
  "Unser Team sammelt die Gedanken für die nächste gemeinsame Woche. Wir besprechen die Erfahrungen aus dem letzten Projekt und halten fest, welche Fragen noch offen sind. Everyone can read the same notes and add an explanation for everyone who joins the project. Gute Dokumentation gibt uns Zeit, sorgfältig zu arbeiten und unsere Entscheidungen später nachzuvollziehen. Am Freitag schauen wir gemeinsam auf die Ergebnisse und planen die nächsten Schritte. The shared notebook keeps the details close to the people who need them.";
const markdown = Array.from({ length: 120 }, (_, index) => `Absatz ${index}. ${prose}`).join("\n\n");
let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
beforeAll(async () => {
  const ui = `${resolve(import.meta.dir, "../../../../../../../../packages/ui")}/`;
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "full-width.browser-harness.tsx")],
    target: "browser",
    conditions: ["browser"],
    format: "iife",
    plugins: [
      {
        name: "solid-full-width-test",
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
  if (!build.success) throw new AggregateError(build.logs, "Could not bundle the full-width harness.");
  const bundle = await build.outputs[0]!.text();
  // Use the shipped page-head order and cascade, including the responsive switch rule.
  const outputs = await Promise.all(
    [
      resolve(import.meta.dir, "../../../styles/app.css"),
      resolve(import.meta.dir, "../../../../../../../../packages/cloud/src/styles/global.css"),
    ].map(async (entry) => {
      const build = await Bun.build({ entrypoints: [entry], plugins: [tailwind] });
      if (!build.success) throw new AggregateError(build.logs, `Could not compile ${entry}.`);
      return build.outputs[0]!.text();
    }),
  );
  // the head's "Ansicht" menu is a v2 Menu; its styles come with v2.css
  const v2Css = await Bun.file(fileURLToPath(import.meta.resolve("@k2b/ui/v2.css"))).text();
  const css = ["@layer properties, theme, base, components, utilities;", ...outputs, v2Css].join("\n");
  const { html } = renderNotebookBook({ markdown, notebookId: "book01", locale: "de" });
  const uiDist = fileURLToPath(new URL("../../../../../../../../packages/ui/dist/", import.meta.url));
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const { pathname } = new URL(request.url);
      if (pathname === "/tabler.css" || pathname === "/onest.css" || pathname.endsWith(".woff2"))
        return new Response(Bun.file(uiDist + pathname.slice(1)));
      if (pathname === "/harness.js") return new Response(bundle, { headers: { "content-type": "application/javascript; charset=utf-8" } });
      const host = new URL(request.url).searchParams.get("host");
      const hostStyle = host ? `container:k2b-app-area / inline-size;width:${Number(host)}px;flex:none` : "width:100%";
      return new Response(
        `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style></head><body class="k2b-ui k2-ui" style="margin:0;display:flex"><div id="app-host" style="${hostStyle}"><div id="root" style="height:100dvh;display:flex;flex-direction:column"></div></div>${host ? '<aside style="flex:1">Host panel</aside>' : ""}<script id="note-source" type="text/plain">${markdown}</script><script id="book-source" type="text/plain">${html}</script><script src="/harness.js"></script></body></html>`,
        { headers: { "content-type": "text/html; charset=utf-8" } },
      );
    },
  });
  browser = await launchBrowser();
}, 60_000);
afterAll(async () => {
  await browser?.close();
  server?.stop(true);
});

const open = async (mode = "write", width = 2560, mobile = false, host?: number) => {
  const page = await browser.newPage({ viewport: { width, height: mobile ? 844 : 1440 }, isMobile: mobile, hasTouch: mobile });
  try {
    await page.addInitScript(pinPageClock, Date.parse("2026-03-16T11:00:00Z"));
    await page.goto(`${server.url}?mode=${mode}${host ? `&host=${host}` : ""}`);
    await page.waitForFunction(() => Boolean(window.harness));
    await settle(page);
    await openView(page);
    return page;
  } catch (error) {
    await page.close();
    throw error;
  }
};
const settle = (page: Page) => page.evaluate(() => window.harness.settle());
const measure = (page: Page) => page.evaluate(() => window.harness.measure());
const toggle = (page: Page) => page.getByRole("menuitemcheckbox", { name: "Volle Breite" });
const openView = async (page: Page) => {
  const trigger = page.getByRole("button", { name: "Ansicht", exact: true });
  if ((await trigger.getAttribute("aria-expanded")) !== "true") await trigger.click();
};
const closeTo = (actual: number, expected: number, tolerance = 1) => expect(Math.abs(actual - expected)).toBeLessThanOrEqual(tolerance);
const assertWide = async (page: Page) => {
  const result = await measure(page);
  expect(result.width).toBeGreaterThan(1500);
  closeTo(result.width, result.available);
};

for (const mode of ["write", "book"]) {
  test(`${mode}: full width rewraps in the available space without moving the reading anchor before paint`, async () => {
    const page = await open(mode);
    try {
      closeTo((await measure(page)).width, 704);
      await page.evaluate(() => window.harness.scrollMiddle());
      expect(await page.locator(".k2b-scroll-area").evaluate((element) => element.scrollTop)).toBeGreaterThan(2000);
      const before = await page.evaluate(() => window.harness.anchor());
      for (const on of [true, false]) {
        // Subscribe before the click; reading the next frame after Playwright returns can miss a jump.
        const painted = page.evaluate(() => window.harness.firstPaint());
        await toggle(page).click();
        expect(await toggle(page).isVisible()).toBe(true);
        closeTo(await painted, before);
        await settle(page);
        closeTo(await page.evaluate(() => window.harness.anchor()), before);
        if (on) await assertWide(page);
        else closeTo((await measure(page)).width, 704);
      }
    } finally {
      await page.close();
    }
  }, 30_000);
}

// Line boxes sit between whole pixels, and WebKit keeps only whole pixels of
// a scroll offset. A rest of a pixel that is carried from switch to switch
// moves the text a little further each time, so one switch on and off
// cannot show it. Starts at a line and a few pixels into it. In Chromium,
// CodeMirror's estimated heights move the lines by fractions of a pixel on
// every switch; the share of the line then scales that by the change in line
// height, so there the text can settle a few pixels away.
for (const shift of [0, 3, 7]) {
  test.skipIf(browserName !== "webkit")(
    `write: switching on and off again and again keeps the text still (${shift}px into the line)`,
    async () => {
      const page = await open();
      try {
        await page.evaluate(() => window.harness.scrollMiddle());
        await page.locator(".k2b-scroll-area").evaluate((element, shift) => {
          element.scrollTop += shift;
        }, shift);
        await settle(page);
        const start = await page.evaluate(() => window.harness.anchor());
        for (let cycle = 0; cycle < 3; cycle++) {
          await toggle(page).click();
          expect(await toggle(page).isVisible()).toBe(true);
          await settle(page);
          await toggle(page).click();
          expect(await toggle(page).isVisible()).toBe(true);
          await settle(page);
          closeTo(await page.evaluate(() => window.harness.anchor()), start, 0.5);
        }
      } finally {
        await page.close();
      }
    },
    30_000,
  );
}

test("a reload starts wide with the saved cookie and checked menu choice", async () => {
  const page = await open();
  try {
    await toggle(page).click();
    expect(await toggle(page).isVisible()).toBe(true);
    expect(await page.evaluate(() => window.harness.stored())).toBe(true);
    await page.reload();
    await page.waitForFunction(() => Boolean(window.harness));
    await openView(page);
    expect(await page.locator(".notebook-document-surface").getAttribute("data-full-width")).toBe("");
    expect(await toggle(page).isChecked()).toBe(true);
    await assertWide(page);
  } finally {
    await page.close();
  }
}, 30_000);

test("the palette command shares the menu choice, cookie and live on/off title", async () => {
  const page = await open();
  try {
    expect(await page.evaluate(() => window.harness.command())).toEqual({
      title: "Volle Breite einschalten",
      icon: "ti ti-viewport-wide",
      description: "Nur für dich in diesem Browser",
      shortcut: undefined,
    });
    await page.evaluate(() => window.harness.runCommand());
    expect(await page.locator(".notebook-document-surface").getAttribute("data-full-width")).toBe("");
    expect(await toggle(page).isChecked()).toBe(true);
    expect(await page.evaluate(() => window.harness.stored())).toBe(true);
    expect((await page.evaluate(() => window.harness.command()))?.title).toBe("Volle Breite ausschalten");
    await assertWide(page);
  } finally {
    await page.close();
  }
}, 30_000);

for (const width of [390, 1023, 1024]) {
  test(`the menu choice and command are offered at ${width}px and say when they apply`, async () => {
    const page = await open("write", width, width === 390);
    try {
      // the entry is always there, so the menu stands from the first frame; the choice is personal and can always be made
      expect(await toggle(page).isVisible()).toBe(true);
      expect(await toggle(page).isDisabled()).toBe(false);
      const command = await page.evaluate(() => window.harness.command());
      expect(command?.description).toBe(width >= 1024 ? "Nur für dich in diesem Browser" : "Wirkt erst in einem breiteren Fenster");
    } finally {
      await page.close();
    }
  }, 30_000);
}

// One host query lifts the column. The switch, menu choice and command follow the
// same boundary in script (watchAppHostWidth), so no style sheet hides them.
test("only the 64 rem app-host query lifts the column", async () => {
  const page = await open();
  try {
    const queries = await page.evaluate(() => {
      const found = { lift: [] as string[], hide: [] as string[] };
      const walk = (rules: CSSRuleList, container: string | null) => {
        for (const rule of Array.from(rules)) {
          if (rule instanceof CSSContainerRule) walk(rule.cssRules, `${rule.containerName} ${rule.containerQuery}`);
          else if (rule instanceof CSSGroupingRule) walk(rule.cssRules, container);
          else if (rule instanceof CSSStyleRule) {
            if (container !== null && rule.selectorText.includes(".notebook-document-surface[data-full-width]")) found.lift.push(container);
            if (rule.selectorText.includes("notebooks-full-width-option")) found.hide.push(container ?? rule.selectorText);
          }
        }
      };
      for (const sheet of Array.from(document.styleSheets)) walk(sheet.cssRules, null);
      // The build may split one rule into several.
      return { lift: [...new Set(found.lift)], hide: [...new Set(found.hide)] };
    });
    // Engines serialize the range differently, for example `(width >= 64rem)`.
    expect(queries.lift).toHaveLength(1);
    expect(queries.lift[0]).toMatch(/^k2b-app-area \((min-width: 64rem|width >= 64rem)\)$/);
    expect(queries.hide).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

test("resizing keeps the command and the preference; below the boundary the text keeps its reading column", async () => {
  const page = await open();
  try {
    await toggle(page).click();
    expect(await toggle(page).isVisible()).toBe(true);
    await page.setViewportSize({ width: 1023, height: 1440 });
    await page.waitForFunction(() => window.harness.command()?.description === "Wirkt erst in einem breiteren Fenster");
    expect(await toggle(page).isVisible()).toBe(true);
    // Below the boundary the choice waits: the text keeps the reading column.
    const measureValue = () =>
      page
        .locator(".notebook-document-surface")
        .evaluate((surface) => getComputedStyle(surface).getPropertyValue("--notebook-measure").trim());
    expect(await measureValue()).toBe("44rem");
    await page.setViewportSize({ width: 1024, height: 1440 });
    await page.waitForFunction(() => window.harness.command()?.description === "Nur für dich in diesem Browser");
    expect(await toggle(page).isChecked()).toBe(true);
    expect((await page.evaluate(() => window.harness.command()))?.title).toBe("Volle Breite ausschalten");
    expect(await measureValue()).toBe("100%");
  } finally {
    await page.close();
  }
}, 30_000);

test("toggling leaves every panel child, panel and menu trigger in place", async () => {
  const page = await open();
  try {
    const before = await page.evaluate(() => window.harness.panelRects());
    expect(before.length).toBeGreaterThan(4);
    for (const _on of [true, false]) {
      await toggle(page).click();
      expect(await toggle(page).isVisible()).toBe(true);
      await settle(page);
      const after = await page.evaluate(() => window.harness.panelRects());
      expect(after).toHaveLength(before.length);
      after.forEach((rect, index) => {
        for (const key of ["x", "y", "width", "height"] as const) closeTo(rect[key], before[index]![key], 0.5);
      });
    }
  } finally {
    await page.close();
  }
}, 30_000);

// The help says: when the navigation and the detail panel leave less room than
// the column, the lines get longer only once the panel closes.
for (const mode of ["write", "book"]) {
  for (const width of [1024, 1280]) {
    test(`${mode} at ${width}px: beside the open panel the lines keep their length until the panel closes`, async () => {
      const page = await open(mode, width);
      try {
        const lineWidth = async () => {
          await settle(page);
          return (await measure(page)).width;
        };
        const surfaceWidth = () => page.locator(".notebook-document-surface").evaluate((surface) => surface.getBoundingClientRect().width);
        // The workspace hands the panel's track back after the panel's exit motion.
        const setPanelOpen = async (open: boolean) => {
          const before = await surfaceWidth();
          await page.evaluate((open) => window.harness.setPanelOpen(open), open);
          await page.waitForFunction(
            ([open, before]) => {
              const now = document.querySelector(".notebook-document-surface")!.getBoundingClientRect().width;
              return open ? now < before : now > before;
            },
            [open, before] as const,
          );
        };
        const narrowOpen = await lineWidth();
        expect(narrowOpen).toBeLessThan(704);
        await toggle(page).click();
        await toggle(page).waitFor({ state: "visible" });
        closeTo(await lineWidth(), narrowOpen);
        await setPanelOpen(false);
        const wideClosed = await lineWidth();
        await setPanelOpen(true);
        await openView(page);
        await toggle(page).click();
        await toggle(page).waitFor({ state: "visible" });
        await setPanelOpen(false);
        const narrowClosed = await lineWidth();
        closeTo(narrowClosed, 704);
        expect(wideClosed).toBeGreaterThan(narrowClosed);
      } finally {
        await page.close();
      }
    }, 30_000);
  }
}

// Pins the JS consumers to the nearest app host; matchMedia would offer them in the 952px host. The settings
// switch mounts outside the host, as Cloud's dialogs do, so CSS there would follow the window.
test("command, ViewMenu and the settings checkbox stay with a narrowed host and say when they apply", async () => {
  for (const [width, host] of [
    [1440, 952],
    [1680, 1192],
  ] as const) {
    const page = await open("book", width, false, host);
    try {
      const offered = host >= 1024;
      const narrow = "Wirkt erst in einem breiteren Fenster";
      expect((await page.evaluate(() => window.harness.command()))?.description === narrow).toBe(!offered);
      expect(await toggle(page).count()).toBe(1);
      await page.evaluate(() => window.harness.preferences());
      const option = page.getByRole("dialog").getByRole("checkbox", { name: /Volle Breite/ });
      expect(await option.count()).toBe(1);
      for (const next of [1023, 1023.75, 1024]) {
        await page.locator("#app-host").evaluate((element, width) => (element.style.width = `${width}px`), next);
        await settle(page);
        await page.waitForFunction(([offered, narrow]) => (window.harness.command()?.description === narrow) === !offered, [
          next >= 1024,
          narrow,
        ] as const);
        expect(await toggle(page).count()).toBe(1);
        expect(await option.count()).toBe(1);
      }
    } finally {
      await page.close();
    }
  }
}, 30_000);

for (const width of [390, 1440]) {
  test(`notebook settings keep a private change and a notebook name in the same window at ${width}`, async () => {
    const page = await open("book", width, width === 390);
    try {
      await page.keyboard.press("Escape");
      await toggle(page).waitFor({ state: "hidden" });
      await page.evaluate(() => window.harness.preferences());
      const dialog = page.getByRole("dialog", { name: "Notizbucheinstellungen" });
      const picker = dialog.getByRole("combobox", { name: "Bereiche von Notizbucheinstellungen" });
      const section = async (label: string) => {
        if (width < 1024) await picker.selectOption({ label });
        else await dialog.getByRole("tab", { name: label, exact: true }).click();
      };
      await dialog.getByRole("button", { name: "Schließen", exact: true }).waitFor({ state: "visible" });
      expect(await dialog.getByRole("button", { name: "Speichern", exact: true }).count()).toBe(0);
      const widthOption = dialog.getByRole("checkbox", { name: /Volle Breite/ });
      const stored = await widthOption.isChecked();
      await widthOption.click();
      await section("Allgemein");
      const name = dialog.locator('input[name="name"]');
      await name.fill("Werkstatt");
      expect(await dialog.getByRole(width < 1024 ? "option" : "tab", { name: "Zugriff" }).count()).toBe(0);
      expect(await dialog.getByRole("button", { name: "Speichern", exact: true }).isEnabled()).toBe(true);
      expect(await dialog.count()).toBe(1);
      expect(await dialog.locator("select:visible").count()).toBe(width < 1024 ? 1 : 0);
      expect(await name.evaluate((el) => el.hasAttribute("required"))).toBe(true);
      expect(await dialog.locator('textarea[name="template"][required]').count()).toBe(1);
      await settled(page);
      const edges = await dialog.evaluate((root) => {
        const panel = root.querySelector(".k2-settings-panel:not([hidden])")!;
        const heading = root.querySelector(".k2-settings-head :is(h3,select)")!;
        const left = (selector: string) => panel.querySelector(selector)!.getBoundingClientRect().left;
        const start = heading.getBoundingClientRect().left + parseFloat(getComputedStyle(heading).paddingLeft);
        return [left("label") - start, left("section h4") - start];
      });
      expect(edges).toEqual([0, 0]);
      const homepage = dialog.getByRole("combobox", { name: "Startseite" });
      const size = (element: Element) => element.closest(".k2-input")!.getBoundingClientRect().height;
      expect(await homepage.evaluate(size)).toBe(await name.evaluate(size));
      const icon = dialog.getByRole("button", { name: /^Symbol / });
      const before = await icon.textContent();
      expect(await icon.evaluate(size)).toBe(await name.evaluate(size));
      await icon.click();
      await page.getByRole("searchbox", { name: "Suchen", exact: true }).fill("truck");
      await page.getByRole("gridcell", { name: "Lastwagen", exact: true }).click();
      await settled(page);
      expect(await icon.textContent()).toBe("Lastwagen");
      expect(await icon.evaluate((element) => element === document.activeElement)).toBe(true);
      expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      if (width >= 1024) {
        const offset = await name.evaluate((el) => {
          const label = el.closest('[data-k2-part="Setting"]')!.querySelector("label")!.getBoundingClientRect();
          const control = el.getBoundingClientRect();
          return (label.top + label.bottom - control.top - control.bottom) / 2;
        });
        closeTo(offset, 0);
      }
      const variables = dialog.getByRole("button", { name: "Variablen" });
      expect(await variables.getAttribute("aria-expanded")).toBe("false");
      if (process.env.CLOUD_NOTEBOOK_SETTINGS_SHOTS) {
        await settle(page);
        await page.screenshot({ path: process.env.CLOUD_NOTEBOOK_SETTINGS_SHOTS + "/notebook-" + width + ".png" });
      }
      const description = dialog.locator('textarea[name="description"]');
      await settled(page);
      const line = await description.evaluate((el) => el.getBoundingClientRect().height);
      expect(line).toBeLessThanOrEqual(24);
      await description.fill("Messeplanung\nPressearbeit");
      await settled(page);
      expect(await description.evaluate((el) => el.getBoundingClientRect().height)).toBeGreaterThan(line);
      await variables.waitFor({ state: "visible" });
      await variables.click();
      await dialog.getByText("parent.path", { exact: true }).waitFor({ state: "visible" });
      await dialog.getByText("Pfad bis zur übergeordneten Notiz", { exact: false }).waitFor();
      const template = dialog.locator('textarea[name="template"]');
      await template.fill("{{ notebook.name }} · {{ date }}");
      await dialog.getByText("Vorschau · Werkstatt · 2026-03-16", { exact: true }).waitFor();
      expect(await dialog.locator(".k2-settings-panel:visible").evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      await section("Ansicht");
      expect(await widthOption.isChecked()).toBe(!stored);
      await dialog.getByRole("button", { name: "Verwerfen", exact: true }).click();
      expect(await widthOption.isChecked()).toBe(stored);
      await section("Allgemein");
      expect(await name.inputValue()).toBe("Notizbuch");
      expect(await icon.textContent()).toBe(before);
    } finally {
      await page.close();
    }
  }, 30_000);
}
