import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { loadShellAssets, type ShellAssets } from "@k2b/cloud/ssr/shell-page.test-fixture";
import { describeV2Page, measureV2Layout, visibleCount } from "@k2b/ui/v2/testing";
import type { Browser, BrowserContext, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../../../../../../packages/ui/test/browser";
import { cloudShellSheets } from "../../../../../../../scripts/fixtures/cloud-shell-sheets";
import { FAKE_SECRET, fixtureClient, fixtureConnections, NORMAL } from "./oauth-fixture-data";

// OAuth on v2, from invented clients: the screen keeps the v2 layout rules at desktop, tablet and phone width with
// normal, worst-case and no data; a client opens beside the list, and every deed sends the contract it sent before,
// asks first where it cannot be taken back, and shows a secret only once (a fake). `CLOUD_OAUTH_V2_SHOTS=<dir>` also
// saves a light screenshot per view, data set and width.
const ui = resolve(import.meta.dir, "../../../../../../../packages/ui");
const origin = "https://cloud.example.test";
const shots = process.env.CLOUD_OAUTH_V2_SHOTS;
const API = "/api/oauth/admin/clients";

const buildHarness = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "OAuthScreen.browser-harness.tsx")],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-oauth-test",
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
  if (!build.success) throw new AggregateError(build.logs, "OAuth harness build failed");
  return build.outputs[0]!.text();
};

let browser: Browser;
let harness: string;
let assets: ShellAssets;
beforeAll(async () => {
  harness = await buildHarness();
  // the shell's own stylesheets, Plex fonts and icons, as the page loads them
  assets = await loadShellAssets(
    await cloudShellSheets({ id: "oauth", css: resolve(import.meta.dir, "../../styles/app.css") }, import.meta.dir),
  );
  if (shots) mkdirSync(shots, { recursive: true });
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const document = (state: string, swap = false, refreshed = false) =>
  `<!doctype html><html lang="de" class="light" data-state="${state}"><head><meta charset="utf-8">` +
  `<meta name="viewport" content="width=device-width, initial-scale=1">${assets.head}` +
  `<style>html,body{height:100%;margin:0}#root{position:fixed;inset:0;display:flex}</style></head>` +
  `<body class="k2b-ui k2-ui" data-k2-host-navigation${swap ? ' data-nav-shell="oauth" data-nav-scope="/admin/oauth"' : ""}>` +
  `<div id="root" data-nav-root>${refreshed ? "<h1>Aktualisierte Clients</h1>" : ""}</div><script src="/harness.js"></script></body></html>`;

type View = { width: number; height: number; touch: boolean };
const desktop: View = { width: 1440, height: 900, touch: false };
const tablet: View = { width: 1024, height: 800, touch: false };
const phone: View = { width: 390, height: 844, touch: true };

/** How the API answers: requests ("METHOD path") that fail, each only `times` often; `hold` keeps a create waiting. */
type Answers = { swap?: boolean; failures?: { request: string; times: number }[]; hold?: Promise<void> };

const open = async (view: View, address: string, state = "normal", answers: Answers = {}) => {
  const context: BrowserContext = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    deviceScaleFactor: 1,
    isMobile: view.touch,
    hasTouch: view.touch,
    reducedMotion: "reduce",
    colorScheme: "light",
  });
  const tab = await context.newPage();
  tab.setDefaultTimeout(10_000);
  const errors = pageErrors(tab);
  const calls: string[] = [];
  const bodies: unknown[] = [];
  const left = (answers.failures ?? []).map((failure) => ({ ...failure }));
  // nothing leaves the test origin
  await context.route("**", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort("blockedbyclient");
    if (url.pathname === "/admin/oauth")
      return route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: document(state, answers.swap, !route.request().isNavigationRequest()),
      });
    if (url.pathname === "/harness.js") return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: harness });
    if (await assets.serve(route, url)) return;
    const method = route.request().method();
    const request = `${method} ${url.pathname}`;
    if (url.pathname.startsWith(API)) {
      calls.push(request);
      bodies.push(method === "GET" || method === "DELETE" ? null : route.request().postDataJSON());
    }
    const failure = left.find((candidate) => candidate.request === request && candidate.times > 0);
    if (failure) {
      failure.times -= 1;
      return route.fulfill({ status: 503, json: { message: "Unavailable" } });
    }
    if (url.pathname === "/api/accounts/entities")
      return route.fulfill({
        json: {
          items: [
            { kind: "user", user: { id: "11111111-1111-4111-8111-000000000007", uid: "ada", displayName: "Ada Renz" } },
            { kind: "group", group: { id: "22222222-2222-4222-8222-000000000007", name: "betrieb" } },
          ],
        },
      });
    if (url.pathname.startsWith(API)) {
      // the list read again after a create: the clients and the new one, as the service returns them
      if (method === "GET" && url.pathname === API)
        return route.fulfill({
          json: {
            clients: [...NORMAL, fixtureClient(90, { name: "Wiki", clientId: "b84e1f27-3d6c-4a95-8e02-7c1f9a4d6b35" })],
            connections: fixtureConnections(NORMAL),
            pagination: { page: 1, per_page: 50, total: NORMAL.length + 1, total_pages: 1, has_next: false },
          },
        });
      if (method === "POST" && url.pathname === API) {
        await answers.hold;
        return route.fulfill({ json: { clientId: "b84e1f27-3d6c-4a95-8e02-7c1f9a4d6b35", clientSecret: FAKE_SECRET } });
      }
      if (url.pathname.endsWith("/regenerate-secret")) return route.fulfill({ json: { clientSecret: FAKE_SECRET } });
      return route.fulfill({ json: { message: "ok" } });
    }
    return route.fulfill({ status: 404, contentType: "text/html", body: "<!doctype html><title>elsewhere</title>" });
  });
  await tab.goto(`${origin}${address}`);
  await tab.waitForSelector('body[data-ready="true"]');
  await tab.evaluate(() => window.document.fonts.ready);
  await settled(tab);
  return { context, tab, errors, calls, bodies };
};

