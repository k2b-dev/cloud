import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describeV2Page, measureV2Layout } from "@k2b/ui/v2/testing";
import tailwind from "bun-plugin-tailwind";
import type { Browser, BrowserContext, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../../../../../../packages/ui/test/browser";

// The gateway routes, the notification definitions, the earlier notifications and the capability console on v2, from
// invented data: each keeps the v2 layout rules at desktop, tablet and phone width, with normal and worst-case data.
// `CLOUD_PAGES_V2_SHOTS=<dir>` also saves a light screenshot per screen, data set and width.
const ui = resolve(import.meta.dir, "../../../../../../../packages/ui");
const origin = "https://cloud.example.test";
const shots = process.env.CLOUD_PAGES_V2_SHOTS;

const buildHarness = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "pages-v2.browser-harness.tsx")],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-pages-v2-test",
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
  if (!build.success) throw new AggregateError(build.logs, "Pages v2 harness build failed");
  return build.outputs[0]!.text();
};

let browser: Browser;
let css: string;
let harness: string;
let icons: { css: string; font: string };
let fonts: string;
beforeAll(async () => {
  harness = await buildHarness();
  const iconCssUrl = import.meta.resolve("@k2b/ui/icons/tabler.css");
  const iconCss = await Bun.file(fileURLToPath(iconCssUrl)).text();
  const fontAsset = iconCss.match(/url\((\.\/[^)"']+\.woff2(?:[?#][^)"']*)?)\)/)?.[1];
  if (!fontAsset) throw new Error("@k2b/ui Tabler preset does not reference a WOFF2 asset");
  icons = { css: iconCss.replace(fontAsset, "/tabler-icons.woff2"), font: fileURLToPath(new URL(fontAsset, iconCssUrl)) };
  // the page's fonts as Cloud serves them (Onest), the Latin faces inlined so the page needs no more files
  const plexUrl = import.meta.resolve("@k2b/ui/fonts/onest.css");
  fonts = (await Bun.file(fileURLToPath(plexUrl)).text()).replace(/@font-face\{[^}]*\}/g, (face) =>
    face.includes("url(") && !face.includes("-latin-") ? "" : face,
  );
  for (const match of new Set(fonts.match(/\.\/[^)"'?]+\.woff2(?:\?[^)"']*)?/g) ?? [])) {
    const file = fileURLToPath(new URL(match.replace(/\?.*$/, ""), plexUrl));
    fonts = fonts.replaceAll(match, `data:font/woff2;base64,${Buffer.from(await Bun.file(file).arrayBuffer()).toString("base64")}`);
  }
  const styles = [
    resolve(import.meta.dir, "../../styles/app.css"),
    resolve(import.meta.dir, "../../../../../../../packages/cloud/src/styles/global.css"),
  ];
  const built = await Promise.all(styles.map((entry) => Bun.build({ entrypoints: [entry], plugins: [tailwind] })));
  for (const build of built) if (!build.success) throw new AggregateError(build.logs, "Could not compile the stylesheets.");
  const [appCss, globalCss] = await Promise.all(built.map((build) => build.outputs[0]!.text()));
  const v2Css = readFileSync(fileURLToPath(import.meta.resolve("@k2b/ui/v2.css")), "utf8");
  css = ["@layer properties, theme, base, components, utilities;", appCss, globalCss, v2Css].join("\n");
  if (shots) mkdirSync(shots, { recursive: true });
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const document = (screen: string, state: string) =>
  `<!doctype html><html lang="de" class="light" data-screen="${screen}" data-state="${state}"><head><meta charset="utf-8">` +
  `<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="${origin}/tabler-icons.css"><link rel="stylesheet" href="${origin}/fonts.css">` +
  `<style>${css}</style><style>html,body{height:100%;margin:0}#root{position:fixed;inset:0;display:flex}</style></head>` +
  `<body class="k2b-ui k2-ui" data-k2-host-navigation><div id="root"></div><script src="/harness.js"></script></body></html>`;

type View = { width: number; height: number; touch: boolean };
const desktop: View = { width: 1440, height: 900, touch: false };
const tablet: View = { width: 1024, height: 800, touch: false };
const phone: View = { width: 390, height: 844, touch: true };

const open = async (view: View, screen: string, address: string, state = "normal") => {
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
  await tab.route(`${origin}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.startsWith("/admin/observability/"))
      return route.fulfill({ contentType: "text/html; charset=utf-8", body: document(screen, state) });
    if (url.pathname === "/harness.js") return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: harness });
    if (url.pathname === "/tabler-icons.css") return route.fulfill({ contentType: "text/css", body: icons.css });
    if (url.pathname === "/fonts.css") return route.fulfill({ contentType: "text/css", body: fonts });
    if (url.pathname === "/tabler-icons.woff2") return route.fulfill({ path: icons.font });
    return route.fulfill({ status: 404, contentType: "text/html", body: "<!doctype html><title>elsewhere</title>" });
  });
  await tab.goto(`${origin}${address}`);
  await tab.waitForSelector('body[data-ready="true"]');
  await tab.evaluate(() => window.document.fonts.ready);
  await settled(tab);
  return { context, tab, errors };
};

const shoot = async (tab: Page, name: string) => {
  if (shots) await tab.screenshot({ path: join(shots, `${name}.png`) });
};

const ADDRESS: Record<string, string> = {
  routes: "/admin/observability/gateway/routes",
  registry: "/admin/observability/deliveries?tab=registry",
  legacy: "/admin/observability/deliveries?tab=legacy",
  capabilities: "/admin/observability/capabilities",
};

for (const view of [desktop, phone]) {
  test(`gateway routes scroll through the snapshot in the page at ${view.width}px`, async () => {
    const { tab, context, errors } = await open(view, "routes", ADDRESS.routes + "?many");
    try {
      const area = tab.locator('[data-scroll-preserve="gateway-ops-routes"]');
      const links = area.locator('a[href="/admin/apps?app=mail"]');
      const first = area.getByRole("link", { name: "/mail", exact: true });
      const last = area.getByRole("link", { name: "/api/mail/1000", exact: true });
      await first.waitFor();
      expect(await links.count()).toBeLessThan(100);
      expect(await last.count()).toBe(0);
      await area.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      await last.waitFor();
      expect(await last.getAttribute("href")).toBe("/admin/apps?app=mail");
      expect(await links.count()).toBeLessThan(100);
      expect(await first.count()).toBe(0);
      await area.evaluate((el) => {
        el.scrollTop = 0;
      });
      await first.waitFor();
      expect(await last.count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test(`execution history keeps the filter and the linked page at ${view.width}px`, async () => {
    const { tab, context, errors } = await open(
      view,
      "capabilities",
      ADDRESS.capabilities + "?many&app=mail&status=failed&window=7d&destructive=1&cursor=cursor-1",
    );
    try {
      const calls: URL[] = [];
      await tab.route("**/api/gateway/capabilities/rows?**", async (route) => {
        calls.push(new URL(route.request().url()));
        const items = [
          {
            id: "e-50",
            requestId: "request-50",
            app: { id: "mail", label: "Mail", icon: "mail" },
            capability: "mail.resend",
            origin: { label: "MCP", icon: "plug" },
            status: "failed",
            statusLabel: "Fehlgeschlagen",
            destructive: true,
            kind: "Aktion",
            duration: "120 ms",
            slow: false,
            started: "26.11., 09:00:00",
            user: null,
          },
        ];
        await route.fulfill({ json: { items, nextCursor: null } });
      });
      const table = tab.locator(view.touch ? ".k2-table-phone:visible" : ".k2-table-scroll:visible").first();
      await table.evaluate((element) => {
        element.scrollIntoView({ block: "end" });
        element.scrollTop = element.scrollHeight;
      });
      await table.getByText("mail.resend", { exact: true }).first().waitFor({ timeout: 5000 });
      expect(calls).toHaveLength(1);
      const params = new URL((await table.locator('a[href*="request=request-50"]').first().getAttribute("href"))!, origin).searchParams;
      for (const search of [calls[0]!.searchParams, params]) {
        expect(Object.fromEntries(search)).toMatchObject({
          app: "mail",
          status: "failed",
          window: "7d",
          cursor: "cursor-2",
          destructive: "1",
        });
      }
      expect(params.get("execution")).toBe("e-50");
      expect(await tab.locator('a[href*="cursor=cursor-1"]:not([href*="request="])').count()).toBeGreaterThan(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
}

test("execution history highlights the linked call among several in one request and clears details on loss of access", async () => {
  const { tab, context, errors } = await open(desktop, "capabilities", ADDRESS.capabilities + "?many&request=request-0&execution=e-1");
  try {
    await tab.route("**/api/gateway/capabilities/rows?**", (route) => route.fulfill({ status: 403, json: { error: "denied" } }));
    const table = tab.locator(".k2-table-scroll:visible").first();
    expect(await table.locator('tr[aria-current] a[href*="execution=e-1"]').count()).toBe(1);
    expect(await tab.getByText("smtp_refused", { exact: true }).count()).toBeGreaterThan(0);
    await table.evaluate((element) => {
      element.scrollIntoView({ block: "end" });
      element.scrollTop = element.scrollHeight;
    });
    await tab
      .getByText(/keine Berechtigung/)
      .first()
      .waitFor({ timeout: 5000 });
    expect(await tab.getByText("smtp_refused", { exact: true }).count()).toBe(0);
    expect(await tab.locator(".k2-table-scroll:visible").count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);

for (const screen of ["registry", "legacy"] as const) {
  for (const view of [desktop, phone]) {
    test(`notification paging keeps the search and row address in ${screen} at ${view.width}px`, async () => {
      const { tab, context, errors } = await open(view, screen, ADDRESS[screen] + "&many&q=Test");
      const calls: URL[] = [];
      const row =
        screen === "registry"
          ? {
              id: "def-100",
              label: "Test 101",
              description: "",
              kind: "mail.kind-100",
              app: { id: "mail", label: "Mail", icon: "mail" },
              recipientKind: "user",
              recommended: [],
              required: [],
              events: "2",
              failures: 0,
              lastSeen: "—",
              active: true,
            }
          : {
              id: "n-100",
              status: "sent",
              recipient: "test@example.test",
              subject: "Test 101",
              sentBy: null,
              created: "24.11., 09:44",
              error: null,
            };
      try {
        await tab.route("**/api/notifications/admin/rows**", (route) => {
          calls.push(new URL(route.request().url()));
          return route.fulfill({ json: { view: screen, items: [row], page: 2, total: 101 } });
        });
        const table = tab.locator(view.touch ? ".k2-table-phone:visible" : ".k2-table-scroll:visible").first();
        await table.evaluate((element) => {
          element.scrollIntoView({ block: "end" });
          element.scrollTop = element.scrollHeight;
        });
        await table.getByText("Test 101", { exact: true }).first().waitFor({ timeout: 5000 });
        expect(calls.map((url) => [url.searchParams.get("tab"), url.searchParams.get("page"), url.searchParams.get("q")])).toEqual([
          [screen, "2", "Test"],
        ]);
        if (screen === "legacy") {
          const href = await table.locator('a[href*="notification=n-100"]').first().getAttribute("href");
          const params = new URL(href!, origin).searchParams;
          expect([params.get("tab"), params.get("page"), params.get("q")]).toEqual(["legacy", "2", "Test"]);
        }
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  }
}

describe("gateway routes, notifications and capabilities on v2", () => {
  test("an earlier notification keeps a rejected draft and blocks repeated saves while a write is pending", async () => {
    const { context, tab, errors } = await open(desktop, "legacy", "/admin/observability/deliveries?tab=legacy&notification=n-2");
    let release = () => {};
    try {
      let reject = true;
      const writes: unknown[] = [];
      const pendingWrite = new Promise<void>((resolve) => {
        release = resolve;
      });
      await tab.route(`${origin}/api/notifications/n-2`, async (route) => {
        writes.push(route.request().postDataJSON());
        if (!reject) await pendingWrite;
        await route.fulfill({ status: reject ? 503 : 200, json: reject ? { message: "unavailable" } : { success: true } });
      });
      await tab.getByRole("button", { name: "Bearbeiten" }).click();
      const dialog = tab.getByRole("dialog");
      await dialog.getByRole("textbox", { name: "Betreff" }).fill("Draft kept");
      const save = dialog.getByRole("button", { name: "Speichern" });
      await save.click();
      await dialog.getByText("Benachrichtigung konnte nicht aktualisiert werden.").waitFor();
      expect(await dialog.getByRole("textbox", { name: "Betreff" }).inputValue()).toBe("Draft kept");
      expect(await tab.locator('[data-k2-part="Toast"]').count()).toBe(0);
      await shoot(tab, "legacy-save-failed-light-1440");
      reject = false;
      const requested = tab.waitForRequest((request) => new URL(request.url()).pathname === "/api/notifications/n-2");
      await save.click();
      await requested;
      expect(await save.getAttribute("aria-busy")).toBe("true");
      expect(await save.getAttribute("aria-disabled")).toBe("true");
      await shoot(tab, "legacy-saving-light-1440");
      expect(writes).toHaveLength(2);
      expect(writes[1]).toEqual(writes[0]);
      const navigation = tab.waitForEvent("load");
      release();
      await navigation;
      await tab.waitForSelector('body[data-ready="true"]');
      expect(await tab.getByRole("dialog").count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      release();
      await context.close();
    }
  }, 60_000);

  test("each screen keeps the v2 rules at 1440, 1024 and 390 px, with normal and worst-case data", async () => {
    const cases: [string, string, string, View][] = [];
    for (const screen of Object.keys(ADDRESS)) {
      for (const view of [desktop, tablet, phone]) cases.push([screen, ADDRESS[screen]!, "normal", view]);
      for (const view of [desktop, tablet, phone]) cases.push([screen, ADDRESS[screen]!, "worst", view]);
    }
    cases.push(["capabilities", "/admin/observability/capabilities?request=request-0", "normal", desktop]);
    cases.push(["capabilities", "/admin/observability/capabilities?request=request-0", "normal", phone]);
    cases.push(["capabilities", "/admin/observability/capabilities?tab=apps", "normal", desktop]);
    cases.push(["legacy", "/admin/observability/deliveries?tab=legacy&notification=n-0", "normal", desktop]);
    cases.push(["legacy", "/admin/observability/deliveries?tab=legacy&notification=n-0", "worst", phone]);
    for (const [screen, address, state, view] of cases) {
      const name = `${screen}${/request=|notification=/.test(address) ? "-record" : address.includes("tab=apps") ? "-apps" : ""}-${state}-${view.width}`;
      const { context, tab, errors } = await open(view, screen, address, state);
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
  }, 300_000);

  for (const view of [desktop, phone])
    for (const screen of ["registry", "legacy"])
      test(`${view.width} px, ${screen}: the figures stand above the search, and the search directly above the list`, async () => {
        const { context, tab } = await open(view, screen, ADDRESS[screen]!);
        try {
          const order = await tab.evaluate(() => {
            const parts: [string, string][] = [
              ["figures", ".k2-cells"],
              ["search", '.k2-fbar input[type="search"]'],
              ["list", ".k2-table-scroll, .k2-table-phone"],
            ];
            return parts
              .map(([name, selector]) => {
                const part = [...window.document.querySelectorAll(selector)].find((element) => element.getClientRects().length > 0);
                return { name, top: part?.getBoundingClientRect().top ?? Number.NaN };
              })
              .sort((a, b) => a.top - b.top)
              .map(({ name }) => name);
          });
          expect(order).toEqual(["figures", "search", "list"]);
        } finally {
          await context.close();
        }
      }, 30_000);

  test("an earlier notification opens beside the list; it is edited in a dialog and sent again after a question", async () => {
    const { context, tab, errors } = await open(desktop, "legacy", ADDRESS.legacy!);
    try {
      await tab.getByRole("link", { name: /Willkommen 2/ }).click();
      await tab.waitForURL(/notification=n-2/);
      await tab.waitForSelector('body[data-ready="true"]');
      await tab.getByRole("button", { name: "Bearbeiten" }).click();
      const dialog = tab.getByRole("dialog");
      expect(await dialog.getByRole("textbox", { name: "Betreff" }).inputValue()).toBe("Willkommen 2");
      await dialog.getByRole("button", { name: "Abbrechen" }).click();
      await tab.getByRole("button", { name: "Erneut senden" }).click();
      await tab.getByRole("alertdialog").waitFor();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
});
