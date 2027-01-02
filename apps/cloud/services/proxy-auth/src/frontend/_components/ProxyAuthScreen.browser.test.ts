import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { loadShellAssets, type ShellAssets } from "@k2b/cloud/ssr/shell-page.test-fixture";
import { describeV2Page, measureV2Layout } from "@k2b/ui/v2/testing";
import type { Browser, BrowserContext, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../../../../../../packages/ui/test/browser";
import { cloudShellSheets } from "../../../../../../../scripts/fixtures/cloud-shell-sheets";
import { fixtureClients } from "./proxy-auth-fixture-data";

// Proxy Auth on v2, from invented clients: the screen keeps the v2 layout rules at desktop, tablet and phone width with
// normal, worst-case and no data; a client opens beside the list, and creating, editing and deleting ask and report.
// `CLOUD_PROXY_AUTH_V2_SHOTS=<dir>` also saves a light screenshot per data set and width.
const ui = resolve(import.meta.dir, "../../../../../../../packages/ui");
const origin = "https://cloud.example.test";
const shots = process.env.CLOUD_PROXY_AUTH_V2_SHOTS;

const buildHarness = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "ProxyAuthScreen.browser-harness.tsx")],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-proxy-auth-test",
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
  if (!build.success) throw new AggregateError(build.logs, "Proxy Auth harness build failed");
  return build.outputs[0]!.text();
};