const shoot = async (tab: Page, name: string) => {
  if (shots) await tab.screenshot({ path: join(shots, `${name}.png`) });
};

/** Only the in-place response contains this heading. A document load would mount the original screen again. */
const refreshed = (tab: Page) => tab.getByRole("heading", { name: "Aktualisierte Clients" }).waitFor();

const GRAFANA = "00000000-0000-4000-8000-000000000002";
const PAPERLESS = "00000000-0000-4000-8000-000000000003";
const CLAUDE = "00000000-0000-4000-8000-000000000005";

describe("OAuth on v2", () => {
  const scrollClients = async (tab: Page) => {
    const first = tab.locator('[data-virtual-index="0"]:visible').first();
    await first.evaluate((el) => {
      for (let parent = el.parentElement; parent; parent = parent.parentElement) {
        if (parent.scrollHeight > parent.clientHeight && /^(auto|scroll)$/.test(getComputedStyle(parent).overflowY)) {
          parent.scrollTop = parent.scrollHeight;
          return;
        }
      }
      throw new Error("Missing scroll container");
    });
  };

  test("a denied client continuation hides the list and lets the administrator start again", async () => {
    const { tab, context, errors } = await open(desktop, "/admin/oauth", "worst");
    try {
      let reads = 0;
      await tab.route(`**${API}?**`, (route) => {
        if (++reads === 1) return route.fulfill({ status: 403 });
        return route.fulfill({
          json: {
            clients: NORMAL,
            connections: fixtureConnections(NORMAL),
            pagination: { page: 1, per_page: 50, total: NORMAL.length, total_pages: 1, has_next: false },
          },
        });
      });
      await scrollClients(tab);
      await tab.getByText("Die Clientliste ist nicht verfügbar.").waitFor();
      expect(await tab.locator("[data-virtual-index]").count()).toBe(0);
      expect(await tab.getByRole("button", { name: "Neuer Client" }).count()).toBe(0);
      await tab.getByRole("button", { name: "Erneut versuchen" }).click();
      await tab.getByText("Grafana", { exact: true }).filter({ visible: true }).first().waitFor();
      expect(reads).toBe(2);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60000);

  for (const view of [desktop, phone]) {
    test(`client continuation at ${view.width} px keeps search, retry, connections and the detail link`, async () => {
      const address = "/admin/oauth?search=Standort&page=2";
      const { tab, context, calls, errors } = await open(view, address, "worst");
      try {
        const requests: string[] = [];
        const last = fixtureClient(301, { name: "Standort Ende", scopes: ["openid", "offline_access"] });
        await tab.route(`**${API}?**`, (route) => {
          requests.push(new URL(route.request().url()).search);
          if (requests.length === 1) return route.fulfill({ status: 503 });
          return route.fulfill({
            json: {
              clients: [last],
              connections: {
                [last.clientId]: {
                  active: 8,
                  peopleCount: 1,
                  people: [{ name: "Mira Test" }],
                  perDay: Array(30).fill(0),
                  lastUsedAt: "2026-11-25T10:00:00Z",
                },
              },
              pagination: { page: 3, per_page: 50, total: 101, total_pages: 3, has_next: false },
            },
          });
        });
        expect(calls).toEqual([]);
        expect(await tab.getByRole("link", { name: "Nächste Seite" }).count()).toBe(0);
        await scrollClients(tab);
        await tab.getByRole("button", { name: "Erneut versuchen" }).click();
        const item = tab.locator('[data-virtual-index="50"]:visible').filter({ hasText: "Standort Ende" });
        await item.waitFor();
        if (!view.touch) expect(await item.textContent()).toContain("+7");
        const expected = { page: "3", per_page: "50", search: "Standort", includeConnections: "true" };
        expect(requests.map((search) => Object.fromEntries(new URLSearchParams(search)))).toEqual([expected, expected]);
        expect(await tab.locator("[data-virtual-index]:visible").count()).toBeLessThan(50);
        const link = tab.getByRole("link", { name: /Standort Ende/ }).first();
        expect(Object.fromEntries(new URL((await link.getAttribute("href"))!, origin).searchParams)).toEqual({
          search: "Standort",
          page: "3",
          client: last.id,
        });
        expect(tab.url()).toBe(origin + address);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60000);
  }

  /** The cases of the screen's v2 rules: each is checked with the outline and the measured layout. */
  const layoutCases: [name: string, state: string, search: string, view: View][] = [
    ["clients-normal-1440", "normal", "", desktop],
    ["clients-normal-1024", "normal", "", tablet],
    ["clients-normal-390", "normal", "", phone],
    ["clients-worst-1440", "worst", "", desktop],
    ["clients-worst-390", "worst", "", phone],
    ["clients-empty-1440", "empty", "", desktop],
    ["clients-empty-390", "empty", "", phone],
    ["clients-nomatch-1440", "empty", "?search=gibtsnicht", desktop],
    ["endpoints-1440", "normal", "?tab=endpoints", desktop],
    ["endpoints-390", "normal", "?tab=endpoints", phone],
    ["record-1440", "normal", `?client=${PAPERLESS}`, desktop],
    ["record-first-party-1440", "normal", "?client=00000000-0000-4000-8000-000000000001", desktop],
    ["record-dynamic-390", "normal", `?client=${CLAUDE}`, phone],
    ["record-worst-1440", "worst", "?client=00000000-0000-4000-8000-000000000100", desktop],
    ["record-worst-390", "worst", "?client=00000000-0000-4000-8000-000000000100", phone],
    ["record-gone-1440", "normal", "?client=00000000-0000-4000-8000-000000000999", desktop],
  ];
  const checkLayout = async (cases: [name: string, state: string, search: string, view: View][]) => {
    for (const [name, state, search, view] of cases) {
      const { context, tab, errors } = await open(view, `/admin/oauth${search}`, state);
      try {
        if (state === "empty") {
          const image = search ? "search" : "welcome";
          const empty = tab.locator(".k2-state").filter({ has: tab.locator('.k2-ill[data-name="' + image + '"]') });
          const action = empty.locator(".k2-state-text .k2-state-inline");
          await action.waitFor({ state: "visible" });
          if (search) expect(await action.getAttribute("href")).toBe("/admin/oauth");
          else expect(await action.innerText()).toBe("einen Client erstellen");
        }
        const outline = await describeV2Page(tab, "#root");
        expect({ name, problems: outline.includes("Problems (") ? outline : "" }).toEqual({ name, problems: "" });
        const layout = await measureV2Layout(tab, { root: "[data-k2-workspace]" });
        expect({ name, problems: layout.problems }).toEqual({ name, problems: [] });
        await shoot(tab, `oauth-${name}`);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  };
  test(
    "the screen keeps the v2 rules at 1440, 1024 and 390 px, with normal, worst-case and no data",
    () => checkLayout(layoutCases),
    300_000,
  );

  for (const view of [desktop, phone])
    test(`the search stands right above the clients at ${view.width}px, below the figures, and Enter sends it`, async () => {
      const { context, tab, errors } = await open(view, "/admin/oauth", "normal", { swap: true });
      try {
        const places = await tab.evaluate(() =>
          [".k2-cells", '.k2-filters input[type="search"]', ".k2-table-scroll, .k2-table-phone"].map((selector) => {
            const part = [...window.document.querySelectorAll(selector)].find((each) => each.getClientRects().length > 0)!;
            return part.getBoundingClientRect().top;
          }),
        );
        expect(places).toEqual([...places].sort((a, b) => a - b));
        // the list offers no filter, so the bar has no button for one
        expect(await tab.locator(".k2-filters").getByRole("button").filter({ visible: true }).count()).toBe(0);
        const search = tab.locator('.k2-filters input[type="search"]');
        await search.fill("Standort");
        await Promise.all([refreshed(tab), search.press("Enter")]);
        expect(new URL(tab.url()).search).toBe("?search=Standort");
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  test("a new client needs a name, sends the contract it sent before, then shows its secret once", async () => {
    const { context, tab, errors, calls, bodies } = await open(desktop, "/admin/oauth", "normal", { swap: true });
    try {
      await tab.getByRole("button", { name: "Neuer Client" }).first().click();
      const dialog = tab.getByRole("dialog");
      expect(await dialog.getByRole("button", { name: "Erstellen" }).isDisabled()).toBe(true);
      await dialog.getByRole("textbox", { name: "Name" }).fill("Wiki");
      await dialog
        .getByRole("textbox", { name: "Weiterleitungs-URIs" })
        .fill("https://wiki.example/callback\n'https://wiki.example/second'\n");
      // device sign-in is a choice only for a public client
      expect(await dialog.getByRole("group", { name: "Geräteanmeldung" }).count()).toBe(0);
      await shoot(tab, "oauth-dialog-new-1440");
      await dialog.getByRole("button", { name: "Erstellen" }).click();
      const secret = tab.getByRole("dialog", { name: "Client erstellt" });
      await secret.getByText(FAKE_SECRET).waitFor();
      expect(await secret.innerText()).toContain("b84e1f27-3d6c-4a95-8e02-7c1f9a4d6b35");
      expect(await secret.innerText()).toContain("Speichere dieses Secret jetzt.");
      await shoot(tab, "oauth-dialog-secret-1440");
      // the create, then the list read again behind the secret
      expect(calls).toEqual([`POST ${API}`, `GET ${API}`]);
      expect(bodies[0]).toEqual({
        name: "Wiki",
        audiences: ["cloud"],
        isPublic: false,
        redirectUris: ["https://wiki.example/callback", "https://wiki.example/second"],
        scopes: ["openid", "profile", "email"],
        allowedProfiles: ["user"],
        accessMode: "profiles",
        allowedUserIds: [],
        allowedGroupIds: [],
        allowDeviceGrant: false,
      });
      // the secret is not shown again: closing shows the list as it is now
      await Promise.all([refreshed(tab), secret.getByRole("button", { name: "Schließen" }).first().click()]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  for (const view of [desktop, phone])
    test(`a failed refresh keeps its rows, retry focus and strip geometry at ${view.width}px`, async () => {
      const { context, tab, errors, calls } = await open(view, "/admin/oauth");
      let releaseQuiet!: () => void;
      const quietHold = new Promise<void>((resolve) => {
        releaseQuiet = resolve;
      });
      let releaseRetry!: () => void;
      const retryHold = new Promise<void>((resolve) => {
        releaseRetry = resolve;
      });
      let releasePaneRetry!: () => void;
      const paneRetryHold = new Promise<void>((resolve) => {
        releasePaneRetry = resolve;
      });
      let reloadRequested!: () => void;
      const reloadRequest = new Promise<void>((resolve) => {
        reloadRequested = resolve;
      });
      let reads = 0;
      await context.route(`**${API}?**`, async (route) => {
        if (route.request().method() !== "GET") return route.fallback();
        reads += 1;
        if (reads === 1) {
          await quietHold;
          return route.fulfill({ status: 503, json: {} });
        }
        if (reads === 2) {
          await retryHold;
          return route.fulfill({ status: 503, json: {} });
        }
        await paneRetryHold;
        return route.fulfill({
          json: {
            clients: NORMAL,
            connections: fixtureConnections(NORMAL),
            pagination: { page: 1, per_page: 50, total: NORMAL.length, total_pages: 1, has_next: false },
          },
        });
      });
      try {
        expect(calls).toEqual([]);
        const table = tab.locator("[data-k2-part=Table]").first();
        const surface = view.touch ? tab.locator("[data-k2-part=List]").first() : table;
        const rows = surface.locator(view.touch ? "[data-k2-part=Row]" : "tbody tr");
        const rowCount = await visibleCount(rows);
        expect(rowCount).toBeGreaterThan(0);
        await rows.evaluateAll((elements) => elements.forEach((element) => element.setAttribute("data-retained-row", "true")));
        const before = await surface.boundingBox();
        await tab.getByRole("button", { name: "Neuer Client" }).first().click();
        const editor = tab.getByRole("dialog");
        await editor.getByRole("textbox", { name: "Name" }).fill("Wiki");
        await editor.getByRole("button", { name: "Erstellen" }).click();
        const secret = tab.getByRole("dialog", { name: "Client erstellt" });
        await secret.getByText(FAKE_SECRET).waitFor();
        expect(await visibleCount(surface.locator("[data-retained-row=true]"))).toBe(rowCount);
        expect(await table.locator("tr[data-loading]").count()).toBe(0);
        releaseQuiet();
        const message = "Client erstellt. Die Liste konnte nicht aktualisiert werden.";
        await secret.getByText(message).waitFor();
        expect(reads).toBe(1);
        const notice = secret.locator("[data-k2-part=Notice]");
        await notice.evaluate((element) => element.setAttribute("data-retained-notice", "true"));
        await settled(tab);
        const failedDialog = await secret.boundingBox();
        const failedNotice = await notice.boundingBox();
        const failedText = await notice.getByText(message, { exact: true }).boundingBox();
        const retry = notice.getByRole("button", { name: "Erneut versuchen" });
        await shoot(tab, `03-created-dialog-failed-light-${view.width}`);
        const retryRequest = tab.waitForRequest((request) => request.method() === "GET" && request.url().includes(API));
        await retry.focus();
        await retry.press("Enter");
        await retryRequest;
        await settled(tab);
        expect(await retry.isEnabled()).toBe(true);
        expect(await retry.evaluate((button) => button === button.ownerDocument.activeElement)).toBe(true);
        expect(await secret.boundingBox()).toEqual(failedDialog);
        expect(await notice.boundingBox()).toEqual(failedNotice);
        expect(await notice.getByText(message, { exact: true }).boundingBox()).toEqual(failedText);
        expect(await secret.locator("[data-retained-notice=true]").count()).toBe(1);
        expect(await visibleCount(surface.locator("[data-retained-row=true]"))).toBe(rowCount);
        expect(await table.locator("tr[data-loading]").count()).toBe(0);
        expect(await surface.boundingBox()).toEqual(before);
        expect(await tab.locator("[data-k2-part=Failed], [data-k2-part=Loading]").count()).toBe(0);
        // A second press coalesces with the running read, without disabling the focused button.
        await retry.press("Enter");
        await settled(tab);
        expect(reads).toBe(2);
        const retryResponse = tab.waitForResponse((response) => response.url().includes(API) && response.status() === 503);
        releaseRetry();
        await retryResponse;
        await settled(tab);
        // Cancel document navigation after Close so the pane's recovery state is observable too.
        await context.route("**/admin/oauth", async (route) => {
          reloadRequested();
          await route.abort("aborted");
        });
        await secret.getByRole("button", { name: "Schließen" }).first().click({ noWaitAfter: true });
        await reloadRequest;
        const paneNotice = tab.locator("[data-k2-part=Notice]");
        await paneNotice.getByText(message).waitFor();
        await paneNotice.evaluate((element) => element.setAttribute("data-retained-notice", "true"));
        await settled(tab);
        const failedPaneNotice = await paneNotice.boundingBox();
        const failedPaneText = await paneNotice.getByText(message, { exact: true }).boundingBox();
        await shoot(tab, `01-list-failed-light-${view.width}`);
        const paneRetry = paneNotice.getByRole("button", { name: "Erneut versuchen" });
        const paneRequest = tab.waitForRequest((request) => request.method() === "GET" && request.url().includes(API));
        await paneRetry.focus();
        await paneRetry.press("Enter", { noWaitAfter: true });
        await paneRequest;
        await settled(tab);
        expect(await paneRetry.isEnabled()).toBe(true);
        expect(await paneRetry.evaluate((button) => button === button.ownerDocument.activeElement)).toBe(true);
        expect(await paneNotice.boundingBox()).toEqual(failedPaneNotice);
        expect(await paneNotice.getByText(message, { exact: true }).boundingBox()).toEqual(failedPaneText);
        expect(await tab.locator("[data-retained-notice=true]").count()).toBe(1);
        expect(await visibleCount(surface.locator("[data-retained-row=true]"))).toBe(rowCount);
        expect(await table.locator("tr[data-loading]").count()).toBe(0);
        await shoot(tab, `02-list-retry-light-${view.width}`);
        releasePaneRetry();
        await paneNotice.waitFor({ state: "detached" });
        expect(reads).toBe(3);
        expect(calls.filter((call) => call.startsWith("POST"))).toEqual([`POST ${API}`]);
        expect(errors).toEqual([]);
      } finally {
        releaseQuiet();
        releaseRetry();
        releasePaneRetry();
        await context.close();
      }
    }, 60_000);
  for (const body of ["<html>cut-off response", "{}"])
    test(`a successful create with an unreadable answer closes its editor (${body})`, async () => {
      const { context, tab, errors } = await open(desktop, "/admin/oauth");
      let writes = 0;
      await context.route(`**${API}`, async (route) => {
        if (route.request().method() !== "POST") return route.fallback();
        writes += 1;
        return route.fulfill({ status: 200, contentType: "application/json", body });
      });
      try {
        await tab.getByRole("button", { name: "Neuer Client" }).first().click();
        const editor = tab.getByRole("dialog");
        await editor.getByRole("textbox", { name: "Name" }).fill("Wiki");
        await editor.getByRole("button", { name: "Erstellen" }).click();
        await editor.waitFor({ state: "detached" });
        await tab.getByText("Client konnte nicht erstellt werden.", { exact: true }).waitFor();
        expect(await tab.getByRole("button", { name: "Erstellen", exact: true }).count()).toBe(0);
        expect(await tab.getByRole("button", { name: "Erneut versuchen", exact: true }).count()).toBe(0);
        expect(writes).toBe(1);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 30_000);

  test.skip("the row identity survives the post-create read (waits for #5109)", async () => {
    const { context, tab } = await open(desktop, "/admin/oauth");
    try {
      const table = tab.locator("[data-k2-part=Table]").first();
      await table
        .locator("tbody tr")
        .first()
        .evaluate((row) => row.setAttribute("data-retained", "true"));
      await tab.getByRole("button", { name: "Neuer Client" }).first().click();
      const editor = tab.getByRole("dialog");
      await editor.getByRole("textbox", { name: "Name" }).fill("Wiki");
      await editor.getByRole("button", { name: "Erstellen" }).click();
      await table.getByText("Wiki", { exact: true }).waitFor();
      expect(await table.locator("[data-retained=true]").count()).toBe(1);
    } finally {
      await context.close();
    }
  }, 30_000);

  test("a public client may take device sign-in, and access for chosen users and groups needs a choice", async () => {
    const { context, tab, errors, bodies } = await open(desktop, "/admin/oauth");
    try {
      await tab.getByRole("button", { name: "Neuer Client" }).first().click();
      const dialog = tab.getByRole("dialog");
      await dialog.getByRole("textbox", { name: "Name" }).fill("Terminal");
      await dialog.getByRole("radio", { name: /^Öffentlich:/ }).check();
      await dialog.getByRole("checkbox", { name: /kurzen Code/ }).check();
      await dialog.getByRole("radio", { name: "Nur bestimmte Benutzer und Gruppen" }).check();
      expect(await dialog.innerText()).toContain("Wähle mindestens einen Benutzer oder eine Gruppe aus.");
      expect(await dialog.getByRole("button", { name: "Erstellen" }).isDisabled()).toBe(true);
      await dialog.getByRole("combobox").fill("a");
      await tab.getByRole("option", { name: /Ada Renz/ }).click();
      await dialog.getByRole("combobox").fill("b");
      await tab.getByRole("option", { name: /betrieb/i }).click();
      await shoot(tab, "oauth-dialog-access-1440");
      await dialog.getByRole("button", { name: "Erstellen" }).click();
      await tab.getByRole("dialog", { name: "Client erstellt" }).waitFor();
      expect(bodies[0]).toMatchObject({
        isPublic: true,
        allowDeviceGrant: true,
        accessMode: "specific",
        // chosen people and groups keep the profile the client had
        allowedProfiles: ["user"],
        allowedUserIds: ["11111111-1111-4111-8111-000000000007"],
        allowedGroupIds: ["22222222-2222-4222-8222-000000000007"],
      });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("editing keeps every callback and the chosen users and groups, in one PUT", async () => {
    const { context, tab, errors, calls, bodies } = await open(desktop, `/admin/oauth?client=${PAPERLESS}`, "normal", { swap: true });
    try {
      await tab.getByRole("button", { name: "Bearbeiten" }).click();
      const dialog = tab.getByRole("dialog");
      await dialog.getByRole("textbox", { name: "Beschreibung" }).fill("Belege und Rechnungen");
      await Promise.all([refreshed(tab), dialog.getByRole("button", { name: "Speichern" }).click()]);
      expect(calls).toEqual([`PUT ${API}/${PAPERLESS}`]);
      expect(bodies[0]).toEqual({
        description: "Belege und Rechnungen",
        redirectUris: ["https://belege.werkstatt.example/accounts/oidc/cloud/login/callback/"],
        logoutUri: null,
        scopes: ["openid", "profile", "email"],
        allowedProfiles: ["user"],
        accessMode: "specific",
        allowedUserIds: ["11111111-1111-4111-8111-000000000001"],
        allowedGroupIds: ["22222222-2222-4222-8222-000000000001"],
        allowDeviceGrant: false,
      });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a create that waits keeps its dialog on Escape; a failed one says so and keeps the input", async () => {
    let release = () => {};
    const hold = new Promise<void>((done) => {
      release = done;
    });
    const waiting = await open(desktop, "/admin/oauth", "normal", { hold });
    try {
      await waiting.tab.getByRole("button", { name: "Neuer Client" }).first().click();
      const dialog = waiting.tab.getByRole("dialog");
      await dialog.getByRole("textbox", { name: "Name" }).fill("Wiki");
      await dialog.getByRole("button", { name: "Erstellen" }).click();
      await waiting.tab.keyboard.press("Escape");
      await settled(waiting.tab);
      expect(await dialog.getByRole("textbox", { name: "Name" }).inputValue()).toBe("Wiki");
      release();
      await waiting.tab.getByRole("dialog", { name: "Client erstellt" }).waitFor();
      expect(waiting.errors).toEqual([]);
    } finally {
      await waiting.context.close();
    }

    const failing = await open(desktop, "/admin/oauth", "normal", { failures: [{ request: `POST ${API}`, times: 1 }] });
    try {
      await failing.tab.getByRole("button", { name: "Neuer Client" }).first().click();
      const dialog = failing.tab.getByRole("dialog");
      await dialog.getByRole("textbox", { name: "Name" }).fill("Wiki");
      await dialog.getByRole("button", { name: "Erstellen" }).click();
      await dialog.getByText("Client konnte nicht erstellt werden.").waitFor();
      expect(await dialog.getByRole("textbox", { name: "Name" }).inputValue()).toBe("Wiki");
      expect(failing.errors).toEqual([]);
    } finally {
      await failing.context.close();
    }
  }, 60_000);

  test("deleting and revoking ask first and send only when agreed; a failed delete offers a retry", async () => {
    const managed = await open(desktop, `/admin/oauth?client=${GRAFANA}`, "normal", {
      failures: [{ request: `DELETE ${API}/${GRAFANA}`, times: 1 }],
    });
    try {
      await managed.tab.getByRole("button", { name: "Weitere Aktionen" }).click();
      await managed.tab.getByRole("menuitem", { name: "Löschen" }).click();
      await managed.tab.getByRole("alertdialog").getByRole("button", { name: "Abbrechen" }).click();
      expect(managed.calls).toEqual([]);
      await managed.tab.getByRole("button", { name: "Weitere Aktionen" }).click();
      await managed.tab.getByRole("menuitem", { name: "Löschen" }).click();
      await managed.tab.getByRole("alertdialog").getByRole("button", { name: "Löschen" }).click();
      await managed.tab.getByRole("button", { name: "Erneut versuchen" }).click();
      await managed.tab.waitForURL((url) => url.pathname === "/admin/oauth" && !url.searchParams.has("client"));
      expect(managed.calls).toEqual([`DELETE ${API}/${GRAFANA}`, `DELETE ${API}/${GRAFANA}`]);
      expect(managed.errors).toEqual([]);
    } finally {
      await managed.context.close();
    }

    const dynamic = await open(phone, `/admin/oauth?client=${CLAUDE}`);
    try {
      // a client that registered itself is revoked, never edited, and keeps no secret to renew
      expect(await dynamic.tab.getByRole("button", { name: "Bearbeiten" }).count()).toBe(0);
      expect(await dynamic.tab.getByRole("button", { name: "Neu erzeugen" }).count()).toBe(0);
      await dynamic.tab.getByRole("button", { name: "Widerrufen" }).click();
      const question = dynamic.tab.getByRole("alertdialog");
      expect(await question.innerText()).toContain("Client widerrufen?");
      await question.getByRole("button", { name: "Widerrufen" }).click();
      await dynamic.tab.waitForURL((url) => !url.searchParams.has("client"));
      expect(dynamic.calls).toEqual([`DELETE ${API}/${CLAUDE}`]);
      expect(dynamic.errors).toEqual([]);
    } finally {
      await dynamic.context.close();
    }
  }, 60_000);

  test("on the phone the list floats its main action; an open client is a page with its deeds in the head and no floating button", async () => {
    const { context, tab, errors } = await open(phone, "/admin/oauth");
    try {
      const fab = tab.locator(".k2-fab");
      await fab.waitFor({ state: "visible" });
      // the open client by its address, as a row press leads there
      await tab.goto(`${origin}/admin/oauth?client=${GRAFANA}`);
      await tab.waitForSelector('body[data-ready="true"]');
      expect(await fab.count()).toBe(0);
      await tab.getByRole("button", { name: "Bearbeiten" }).waitFor({ state: "visible" });
      await tab.getByRole("button", { name: "Weitere Aktionen" }).click();
      for (const deed of ["Neu erzeugen", "Löschen"]) await tab.getByRole("menuitem", { name: deed }).waitFor({ state: "visible" });
      await shoot(tab, "oauth-record-menu-390");
      await tab.keyboard.press("Escape");
      await tab.getByRole("link", { name: "Alle Clients" }).first().click();
      await fab.waitFor();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("renewing a secret asks first and shows the new one once; Cloud's own client has no deeds", async () => {
    const { context, tab, errors, calls } = await open(desktop, `/admin/oauth?client=${GRAFANA}`);
    try {
      await tab.getByRole("button", { name: "Weitere Aktionen" }).click();
      await tab.getByRole("menuitem", { name: "Neu erzeugen" }).click();
      await tab.getByRole("alertdialog").getByRole("button", { name: "Abbrechen" }).click();
      expect(calls).toEqual([]);
      await tab.getByRole("button", { name: "Weitere Aktionen" }).click();
      await tab.getByRole("menuitem", { name: "Neu erzeugen" }).click();
      await tab.getByRole("alertdialog").getByRole("button", { name: "Neu erzeugen" }).click();
      const secret = tab.getByRole("dialog", { name: "Secret neu erzeugt" });
      await secret.getByText(FAKE_SECRET).waitFor();
      expect(calls).toEqual([`POST ${API}/${GRAFANA}/regenerate-secret`]);
      await secret.getByRole("button", { name: "Schließen" }).first().click();
      await secret.waitFor({ state: "hidden" });
      expect(await tab.getByText(FAKE_SECRET).count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }

    const own = await open(desktop, "/admin/oauth?client=00000000-0000-4000-8000-000000000001");
    try {
      for (const deed of ["Bearbeiten", "Weitere Aktionen", "Widerrufen"])
        expect(await own.tab.getByRole("button", { name: deed }).count(), deed).toBe(0);
    } finally {
      await own.context.close();
    }
  }, 60_000);
});
