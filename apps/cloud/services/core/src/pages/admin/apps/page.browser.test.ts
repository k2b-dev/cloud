import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { measureV2Layout } from "@k2b/ui/v2/testing";
import type { Browser, Page } from "playwright";
import { launchBrowser, missedByFinger, settled } from "../../../../../../../../packages/ui/test/browser";
import { cutStatusWords, trailingLines } from "../head-rule.test-fixture";
import { adminAppsBrowserFixture } from "./AdminApps.browser-fixture";
import { FIXTURE_NOW } from "./AdminApps.fixture-data";

// The real AdminLayout, the v2 Apps screen and styles with fictional apps; no live services. Keys, domains and access
// are still the v1 parts inside the record (rebuilt next); their tests stay as they were.
let browser: Browser;
let fixture: Awaited<ReturnType<typeof adminAppsBrowserFixture>>;
let page: Page;
const open = async (query: string, width = 1440) => {
  await page.setViewportSize({ width, height: width < 600 ? 844 : 1000 });
  await page.goto(`${fixture.url}${query}`);
  await page.waitForSelector('body[data-ready="true"]');
  await settled(page);
};

beforeAll(async () => {
  fixture = await adminAppsBrowserFixture();
  browser = await launchBrowser();
}, 120_000);
/** A fresh page at the pinned time, in place of the one before. */
const newPage = async (options?: Parameters<Browser["newPage"]>[0]) => {
  if (page) await page.close();
  page = await browser.newPage(options);
  page.setDefaultTimeout(8000);
  await page.addInitScript((at) => {
    globalThis.Date = new Proxy(Date, {
      construct: (target, args) => Reflect.construct(target, args.length ? args : [at]),
      apply: (target) => new target(at).toString(),
      get: (target, key, receiver) => (key === "now" ? () => at : Reflect.get(target, key, receiver)),
    });
  }, FIXTURE_NOW);
};
beforeEach(async () => {
  fixture.reset();
  await newPage();
}, 20_000);
/** The list's row of one app: the table row around its name link. */
const row = (name: string) => page.locator("main tbody tr").filter({ has: page.getByRole("link", { name: new RegExp(`^${name}`) }) });
/** A fact of the open app: a row of the detail beside the list whose quiet second line is its label. */
const fact = (label: string) => page.locator('main [data-k2-part="Pane"][data-detail] dl > div').filter({ hasText: label });
const notice = (text: string | RegExp) => page.locator('main [data-k2-part="Notice"]').filter({ hasText: text });

/** The phone row of a route in the open app's routes, by its prefix. */
const detail390Row = (prefix: string) =>
  page
    .locator('main [data-k2-part="Pane"][data-detail] [data-k2-part="Row"]')
    .filter({ has: page.getByText(prefix, { exact: true }) })
    .innerText();

/** The rows of the open app's view beside the list. */
const detailRows = () => page.locator('main [data-k2-part="Pane"][data-detail] [data-k2-part="Row"]');

afterAll(async () => {
  await browser?.close();
  fixture?.close();
}, 20_000);