let browser: Browser;
let harness: string;
let assets: ShellAssets;
beforeAll(async () => {
  harness = await buildHarness();
  // the shell's own stylesheets, Plex fonts and icons, as the page loads them
  assets = await loadShellAssets(
    await cloudShellSheets({ id: "proxy-auth", css: resolve(import.meta.dir, "../../styles/app.css") }, import.meta.dir),
  );
  if (shots) mkdirSync(shots, { recursive: true });
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const document = (state: string) =>
  `<!doctype html><html lang="de" class="light" data-state="${state}"><head><meta charset="utf-8">` +
  `<meta name="viewport" content="width=device-width, initial-scale=1">${assets.head}` +
  `<style>html,body{height:100%;margin:0}#root{position:fixed;inset:0;display:flex}</style></head>` +
  `<body class="k2b-ui k2-ui" data-k2-host-navigation><div id="root"></div><script src="/harness.js"></script></body></html>`;

type View = { width: number; height: number; touch: boolean };
const desktop: View = { width: 1440, height: 900, touch: false };
const tablet: View = { width: 1024, height: 800, touch: false };
const phone: View = { width: 390, height: 844, touch: true };

/** `failEntities`: the directory search fails this many times before it answers. */
const open = async (view: View, address: string, state = "normal", failEntities = 0) => {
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
  let entityFailures = failEntities;
  // nothing leaves the test origin
  await context.route("**", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort("blockedbyclient");
    if (await assets.serve(route, url)) return;
    if (url.pathname === "/admin/proxy-auth") return route.fulfill({ contentType: "text/html; charset=utf-8", body: document(state) });
    if (url.pathname === "/api/accounts/entities" && entityFailures > 0) {
      entityFailures -= 1;
      return route.fulfill({ status: 503, json: { message: "Unavailable" } });
    }
    if (url.pathname === "/api/accounts/entities")
      return route.fulfill({
        json: {
          items: [
            { kind: "group", group: { id: "g-ops", name: "Betrieb" } },
            { kind: "group", group: { id: "g-lead", name: "Leitung" } },
          ],
        },
      });
    if (url.pathname.startsWith("/api/proxy-auth")) {
      calls.push(`${route.request().method()} ${url.pathname}`);
      bodies.push(route.request().postDataJSON());
      return route.fulfill({
        json:
          route.request().method() === "POST"
            ? {
                id: "00000000-0000-4000-8000-000000000998",
                name: "Neu",
                clientId: "pa_new",
                description: null,
                allowedGroups: [],
                createdAt: "2026-11-26T09:00:00.000Z",
              }
            : { message: "ok" },
      });
    }
    if (url.pathname === "/harness.js") return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: harness });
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

describe("Proxy Auth on v2", () => {
  const scrollToEnd = (tab: Page) =>
    tab
      .locator("[data-virtual-index]:visible")
      .first()
      .evaluate((el) => {
        for (let parent = el.parentElement; parent; parent = parent.parentElement) {
          if (parent.scrollHeight > parent.clientHeight && /^(auto|scroll)$/.test(getComputedStyle(parent).overflowY)) {
            parent.scrollTop = parent.scrollHeight;
            return;
          }
        }
        throw new Error("Missing scroll container");
      });
  for (const view of [desktop, phone]) {
    test(`the search stands right above the clients at ${view.width}px, below the figures, and Enter sends it`, async () => {
      const { context, tab, errors } = await open(view, "/admin/proxy-auth");
      try {
        const places = await tab.evaluate(() =>
          [".k2-above", '.k2-filters input[type="search"]', ".k2-table-scroll, .k2-table-phone"].map((selector) => {
            const part = [...window.document.querySelectorAll(selector)].find((each) => each.getClientRects().length > 0)!;
            return part.getBoundingClientRect().top;
          }),
        );
        expect(places).toEqual([...places].sort((a, b) => a - b));
        // the list offers no filter, so the bar has no button for one
        expect(await tab.locator(".k2-filters").getByRole("button").filter({ visible: true }).count()).toBe(0);
        const search = tab.locator('.k2-filters input[type="search"]');
        await search.fill("Depot");
        await Promise.all([tab.waitForURL((url) => url.search === "?search=Depot"), search.press("Enter")]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

    test(`client continuation at ${view.width}px keeps search and reaches a deep link after retry`, async () => {
      const address = "/admin/proxy-auth?search=Depot";
      const { context, tab, errors } = await open(view, address, "large");
      const pages: string[] = [];
      await tab.route("**/api/proxy-auth?*", (route) => {
        const params = new URL(route.request().url()).searchParams;
        pages.push(params.toString());
        if (pages.length === 1) return route.fulfill({ status: 503, json: {} });
        const start = (Number(params.get("page")) - 1) * 50;
        return route.fulfill({
          json: fixtureClients("large")
            .filter((c) => c.name.startsWith("Depot"))
            .slice(start, start + 50),
        });
      });
      try {
        expect(await tab.locator("[data-virtual-index]").count()).toBeGreaterThan(0);
        await tab.getByText("103 von 118 Clients").first().waitFor();
        await scrollToEnd(tab);
        await tab.getByRole("button", { name: "Erneut versuchen" }).click();
        await tab.getByText("Depot 051", { exact: true }).filter({ visible: true }).first().waitFor();
        await scrollToEnd(tab);
        await tab.getByText("Depot 103", { exact: true }).filter({ visible: true }).first().waitFor();
        expect(pages.map((text) => new URLSearchParams(text).get("page"))).toEqual(["2", "2", "3"]);
        expect(pages.every((text) => new URLSearchParams(text).get("search") === "Depot")).toBe(true);
        expect(await tab.locator("[data-virtual-index]:visible").count()).toBeLessThan(50);
        await tab
          .getByRole("link", { name: /Depot 103/ })
          .first()
          .click();
        await tab.waitForURL(
          (url) =>
            url.searchParams.get("page") === "3" &&
            url.searchParams.get("search") === "Depot" &&
            url.searchParams.get("client")?.endsWith("302") === true,
        );
        await tab.getByText("https://cloud.example.test/proxy-auth/verify/pa_depot-103", { exact: true }).first().waitFor();
        await tab.goBack();
        await tab.waitForURL(origin + address);
        await tab.getByText("Depot 103", { exact: true }).filter({ visible: true }).first().waitFor();
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  }

  test("client continuation clears the list when access ends", async () => {
    const { context, tab, errors } = await open(desktop, "/admin/proxy-auth?search=Depot", "large");
    try {
      await tab.route("**/api/proxy-auth?*", (route) => route.fulfill({ status: 403, json: {} }));
      expect(await tab.locator("[data-virtual-index]").count()).toBeGreaterThan(0);
      await scrollToEnd(tab);
      await tab.getByText("Kein Zugriff auf die Clients.").first().waitFor();
      expect(await tab.locator("[data-virtual-index]").count()).toBe(0);
      expect(await tab.getByRole("button", { name: "Neuer Client" }).count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  /** The cases of the screen's v2 rules: each is checked with the outline and the measured layout. */
  const layoutCases: [string, string, View][] = [
    ["normal", "", desktop],
    ["normal", "", tablet],
    ["normal", "", phone],
    ["worst", "", desktop],
    ["worst", "", phone],
    ["empty", "", desktop],
    ["normal", "?tab=setup", desktop],
    ["normal", "?tab=setup", phone],
    ["normal", "?client=00000000-0000-4000-8000-000000000004", desktop],
    ["worst", "?client=00000000-0000-4000-8000-000000000100", phone],
  ];
  const checkLayout = async (cases: [string, string, View][]) => {
    for (const [state, search, view] of cases) {
      const name = `proxy-auth${search.includes("client=") ? "-record" : search.includes("tab=setup") ? "-setup" : ""}-${state}-${view.width}`;
      const { context, tab, errors } = await open(view, `/admin/proxy-auth${search}`, state);
      try {
        const outline = await describeV2Page(tab, "#root");
        expect({ name, problems: outline.includes("Problems (") ? outline : "" }).toEqual({ name, problems: "" });
        const layout = await measureV2Layout(tab, { root: "[data-k2-workspace]" });
        expect({ name, problems: layout.problems }).toEqual({ name, problems: [] });
        await shoot(tab, name);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  };
  // On the phone an open entry is a page of its own without a floating action; the layout check learns that in #4373.
  const opensOnPhone = (row: [string, string, View]) => row[2] === phone && /[?&](client)=/.test(row[1]);

  test(
    "the screen keeps the v2 rules at 1440, 1024 and 390 px, with normal, worst-case and no data",
    () => checkLayout(layoutCases.filter((row) => !opensOnPhone(row))),
    300_000,
  );

  test.todo("waits for #4373: the v2 rules at 390 px with an entry open", () => checkLayout(layoutCases.filter(opensOnPhone)));

  test("a new client needs a name and a group, then shows its verify address once", async () => {
    const { context, tab, errors, calls } = await open(desktop, "/admin/proxy-auth");
    try {
      await tab.getByRole("button", { name: "Neuer Client" }).click();
      const dialog = tab.getByRole("dialog");
      await dialog.getByRole("button", { name: "Erstellen" }).click();
      expect(await dialog.innerText()).toContain("Gib einen Namen ein");
      await dialog.getByRole("textbox", { name: "Clientname" }).fill("Wiki");
      await dialog.getByRole("button", { name: "Erstellen" }).click();
      expect(await dialog.innerText()).toContain("Wähle mindestens eine Gruppe");
      await dialog.getByRole("combobox", { name: /Zulässige Gruppen/ }).fill("be");
      await tab.getByRole("option", { name: "Betrieb" }).click();
      await shoot(tab, "neuer-client-dialog-1440");
      await dialog.getByRole("button", { name: "Erstellen" }).click();
      await tab.getByText("https://cloud.example.test/proxy-auth/verify/pa_new", { exact: true }).waitFor();
      await shoot(tab, "client-angelegt-1440");
      expect(calls).toEqual(["POST /api/proxy-auth"]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a pending create accepts one press and a failed create keeps its draft", async () => {
    const { context, tab, errors } = await open(desktop, "/admin/proxy-auth");
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const writes: unknown[] = [];
    await context.route("**/api/proxy-auth", async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      writes.push(route.request().postDataJSON());
      if (writes.length > 1) return route.fallback();
      await hold;
      return route.fulfill({ status: 503, json: {} });
    });
    try {
      await tab.getByRole("button", { name: "Neuer Client" }).click();
      const dialog = tab.getByRole("dialog");
      await dialog.getByRole("textbox", { name: "Clientname" }).fill("Wiki");
      await dialog.getByRole("combobox", { name: /Zulässige Gruppen/ }).fill("be");
      await tab.getByRole("option", { name: "Betrieb" }).click();
      const create = dialog.getByRole("button", { name: "Erstellen" });
      await create.click();
      await dialog.locator("button[aria-busy=true]").waitFor();
      await create.dispatchEvent("click");
      expect(writes.length).toBe(1);
      release();
      await dialog.getByText("Client konnte nicht erstellt werden.").waitFor();
      expect(await dialog.getByRole("textbox", { name: "Clientname" }).inputValue()).toBe("Wiki");
      expect(await tab.getByRole("button", { name: "Erneut versuchen" }).count()).toBe(0);
      await create.click();
      await tab.getByText("https://cloud.example.test/proxy-auth/verify/pa_new", { exact: true }).waitFor();
      expect(writes).toEqual([writes[0], writes[0]]);
      expect(errors).toEqual([]);
    } finally {
      release();
      await context.close();
    }
  }, 30_000);

  test("a client opens beside the list; deleting asks first and sends only when agreed", async () => {
    const { context, tab, errors, calls } = await open(desktop, "/admin/proxy-auth");
    try {
      await tab.getByRole("link", { name: /Grafana/ }).click();
      await tab.waitForURL(/client=/);
      await tab.waitForSelector('body[data-ready="true"]');
      expect(await tab.getByText("https://cloud.example.test/proxy-auth/verify/pa_grafana", { exact: true }).isVisible()).toBe(true);
      // answering no sends nothing; deleting waits in the head's "…"
      await tab.getByRole("button", { name: "Weitere Aktionen" }).click();
      await tab.getByRole("menuitem", { name: "Löschen" }).click();
      await tab.getByRole("alertdialog").getByRole("button", { name: "Abbrechen" }).click();
      expect(calls).toEqual([]);
      // answering yes sends the one delete
      await tab.getByRole("button", { name: "Weitere Aktionen" }).click();
      await tab.getByRole("menuitem", { name: "Löschen" }).click();
      await tab.getByRole("alertdialog").getByRole("button", { name: "Löschen" }).click();
      await tab.waitForURL((url) => !url.search.includes("client="));
      expect(calls).toEqual(["DELETE /api/proxy-auth/00000000-0000-4000-8000-000000000001"]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("editing sends the description and the groups, the name stays", async () => {
    const { context, tab, errors, calls, bodies } = await open(desktop, "/admin/proxy-auth?client=00000000-0000-4000-8000-000000000002");
    try {
      await tab.getByRole("button", { name: "Bearbeiten" }).click();
      const dialog = tab.getByRole("dialog");
      expect(await dialog.getByRole("textbox", { name: "Clientname" }).count()).toBe(0);
      await dialog.getByRole("textbox", { name: "Beschreibung" }).fill("Belege und Rechnungen");
      await dialog.getByRole("combobox", { name: /Zulässige Gruppen/ }).fill("be");
      await tab.getByRole("option", { name: "Betrieb" }).click();
      await dialog.getByRole("button", { name: "Speichern" }).click();
      await tab.waitForFunction(() => !window.document.querySelector('[role="dialog"]'));
      expect(calls).toEqual(["PUT /api/proxy-auth/00000000-0000-4000-8000-000000000002"]);
      expect(bodies[0]).toEqual({
        description: "Belege und Rechnungen",
        allowedGroupIds: [fixtureClients("normal")[1]!.allowedGroups[0]!.id, "g-ops"],
      });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("on the phone the list floats its main action; an open client is a page with its deeds in the head", async () => {
    const { context, tab, errors } = await open(phone, "/admin/proxy-auth");
    try {
      const fab = tab.locator(".k2-fab");
      expect(await fab.isVisible()).toBe(true);
      // the open entry by its address, as a row press leads there
      await tab.goto(`${origin}/admin/proxy-auth?client=00000000-0000-4000-8000-000000000001`);
      await tab.waitForSelector('body[data-ready="true"]');
      expect(await fab.count()).toBe(0);
      expect(await tab.getByRole("button", { name: "Bearbeiten" }).isVisible()).toBe(true);
      await tab.getByRole("button", { name: "Weitere Aktionen" }).first().click();
      expect(await tab.getByRole("menuitem", { name: "Löschen" }).isVisible()).toBe(true);
      await tab.keyboard.press("Escape");
      await tab.getByRole("link", { name: "Alle Clients" }).first().click();
      await fab.waitFor();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a client that is gone says so beside the list", async () => {
    const { context, tab, errors } = await open(desktop, "/admin/proxy-auth?client=00000000-0000-4000-8000-00000000dead");
    try {
      const state = tab.locator('.k2-state:has(> .k2-ill[data-name="missing"])');
      expect(await state.getByText("Diesen Client gibt es nicht mehr.").isVisible()).toBe(true);
      expect(await state.getByRole("link", { name: "Liste der Clients" }).getAttribute("href")).toBe("/admin/proxy-auth");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a directory search that fails says so and loads again on retry", async () => {
    const { context, tab, errors } = await open(desktop, "/admin/proxy-auth", "normal", 1);
    try {
      await tab.getByRole("button", { name: "Neuer Client" }).first().click();
      const dialog = tab.getByRole("dialog");
      await dialog.getByRole("combobox", { name: /Zulässige Gruppen/ }).fill("be");
      await tab.getByRole("button", { name: "Erneut versuchen" }).click();
      await tab.getByRole("option", { name: "Betrieb" }).waitFor();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
});
