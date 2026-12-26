import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describeV2Page, measureV2Layout, visibleCount, visibleTexts } from "@k2b/ui/v2/testing";
import type { BrowserContextOptions, Page } from "playwright";
import { browserName, launchBrowser, pageErrors, settled, waitInPage } from "../../../packages/ui/test/browser";
import { staticFile } from "../scripts/static-files";
import "./test-ssr";
import { categories } from "./frame/categories";
import { findTools } from "./frame/find-tools";
import { siteMessages, toolMessages } from "./frame/messages";
import { type Locale, locales, pageHref, siteFor } from "./site";
import { encryptionMessages } from "./tools/encryption/messages";

const { tools } = await import("./tools");
const { words } = await import("./tools/pdf/fixtures");
const { startMeasurementServer } = await import("./tools/speedtest/test-server");

/** What the search has to find, from the list of tools, so a new tool needs no change here. */
const found = (locale: Locale, search: string) => findTools(search, siteFor(tools, locale).tools);

// The built folder in a real browser. Every request is answered from the folder as a plain static server would, and a
// request to another origin fails the test. The origin is a secure one, so storage and the clipboard are the real ones.
const origin = "http://localhost:4300";
/** The one server a page of the site may contact: the measurement server, and only the page of the speed test. */
const measurement = startMeasurementServer();
/** The search's shortcut: WebKit calls itself a Mac in these tests, where it is Command+K. */
const searchKeys = browserName === "webkit" ? "Meta+k" : "Control+k";
let site: string;
let browser: Awaited<ReturnType<typeof launchBrowser>>;

beforeAll(async () => {
  site = await mkdtemp(join(tmpdir(), "tools-site-browser-"));
  const build = Bun.spawn([process.execPath, resolve(import.meta.dir, "../scripts/build.ts"), "--outdir", site], {
    env: { ...process.env, TOOLS_SPEEDTEST_SERVER: measurement.origin },
    stdio: ["ignore", "ignore", "pipe"],
  });
  const [code, error] = await Promise.all([build.exited, new Response(build.stderr).text()]);
  if (code !== 0) throw new Error(error);
  // the pages come from the test, so Chromium takes them for public ones and would keep them from this computer
  browser = await launchBrowser({ args: ["--disable-features=LocalNetworkAccessChecks"] });
}, 90_000);
afterAll(async () => {
  await browser?.close();
  await measurement.stop();
  await rm(site, { recursive: true, force: true });
});