for (const kind of ["keys", "tokens", "domains"] as const) {
  test(`${kind}: a failed confirmation keeps its rows and the retry strip mounted until recovery`, async () => {
    for (const width of [1440, 390]) {
      fixture.reset();
      await open(kind === "domains" ? "?app=lager&view=domains" : "?app=mail&view=keys", width);
      if (kind === "tokens") await page.getByRole("button", { name: /Tokens für Host-Betrieb/ }).click();
      const list = page.getByRole("list", {
        name: kind === "domains" ? "Domains" : kind === "tokens" ? "Tokens für Host-Betrieb" : "Aktiv",
        exact: true,
      });
      await list.waitFor();
      const retained = await list.elementHandle();
      const names = await list.locator("[data-k2-part=Row]").allTextContents();
      const path =
        kind === "domains"
          ? "**/api/admin/apps/lager/domains"
          : kind === "keys"
            ? "**/api/admin/apps/mail/keys?*"
            : "**/api/admin/identity/workloads/mail/credentials?*";
      let reads = 0;
      let release = async () => {};
      let started = () => {};
      const requested = new Promise<void>((resolve) => {
        started = resolve;
      });
      await page.route(path, async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        reads += 1;
        if (reads === 1) return route.fulfill({ status: 503, json: { message: "unavailable" } });
        release = () => route.continue();
        started();
      });
      try {
        const name = kind === "domains" ? "bestand.example.de" : kind === "tokens" ? "host-override" : "produktion-2026-10";
        await page.getByRole("button", { name: `Aktionen für ${name}` }).click();
        await page.getByRole("menuitem", { name: kind === "domains" ? "Entfernen …" : "Widerrufen …" }).click();
        await page
          .getByRole("alertdialog")
          .getByRole("button", { name: kind === "domains" ? "Entfernen" : "Widerrufen" })
          .click();
        const strip = notice(
          kind === "domains"
            ? "Die Domains konnten nicht geladen werden."
            : kind === "keys"
              ? "Die Schlüssel konnten nicht geladen werden."
              : "Die Tokens konnten nicht geladen werden.",
        );
        await strip.waitFor();
        const stripElement = await strip.elementHandle();
        await settled(page);
        const height = (await strip.boundingBox())!.height;
        expect(await retained!.evaluate((element) => element.isConnected)).toBe(true);
        expect(await list.locator("[data-k2-part=Row]").allTextContents()).toEqual(names);
        const retry = strip.getByRole("button", { name: "Erneut versuchen" });
        await retry.focus();
        await retry.press("Enter");
        await requested;
        await retry.press("Enter");
        await settled(page);
        expect(await retry.isEnabled()).toBe(true);
        expect(await retry.evaluate((element) => element === document.activeElement)).toBe(true);
        expect(reads).toBe(2);
        expect((await strip.boundingBox())!.height).toBe(height);
        expect(await stripElement!.evaluate((element) => element.isConnected)).toBe(true);
        expect(await retained!.evaluate((element) => element.isConnected)).toBe(true);
        expect(await list.locator("[data-k2-part=Row]").allTextContents()).toEqual(names);
        expect(await page.locator("[data-k2-part=Failed]").count()).toBe(0);
        await release();
        release = async () => {};
        await strip.waitFor({ state: "detached" });
        expect(reads).toBe(2);
      } finally {
        await release();
        await page.unroute(path);
      }
    }
  }, 40_000);
}

// Four server pages, each rendered before its client script: in WebKit 5.4 s for the four on the test VM, since each
// workspace folds its heads before the first paint (#5921); main took 4.0 s of the default 5 s (2026-12-07, 10 runs).
test("keys and domains keep the SSR result, including read failures, without a hydration GET", async () => {
  const reads: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "GET" && /\/api\/admin\/(apps|identity\/workloads)\//.test(request.url())) reads.push(request.url());
  });
  for (const address of [
    "?app=grids&view=keys",
    "?app=grids&view=keys&state=keys-error",
    "?app=lager&view=domains",
    "?app=lager&view=domains&state=domains-error",
  ]) {
    await open(address);
    expect(await page.locator('[data-k2-part="Loading"]').count()).toBe(0);
  }
  expect(reads).toEqual([]);
}, 20_000);

test("domain confirmation refresh keeps the rows and their menu mounted", async () => {
  for (const width of [1440, 390]) {
    fixture.reset();
    await open("?app=lager&view=domains", width);
    const list = page.getByRole("list", { name: "Domains", exact: true });
    const retained = await list.elementHandle();
    const count = await list.locator("[data-k2-part=Row]").count();
    let release = async () => {};
    let started = () => {};
    const requested = new Promise<void>((resolve) => {
      started = resolve;
    });
    await page.route("**/api/admin/apps/lager/domains", (route) => {
      release = () => route.continue();
      started();
    });
    try {
      await page.getByRole("button", { name: "Aktionen für bestand.example.de" }).click();
      await page.getByRole("menuitem", { name: "Entfernen …" }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: "Entfernen" }).click();
      await requested;
      expect(await retained!.evaluate((element) => element.isConnected)).toBe(true);
      expect(await list.locator("[data-k2-part=Row]").count()).toBe(count);
      expect(await page.locator("[data-k2-part=Loading]").count()).toBe(0);
    } finally {
      await release();
      await page.unroute("**/api/admin/apps/lager/domains");
    }
    await list.waitFor();
  }
}, 30_000);

