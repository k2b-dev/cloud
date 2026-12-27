import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describeV2Page, measureV2Layout } from "@k2b/ui/v2/testing";
import tailwind from "bun-plugin-tailwind";
import type { Browser, Page } from "playwright";
import { launchBrowser, pageErrors, settled } from "../../../../../../packages/ui/test/browser";
import { weatherScreenFixtures } from "./weather-screen.fixture";
import { renderWeatherShell } from "./weather-shell.browser-fixture";

const provenance = {
  provider: "geoapify",
  attribution: { text: "Geoapify · OpenStreetMap", links: ["https://www.geoapify.com/", "https://www.openstreetmap.org/copyright"] },
  computedAt: "2026-10-20T12:00:00.000Z",
};
const place = { name: "Ulm", state: "Baden-Württemberg", lat: 48.4, lon: 10, country: "DE", provenance };
const screenshots = resolve(import.meta.dir, "../../../../../../.local/maps-weather/screenshots");
let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
let posted: unknown;
let deleted: string | undefined;
// read through a call: after `deleted = undefined` in a test, TypeScript would narrow the variable itself
const removed = () => deleted;
let searches = 0;
let searchFailure = false;
let settingsSaved: unknown;
// With CLOUD_WEATHER_SHOTS the screens stand in the real Cloud shell (rail, tinted page, Plex, Weather's colour), so the
// pictures can sit beside the mockup; the tests without pictures keep the bare page.
let shell: Awaited<ReturnType<typeof renderWeatherShell>> | undefined;
beforeAll(async () => {
  if (process.env.CLOUD_WEATHER_SHOTS) shell = await renderWeatherShell();
  const ui = resolve(import.meta.dir, "../../../../../../packages/ui");
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const built = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "weather-geo.browser-harness.tsx")],
    target: "browser",
    format: "esm",
    splitting: true,
    naming: { entry: "entry.js", chunk: "chunk-[hash].js" },
    plugins: [
      {
        name: "weather-geo-fixture",
        setup(builder) {
          builder.onResolve({ filter: /^@\/api\/client$/ }, () => ({ path: resolve(import.meta.dir, "../api/client.ts") }));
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
  if (!built.success) throw new AggregateError(built.logs, "Weather fixture build failed");
  const assets = new Map(await Promise.all(built.outputs.map(async (asset) => [basename(asset.path), await asset.arrayBuffer()] as const)));
  // Cloud's styles and the app's own stylesheets, as a Weather page loads them (its drawings, the phone's week, the admin screen)
  const sheets = await Promise.all(
    [resolve(import.meta.dir, "../../../../../../packages/cloud/src/styles/global.css"), resolve(import.meta.dir, "../styles/app.css")].map(
      (entry) => Bun.build({ entrypoints: [entry], plugins: [tailwind] }),
    ),
  );
  for (const sheet of sheets) if (!sheet.success) throw new AggregateError(sheet.logs, "Weather styles failed");
  // app.css brings the admin screen's admin.port.css through its @import
  const styles =
    (await Promise.all(sheets.map((sheet) => sheet.outputs[0]!.text()))).join("\n") +
    // in the shell, the app's colour reaches the v2 scope through Cloud's ink sheet, which this bundle of global.css
    // leaves out (its @import stands after @plugin there)
    (shell ? await Bun.file(resolve(import.meta.dir, "../../../../../../packages/cloud/src/styles/v2-app-ink.css")).text() : "");
  // the Tabler font, so the screenshots show the symbols
  const iconCssUrl = import.meta.resolve("@k2b/ui/icons/tabler.css");
  const iconCss = await Bun.file(fileURLToPath(iconCssUrl)).text();
  const fontAsset = iconCss.match(/url\((\.\/[^)"']+\.woff2(?:[?#][^)"']*)?)\)/)?.[1];
  if (!fontAsset) throw new Error("@k2b/ui Tabler preset does not reference a WOFF2 asset");
  const icons = { css: iconCss.replace(fontAsset, "/tabler-icons.woff2"), font: fileURLToPath(new URL(fontAsset, iconCssUrl)) };
  await mkdir(screenshots, { recursive: true });
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/styles.css") return new Response(styles, { headers: { "Content-Type": "text/css" } });
      if (url.pathname === "/tabler-icons.css") return new Response(icons.css, { headers: { "Content-Type": "text/css" } });
      if (url.pathname === "/tabler-icons.woff2") return new Response(Bun.file(icons.font));
      if (url.pathname === "/api/weather/geo/search") {
        searches++;
        return searchFailure
          ? Response.json({ code: "GEO_BUDGET_EXHAUSTED", message: "Heute aufgebraucht, ab 23.10.2026 wieder." }, { status: 429 })
          : Response.json([place]);
      }
      if (url.pathname.startsWith("/api/weather/locations/") && request.method === "DELETE") {
        deleted = url.pathname.split("/").at(-1);
        return new Response(null, { status: 204 });
      }
      if (url.pathname === "/api/weather/admin/settings" && request.method === "PUT") {
        settingsSaved = await request.json();
        return Response.json({ ok: true });
      }
      if (url.pathname === "/api/weather/locations" && request.method === "POST") {
        posted = await request.json();
        return Response.json({ id: "abc123" }, { status: 201 });
      }
      const asset = assets.get(url.pathname.slice(1));
      if (asset) return new Response(asset, { headers: { "Content-Type": "application/javascript" } });
      // the shell's fonts (onest.css) and logo; its other assets are not part of these pictures
      if (url.pathname.startsWith("/ui/")) return new Response(Bun.file(resolve(ui, "dist", url.pathname.slice(4))));
      if (url.pathname === "/branding/logo") return new Response(Bun.file(resolve(ui, "../cloud/public/logo.svg")));
      if (/\.[a-z0-9]+$/.test(url.pathname)) return new Response(null, { status: 404 });
      const fixture = weatherScreenFixtures[url.searchParams.get("screen") ?? ""];
      if (shell && fixture) {
        const title = [
          { title: "Start", href: "/" },
          { title: "Wetter", href: "/app/weather" },
        ];
        const page = await shell.page(
          `/app/weather/${fixture.open?.id ?? ""}`,
          fixture.open ? [...title, { title: fixture.open.name }] : title,
        );
        return new Response(
          page
            .replace(
              "</head>",
              '<link rel="stylesheet" href="/ui/onest.css"><link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/tabler-icons.css"></head>',
            )
            .replace(
              "</body>",
              '<script id="cloud-shell-data" type="application/json">{"cloudOrigin":"https://cloud.example.org"}</script><script type="module" src="/entry.js"></script></body>',
            ),
          { headers: { "Content-Type": "text/html" } },
        );
      }
      return new Response(
        `<!doctype html><html lang="de" class="${url.searchParams.has("dark") ? "dark" : "light"}"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/tabler-icons.css"></head><body class="k2b-ui" style="margin:0;height:100vh"><script id="cloud-shell-data" type="application/json">{"cloudOrigin":"https://cloud.example.org"}</script><div id="app" class="k2-ui" data-k2-host-navigation style="display:flex;height:100%"></div><script type="module" src="/entry.js"></script></body></html>`,
        { headers: { "Content-Type": "text/html" } },
      );
    },
  });
  browser = await launchBrowser();
}, 60_000);
afterAll(async () => {
  shell?.restore();
  await browser?.close();
  await server?.stop(true);
});

// The radar picture comes from the DWD. A `goto` waits for `load`, so a radar request that the internet leaves open
// held a test until its timeout, and Bun's timeout cleanup then killed the shared browser (#4458). Every page answers
// it with a picture of its own; its frame keeps its shape whatever the picture's size.
const radar = "https://www.dwd.de/DWD/wetter/radar/radfilm_brd_akt.gif";
const picture = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
/** The addresses beyond the test server that pages asked for, and those a page answered itself. */
const outside: string[] = [];
const answered = new Set<string>();
const openPage = async (options?: Parameters<Browser["newPage"]>[0]): Promise<Page> => {
  const page = await browser.newPage(options);
  page.on("request", (request) => {
    const { protocol, hostname } = new URL(request.url());
    if (/^https?:$/.test(protocol) && hostname !== "127.0.0.1" && hostname !== "localhost") outside.push(request.url());
  });
  await page.route(radar, (route) => {
    answered.add(route.request().url());
    return route.fulfill({ contentType: "image/gif", body: picture });
  });
  return page;
};

test("the screens ask nothing beyond the test server that the test does not answer itself", async () => {
  outside.length = 0;
  answered.clear();
  const page = await openPage({ viewport: { width: 1440, height: 900 } });
  try {
    for (const name of Object.keys(weatherScreenFixtures)) await page.goto(`${server.url.href}?screen=${name}`);
    expect(outside).toContain(radar);
    expect(outside.filter((url) => !answered.has(url))).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

for (const width of [1440, 390])
  test(`the administrator's settings link the place search and save a change with the floating bar at ${width}px`, async () => {
    const phone = width < 600;
    const page = await openPage({ viewport: { width, height: phone ? 844 : 900 }, isMobile: phone, hasTouch: phone });
    try {
      const errors = pageErrors(page);
      settingsSaved = undefined;
      await page.goto(`${server.url.href}?settings`);
      await settled(page);
      expect(await page.getByRole("link", { name: "Ortssuche einrichten", exact: true }).getAttribute("href")).toBe("/admin/base/places");
      const layout = await measureV2Layout(page, { root: "[data-k2-workspace]" });
      expect({ width, problems: layout.problems }).toEqual({ width, problems: [] });
      // nothing changed: no bar; a change brings it with the count, and Save sends only the changed value, as a number
      expect(await page.getByRole("button", { name: "Speichern", exact: true }).count()).toBe(0);
      await page.getByRole("spinbutton", { name: "Vorhersage wiederverwenden" }).fill("15");
      await page.getByRole("button", { name: "Speichern", exact: true }).click();
      await page.getByRole("button", { name: "Speichern", exact: true }).waitFor({ state: "detached" });
      expect(settingsSaved).toEqual({ "weather.cache_minutes": 15 });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

test("a stored value the app cannot read says so, and saving it replaces it explicitly", async () => {
  const page = await openPage({ viewport: { width: 1440, height: 900 } });
  try {
    settingsSaved = undefined;
    await page.goto(`${server.url.href}?settings&unreadable`);
    await settled(page);
    await page.getByText("Der gespeicherte Wert ist hier nicht lesbar. Speichern ersetzt ihn.").waitFor();
    await page.getByRole("textbox", { name: "Längengrad" }).fill("9.987608");
    await page.getByRole("button", { name: "Speichern", exact: true }).click();
    await page.getByRole("button", { name: "Speichern", exact: true }).waitFor({ state: "detached" });
    expect(settingsSaved).toEqual({ updates: { "weather.default_lon": "9.987608" }, replaceUnreadable: ["weather.default_lon"] });
  } finally {
    await page.close();
  }
});

for (const width of [390, 768, 1440])
  for (const dark of [false, true])
    test(`Weather city search names its sources and saves the chosen city at ${width}px in ${dark ? "dark" : "light"}`, async () => {
      const page = await openPage({ viewport: { width, height: 1000 } });
      try {
        posted = undefined;
        searches = 0;
        searchFailure = false;
        await page.goto(`${server.url.href}${dark ? "?dark" : ""}`);
        // the head's primary on wide screens, the floating main action on the phone: both say "Ort hinzufügen"
        await page.getByRole("button", { name: "Ort hinzufügen", exact: true }).filter({ visible: true }).first().click();
        const dialog = page.getByRole("dialog");
        const input = dialog.getByRole("combobox");
        await input.fill("Ul");
        await page.waitForTimeout(400);
        expect(searches).toBe(0);
        await input.fill("Ulm");
        await page.getByRole("option", { name: /Ulm/ }).waitFor();
        for (const [name, href] of [
          ["Geoapify", "https://www.geoapify.com/"],
          ["OpenStreetMap", "https://www.openstreetmap.org/copyright"],
        ] as const) {
          const link = dialog.getByRole("link", { name, exact: true });
          expect(await link.getAttribute("href")).toBe(href);
          // on the phone the sheet's body scrolls: the link is read where a person sees it, after the sheet came to rest
          // (WebKit sampled it below the viewport, at y 1414 of 1000, where nothing is "at" a point, #4444)
          await link.scrollIntoViewIfNeeded();
          await settled(page);
          expect(
            await link.evaluate((element) => {
              const box = element.getBoundingClientRect();
              return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)?.closest("a") === element;
            }),
          ).toBe(true);
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
        await page.screenshot({ path: resolve(screenshots, `city-suggestions-${dark ? "dark" : "light"}-${width}.png`) });
        const add = dialog.getByRole("button", { name: "Hinzufügen", exact: true });
        expect(await add.isDisabled()).toBe(true);
        await page.getByRole("option", { name: /Ulm/ }).click();
        await add.click();
        await page.waitForURL("**/app/weather/abc123");
        expect(posted).toEqual({ name: place.name, state: place.state, lat: place.lat, lon: place.lon, provenance });
      } finally {
        await page.close();
      }
      // the first page of a cold WebKit takes longer than the default 5 s (CI WebKit: 5.0 s timeout, the warm ones 2.6 s)
    }, 30_000);

test("Weather shows why the city search failed and closes without a save", async () => {
  const page = await openPage({ viewport: { width: 390, height: 844 } });
  try {
    posted = undefined;
    searchFailure = true;
    await page.goto(server.url.href);
    await page.getByRole("button", { name: "Ort hinzufügen", exact: true }).filter({ visible: true }).first().click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("combobox").fill("Ulm");
    await dialog.getByText("Heute aufgebraucht, ab 23.10.2026 wieder.").waitFor();
    // the first Escape closes the list of places, the second the dialog
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Erneut versuchen" }).waitFor({ state: "hidden" });
    await dialog.waitFor({ state: "visible" });
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    expect(posted).toBeUndefined();
  } finally {
    searchFailure = false;
    await page.close();
  }
});

// Every state of the screen at the three widths: no outline problem, no layout problem, no loader in the first picture.
// CLOUD_WEATHER_SHOTS=<dir> keeps a light screenshot of each.
for (const name of Object.keys(weatherScreenFixtures))
  test(`the weather screen "${name}" holds its v2 shape at 1440, 1024 and 390 px`, async () => {
    for (const width of [1440, 1024, 390]) {
      const page = await openPage({ viewport: { width, height: 900 } });
      try {
        const errors = pageErrors(page);
        await page.goto(`${server.url.href}?screen=${name}`);
        await page.locator('[data-k2-part="Workspace"]').waitFor();
        const loaders = await page.locator('[data-k2-part="Loading"], [aria-busy="true"]').count();
        const outline = await describeV2Page(page);
        // the screen is measured, not the shell around it
        const layout = await measureV2Layout(page, { root: shell ? "#root" : "#app" });
        if (process.env.CLOUD_WEATHER_SHOTS) {
          await page.screenshot({ path: resolve(process.env.CLOUD_WEATHER_SHOTS, `${name}-${width}.png`) });
          await Bun.write(
            resolve(process.env.CLOUD_WEATHER_SHOTS, `${name}-${width}.txt`),
            `${outline}\nelements ${await page.locator(shell ? "#root *" : "#app *").count()}\n${JSON.stringify(layout.problems)}`,
          );
        }
        expect({ width, errors, loaders, problems: outline.includes("Problems") ? outline : null, layout: layout.problems }).toEqual({
          width,
          errors: [],
          loaders: 0,
          problems: null,
          layout: [],
        });
      } finally {
        await page.close();
      }
    }
  }, 60_000);

// The week's and the hours' numbers stand in columns. Onest's own figures differ in width, so each cell asks for tabular
// ones, also where it takes a type role of its own on the phone.
for (const width of [1440, 390])
  test(`every number cell of the week and the hours sets equal figures at ${width} px`, async () => {
    const page = await openPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    try {
      await page.goto(`${server.url.href}?screen=record`);
      const forecast = weatherScreenFixtures.record!.weather!;
      // A fresh page owns its forecast and fonts. Ready means every fixture row is mounted and the real Onest faces
      // are loaded; a workspace marker alone does not establish that forecast readiness.
      await page.waitForFunction(
        ({ days, hours }) => document.querySelectorAll(".wxp-wk").length === days && document.querySelectorAll(".wxp-hr").length === hours,
        { days: forecast.daily.length, hours: forecast.hourly.length },
      );
      await page.addStyleTag({ url: "/ui/onest.css" });
      const fonts = await page.evaluate(async () => {
        const faces = await Promise.all(["400", "600"].map((weight) => document.fonts.load(`${weight} 14px Onest`, "18 %")));
        await document.fonts.ready;
        return faces.map((loaded) => loaded.length > 0 && loaded.every((face) => face.status === "loaded"));
      });
      expect(fonts).toEqual([true, true]);
      const cells = await page.locator(".wxp-wk > :is(.lo, .hi, .rn), .wxp-hr > :is(.tm, .dg, .rn)").evaluateAll((cells) => {
        // Insert every probe before reading any width. Alternating writes and reads forces a full page layout for
        // each number in WebKit, which exhausts the default 5 s on a cold page (#5911).
        const probes = cells.map((cell) => ({
          cell: `${cell.parentElement!.className} ${cell.className}`,
          figures: ["11 %", "88 %"].map((text) => {
            const probe = document.createElement("span");
            probe.style.cssText = "position:absolute;white-space:nowrap";
            probe.textContent = text;
            cell.append(probe);
            return probe;
          }),
        }));
        const measurements = probes.map(({ cell, figures }) => ({
          cell,
          difference: Math.abs(figures[0]!.getBoundingClientRect().width - figures[1]!.getBoundingClientRect().width),
        }));
        for (const { figures } of probes) for (const probe of figures) probe.remove();
        return measurements;
      });
      expect(cells.length).toBe(3 * (forecast.daily.length + forecast.hourly.length));
      expect(cells.filter((cell) => cell.difference > 0.1)).toEqual([]);
    } finally {
      await page.close();
    }
  });

// The deeds of an open place, through its menu: the wall display up to the new window, the Cloud ID to the clipboard,
// and removing it after the question. Both clipboard and window are recorded in the page, the same in every engine.
const recordDeeds = (page: Page) =>
  page.addInitScript(() => {
    const record = window as unknown as { opened: string[]; copied: unknown[] };
    record.opened = [];
    record.copied = [];
    window.open = ((url?: string | URL) => {
      record.opened.push(String(url));
      return null;
    }) as typeof window.open;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => void record.copied.push(text),
        write: async (items: ClipboardItem[]) => {
          for (const item of items) for (const type of item.types) record.copied.push(await (await item.getType(type)).text());
        },
      },
    });
  });
const recorded = (page: Page) =>
  page.evaluate(() => {
    const record = window as unknown as { opened: string[]; copied: string[] };
    return { opened: record.opened, copied: record.copied };
  });

test("the display dialog opens the wall display with the chosen size, theme and view", async () => {
  const page = await openPage({ viewport: { width: 1440, height: 900 } });
  try {
    await recordDeeds(page);
    await page.goto(`${server.url.href}?screen=record`);
    await page.getByRole("button", { name: "Weitere Optionen für den Ort" }).click();
    await page.getByRole("menuitem", { name: "Anzeige einrichten" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByText("Groß", { exact: true }).click();
    await dialog.getByText("Hell", { exact: true }).click();
    await dialog.getByText("Detailliert", { exact: true }).click();
    await dialog.getByRole("button", { name: "Anzeige öffnen" }).click();
    await dialog.waitFor({ state: "hidden" });
    const opened = (await recorded(page)).opened;
    expect(opened).toHaveLength(1);
    const url = new URL(opened[0]!, "https://cloud.example.org");
    expect({ lat: url.searchParams.get("lat"), lon: url.searchParams.get("lon") }).toEqual({ lat: "48.4", lon: "10" });
    expect({ zoom: url.searchParams.get("zoom"), theme: url.searchParams.get("theme"), detail: url.searchParams.get("detail") }).toEqual({
      zoom: "3",
      theme: "light",
      detail: "true",
    });
  } finally {
    await page.close();
  }
}, 30_000);

test("the Cloud ID of a place goes to the clipboard", async () => {
  const page = await openPage({ viewport: { width: 1440, height: 900 } });
  try {
    await recordDeeds(page);
    await page.goto(`${server.url.href}?screen=record`);
    await page.getByRole("button", { name: "Weitere Optionen für den Ort" }).click();
    await page.getByRole("menuitem", { name: "Cloud-ID kopieren" }).click();
    await page.waitForFunction(() => (window as unknown as { copied: unknown[] }).copied.length > 0);
    expect((await recorded(page)).copied.join("\n")).toContain("ulm001");
  } finally {
    await page.close();
  }
}, 30_000);

test("a place is removed only after the question, and the page goes back to the overview", async () => {
  const page = await openPage({ viewport: { width: 1440, height: 900 } });
  try {
    deleted = undefined;
    await page.goto(`${server.url.href}?screen=record`);
    await page.getByRole("button", { name: "Weitere Optionen für den Ort" }).click();
    await page.getByRole("menuitem", { name: "Ort entfernen" }).click();
    const question = page.getByRole("alertdialog").or(page.getByRole("dialog")).first();
    await question.getByText("Diesen Ort entfernen?").waitFor();
    expect(removed()).toBeUndefined();
    await question.getByRole("button", { name: "Ort entfernen" }).click();
    await page.waitForURL("**/app/weather");
    expect(removed()).toBe("ulm001");
  } finally {
    await page.close();
  }
}, 30_000);

test("a save that fails offline keeps the dialog open and says the place was not added", async () => {
  const page = await openPage({ viewport: { width: 1440, height: 900 } });
  try {
    posted = undefined;
    searchFailure = false;
    await page.route("**/api/weather/locations", (route) =>
      route.request().method() === "POST" ? route.abort("internetdisconnected") : route.continue(),
    );
    await page.goto(server.url.href);
    await page.getByRole("button", { name: "Ort hinzufügen", exact: true }).filter({ visible: true }).first().click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("combobox").fill("Ulm");
    await page.getByRole("option", { name: /Ulm/ }).click();
    await dialog.getByRole("button", { name: "Hinzufügen", exact: true }).click();
    await dialog.getByText("Der Ort konnte nicht hinzugefügt werden").waitFor();
    expect(await dialog.isVisible()).toBe(true);
    expect(posted).toBeUndefined();
  } finally {
    await page.close();
  }
}, 30_000);

for (const width of [1440, 390])
  test(`a pending place save accepts one press and preserves the choice on failure at ${width}px`, async () => {
    const page = await openPage({ viewport: { width, height: 900 }, colorScheme: "light" });
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    let writes = 0;
    const shots = process.env.CLOUD_DATA_PATTERN_SHOTS;
    if (shots) await mkdir(shots, { recursive: true });
    await page.route("**/api/weather/locations", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      writes += 1;
      if (writes > 1) return route.continue();
      await hold;
      return route.fulfill({ status: 503, json: { message: "Dieser Ort konnte gerade nicht gespeichert werden." } });
    });
    try {
      searchFailure = false;
      await page.goto(server.url.href);
      await page.getByRole("button", { name: "Ort hinzufügen", exact: true }).filter({ visible: true }).first().click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("combobox").fill("Ulm");
      await page.getByRole("option", { name: /Ulm/ }).click();
      const add = dialog.getByRole("button", { name: "Hinzufügen", exact: true });
      await add.click();
      await dialog.locator("button[aria-busy=true]").waitFor();
      await add.dispatchEvent("click");
      expect(writes).toBe(1);
      if (shots) await page.screenshot({ path: resolve(shots, `weather-save-busy-light-${width}.png`) });
      release();
      await dialog.getByText("Dieser Ort konnte gerade nicht gespeichert werden.").waitFor();
      expect(await add.isDisabled()).toBe(false);
      expect(await dialog.getByRole("button", { name: "Erneut versuchen" }).count()).toBe(0);
      if (shots) await page.screenshot({ path: resolve(shots, `weather-save-failed-light-${width}.png`) });
      await add.click();
      await page.waitForURL("**/app/weather/abc123");
      expect(writes).toBe(2);
    } finally {
      release();
      await page.close();
    }
  }, 30_000);

test("two places of the same name read apart by their state in the sidebar", async () => {
  const page = await openPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.goto(`${server.url.href}?screen=record`);
    const nav = page.locator('[data-k2-part="Nav"]').first();
    await nav.getByRole("link", { name: /Neustadt, Hessen/ }).waitFor();
    await nav.getByRole("link", { name: /Neustadt, Sachsen/ }).waitFor();
    // a name that stands alone keeps its plain words
    expect(await nav.getByRole("link", { name: /^Ulm/ }).textContent()).not.toContain("Ulm,");
  } finally {
    await page.close();
  }
}, 30_000);

// The port of cloud-dev/wetter-ort-v2: no head over a place (its name is the content's first line), "Ort hinzufügen" at
// the top of the sidebar, and a place without a forecast keeps its name and menu, so it can still be removed.
test("a place has no head, adds from the sidebar, and keeps its menu without a forecast", async () => {
  const page = await openPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.goto(`${server.url.href}?screen=record`);
    await page.getByRole("heading", { name: "Ulm", level: 1 }).waitFor();
    // the head slot holds only the drawer's button
    expect(await page.locator('[data-k2-part="Workspace"] [data-slot="head"]:not([data-toggle-only])').count()).toBe(0);
    const nav = page.locator('[data-k2-part="Nav"]').first();
    expect(await nav.getByRole("button", { name: "Ort hinzufügen", exact: true }).count()).toBe(1);
    await page.goto(`${server.url.href}?screen=failed`);
    await page.getByRole("heading", { name: "Ulm", level: 1 }).waitFor();
    await page.getByText("Für diesen Ort sind derzeit keine Wetterdaten verfügbar.").waitFor();
    await page.getByRole("button", { name: "Weitere Optionen für den Ort" }).click();
    await page.getByRole("menuitem", { name: "Ort entfernen" }).waitFor();
  } finally {
    await page.close();
  }
}, 30_000);

// Weather v4 (review 27.11.: "das klebt hier oben", "zu sehr Wireframe-MVP"): the day has air above its warmest label
// and no label cut at the drawing's edge, its rain bars stay in the plot, the week stands on one scale in colour, the
// signs carry the colours of weather, and a missing week is one quiet line, not a hole.
for (const width of [1440, 390])
  test(`the day breathes, the week stands on one scale, and the signs carry their colours at ${width} px`, async () => {
    const page = await openPage({ viewport: { width, height: 900 } });
    try {
      for (const name of ["record", "worst"] as const) {
        await page.goto(`${server.url.href}?screen=${name}`);
        const canvas = page.locator('[data-k2-part="Canvas"]').first();
        await canvas.locator("svg:visible").waitFor();
        await settled(page);
        const day = await canvas.evaluate((frame) => {
          const box = frame.getBoundingClientRect();
          // the server sends the wide and the phone's day; the one this width shows is measured
          const drawing = [...frame.querySelectorAll(".wx-day-wide, .wx-day-phone")].find((one) => one.getClientRects().length > 0)!;
          const labels = [...drawing.querySelectorAll("span")]
            .filter((span) => span.textContent?.trim() && !span.querySelector("span"))
            .map((span) => span.getBoundingClientRect());
          const plot = drawing.querySelector("svg")!.getBoundingClientRect();
          const bars = [...drawing.querySelectorAll("svg rect")]
            .map((rect) => rect.getBoundingClientRect())
            .filter((rect) => rect.height < 40);
          const line = drawing.querySelector('svg path[style*="stroke"]')!;
          return {
            cut: labels.filter(
              (label) => label.top < box.top || label.bottom > box.bottom || label.left < box.left || label.right > box.right,
            ).length,
            barsInPlot: bars.every((bar) => bar.left >= plot.left - 0.5 && bar.right <= plot.right + 0.5),
            stroke: getComputedStyle(line).stroke,
          };
        });
        expect({ name, cut: day.cut, barsInPlot: day.barsInPlot }).toEqual({ name, cut: 0, barsInPlot: true });
        // the line takes the colour of its degrees, not the chart's one colour
        expect(day.stroke).toContain("url(");
      }
      // the record's week: seven bars on one scale, the coldest day starting at the scale's start
      await page.goto(`${server.url.href}?screen=record`);
      await settled(page);
      // the radar's legend speaks the page's language and draws all of the radar's colours, not one red bar
      const legend = page.getByRole("img", { name: "Legende der Niederschlagsintensität" });
      expect(await legend.textContent()).toBe("LeichtMäßigStarkExtrem");
      expect(await legend.locator("[data-wx-swatch]").count()).toBe(8);
      await page.getByText("Deutschland · DWD").waitFor({ state: "attached" });
      // the section names the week once
      expect(await page.locator('[aria-label="7-Tage-Vorhersage"]').count()).toBe(1);
      // the week shows once: one line per day on one scale, at every width
      const bars = page.locator('[data-k2-part="RangeBar"]:visible');
      expect(await bars.count()).toBe(7);
      // the coldest day (So. 29., -3,4°) starts at the scale's start; its words stand beside the bar, which says nothing
      expect(
        await bars.nth(3).evaluate((track) => track.querySelector("i")!.getBoundingClientRect().left - track.getBoundingClientRect().left),
      ).toBe(0);
      expect(await bars.nth(3).getAttribute("aria-hidden")).toBe("true");
      // the mockup's rows (cloud-dev/wetter-ort-v2): a day of 40 px and an hour of 36 px wide, 44 and 40 px on the phone
      const rows = await page.evaluate(() => ({
        day: [...document.querySelectorAll<HTMLElement>(".wx-day-wide, .wx-day-phone")]
          .filter((day) => day.getClientRects().length > 0)
          .map((day) => day.getBoundingClientRect().height),
        week: [...new Set([...document.querySelectorAll<HTMLElement>(".wxp-wk")].map((row) => row.getBoundingClientRect().height))],
        hours: [...new Set([...document.querySelectorAll<HTMLElement>(".wxp-hr")].map((row) => row.getBoundingClientRect().height))],
      }));
      expect(rows.day.length).toBe(1);
      expect({ week: rows.week, hours: rows.hours }).toEqual(width === 390 ? { week: [44], hours: [40] } : { week: [40], hours: [36] });
      // the phone (review 27.11., "busy and heavy"): a quieter day of about 160 px
      if (width === 390) expect(rows.day[0]!).toBeLessThanOrEqual(180);
      // a sunny day's sign is amber, a rainy one blue: data colours, not the text ink
      const colors = await page.evaluate(() => ({
        ink: getComputedStyle(document.querySelector(".wxp-week")!).color,
        signs: ["sun", "cloud-rain"].map(
          (name) => getComputedStyle(document.querySelector(`.wxp-week [data-k2-part="Icon"][data-name="${name}"]`)!).color,
        ),
        shown: document.querySelector(".wxp-week")!.getClientRects().length > 0,
      }));
      expect(colors.shown).toBe(true);
      expect(colors.signs[0]).not.toBe(colors.signs[1]);
      expect(colors.signs).not.toContain(colors.ink);
      // a place without a week: one quiet line in its section, no empty state's hole
      await page.goto(`${server.url.href}?screen=weekless`);
      const week = page.getByRole("region", { name: "7-Tage-Vorhersage" });
      await week.getByText("Keine Vorhersage").waitFor();
      // its head and one line (93 px); the empty state with its sign stood about 180 px high (v3)
      expect((await week.boundingBox())!.height).toBeLessThan(120);
    } finally {
      await page.close();
    }
  }, 30_000);

// Forced colours (review of #4451): the day's line, its rain and its dots draw in the text colour, and the radar's
// swatches keep an outline, so the drawing and the legend stay readable when the system takes the colours.
for (const width of [1440, 390])
  test(`in forced colours the day's line, rain and dots and the radar's swatches stay visible at ${width} px`, async () => {
    const page = await openPage({ viewport: { width, height: 900 } });
    try {
      await page.emulateMedia({ forcedColors: "active" });
      await page.goto(`${server.url.href}?screen=record`);
      await page.locator("svg:visible").first().waitFor();
      await settled(page);
      const seen = await page.evaluate(() => {
        const visible = (element: Element) => element.getClientRects().length > 0;
        const dots = [...document.querySelectorAll<HTMLElement>(".wx-dot")].filter(visible);
        const line = [...document.querySelectorAll<SVGElement>(".wx-line")].find(visible)!;
        const rain = [...document.querySelectorAll<SVGElement>(".wx-rain")].filter(visible);
        const swatches = [...document.querySelectorAll<HTMLElement>("[data-wx-swatch]")];
        // the system's text colour as this engine resolves it (WebKit emulates the media query but keeps the page's ink)
        const probe = document.body.appendChild(Object.assign(document.createElement("i"), { style: "color: CanvasText" }));
        const text = getComputedStyle(probe).color;
        probe.remove();
        return {
          dots: dots.length > 0 && dots.every((dot) => getComputedStyle(dot).backgroundColor === text),
          line: getComputedStyle(line).stroke === text,
          rain: rain.length > 0 && rain.every((bar) => getComputedStyle(bar).fill === text),
          swatches: swatches.length === 8 && swatches.every((swatch) => getComputedStyle(swatch).outlineStyle === "solid"),
        };
      });
      expect(seen).toEqual({ dots: true, line: true, rain: true, swatches: true });
    } finally {
      await page.close();
    }
  }, 30_000);