const visit = async (options: BrowserContextOptions, run: (page: Page, seen: string[]) => Promise<void>) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce", ...options });
  /** Everything a request carries: its address, its headers and its body. */
  const seen: string[] = [];
  const foreign: string[] = [];
  const failed: string[] = [];
  try {
    const page = await context.newPage();
    const errors = pageErrors(page);
    // a `blob:` address never leaves the browser, and WebKit would hand it over too
    await context.route(
      (url) => url.protocol !== "blob:",
      async (route) => {
        const request = route.request();
        seen.push(request.url(), JSON.stringify(request.headers()), request.postData() ?? "");
        const target = new URL(request.url()).origin;
        if (target === measurement.origin && new URL(request.frame().url()).pathname.endsWith("/speedtest/")) return route.continue();
        if (target !== origin) {
          foreign.push(request.url());
          return route.abort();
        }
        const response = await staticFile(site, new Request(request.url(), { method: request.method() }));
        if (response.status !== 200 && !request.url().endsWith("/nothing")) failed.push(`${response.status} ${request.url()}`);
        return route.fulfill({
          status: response.status,
          contentType: response.headers.get("content-type") ?? "text/html; charset=utf-8",
          body: Buffer.from(await response.arrayBuffer()),
        });
      },
    );
    await run(page, seen);
    expect(foreign).toEqual([]);
    expect(failed).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

const alive = (page: Page) =>
  waitInPage(page, "the page came alive", () => {
    const island = document.querySelector("solid-island");
    return Reflect.get(globalThis, Symbol.for("@k2b/ssr/islands"))?.mounted.has(island) === true;
  });
const open = async (page: Page, path: string) => {
  await page.goto(`${origin}${path}`);
  await alive(page);
};

/** Every place of the browser where a page can leave a value. */
const stored = (page: Page) =>
  page.evaluate(async () =>
    JSON.stringify([
      location.href,
      history.state,
      window.name,
      document.cookie,
      { ...localStorage },
      { ...sessionStorage },
      await indexedDB.databases(),
      await caches.keys(),
    ]),
  );

for (const id of [undefined, ...tools.map((tool) => tool.id)])
  test(`${id ?? "the overview"} is drawn without a layout problem at every width and in both languages`, async () => {
    for (const width of [1440, 1024, 390])
      await visit({ viewport: { width, height: 900 }, colorScheme: "light" }, async (page) => {
        for (const locale of locales) {
          await open(page, pageHref(locale, id));
          await settled(page);
          const outline = await describeV2Page(page);
          expect(outline.includes("Problems") ? outline : "", `${locale} ${width}`).toBe("");
          expect((await measureV2Layout(page)).problems, `${locale} ${width}`).toEqual([]);
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${locale} ${width}`).toBe(true);
        }
      });
  }, 90_000);

test("the site follows the light or dark mode of the system, also while it is open", async () => {
  await visit({ colorScheme: "dark" }, async (page) => {
    const words = () => page.evaluate(() => getComputedStyle(document.querySelector('[data-k2-part="Pane"]') ?? document.body).color);
    await open(page, "/de/qr/");
    const dark = await words();
    await page.emulateMedia({ colorScheme: "light" });
    await page.waitForFunction(() => !document.documentElement.classList.contains("dark"));
    expect(await words()).not.toBe(dark);
  });
}, 60_000);

test("a direct link, reload and back show the tool, and the other language keeps it", async () => {
  await visit({}, async (page) => {
    await open(page, "/de/");
    await page.getByRole("list", { name: "Text und Codes" }).getByRole("link", { name: "Farben", exact: true }).click();
    await page.waitForURL(`${origin}/de/color/`);
    await page.reload();
    await alive(page);
    expect(await page.title()).toBe("Farben · Werkzeuge");
    await page.getByRole("link", { name: "English" }).click();
    await page.waitForURL(`${origin}/en/color/`);
    expect(await page.title()).toBe("Colors · Tools");
    await page.getByLabel("HEX").waitFor();
    await page.goBack();
    await page.waitForURL(`${origin}/de/color/`);
    await page.goBack();
    await page.waitForURL(`${origin}/de/`);
    await page.getByRole("heading", { name: "Oft gebraucht" }).waitFor();
  });
}, 60_000);

test("the start address follows the language of the browser, and an unknown address leads to the tools", async () => {
  for (const [locale, start, title, action] of [
    ["de-CH", "/de/", "Diese Seite gibt es nicht", "Alle Werkzeuge zeigen"],
    ["fr-FR", "/en/", "This page does not exist", "Show all tools"],
  ] as const)
    await visit({ locale }, async (page) => {
      await page.goto(`${origin}/`);
      await page.waitForURL(`${origin}${start}`);
      await page.goto(`${origin}/nothing`);
      expect(await visibleTexts(page.getByRole("heading", { level: 1 }))).toEqual([title]);
      await page.getByRole("link", { name: action }).click();
      await page.waitForURL(`${origin}${start}`);
    });
  // the address knows its language better than the browser
  await visit({ locale: "de" }, async (page) => {
    await page.goto(`${origin}/en/nothing`);
    await page.getByRole("link", { name: "Show all tools" }).waitFor();
  });
}, 60_000);

/** What the search window marks: the field that has the focus, and the result it names to assistive technology. */
const markedTool = (page: Page) =>
  page.evaluate(() => {
    const field = document.activeElement;
    const row = document.getElementById(field?.getAttribute("aria-activedescendant") ?? "");
    const box = row?.getBoundingClientRect();
    const view = row?.closest(".k2-scroll")?.getBoundingClientRect();
    return {
      field: field?.getAttribute("role"),
      tool: row?.querySelector("a")?.getAttribute("href"),
      marked: [
        ...document.querySelectorAll('dialog [role="option"][aria-selected="true"], [role="dialog"] [role="option"][aria-selected="true"]'),
      ].length,
      inView: !!box && !!view && box.top >= view.top - 1 && box.bottom <= view.bottom + 1,
    };
  });
const marks = (locale: Locale, id: string | undefined) => ({ field: "combobox", tool: pageHref(locale, id), marked: 1, inView: true });

test("the keyboard opens the search on every page, walks its results and opens a tool", async () => {
  // a low window, so the marked result has to come into view
  await visit({ viewport: { width: 1440, height: 420 } }, async (page) => {
    await open(page, "/de/color/");
    const dialog = page.getByRole("dialog", { name: "Werkzeuge suchen" });
    const field = dialog.getByRole("combobox", { name: "Werkzeuge suchen" });
    await page.keyboard.press(searchKeys);
    await field.waitFor();
    await page.waitForFunction(() => document.activeElement?.getAttribute("role") === "combobox");
    const all = siteFor(tools, "de").tools;
    await settled(page);
    expect(await markedTool(page)).toEqual(marks("de", all[0]?.id));
    await page.keyboard.press("ArrowUp");
    await settled(page);
    expect(await markedTool(page)).toEqual(marks("de", all.at(-1)?.id));
    // typing marks the first result again
    await page.keyboard.type("text");
    await settled(page);
    const texts = found("de", "text");
    expect(await visibleCount(dialog.getByRole("option"))).toBe(texts.length);
    expect(await markedTool(page)).toEqual(marks("de", texts[0]?.id));
    await page.keyboard.press("ArrowDown");
    await settled(page);
    expect(await markedTool(page)).toEqual(marks("de", texts[1]?.id));
    // Enter that ends a composed character, and Enter without a result, open nothing
    await field.evaluate((input) =>
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true })),
    );
    await field.fill("asas");
    await dialog.getByRole("button", { name: "Suche zurücksetzen" }).waitFor();
    await page.keyboard.press("Enter");
    expect(page.url()).toBe(`${origin}/de/color/`);
    await dialog.getByRole("button", { name: "Suche zurücksetzen" }).click();
    expect(await field.evaluate((input) => input === document.activeElement)).toBe(true);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await page.keyboard.press(searchKeys);
    await field.waitFor();
    await page.keyboard.type("text");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await page.waitForURL(`${origin}${pageHref("de", texts[1]?.id)}`);
    await alive(page);
    await page.keyboard.press(searchKeys);
    await page.keyboard.type("palette");
    await page.keyboard.press("Enter");
    await page.waitForURL(`${origin}${pageHref("de", found("de", "palette")[0]?.id)}`);
  });
}, 60_000);

test("the search marks the found words in names without an underline, and a result opens in a new tab too", async () => {
  await visit({}, async (page) => {
    await open(page, "/en/");
    await page.keyboard.press(searchKeys);
    const dialog = page.getByRole("dialog", { name: "Search tools" });
    await dialog.getByRole("combobox").fill("pass");
    const first = dialog.getByRole("option").first();
    await first.getByText("Password", { exact: true }).waitFor();
    expect(await visibleTexts(first.locator("mark"))).toEqual(["Pass", "pass"]);
    expect(await first.locator(".k2-row-title").evaluate((title) => getComputedStyle(title).textDecorationLine)).toBe("none");
    for (const press of [{ modifiers: ["ControlOrMeta" as const] }, { button: "middle" as const }]) {
      const tab = page.context().waitForEvent("page");
      await first.click(press);
      const opened = await tab;
      // Playwright's WebKit on Linux opens the tab of a link but never loads it, also for a bare link
      if (browserName === "chromium") await opened.waitForURL(`${origin}/en/password/`);
      await opened.close();
    }
    expect(page.url()).toBe(`${origin}/en/`);
  });
}, 60_000);

test("the overview narrows to what is searched and says when nothing fits", async () => {
  await visit({}, async (page) => {
    await open(page, "/en/");
    const { t } = siteMessages.resolve(["en"]);
    const matching = found("en", "kontakt").length;
    const search = page.getByRole("searchbox", { name: "Search tools" });
    expect(await visibleTexts(page.locator('[data-k2-part="Section"] h2'))).toEqual([
      t.quickTools,
      ...categories.filter(({ id }) => tools.some((tool) => tool.category === id)).map(({ id }) => t[id]),
    ]);
    await search.fill("kontakt");
    await page.getByText(t.matchingTools({ count: matching }), { exact: true }).waitFor();
    expect(await visibleCount(page.locator('[data-k2-part="Pane"] [data-k2-part="Row"]'))).toBe(matching);
    await search.fill("§§§§");
    await page.getByRole("button", { name: "Clear search" }).last().press("Enter");
    expect(await search.inputValue()).toBe("");
    expect(await search.evaluate((field) => field === document.activeElement)).toBe(true);
    expect(page.url()).toBe(`${origin}/en/`);
  });
}, 60_000);

test("the phone reaches the other tools, the search and the other language", async () => {
  await visit({ viewport: { width: 390, height: 844 }, hasTouch: true }, async (page) => {
    await open(page, "/de/qr/");
    await page.getByRole("button", { name: "Seitenleiste zeigen" }).click();
    const menu = page.getByRole("dialog");
    await menu.getByRole("link", { name: "Quellcode" }).waitFor();
    await menu.getByRole("link", { name: "Lizenzen" }).waitFor();
    await menu.getByRole("link", { name: "Farben", exact: true }).click();
    await page.waitForURL(`${origin}/de/color/`);
    await alive(page);
    await page.getByRole("button", { name: "Seitenleiste zeigen" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Werkzeuge suchen" }).click();
    const field = page.getByRole("dialog", { name: "Werkzeuge suchen" }).getByRole("combobox");
    await field.waitFor();
    // the keyboard comes with the window, and iOS does not zoom into words of 16 px
    await page.waitForFunction(() => document.activeElement?.getAttribute("role") === "combobox");
    expect(await field.evaluate((input) => Number.parseFloat(getComputedStyle(input).fontSize))).toBeGreaterThanOrEqual(16);
    await page.getByRole("button", { name: "Abbrechen" }).click();
    await field.waitFor({ state: "detached" });
    await page.getByRole("button", { name: "Seitenleiste zeigen" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Werkzeuge suchen" }).click();
    await field.fill("wlan");
    await page.getByRole("option").filter({ hasText: "QR-Code" }).first().click();
    await page.waitForURL(`${origin}/de/qr/`);
    await alive(page);
    await page.getByRole("link", { name: "English" }).click();
    await page.waitForURL(`${origin}/en/qr/`);
  });
}, 60_000);

test("the speed test contacts its measurement server and nobody else, and sends it nothing a person entered", async () => {
  const typed = "tempo-0817";
  await visit({}, async (page, seen) => {
    await open(page, "/de/speedtest/");
    await page.keyboard.press(searchKeys);
    await page.getByRole("dialog").getByRole("combobox").fill(typed);
    await page.keyboard.press("Escape");
    measurement.requests.length = 0;
    await page.getByRole("button", { name: "Test starten" }).click();
    await page.getByRole("button", { name: "Erneut testen" }).waitFor({ timeout: 40_000 });
    expect(measurement.requests.map((request) => request.path)).toContain("/upload");
    for (const { headers } of measurement.requests) expect([headers.get("cookie"), headers.get("referer")]).toEqual([null, null]);
    expect(seen.join("\n")).not.toContain(typed);
    expect(await stored(page)).not.toContain(typed);
    for (const file of new Bun.Glob("**/*.{html,js}").scanSync(site)) expect(await Bun.file(join(site, file)).text()).not.toContain(typed);
  });
}, 90_000);

test("nothing a person enters is in an address, a request, stored data or the delivered pages", async () => {
  const typed = [
    "geheim-4711",
    "Werkstatt-Netz",
    "#a1b2c3",
    "161, 178, 195",
    "suche-0815",
    "dialog-0816",
    "urlaub-2207",
    "73119",
    "vertrag-5521",
    "kennzahl-6642",
    "ablage-7763",
    "strand-5309",
  ];
  const leaked = (text: string) => typed.filter((value) => text.includes(value) || text.includes(encodeURIComponent(value)));
  await visit({}, async (page, seen) => {
    await open(page, "/de/qr/");
    await page.getByRole("combobox", { name: "Inhaltstyp" }).click();
    await page.getByRole("option", { name: "WLAN-Netzwerk" }).click();
    await page.getByRole("textbox", { name: /^Netzwerkname/ }).fill("Werkstatt-Netz");
    await page
      .getByLabel(/^Passwort/)
      .first()
      .fill("geheim-4711");
    await page.waitForFunction(() => document.querySelector('[data-k2-part="Facts"]')?.textContent?.includes("Werkstatt-Netz"));
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "PNG" }).click();
    expect((await download).suggestedFilename()).toMatch(/\.png$/);
    expect(leaked(await stored(page))).toEqual([]);
    await page.keyboard.press(searchKeys);
    await page.getByRole("dialog").getByRole("combobox").fill("dialog-0816");
    expect(leaked(await stored(page))).toEqual([]);
    await page.keyboard.press("Escape");
    await page.getByRole("link", { name: "English" }).click();
    await page.waitForURL(`${origin}/en/qr/`);
    await open(page, "/de/color/");
    await page.getByLabel("HEX").fill("#a1b2c3");
    expect(await page.getByLabel("RGB").inputValue()).toBe("161, 178, 195");
    expect(leaked(await stored(page))).toEqual([]);
    await page.reload();
    await alive(page);
    expect(await page.getByLabel("HEX").inputValue()).toBe("#3b82f6");
    await open(page, "/de/image-converter/");
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Bilder hinzufügen" }).first().click();
    const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMQaPgPAAIzAZDtHsO2AAAAAElFTkSuQmCC";
    await (await chooser).setFiles([{ name: "urlaub-2207.png", mimeType: "image/png", buffer: Buffer.from(pixel, "base64") }]);
    await page.getByRole("spinbutton", { name: /Breite höchstens/ }).fill("73119");
    const picture = page.waitForEvent("download");
    await page.getByRole("button", { name: "1 Bild exportieren" }).last().click();
    expect((await picture).suggestedFilename()).toMatch(/^urlaub-2207\./);
    expect(leaked(await stored(page))).toEqual([]);
    await open(page, "/de/image/");
    const photoChooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Foto öffnen" }).click();
    await (await photoChooser).setFiles([{ name: "strand-5309.png", mimeType: "image/png", buffer: Buffer.from(pixel, "base64") }]);
    await page.locator(".luma-name").filter({ hasText: "strand-5309.png" }).waitFor();
    await open(page, "/de/pdf/");
    const pdfs = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "PDF-Dateien hinzufügen" }).first().click();
    const contract = Buffer.from(await words(["kennzahl-6642", "zwei"]));
    await (await pdfs).setFiles([{ name: "vertrag-5521.pdf", mimeType: "application/pdf", buffer: contract }]);
    await page.locator(".pdf-grid img").first().waitFor();
    await page.getByRole("button", { name: "PDF speichern" }).last().click();
    await page.getByRole("textbox", { name: "Name des neuen PDFs" }).fill("ablage-7763.pdf");
    const changed = page.waitForEvent("download");
    await page.getByRole("button", { name: "Herunterladen" }).click();
    expect((await changed).suggestedFilename()).toBe("ablage-7763.pdf");
    expect(leaked(await stored(page))).toEqual([]);
    await open(page, "/de/");
    await page.getByRole("searchbox", { name: "Werkzeuge suchen" }).fill("suche-0815");
    expect(leaked(await stored(page))).toEqual([]);
    expect(leaked(seen.join("\n"))).toEqual([]);
    for (const file of new Bun.Glob("**/*.{html,js}").scanSync(site))
      expect(leaked(await Bun.file(join(site, file)).text()), file).toEqual([]);
    // the look into the storage does find a value that is there
    await page.evaluate(() => sessionStorage.setItem("probe", "geheim-4711"));
    expect(leaked(await stored(page))).toEqual(["geheim-4711"]);
  });
}, 60_000);

test("a color goes from one field into the others, and an unreadable one says so", async () => {
  await visit({}, async (page) => {
    await open(page, "/en/color/");
    await page.getByLabel("HSL").fill("0, 100%, 50%");
    expect(await page.getByLabel("HEX").inputValue()).toBe("#ff0000");
    expect(await page.getByLabel("RGB").inputValue()).toBe("255, 0, 0");
    await page.getByLabel("RGB").fill("300, 0, 0");
    await page.getByLabel("RGB").and(page.locator('[aria-invalid="true"]')).waitFor();
    expect(await page.getByLabel("HEX").inputValue()).toBe("#ff0000");
    await page.getByRole("button", { name: "Copy" }).first().click();
    await page
      .getByText(/^(?:Copied|Not copied)$/)
      .first()
      .waitFor();
  });
}, 60_000);

/**
 * Takes what the page copies, so a test can read it in every browser. WebKit knows no clipboard permission, so the
 * real clipboard cannot be read there.
 */
const recordClipboard = (page: Page) =>
  page.addInitScript(() => {
    let text = "";
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (value: string) => {
          text = value;
        },
        readText: async () => text,
      },
    });
  });

test("what the copy buttons of the color page give is one color the browser reads", async () => {
  await visit({}, async (page) => {
    await recordClipboard(page);
    await open(page, "/en/color/");
    const field = (name: string) => page.getByLabel(name);
    const copyButton = (name: string) => page.locator(".k2-field", { has: field(name) }).getByRole("button", { name: "Copy" });
    /** Copies a field and lets the browser read what came as a color. */
    const copied = async (name: string) => {
      await copyButton(name).click();
      const text = await page.evaluate(() => navigator.clipboard.readText());
      await settled(page);
      const rgb = await page.evaluate((color) => {
        if (!CSS.supports("color", color)) return null;
        const probe = document.body.appendChild(document.createElement("i"));
        probe.style.color = color;
        const read = getComputedStyle(probe)
          .color.match(/\d+(?:\.\d+)?/g)!
          .map(Number);
        probe.remove();
        return read;
      }, text);
      return { text, rgb };
    };
    const hex = async () => (await field("HEX").inputValue()).match(/[0-9a-f]{2}/gi)!.map((pair) => Number.parseInt(pair, 16));
    for (const [name, typed, text] of [
      ["RGB", "rgb(12, 30, 40)", "rgb(12, 30, 40)"],
      ["RGB", "12.5, 30, 40", "rgb(13, 30, 40)"],
      ["RGB", "rgb(100% 0% 0% / 50%)", "rgb(255, 0, 0)"],
      ["HSL", "hsl(217, 91%, 60%)", "hsl(217, 91%, 60%)"],
      ["HSL", "217.2deg 91.2% 59.8%", "hsl(217.2, 91.2%, 59.8%)"],
      ["HSL", "217.2, 91%, 60%", "hsl(217.2, 91%, 60%)"],
    ] as const) {
      await field(name).fill("");
      await field(name).pressSequentially(typed);
      expect(await field(name).inputValue(), typed).toBe(typed);
      expect(await field(name).getAttribute("aria-invalid"), typed).toBeNull();
      const made = await copied(name);
      expect(made.text, typed).toBe(text);
      // browsers round a color's channels their own way
      for (const [channel, value] of (await hex()).entries()) expect(Math.abs(made.rgb![channel]! - value), typed).toBeLessThanOrEqual(1);
    }
    for (const [name, typed] of [
      ["RGB", "255.6, 0, 0"],
      ["HSL", "100, 100.1%, 50%"],
    ] as const) {
      await field(name).fill(typed);
      expect(await field(name).getAttribute("aria-invalid"), typed).toBe("true");
      expect(await copyButton(name).isDisabled(), typed).toBe(true);
    }
    await field("HEX").fill("#12");
    expect(await copyButton("HEX").isDisabled()).toBe(true);
    await field("HEX").fill("3b82f6");
    expect((await copied("HEX")).text).toBe("#3b82f6");
  });
}, 60_000);

test("between the strength of a password and its chips stands the room between two chips", async () => {
  for (const width of [390, 1440])
    await visit({ viewport: { width, height: 900 }, hasTouch: width === 390 }, async (page) => {
      await open(page, "/de/password/");
      await settled(page);
      const measured = await page.evaluate(() => {
        const strength = document.querySelector(".k2-progress")!.getBoundingClientRect();
        const [first, second] = [...document.querySelectorAll(".k2-chip")].map((chip) => chip.getBoundingClientRect());
        // the chips follow the strength under it where the line is full, else beside it
        const below = first!.top >= strength.bottom;
        return { below, from: below ? first!.top - strength.bottom : first!.left - strength.right, between: second!.left - first!.right };
      });
      expect(measured.below, `${width}`).toBe(width === 390);
      expect(measured.between, `${width}`).toBeGreaterThan(0);
      expect(Math.abs(measured.from - measured.between), `${width}`).toBeLessThanOrEqual(0.5);
    });
}, 60_000);

test("a key pair is copied with its own buttons, the tabs underline their icon, and no word promises more", async () => {
  for (const width of [390, 1440])
    for (const locale of locales)
      await visit({ viewport: { width, height: 900 }, hasTouch: width === 390 }, async (page) => {
        await recordClipboard(page);
        await open(page, `/${locale}/encryption/`);
        const words = encryptionMessages.resolve([locale]).t;
        await page.getByRole("button", { name: words.tabAsymmetric }).click();
        // the underline is as wide as its tab, so the tab has to start where its icon starts
        await settled(page);
        const icons = await page.locator(".k2-tabs > .k2-tab").evaluateAll((tabs) =>
          tabs.map((tab) => {
            const icon = tab.querySelector(".ti")!;
            const box = icon.getBoundingClientRect();
            return {
              offset: box.left - tab.getBoundingClientRect().left,
              width: box.width,
              glyph: getComputedStyle(icon, "::before").content,
            };
          }),
        );
        expect(icons).toHaveLength(2);
        for (const icon of icons) {
          expect(icon.glyph).not.toBe("none");
          expect(icon.width).toBeGreaterThan(0);
          expect(Math.abs(icon.offset)).toBeLessThanOrEqual(0.5);
        }
        const copyPublic = page.getByRole("button", { name: words.copyPublicKey });
        const copyPrivate = page.getByRole("button", { name: words.copyPrivateKey });
        expect(await copyPrivate.isDisabled()).toBe(true);
        expect(await page.getByText(words.pressForResult).count()).toBe(1);
        expect(await page.locator('[data-k2-part="Pane"]').innerText()).not.toMatch(/\bsign|signatur|signier/i);
        await page.getByRole("button", { name: words.generateKeys }).click();
        const value = (label: string) => page.getByRole("textbox", { name: label }).inputValue();
        await page.waitForFunction(() => [...document.querySelectorAll("textarea")].some((area) => area.value.startsWith("S01:")));
        await settled(page);
        for (const button of [copyPublic, copyPrivate]) {
          await button.scrollIntoViewIfNeeded();
          const at = await button.evaluate((element) => {
            const area = element.closest(".k2-input")!.querySelector("textarea")!;
            const icon = element.querySelector(".ti")!.getBoundingClientRect();
            const box = element.getBoundingClientRect();
            const [x, y] = [box.left + box.width / 2, box.top + box.height / 2];
            const line = area.getBoundingClientRect().top + Number.parseFloat(getComputedStyle(area).lineHeight) / 2;
            return {
              off: icon.top + icon.height / 2 - line,
              // where a finger still reaches the button: 22 px from its middle, measured 1 px inside
              reaches: [
                [0, -21],
                [0, 21],
                [-21, 0],
                [21, 0],
              ].every(([dx, dy]) => element.contains(document.elementFromPoint(x + dx!, y + dy!))),
            };
          });
          expect(Math.abs(at.off)).toBeLessThanOrEqual(0.5);
          if (width === 390) expect(at.reaches).toBe(true);
        }
        for (const [button, label] of [
          [copyPublic, words.publicKeyLabel],
          [copyPrivate, words.privateKeyLabel],
        ] as const) {
          await button.click();
          expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(await value(label));
          await page
            .getByText(toolMessages.resolve([locale]).t.copied)
            .last()
            .waitFor();
        }
        const secret = await value(words.privateKeyLabel);
        const shown = await page.evaluate(() =>
          [...document.querySelectorAll("*")].flatMap((element) => [...element.attributes].map((attribute) => attribute.value)).join(" "),
        );
        expect(shown.includes(secret) || page.url().includes(secret)).toBe(false);
        // the copied keys open what they closed
        await page.getByRole("textbox", { name: words.payloadLabel }).fill("made up message");
        await page.getByRole("button", { name: words.encrypt, exact: true }).click();
        const result = page.locator('[data-k2-part="Facts"] .k2-fact-value');
        await result.waitFor();
        await page.getByRole("textbox", { name: words.payloadLabel }).fill((await result.innerText()).trim());
        await page.getByRole("button", { name: words.decrypt, exact: true }).click();
        await page.getByText("made up message").last().waitFor();
      });
}, 120_000);

test("an email link keeps @ and commas plain and opens as Markdown and as HTML", async () => {
  await visit({}, async (page) => {
    await open(page, "/en/mailto/");
    await page.locator('input[type="email"]').first().fill('"Berg, Anna" <a@example.com>, 100%+x@example.com');
    const values = page.locator('[data-k2-part="Facts"] .k2-fact-value');
    await values.first().waitFor();
    const [href, markdown, html] = (await values.allInnerTexts()) as [string, string, string];
    expect(href).toBe("mailto:a@example.com,100%25%2Bx@example.com");
    for (const form of [Bun.markdown.html(markdown), html]) {
      const link = await page.evaluate((source) => {
        const anchor = new DOMParser().parseFromString(source, "text/html").querySelector("a")!;
        return { href: anchor.getAttribute("href"), words: anchor.textContent };
      }, form);
      expect(link).toEqual({ href, words: "Email a@example.com, 100%+x@example.com" });
    }
  });
}, 60_000);

test("a QR code downloads as SVG, and an event with an unreadable start says so and makes none", async () => {
  await visit({}, async (page) => {
    await open(page, "/de/qr/");
    await page.getByLabel("Link oder Text").fill("https://example.org/kontakt");
    const download = page.waitForEvent("download");
    const svg = page.getByRole("button", { name: "SVG herunterladen" }).first();
    await svg.click();
    expect((await download).suggestedFilename()).toMatch(/\.svg$/);
    await page.getByRole("combobox", { name: "Inhaltstyp" }).click();
    await page.getByRole("option", { name: "Kalendertermin" }).click();
    await page.getByLabel("Termintitel").fill("Wartung");
    await page.getByLabel(/^Beginn/).fill("morgen früh");
    await page.getByText("Datum und Uhrzeit, z. B. 15.06.2026 14:30").first().waitFor();
    expect(await svg.isDisabled()).toBe(true);
    await page.getByLabel(/^Beginn/).fill("15.06.2026 14:30");
    await page.waitForFunction(() => !document.body.textContent?.includes("Datum und Uhrzeit, z. B."));
    expect(await svg.isDisabled()).toBe(false);
    await page.getByLabel(/^Ende/).fill("15.06.2026 10:00");
    await page.getByText("Das Ende liegt vor dem Beginn").first().waitFor();
    expect(await svg.isDisabled()).toBe(true);
    await page.getByRole("button", { name: "Im Kalender wählen" }).first().click();
    await page.getByRole("grid").first().waitFor();
    // the time of the moment is part of the picker (hour and minute as spinbuttons)
    expect(await visibleCount(page.getByRole("spinbutton"))).toBeGreaterThanOrEqual(2);
  });
}, 60_000);

test("a Wi-Fi password stands masked in the QR content", async () => {
  await visit({}, async (page) => {
    await open(page, "/de/qr/");
    await page.getByRole("combobox", { name: "Inhaltstyp" }).click();
    await page.getByRole("option", { name: "WLAN-Netzwerk" }).click();
    await page.getByRole("textbox", { name: /^Netzwerkname/ }).fill("Werkstatt");
    await page
      .getByLabel(/^Passwort/)
      .first()
      .fill("geheim-4711");
    await page.waitForFunction(() => document.querySelector('[data-k2-part="Facts"]')?.textContent?.includes("Werkstatt"));
    const shown = (await page.locator('[data-k2-part="Facts"]').first().textContent()) ?? "";
    expect(shown).toContain("••••••••");
    expect(shown).not.toContain("geheim-4711");
  });
}, 60_000);

/** Each tool with something in it, in German, so a test and a picture see it as a person does. */
const inUse: Record<string, (page: Page) => Promise<void>> = {
  mailto: async (page) => {
    await page.getByLabel("An", { exact: true }).fill("empfang@example.com");
    await page.getByRole("combobox", { name: /^CC/ }).fill("team@example.com");
    await page.getByRole("combobox", { name: /^CC/ }).press("Enter");
    await page.getByLabel(/^Betreff/).fill("Grüße aus der Werkstatt 🌱");
    await page.getByLabel(/^Nachricht/).fill("Hallo,\nder Termin passt.");
    await page.getByText("Mailto-Link", { exact: true }).waitFor();
  },
  encoding: async (page) => {
    await page.getByLabel("Eingabetext").fill("Grüße aus der Werkstatt 🌱");
    await page.getByText("Base64-Ausgabe").waitFor();
  },
  lorem: async (page) => {
    await page.locator('[data-k2-part="Prose"] p').first().waitFor();
  },
  uuid: async (page) => {
    const slider = page.getByRole("slider");
    await slider.focus();
    await slider.press("PageUp");
    await page.locator('[data-k2-part="Facts"]').first().waitFor();
  },
  password: async (page) => {
    await page.getByRole("button", { name: "Passwort neu generieren" }).click();
    await page.getByRole("button", { name: "Passwort neu generieren" }).click();
    await page.getByText("Zuvor erzeugt").waitFor();
  },
  encryption: async (page) => {
    await page.getByLabel("Inhalt").fill("Grüße aus der Werkstatt 🌱");
    await page.getByLabel("Schlüssel / Passwort").fill("erfundenes-kennwort");
    await page.getByRole("button", { name: "Verschlüsseln", exact: true }).click();
    await page.locator('[data-k2-part="Facts"]').waitFor();
  },
  hash: async (page) => {
    await page.getByPlaceholder("Text für die Prüfsumme...").fill("Grüße aus der Werkstatt 🌱");
    await page.getByText("Nicht kryptografisch").waitFor();
  },
};

/**
 * Where the parts of a page in use start and end. Headings, fields and values start on one edge, and the fields end
 * on one edge. A part that reaches out of the window, or cuts its own words off, is named.
 */
const edges = (page: Page) =>
  page.evaluate(() => {
    const all = (selector: string) => [...document.querySelectorAll(selector)].filter((element) => element.getClientRects().length > 0);
    const section = '[data-k2-part="Section"]';
    const inside = (element: Element) => {
      const box = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return { left: box.left + parseFloat(style.paddingLeft), right: box.right - parseFloat(style.paddingRight) };
    };
    const fields: { left: number; right: number }[] = all(
      `${section} :is([data-k2-part="Input"], [data-k2-part="TagsInput"], [data-k2-part="Slider"])`,
    ).map((element) => element.getBoundingClientRect());
    // fields beside each other count as one: from where the first starts to where the last ends
    for (const row of all('[data-k2-part="Field.Row"]')) {
      const boxes = [...row.querySelectorAll('[data-k2-part="Field"]')].map(inside);
      fields.push({ left: Math.min(...boxes.map((box) => box.left)), right: Math.max(...boxes.map((box) => box.right)) });
    }
    const words = all(`${section} :is(h2, .k2-facts dt, .k2-prose p)`).map((element) => element.getBoundingClientRect());
    const round = (value: number) => Math.round(value);
    return {
      starts: [...new Set([...fields, ...words].map((box) => round(box.left)))],
      ends: [...new Set(fields.map((box) => round(box.right)))],
      cut: all(`${section} *`)
        .filter((element) => {
          const box = element.getBoundingClientRect();
          const clips = getComputedStyle(element).overflowX !== "visible" && !element.matches("input, textarea, .k2-hidden-text");
          return (
            box.right > innerWidth + 0.5 ||
            box.left < -0.5 ||
            (clips && element.clientWidth > 1 && element.scrollWidth > element.clientWidth + 1)
          );
        })
        .map((element) => element.outerHTML.slice(0, 120)),
    };
  });

const aligned = async (page: Page, where: string) => {
  await settled(page);
  const { starts, ends, cut } = await edges(page);
  expect(starts, where).toHaveLength(1);
  expect(ends.length, where).toBeLessThanOrEqual(1);
  expect(cut, where).toEqual([]);
  expect((await measureV2Layout(page)).problems, where).toEqual([]);
};

const asymmetric = async (page: Page) => {
  await page.getByRole("button", { name: "Asymmetrisch" }).click();
  await page.getByRole("button", { name: "Schlüssel generieren" }).click();
  await page.getByLabel("Inhalt").fill("Grüße 🌱");
  await page.getByRole("button", { name: "Verschlüsseln", exact: true }).click();
  await page.getByText("Geheimtext", { exact: true }).waitFor();
};

test("in use, the fields of a tool start and end on the same edges and nothing is cut off", async () => {
  for (const width of [1440, 390])
    for (const [id, use] of Object.entries(inUse))
      await visit({ viewport: { width, height: 900 } }, async (page) => {
        await open(page, `/de/${id}/`);
        await use(page);
        await aligned(page, `${id} ${width}`);
        if (id === "encoding") {
          // very long text without a place to break it
          await page.getByLabel("Eingabetext").fill("Grüße🌱".repeat(2000));
          await aligned(page, `${id} with very long text ${width}`);
          await page.getByRole("radio", { name: "Dekodieren" }).check();
          await page.getByLabel("Base64-Eingabe").fill(btoa("erste Zeile\nzweite Zeile"));
          // a text of two lines reads as two lines
          expect(await page.locator('[data-k2-part="Facts"] .k2-fact-value').innerText()).toBe("erste Zeile\nzweite Zeile");
        }
        if (id !== "encryption") return;
        await asymmetric(page);
        await aligned(page, `${id} with a key pair ${width}`);
        await page.getByRole("button", { name: "Entschlüsseln", exact: true }).click();
        await page.getByText("Das ist kein Text").waitFor();
        await aligned(page, `${id} with an error ${width}`);
      });
}, 180_000);

test("no address, password or text of a tool is in an address, a request, stored data or a delivered page", async () => {
  await visit({}, async (page, seen) => {
    const values = ["kodiert-5101", "empfang-5201@example.com", "betreff-5202", "klartext-5301", "schluessel-5302", "summe-5401"];
    const noTrace = async () => {
      const left = await stored(page);
      for (const value of values)
        for (const form of [value, encodeURIComponent(value)]) {
          expect(left).not.toContain(form);
          expect(seen.join("\n")).not.toContain(form);
        }
    };
    const facts = () => page.locator('[data-k2-part="Facts"] .k2-fact-value').allTextContents();

    await open(page, "/de/encoding/");
    await page.getByLabel("Eingabetext").fill("kodiert-5101");
    values.push((await facts())[0]!);
    await noTrace();

    await open(page, "/de/mailto/");
    await page.getByLabel("An", { exact: true }).fill("empfang-5201@example.com");
    await page.getByLabel(/^Betreff/).fill("betreff-5202");
    // the link holds them, because it is an address itself; the address of the page does not
    await page.getByRole("link", { name: "Im E-Mail-Programm öffnen" }).waitFor();
    expect(page.url()).toBe(`${origin}/de/mailto/`);
    await noTrace();

    await open(page, "/de/encryption/");
    await page.getByLabel("Inhalt").fill("klartext-5301");
    await page.getByLabel("Schlüssel / Passwort").fill("schluessel-5302");
    await page.getByRole("button", { name: "Verschlüsseln", exact: true }).click();
    await page.getByText("Geheimtext", { exact: true }).waitFor();
    values.push((await facts())[0]!);
    await asymmetric(page);
    values.push((await page.getByLabel("Privater Schlüssel").inputValue()).slice(4, 200));
    await noTrace();

    await open(page, "/de/hash/");
    await page.getByPlaceholder("Text für die Prüfsumme...").fill("summe-5401");
    await page.getByText("Nicht kryptografisch").waitFor();
    values.push((await facts())[0]!);
    await noTrace();

    for (const [id, use] of [
      ["uuid", inUse.uuid!],
      ["password", inUse.password!],
    ] as const) {
      await open(page, `/de/${id}/`);
      await use(page);
      values.push(...(await facts()).filter((value) => value.length > 10));
      await noTrace();
    }
    await open(page, "/de/lorem/");
    await inUse.lorem!(page);
    values.push((await page.locator('[data-k2-part="Prose"] p').first().textContent())!.slice(0, 60));
    await noTrace();

    for (const file of new Bun.Glob("**/*.{html,js}").scanSync(site)) {
      const text = await Bun.file(join(site, file)).text();
      expect(
        values.filter((value) => text.includes(value)),
        file,
      ).toEqual([]);
    }
  });
}, 90_000);

test("keys and passwords are not saved by the browser and are gone when a person leaves the page", async () => {
  await visit({}, async (page) => {
    const leave = () => page.evaluate(() => dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
    const empty = async (label: string) => expect(await page.getByLabel(label).inputValue(), label).toBe("");

    await open(page, "/de/password/");
    await inUse.password!(page);
    const shown = () => page.getByRole("group", { name: "Erstelltes Passwort" }).textContent();
    const before = await shown();
    await leave();
    await page.getByText("Zuvor erzeugt").waitFor({ state: "hidden" });
    expect(await shown()).not.toBe(before);
    await inUse.password!(page);
    await page.getByRole("link", { name: "UUID", exact: true }).click();
    await page.waitForURL(`${origin}/de/uuid/`);
    await page.goBack();
    await alive(page);
    expect(await page.getByText("Zuvor erzeugt").count()).toBe(0);

    await open(page, "/de/encryption/");
    await inUse.encryption!(page);
    const key = page.getByLabel("Schlüssel / Passwort");
    expect(await key.getAttribute("type")).toBe("password");
    expect(await key.getAttribute("autocomplete")).toBe("one-time-code");
    await leave();
    await empty("Inhalt");
    await empty("Schlüssel / Passwort");
    await page.getByText("Geheimtext", { exact: true }).waitFor({ state: "hidden" });
    await asymmetric(page);
    await page.getByRole("link", { name: "UUID", exact: true }).click();
    await page.waitForURL(`${origin}/de/uuid/`);
    await page.goBack();
    await alive(page);
    await page.getByRole("button", { name: "Asymmetrisch" }).click();
    for (const label of ["Öffentlicher Schlüssel", "Privater Schlüssel", "Inhalt"]) await empty(label);
  });
}, 90_000);

test("wrong input is said at its field, and the keyboard alone encrypts and decrypts", async () => {
  await visit({}, async (page) => {
    const invalid = (label: string | RegExp) => page.getByLabel(label).and(page.locator('[aria-invalid="true"]')).waitFor();
    await open(page, "/de/mailto/");
    await page.getByLabel("An", { exact: true }).fill("keine-adresse");
    await page.keyboard.press("Tab");
    await invalid("An");

    await open(page, "/de/encoding/");
    await page.getByRole("radio", { name: "Dekodieren" }).check();
    await page.getByLabel("Base64-Eingabe").fill("kein base64!");
    await invalid("Base64-Eingabe");
    await page.getByText("Das ist kein gültiges Base64.").waitFor();

    await open(page, "/de/encryption/");
    await page.getByLabel("Inhalt").focus();
    await page.keyboard.type("Grüße 🌱");
    await page.keyboard.press("Tab");
    await page.keyboard.type("erfunden");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Space");
    await invalid("Schlüssel / Passwort");
    await page.keyboard.press("Space");
    // past the switch stand "Decrypt" and "Encrypt"
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await page.getByText("Geheimtext", { exact: true }).waitFor();
    const made = (await page.locator('[data-k2-part="Facts"] .k2-fact-value').textContent())!;
    await page.getByLabel("Inhalt").fill(made);
    await page.getByLabel("Schlüssel / Passwort").fill("falsch");
    await page.getByRole("button", { name: "Entschlüsseln", exact: true }).press("Enter");
    await invalid("Schlüssel / Passwort");
    await page.getByLabel("Schlüssel / Passwort").fill("erfunden");
    await page.getByRole("button", { name: "Entschlüsseln", exact: true }).press("Enter");
    await page.getByText("Klartext", { exact: true }).waitFor();
    expect(await page.locator('[data-k2-part="Facts"] .k2-fact-value').textContent()).toBe("Grüße 🌱");
  });
}, 90_000);

test("without https a tool says what the browser does not do there", async () => {
  const context = await browser.newContext();
  try {
    await context.route("**/*", async (route) => {
      const response = await staticFile(site, new Request(route.request().url()));
      await route.fulfill({
        status: response.status,
        contentType: response.headers.get("content-type") ?? "text/html",
        body: Buffer.from(await response.arrayBuffer()),
      });
    });
    const page = await context.newPage();
    const errors = pageErrors(page);
    for (const [id, words] of [
      ["uuid", "Dieser Browser erzeugt UUIDs nur"],
      ["encryption", "Dieser Browser verschlüsselt nur"],
      ["hash", "Dieser Browser berechnet SHA-Prüfsummen nur"],
    ] as const) {
      await page.goto(`http://tools.example/de/${id}/`);
      await alive(page);
      await page.getByText(words).waitFor();
    }
    await page.getByPlaceholder("Text für die Prüfsumme...").fill("abc");
    await page.getByText("1a47e90b").waitFor();
    // no clipboard either: the copy button at a value says so
    await page.getByRole("button", { name: "Kopieren: FNV-1a" }).click();
    await page.getByText("Nicht kopiert").first().waitFor();
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);