test("the list names every app with its state in words and its most important hint, and keeps the v2 rules", async () => {
  await open("");
  const names = await page
    .locator("main tbody tr")
    .evaluateAll((rows) => rows.map((row) => row.querySelector("a")?.textContent?.trim() ?? ""));
  expect(names.length).toBe(11);
  // The count leads; the 24-hour sums follow as figures. How many run is the State column's (maintainer, 05.12.).
  const status = await page.locator('main [data-k2-part="StatusRow"]').innerText();
  expect(status).toStartWith("11 Apps");
  expect(status).toContain("Anfragen in 24 Std.");
  expect(status).not.toContain("laufen nicht");
  expect(await row("Grids").innerText()).toContain("Gestört");
  expect(await row("Grids").innerText()).toContain("Fehlerquote 4,3% in 24 h · +2");
  for (const width of [1440, 1024, 390]) {
    await open("?app=grids", width);
    expect({ width, problems: (await measureV2Layout(page, { root: "main.k2-ui", skip: ".k2b-field" })).problems }).toEqual({
      width,
      problems: [],
    });
    expect(await page.locator('main [data-k2-part="Loading"]').count()).toBe(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    // the list's title row stays whole beside an open app, and on the phone without one
    if (width === 390) await open("", width);
    expect({ width, cut: await cutStatusWords(page) }).toEqual({ width, cut: [] });
  }
}, 40_000);

test("every hint has exactly one way out to its view", async () => {
  await open("?app=grids");
  expect(await page.locator('main [data-k2-part="Notice"]').count()).toBe(2);
  await page.locator("main").getByRole("link", { name: "Zustellungen ansehen" }).click();
  await page.waitForURL(/view=events/);
  await page.waitForSelector('body[data-ready="true"]');
  expect(new URL(page.url()).search).toBe("?app=grids&view=events");
  expect(await page.locator("main").getByRole("button", { name: "Erneut zustellen" }).count()).toBe(2);
}, 20_000);

test("the events of an app name a group only where it declares one", async () => {
  for (const width of [1440, 390]) {
    await open("?app=grids&view=events", width);
    const groups = page.locator("main").getByText(/ · Gruppe: /);
    expect(await groups.allInnerTexts()).toEqual([
      "grids.row.updated v1 · 1 Abonnent · Gruppe: grids.document-collection",
      "grids.row.deleted v1 · Keine Abonnenten · Gruppe: grids.document-collection",
    ]);
    await groups.first().scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect({ width, problems: (await measureV2Layout(page, { root: "main.k2-ui", skip: ".k2b-field" })).problems }).toEqual({
      width,
      problems: [],
    });
  }
}, 20_000);

test("an old link lands with a note that says where the page is now", async () => {
  await open("?moved=gateway");
  expect(await notice("ist jetzt hier").innerText()).toContain("„Systembeobachtung › Gateway › Apps“ ist jetzt hier.");
  await open("?moved=credentials");
  expect(await notice("Tokens für Host-Betrieb").count()).toBe(1);
}, 20_000);

test("only an app that is not running can leave the list; a failure keeps it and says so", async () => {
  await open("?app=mail");
  expect(await page.locator("main").innerText()).toContain("Du kannst diese App nur aus der Liste entfernen, solange sie gestoppt ist.");
  expect(await page.locator("main").getByRole("button", { name: "Entfernen", exact: true }).count()).toBe(0);

  // never started: the section says it in a sentence, the line "Zugriff" keeps its short words
  await open("?app=inventar");
  expect(await page.locator("main").innerText()).toContain("Du kannst diese App erst nach ihrem ersten Start aus der Liste entfernen.");
  expect(await fact("Zugriff").innerText()).toBe("Zugriff\nnach dem ersten Start");

  await open("?app=pulse&state=core-fail");
  await page.locator("main").getByRole("button", { name: "Entfernen", exact: true }).first().click();
  const dialog = page.getByRole("alertdialog");
  expect(await dialog.innerText()).toContain("Zugriff, Schlüssel und Abos bleiben.");
  await dialog.getByRole("button", { name: "Entfernen" }).click();
  await notice("Nicht entfernt.").waitFor();
  expect(await notice("Nicht entfernt.").innerText()).toContain("Nicht entfernt. Pulse steht weiter in der Liste.");
}, 20_000);

test("a provider that does not answer says so, and its values say they are unavailable", async () => {
  await open("?app=mail&state=provider");
  expect(await notice("Gateway antwortet gerade nicht.").count()).toBe(1);
  expect(await fact("Verkehr 24 h").innerText()).toContain("Nicht verfügbar");
}, 20_000);

test("routes keep the five windows and say which prefix the router sends elsewhere", async () => {
  await open("?app=spaces&view=routes");
  const windows = page.locator("main").getByRole("navigation", { name: "Zeitfenster" }).getByRole("link");
  expect(await windows.allInnerTexts()).toEqual(["1 h", "6 h", "24 h", "7 Tage", "30 Tage"]);
  expect(await windows.filter({ hasText: "24 h" }).getAttribute("aria-current")).toBe("true");
  expect(
    await page.locator('main [data-k2-part="Pane"][data-detail] tbody tr').filter({ hasText: "fehlt im Router" }).innerText(),
  ).toContain("/caldav");
  expect(await notice("/caldav erklärt Spaces, der Router leitet es an Dateien weiter.").count()).toBe(1);
  // the links out of the view end it and draw no line below
  for (const width of [1440, 390]) {
    await open("?app=grids&view=routes", width);
    expect({ width, trailing: await trailingLines(page) }).toEqual({ width, trailing: [] });
    // the window choice stands whole inside the open app's column, its first value on the text edge, never cut by it
    const detail = page.locator('main [data-k2-part="Pane"][data-detail]');
    const column = (await detail.boundingBox())!;
    const first = (await detail.getByRole("navigation", { name: "Zeitfenster" }).getByRole("link", { name: "1 h" }).boundingBox())!;
    expect({ width, inside: first.x >= column.x + 16 }).toEqual({ width, inside: true });
    // one provider: the column heads say what each figure is, with no sentence about where they come from above them
    expect(await detail.getByText(/Zahlen von|Routen aus der Registry/).count()).toBe(0);
  }
  // on the phone, without column heads, each figure carries its word
  expect(await detail390Row("/grids")).toContain("Anfragen 4.847 · Fehler 114");
}, 20_000);

test("a finger gets 44 × 44 px on every window of the routes, though the bar is the first part that scrolls", async () => {
  await newPage({ hasTouch: true });
  for (const width of [1440, 390]) {
    await open("?app=spaces&view=routes", width);
    const windows = page.locator("main").getByRole("navigation", { name: "Zeitfenster" }).getByRole("link");
    expect({ width, missed: await missedByFinger(windows) }).toEqual({ width, missed: [] });
  }
}, 20_000);

test("key states: a running app without a key starts with its environment, and its way out opens Create key", async () => {
  await open("");
  expect(await row("Dateien").innerText()).toContain("Startet noch mit Env");
  await open("?app=files");
  const hint = notice("Dateien holt Datenbank, Valkey und NATS aus der eigenen Env.");
  expect(await hint.getByRole("link", { name: "Umstellung (Fibel)" }).getAttribute("href")).toBe(
    "/docs/en/operations/app-keys#use-the-key-at-start",
  );
  expect(await fact("Schlüssel").first().innerText()).toContain("Kein Schlüssel · startet mit Env");
  expect(await hint.getByRole("link", { name: "Schlüssel erzeugen" }).getAttribute("href")).toBe(
    "/admin/apps?app=files&view=keys&create=1",
  );
}, 20_000);

test("key states: no valid key says so; rotation names the old key", async () => {
  await open("?app=notebooks");
  const hint = notice("Kein gültiger Schlüssel.");
  expect(await hint.getByRole("link", { name: "Neuen Schlüssel erzeugen" }).getAttribute("href")).toBe(
    "/admin/apps?app=notebooks&view=keys&create=1",
  );
  expect(await fact("Schlüssel").first().innerText()).toContain("kein gültiger Schlüssel");
  await open("?app=grids");
  expect(await fact("Schlüssel").first().innerText()).toContain("2 aktiv · Rotation läuft");
}, 20_000);

test("key states: a refused start leads the list and the app page, with one way out", async () => {
  await open("");
  expect(await row("Pulse").innerText()).toContain("Start abgelehnt · Schlüssel widerrufen · +1");
  await open("?app=pulse");
  const hint = notice("Pulse startet nicht.");
  expect(await hint.innerText()).toContain("Core hat den Schlüssel vor 3 Minuten beim Start abgelehnt, weil er widerrufen ist.");
  expect(await notice("Kein gültiger Schlüssel.").count()).toBe(0);
  expect(await hint.getByRole("link", { name: "Neuen Schlüssel erzeugen" }).getAttribute("href")).toBe(
    "/admin/apps?app=pulse&view=keys&create=1",
  );
  await open("?app=pulse&state=start-disabled");
  expect(await notice("Pulse startet nicht.").getByRole("link", { name: "Wieder aktivieren" }).getAttribute("href")).toBe(
    "/admin/apps?app=pulse&view=keys",
  );
  await open("?app=pulse&state=start-replaced");
  const replaced = notice("Ein gültiger Schlüssel existiert");
  expect(await replaced.getByRole("link", { name: "Schlüssel ansehen" }).getAttribute("href")).toBe("/admin/apps?app=pulse&view=keys");
  expect(await replaced.getByRole("link", { name: "Neuen Schlüssel erzeugen" }).count()).toBe(0);
}, 20_000);

test("at 1440 every view of the open app is a whole tab in its head, none cut or hidden", async () => {
  // Lager has all eight views (domains and keys included), the most an app can have
  await open("?app=lager", 1440);
  const detail = page.locator('main [data-k2-part="Pane"][data-detail]');
  const tabs = detail.getByRole("navigation", { name: "Lager" }).getByRole("link");
  expect(await tabs.allInnerTexts()).toEqual([
    "Übersicht",
    "Zugriff",
    "Schlüssel",
    "Domains",
    "Ereignisse",
    "Routen",
    "Laufzeit",
    "Fehler",
  ]);
  const pane = (await detail.boundingBox())!;
  for (const tab of await tabs.all()) {
    expect(await tab.isVisible()).toBe(true);
    const box = (await tab.boundingBox())!;
    // whole and inside the column, clear of its right edge
    expect({ tab: await tab.innerText(), inside: box.x >= pane.x && box.x + box.width <= pane.x + pane.width - 8 }).toEqual({
      tab: await tab.innerText(),
      inside: true,
    });
  }
  // no menu of further views: nothing had to hide
  expect(await detail.getByRole("button", { name: /^(Weitere|Mehr)/ }).count()).toBe(0);
});

test("domains: only an app with public pages has a Domains tab and fact", async () => {
  await open("?app=mail");
  expect(await fact("Domains").count()).toBe(0);
  expect(await page.locator("main").getByRole("link", { name: "Domains" }).count()).toBe(0);
  await open("?app=lager");
  expect(await fact("Domains").innerText()).toContain("lager.example.de +2 · 1 Problem");
  await open("?app=lager&state=domains-error");
  expect(await fact("Domains").innerText()).toContain("Nicht geladen");
}, 20_000);

test("a row opens its app beside the list; search, filter and tab stay in the address", async () => {
  await open("");
  await row("Grids").getByRole("link").first().click();
  await page.waitForURL(/app=grids/);
  await page.waitForSelector('body[data-ready="true"]');
  expect(new URL(page.url()).search).toBe("?app=grids");
  await page
    .locator("main")
    .getByRole("link", { name: /^Probleme/ })
    .click();
  await page.waitForURL(/filter=problems/);
  await page.waitForSelector('body[data-ready="true"]');
  expect(await page.locator("main tbody tr").count()).toBe(8);
  await page.getByRole("searchbox", { name: "App suchen" }).fill("dat");
  await page.getByRole("searchbox", { name: "App suchen" }).press("Enter");
  await page.waitForURL(/q=dat/);
  await page.waitForSelector('body[data-ready="true"]');
  expect(new URL(page.url()).search).toBe("?app=grids&q=dat&filter=problems");
  expect(await page.locator("main tbody tr").count()).toBe(1);
  await fact("Schlüssel").first().getByRole("link").click();
  await page.waitForURL(/view=keys/);
  expect(new URL(page.url()).search).toBe("?app=grids&view=keys&q=dat&filter=problems");
}, 30_000);

test("add app asks for the ID, refuses a wrong one in place, and opens the keys of a new app", async () => {
  await open("");
  await page.getByRole("button", { name: "App hinzufügen" }).click();
  const dialog = page.getByRole("dialog", { name: /hinzufügen/ });
  const id = dialog.getByRole("textbox");
  await id.fill("Core");
  expect(await dialog.getByRole("button", { name: "Weiter" }).isDisabled()).toBe(true);
  await id.fill("inventar-neu");
  await dialog.getByRole("button", { name: "Weiter" }).click();
  await page.waitForURL(/app=inventar-neu/);
  expect(new URL(page.url()).search).toBe("?app=inventar-neu&view=keys");
}, 20_000);

test("a search that finds nothing says so in place and leads back to every app", async () => {
  await open("?q=zzz");
  expect(await page.locator("main").innerText()).toContain("Keine App passt zur Suche oder zum Filter.");
  expect(await page.locator("main").getByRole("link", { name: "Alle Apps zeigen" }).getAttribute("href")).toBe("/admin/apps");
}, 20_000);

test("on a phone the list keeps name and state with the problem under the name, and the open app is its own page", async () => {
  await open("", 390);
  expect(await page.locator('main .k2-table-phone [data-k2-part="Row"]').filter({ hasText: "Pulse" }).innerText()).toContain(
    "Start abgelehnt",
  );
  await open("?app=mail&view=keys", 390);
  expect(await detailRows().filter({ hasText: "produktion-2026-10" }).isVisible()).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  // one way back: the × of the open app's name row (under its tabs) gives way to the way back to the list
  expect(await page.getByRole("link", { name: "Detail schließen", exact: true }).filter({ visible: true }).count()).toBe(0);
  expect((await measureV2Layout(page, { root: "main.k2-ui", skip: ".k2b-field" })).back).toEqual([]);
  await open("?app=mail&view=keys", 1440);
  expect(await page.getByRole("link", { name: "Detail schließen", exact: true }).filter({ visible: true }).count()).toBe(1);
}, 20_000);

test("keys: the private key shows once, and closing it unsaved asks first", async () => {
  await open("?app=mail&view=keys");
  expect(await detailRows().count()).toBe(1);
  await page.getByRole("button", { name: /Widerrufen \(1\)/ }).click();
  expect(await detailRows().count()).toBe(2);
  await page.getByRole("button", { name: "Tokens für Host-Betrieb", exact: true }).click();
  expect(await detailRows().filter({ hasText: "host-override" }).isVisible()).toBe(true);

  // The button turns on once the browser check finds Ed25519, which both test engines have; click waits for that.
  await page.getByRole("button", { name: "Schlüssel erzeugen" }).click();
  await page.getByRole("dialog", { name: "Schlüssel erzeugen" }).getByRole("button", { name: "Erzeugen" }).click();
  const once = page.getByRole("dialog", { name: "Privaten Schlüssel sichern" });
  await once.waitFor();
  expect(await once.innerText()).toContain("Nur jetzt sichtbar.");
  expect(await once.innerText()).toContain(
    "cloud-app-key-v1.66666666-6666-4666-8666-666666666666.mail.77777777-7777-4777-8777-777777777777.",
  );
  await once.getByRole("button", { name: "Fertig" }).click();
  const unsaved = page.getByRole("alertdialog", { name: "Schlüssel nicht gesichert" });
  await unsaved.waitFor();
  await unsaved.getByRole("button", { name: "Zurück zum Schlüssel" }).click();
  expect(await once.isVisible()).toBe(true);
}, 20_000);

test("keys: a key generation the engine refuses once still creates the key", async () => {
  // Playwright's WebKit on Linux refuses about one Ed25519 generateKey in a hundred with an OperationError (#2286).
  // Refuse the browser check and the first generation that way; a new pair must follow, not "no Ed25519" or a failure.
  await page.addInitScript(() => {
    const generateKey = crypto.subtle.generateKey.bind(crypto.subtle);
    let refusals = 2;
    crypto.subtle.generateKey = ((...args: Parameters<SubtleCrypto["generateKey"]>) =>
      refusals-- > 0
        ? Promise.reject(new DOMException("The operation failed for an operation-specific reason", "OperationError"))
        : generateKey(...args)) as SubtleCrypto["generateKey"];
  });
  await open("?app=mail&view=keys");
  await page.getByRole("button", { name: "Schlüssel erzeugen" }).click();
  await page.getByRole("dialog", { name: "Schlüssel erzeugen" }).getByRole("button", { name: "Erzeugen" }).click();
  const once = page.getByRole("dialog", { name: "Privaten Schlüssel sichern" });
  await once.waitFor();
  expect(await once.innerText()).toContain("Nur jetzt sichtbar.");
}, 20_000);

test("keys: revoking the only active key warns about the next start", async () => {
  await open("?app=mail&view=keys");
  await page.getByRole("button", { name: "Aktionen für produktion-2026-10" }).click();
  await page.getByRole("menuitem", { name: "Widerrufen …" }).click();
  const dialog = page.getByRole("alertdialog");
  await dialog.waitFor();
  expect(await dialog.innerText()).toContain("Einziger aktiver Schlüssel.");
}, 20_000);

test("keys: background access off says so and offers to turn it on; two active keys block creating a third", async () => {
  await open("?app=mail&view=keys&state=keys-off");
  expect(await notice("Hintergrundzugriff ist aus.").count()).toBe(1);
  expect(await page.getByRole("button", { name: "Wieder aktivieren" }).isVisible()).toBe(true);
  // the app's tokens belong to the same account, so they do not work either
  await page.getByRole("button", { name: "Tokens für Host-Betrieb", exact: true }).click();
  expect(await detailRows().filter({ hasText: "host-override" }).innerText()).toContain("Konto deaktiviert");
  await open("?app=grids&view=keys");
  expect(await page.getByText("Rotation läuft. Sobald keine Instanz mehr den alten Schlüssel nutzt, widerrufe ihn.").isVisible()).toBe(
    true,
  );
  expect(await page.getByRole("button", { name: "Schlüssel erzeugen" }).isDisabled()).toBe(true);
}, 20_000);

test("a failed SSR keys read waits for explicit retry, then opens the refused revoked key", async () => {
  const reads: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "GET" && request.url().includes("/api/admin/apps/pulse/keys")) reads.push(request.url());
  });
  await open("?app=pulse&view=keys&state=keys-late");
  const failed = page.locator("[data-k2-part=Failed]");
  await failed.waitFor();
  expect(reads).toHaveLength(0);
  await failed.getByRole("button", { name: "Erneut versuchen" }).click();
  const key = detailRows().filter({ hasText: "pulse-prod" });
  await key.waitFor();
  expect(await key.innerText()).toContain("Start abgelehnt vor 3 Minuten");
}, 20_000);

