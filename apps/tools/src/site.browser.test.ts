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
import { siteMessages } from "./frame/messages";
import { type Locale, locales, pageHref, siteFor } from "./site";

const { tools } = await import("./tools");
const { startMeasurementServer } = await import("./tools/speedtest/test-server");

/** What the search has to find, from the list of tools, so a new tool needs no change here. */
const found = (locale: Locale, search: string) => findTools(search, siteFor(tools, locale).tools, (tool) => tool.words);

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
    await context.route("**/*", async (route) => {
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
    });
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

test("the keyboard opens the search on every page, walks its results and opens a tool", async () => {
  await visit({}, async (page) => {
    await open(page, "/de/color/");
    const dialog = page.getByRole("dialog", { name: "Werkzeuge suchen" });
    await page.keyboard.press(searchKeys);
    await dialog.getByRole("searchbox").waitFor();
    await page.keyboard.type("colors");
    await dialog.getByRole("option").filter({ hasText: "Farben" }).first().waitFor();
    expect(await visibleCount(dialog.getByRole("option"))).toBe(found("de", "colors").length);
    await dialog.getByRole("searchbox").fill("zzzz");
    await dialog.getByRole("button", { name: "Suche zurücksetzen" }).click();
    expect(await dialog.getByRole("searchbox").evaluate((field) => field === document.activeElement)).toBe(true);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await page.keyboard.press(searchKeys);
    await page.keyboard.type("wifi");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await page.waitForURL(`${origin}${pageHref("de", found("de", "wifi")[0]?.id)}`);
    await alive(page);
    await page.keyboard.press(searchKeys);
    await page.keyboard.type("palette");
    await page.keyboard.press("Enter");
    await page.waitForURL(`${origin}${pageHref("de", found("de", "palette")[0]?.id)}`);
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
    await search.fill("zzzz");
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
    await page.getByRole("dialog", { name: "Werkzeuge suchen" }).getByRole("searchbox").fill("wlan");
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
    await page.getByRole("dialog").getByRole("searchbox").fill(typed);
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
  const typed = ["geheim-4711", "Werkstatt-Netz", "#a1b2c3", "161, 178, 195", "suche-0815", "dialog-0816"];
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
    await page.getByRole("dialog").getByRole("searchbox").fill("dialog-0816");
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