test("keys: a refused revocation says so above the keys, and a new token shows once until it is saved", async () => {
  await open("?app=mail&view=keys&state=revoke-fail");
  await page.getByRole("button", { name: "Aktionen für produktion-2026-10" }).click();
  await page.getByRole("menuitem", { name: "Widerrufen …" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Widerrufen" }).click();
  await notice("Nicht widerrufen.").waitFor();

  await page.getByRole("button", { name: /Tokens für Host-Betrieb/ }).click();
  await page.getByRole("button", { name: "Token erstellen" }).click();
  const dialog = page.getByRole("dialog", { name: "Token erstellen" });
  await dialog.getByRole("textbox", { name: /^Name/ }).fill("host-mail");
  await dialog.getByRole("button", { name: "Token erstellen" }).click();
  const once = page.getByRole("dialog", { name: /nur einmal angezeigt/ });
  await once.waitFor();
  expect(await once.innerText()).toContain("cloud-credential-v1.fixture.");
  // it stays until the person says the token is saved
  await page.keyboard.press("Escape");
  expect(await once.isVisible()).toBe(true);
  await once.getByRole("button", { name: "Token gespeichert" }).click();
  await once.waitFor({ state: "hidden" });
}, 20_000);

test("keys: the view keeps the v2 rules at desktop and phone width", async () => {
  for (const width of [1440, 390]) {
    await open("?app=grids&view=keys", width);
    // the tokens are the view's last part: folded or open, they draw no line below
    expect({ width, folded: await trailingLines(page) }).toEqual({ width, folded: [] });
    await page.getByRole("button", { name: /Tokens für Host-Betrieb/ }).click();
    expect({ width, problems: (await measureV2Layout(page, { root: "main.k2-ui", skip: ".k2b-field" })).problems }).toEqual({
      width,
      problems: [],
    });
    expect({ width, open: await trailingLines(page) }).toEqual({ width, open: [] });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }
}, 30_000);

/** A domain of the open app: the row whose first line is exactly its host. */
const domain = (host: string) =>
  page.locator('main [data-k2-part="Pane"][data-detail] [data-k2-part="Row"]').filter({ has: page.getByText(host, { exact: true }) });

test("domains: adding keeps the input on a conflict, an alias appears under its primary, and the primary can change", async () => {
  await open("?app=lager&view=domains");
  await page.getByRole("button", { name: "Domain hinzufügen" }).click();
  const dialog = page.getByRole("dialog", { name: "Domain hinzufügen" });
  await dialog.getByRole("textbox", { name: /^Domain/ }).fill("mail.example.de");
  await dialog.getByRole("button", { name: "Hinzufügen" }).click();
  await dialog.getByRole("alert").waitFor();
  expect(await dialog.getByRole("alert").innerText()).toContain("Diese Domain gehört schon zu einer App.");
  expect(await dialog.getByRole("textbox", { name: /^Domain/ }).inputValue()).toBe("mail.example.de");
  await dialog.getByRole("textbox", { name: /^Domain/ }).fill("lager");
  await dialog.getByRole("button", { name: "Hinzufügen" }).click();
  await dialog.getByRole("alert").getByText("Das ist kein gültiger Hostname.", { exact: false }).waitFor();
  await dialog.getByRole("textbox", { name: /^Domain/ }).fill("shop.example.de");
  await dialog.getByRole("button", { name: "Hinzufügen" }).click();
  await domain("shop.example.de").waitFor();
  expect(await domain("shop.example.de").innerText()).toContain("Erste Prüfung läuft …");

  await page.getByRole("button", { name: "Aktionen für www.lager.example.de" }).click();
  await page.getByRole("menuitem", { name: "Als Hauptdomain setzen" }).click();
  await domain("lager.example.de").getByText("Leitet mit 301 weiter auf www.lager.example.de").waitFor();
  expect(await domain("www.lager.example.de").innerText()).toContain("Hauptdomain");
}, 20_000);

test("domains: a domain others redirect to cannot be removed; removing another asks first", async () => {
  await open("?app=lager&view=domains");
  await page.getByRole("button", { name: "Aktionen für lager.example.de" }).click();
  const blocked = page.getByRole("menuitem", { name: /Entfernen/ });
  expect(await blocked.isDisabled()).toBe(true);
  expect(await blocked.innerText()).toContain("Andere Domains leiten hierher weiter");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Aktionen für bestand.example.de" }).click();
  await page.getByRole("menuitem", { name: "Entfernen …" }).click();
  const dialog = page.getByRole("alertdialog");
  expect(await dialog.innerText()).toContain("Lagerbestand antwortet danach nicht mehr unter bestand.example.de.");
  await dialog.getByRole("button", { name: "Entfernen" }).click();
  await domain("bestand.example.de").waitFor({ state: "detached" });
}, 20_000);

test("domains: a promotion that stops halfway says so and can be finished", async () => {
  await open("?app=lager&view=domains&state=domains-partial");
  await page.getByRole("button", { name: "Aktionen für www.lager.example.de" }).click();
  await page.getByRole("menuitem", { name: "Als Hauptdomain setzen" }).click();
  const alert = page.locator('main [data-k2-part="Notice"][data-tone="bad"]');
  await alert.getByText("Nur teilweise geändert.", { exact: false }).waitFor();
  await alert.getByRole("button", { name: "Änderung abschließen" }).click();
  await domain("lager.example.de").getByText("Leitet mit 301 weiter auf www.lager.example.de").waitFor();
  expect(await alert.count()).toBe(0);
}, 20_000);

test("domains: each domain shows its three checks, and the view keeps the v2 rules", async () => {
  for (const width of [1440, 390]) {
    await open("?app=lager&view=domains", width);
    // a domain whose checks passed says so once, quietly; only a failed step would carry a chip
    expect(await domain("lager.example.de").innerText()).toContain("Erreichbar");
    expect({ width, problems: (await measureV2Layout(page, { root: "main.k2-ui", skip: ".k2b-field" })).problems }).toEqual({
      width,
      problems: [],
    });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }
}, 30_000);
