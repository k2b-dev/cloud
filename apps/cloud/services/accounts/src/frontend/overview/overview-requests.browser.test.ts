import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { appAppearanceStyle } from "@k2b/cloud/ssr/app-appearance";
import { describeV2Page, measureV2Layout } from "@k2b/ui/v2/testing";
import tailwind from "bun-plugin-tailwind";
import type { Browser, BrowserContext, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../../../../../../packages/ui/test/browser";
import "../../../../../../../packages/ui/test/solid-ssr-preload";
import { REQUESTS, REQUESTS_OLDEST, REQUESTS_OVERDUE } from "./overview-requests.fixture-data";

// The Accounts overview and the request list on v2: both keep the v2 rules at every width, the overview links to the
// places that replaced the old pages, and a request is denied in a v2 dialog. The test stands in for the server.
const ui = resolve(import.meta.dir, "../../../../../../../packages/ui");
const origin = "https://cloud.example.test";
// Accounts' appearance as its declaration gives it (`src/config.ts`), so the canvas has the colour of the real page.
const ACCOUNTS_CANVAS = appAppearanceStyle({ accent: "#4f46e5", background: { from: "#6366f1" } }) ?? "";
// a relative folder is read from the package, so a run on another machine can bring the pictures back
const shots = process.env.CLOUD_ACCOUNTS_V2_SHOTS ? resolve(import.meta.dir, "../../..", process.env.CLOUD_ACCOUNTS_V2_SHOTS) : undefined;

const buildHarness = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "OverviewRequests.browser-harness.tsx")],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-overview-requests-test",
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
  if (!build.success) throw new AggregateError(build.logs, "Overview and requests harness build failed");
  return build.outputs[0]!.text();
};

let browser: Browser;
let css: string;
let harness: string;
let icons: { css: string; font: string };
beforeAll(async () => {
  harness = await buildHarness();
  const iconCssUrl = import.meta.resolve("@k2b/ui/icons/tabler.css");
  const iconCss = await Bun.file(fileURLToPath(iconCssUrl)).text();
  const fontAsset = iconCss.match(/url\((\.\/[^)"']+\.woff2(?:[?#][^)"']*)?)\)/)?.[1];
  if (!fontAsset) throw new Error("@k2b/ui Tabler preset does not reference a WOFF2 asset");
  icons = { css: iconCss.replace(fontAsset, "/tabler-icons.woff2"), font: fileURLToPath(new URL(fontAsset, iconCssUrl)) };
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

type View = { width: number; height: number; touch: boolean; name: string };
const wide: View = { width: 1440, height: 900, touch: false, name: "1440" };
const narrow: View = { width: 1024, height: 768, touch: false, name: "1024" };
const phone: View = { width: 390, height: 844, touch: true, name: "390" };

type State = { worst?: boolean; huge?: boolean; full?: boolean; paged?: boolean; empty?: boolean; freeIpa?: boolean };
/** How many requests the server holds behind the first page of a state: the list asks the API for the rest. */
const heldRequests = (state: State) => (state.worst ? 1204 : state.paged ? 250 : 0);
/** One request as the API gives it, numbered as the fixture's first page numbers its rows. */
const apiRequest = (index: number) => ({
  id: `cccccccc-0000-4000-8000-${String(index).padStart(12, "0")}`,
  userId: null,
  email: `anfrage${index + 1}@solberg-kramer.example`,
  firstName: "Anfrage",
  lastName: String(index + 1),
  displayName: `Anfrage ${index + 1}`,
  phone: null,
  comment: null,
  status: "pending",
  createdAt: "2026-11-20T09:00:00.000Z",
});
const page = (state: State) =>
  `<!doctype html><html lang="de" class="light" data-state='${JSON.stringify(state)}'><head><meta charset="utf-8">` +
  `<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="${origin}/tabler-icons.css">` +
  `<style>${css}</style><style>html,body{height:100%;margin:0}#root{display:flex;flex:1;min-height:0;min-width:0}</style></head>` +
  `<body class="k2b-ui">${shellFrame('<div id="root"></div>')}<script src="/harness.js"></script></body></html>`;

/**
 * The Cloud shell around the screen, as Layout draws it: the tinted canvas in Accounts' colour, the icon rail with
 * Accounts open, and on the phone the shell's bar. Only the frame: its menus and search are the shell's own tests.
 */
const RAIL = ["home", "mail", "layout-kanban", "folders", "table", "notebook", "users-group", "settings"];
const shellFrame = (content: string) =>
  `<div class="cloud-app-canvas relative flex w-full min-h-dvh lg:h-dvh lg:overflow-hidden" data-layout-authenticated data-layout-full-page="true" style="${ACCOUNTS_CANVAS}">` +
  `<aside class="layout-rail w-14 shrink-0 flex-col max-lg:hidden lg:flex" aria-label="Apps">` +
  `<div class="layout-rail-logo flex h-[2.875rem] shrink-0 items-center justify-center"><span class="rail-item"><i class="ti ti-cloud text-xl"></i></span></div>` +
  `<nav class="layout-rail-navigation flex min-h-0 flex-1 flex-col items-center gap-1">${RAIL.map(
    (icon) => `<span class="rail-item${icon === "users-group" ? " rail-item-active" : ""}"><i class="ti ti-${icon} text-xl"></i></span>`,
  ).join("")}</nav></aside>` +
  `<div class="layout-shell-content flex min-h-0 min-w-0 flex-1 flex-col" data-cloud-app-area>` +
  `<header class="layout-header paper min-h-[2.875rem] shrink-0 items-center max-lg:px-2 max-lg:py-1.5 lg:px-3 lg:py-2 max-lg:flex lg:hidden" style="box-shadow:var(--ui-shadow-surface)"><span class="layout-header-title truncate font-semibold">Zugänge</span></header>` +
  `<main class="layout-content-main min-h-0 min-w-0 flex-1 flex flex-col k2-ui" data-k2-host-navigation>${content}</main></div></div>`;

type Seen = { pages: string[]; lists: string[]; denied: { id: string; body: unknown }[] };

const open = async (
  view: View,
  address: string,
  state: State = {},
  deny: { status: number; message?: string } = { status: 200 },
  // a script that runs in the page before its own, such as a watch for the moment the rows stand
  init?: { script: (rows: number) => void; arg: number },
  // how long one step may wait: a scale record of 1,000 rows stands later than a screen, in WebKit most of all
  wait = 10_000,
) => {
  const context: BrowserContext = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    deviceScaleFactor: 1,
    isMobile: view.touch,
    hasTouch: view.touch,
    reducedMotion: "reduce",
    colorScheme: "light",
  });
  const tab = await context.newPage();
  if (init) await tab.addInitScript(init.script, init.arg);
  tab.setDefaultTimeout(wait);
  const errors = pageErrors(tab);
  const seen: Seen = { pages: [], lists: [], denied: [] };
  await tab.route(`${origin}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/app/accounts" || url.pathname === "/app/accounts/requests") {
      seen.pages.push(`${url.pathname}${url.search}`);
      return route.fulfill({ contentType: "text/html; charset=utf-8", body: page(state) });
    }
    // the pages after the server's first, as the list asks for them at its end
    if (url.pathname === "/api/accounts/account-requests" && route.request().method() === "GET") {
      seen.lists.push(url.search);
      const page = Number(url.searchParams.get("page"));
      const perPage = Number(url.searchParams.get("per_page"));
      const total = heldRequests(state);
      const start = (page - 1) * perPage;
      const items = Array.from({ length: Math.max(0, Math.min(perPage, total - start)) }, (_, index) => apiRequest(start + index));
      return route.fulfill({
        json: {
          requests: items,
          pagination: { page, per_page: perPage, total, total_pages: Math.ceil(total / perPage), has_next: start + perPage < total },
        },
      });
    }
    const denied = url.pathname.match(/^\/api\/accounts\/account-requests\/([^/]+)\/deny$/);
    if (denied && route.request().method() === "POST") {
      seen.denied.push({ id: denied[1]!, body: route.request().postDataJSON() });
      return route.fulfill({ status: deny.status, json: { message: deny.message ?? "Request denied" } });
    }
    if (url.pathname === "/harness.js") return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: harness });
    if (url.pathname === "/tabler-icons.css") return route.fulfill({ contentType: "text/css", body: icons.css });
    if (url.pathname === "/tabler-icons.woff2") return route.fulfill({ path: icons.font });
    return route.fulfill({ status: 404, json: { message: "Not found" } });
  });
  await tab.goto(`${origin}${address}`);
  await tab.evaluate(() => document.fonts.ready);
  await settled(tab);
  return { context, tab, errors, seen };
};

const shoot = async (tab: Page, name: string) => {
  if (shots) await tab.screenshot({ path: join(shots, `a-${name}.png`) });
};

const expectClean = async (tab: Page) => {
  await tab.mouse.move(0, 0);
  const outline = await describeV2Page(tab, "#root");
  expect(outline.includes("Problems (") ? outline : "").toBe("");
  const layout = await measureV2Layout(tab, { root: "[data-k2-workspace]" });
  expect(layout.problems).toEqual([]);
};

describe("the Accounts overview on v2", () => {
  test("keeps the v2 rules at 1440, 1024 and 390 px, also in the worst case", async () => {
    for (const [name, state] of [
      ["overview-admin", {}],
      ["overview-worst", { worst: true }],
    ] as const) {
      for (const view of [wide, narrow, phone]) {
        const { context, tab, errors } = await open(view, "/app/accounts", state);
        try {
          await expectClean(tab);
          if (name === "overview-admin") {
            const changes = tab.locator('[data-k2-part="Digest.Entry"]');
            expect(await changes.count()).toBe(8);
            expect(await changes.first().getByRole("link").getAttribute("href")).toBe(
              "/app/accounts/groups/33333333-3333-4333-8333-000000000001",
            );
            expect(await changes.first().locator("time").getAttribute("datetime")).toBe("2026-11-20T08:42:00.000Z");
          }
          await shoot(tab, `${name}-light-${view.name}`);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }
    }
  }, 120_000);

  test("the logs menu leads to the system logs and to the activity kinds that replaced the old pages", async () => {
    const { context, tab, errors } = await open(wide, "/app/accounts");
    try {
      // who changed what: the audit log as sentences with the person, and the way to all of it
      expect(await tab.getByRole("list").filter({ hasText: "Mitglied hinzugefügt" }).getByRole("listitem").count()).toBe(8);
      await tab.getByText("Mitglied hinzugefügt").first().waitFor();
      expect(await tab.getByRole("link", { name: /Alle Aktivitäten/ }).getAttribute("href")).toBe("/app/accounts/activity");
      await tab.getByRole("button", { name: "Protokolle" }).click();
      const deleted = tab.getByRole("menuitem", { name: "Gelöschte Konten" });
      expect(await deleted.getAttribute("href")).toBe("/app/accounts/activity?kind=deleted");
      expect(await tab.getByRole("menuitem", { name: "Erinnerungsverlauf" }).getAttribute("href")).toBe(
        "/app/accounts/activity?kind=reminders",
      );
      await shoot(tab, "overview-logs-menu-light-1440");
      await tab.keyboard.press("Escape");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
});

describe("the request list on v2", () => {
  test("keeps the v2 rules at 1440, 1024 and 390 px, also in the worst case and empty", async () => {
    for (const [name, state, address] of [
      ["requests", {}, "/app/accounts/requests"],
      ["requests-all", {}, "/app/accounts/requests?status=all"],
      ["requests-worst", { worst: true }, "/app/accounts/requests"],
      ["requests-empty", { empty: true }, "/app/accounts/requests"],
    ] as const) {
      for (const view of [wide, narrow, phone]) {
        const { context, tab, errors } = await open(view, address, state);
        try {
          await expectClean(tab);
          if (name === "requests") {
            // one statement with the queue's one exception, and how long a request has waited where it is over a week
            const status = (await tab.locator("[data-status-row]").first().textContent()) ?? "";
            expect(status).toContain("8 warten");
            expect(status).toContain(`die älteste seit ${REQUESTS_OLDEST}`);
            expect(status).toContain(`${REQUESTS_OVERDUE} warten über eine Woche`);
            expect(await tab.locator("#root").textContent()).toContain("19 Tage");
          }
          await shoot(tab, `${name}-light-${view.name}`);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }
    }
  }, 180_000);

  /**
   * Opens the list with `count` rows and returns how long the page took from navigation to the rows in view, its nodes,
   * and how many rows it drew; then the last request comes into view by scrolling.
   */
  const measure = async (state: State, count: number) => {
    // marks the moment the table's rows stand; the table draws the rows in view at once, so its first drawn row is the
    // moment the view is ready. The time counts from the screen's own script (`screen-start` in the harness): before it,
    // WebKit parses the test page's inline stylesheet of about 5 MB for about 1 s, which no screen can change (#6152).
    const watch = () => {
      const observer = new MutationObserver(() => {
        if (!document.querySelector("[data-k2-part=Table] tbody tr[data-virtual-index]")) return;
        performance.mark("rows-ready");
        observer.disconnect();
      });
      observer.observe(document, { childList: true, subtree: true });
    };
    const { context, tab, errors } = await open(wide, "/app/accounts/requests", state, undefined, { script: watch, arg: count }, 10_000);
    try {
      await tab.locator("[data-k2-part=Table] tbody tr[data-virtual-index]").first().waitFor({ state: "attached" });
      const { ready, page } = await tab.evaluate(() => {
        const at = (name: string) => performance.getEntriesByName(name)[0]?.startTime ?? performance.now();
        return { ready: at("rows-ready") - at("screen-start"), page: at("rows-ready") };
      });
      const nodes = await tab.evaluate(() => document.querySelectorAll("*").length);
      const drawn = await tab.locator("[data-k2-part=Table] tbody tr[data-virtual-index]").count();
      await expectClean(tab);
      // every request stays reachable: at the end of the table's scroller stands the last one
      const last = tab.getByText(`Anfrage ${count}`, { exact: true });
      for (let step = 0; step < 20 && (await last.count()) === 0; step++) {
        await tab.evaluate(() => {
          const scroller = document.querySelector<HTMLElement>(".k2-table-scroll[data-virtual]");
          if (scroller) scroller.scrollTop = scroller.scrollHeight;
        });
        await tab.waitForTimeout(100);
      }
      await last.waitFor();
      expect(errors).toEqual([]);
      return { ready, page, nodes, drawn };
    } finally {
      await context.close();
    }
  };

  // The table draws only the rows in view (#6152), so a page of 100 and a list of 1,000 are equally small. The time depends
  // on the runner, so it is only logged (#6660).
  test("the largest page the server sends (100 requests) draws only the rows in view", async () => {
    const { ready, page, nodes, drawn } = await measure({ full: true }, 100);
    console.info(
      `requests full page: ${nodes} DOM nodes, ${drawn} rows drawn, ready ${Math.round(ready)} ms (page ${Math.round(page)} ms)`,
    );
    expect(drawn).toBeLessThan(100);
    expect(nodes).toBeLessThan(1500);
  }, 60_000);

  test("1,000 requests draw no more rows than a page of 100", async () => {
    const full = await measure({ full: true }, 100);
    const { ready, page, nodes, drawn } = await measure({ huge: true }, 1000);
    console.info(`requests huge: ${nodes} DOM nodes, ${drawn} rows drawn, ready ${Math.round(ready)} ms (page ${Math.round(page)} ms)`);
    expect(drawn).toBe(full.drawn);
    expect(nodes).toBe(full.nodes);
  }, 120_000);

  for (const view of [wide, phone])
    test(`${view.name}: the next page loads at the list's end in a request's shape, and a failed page says so there with its retry`, async () => {
      const { context, tab, errors, seen } = await open(view, "/app/accounts/requests", { paged: true });
      try {
        // the list holds 250: the server sent 100, the list asks for the next 100 by itself as its end comes near
        let fail = true;
        let release = () => {};
        const held = new Promise<void>((done) => {
          release = done;
        });
        await tab.route(`${origin}/api/accounts/account-requests?*`, async (route) => {
          const page = new URL(route.request().url()).searchParams.get("page");
          if (page === "2" && fail) return route.fulfill({ status: 503, json: { message: "Unavailable" } });
          if (page === "3") await held;
          if (!tab.isClosed()) await route.fallback();
        });
        // the table on a wide screen, its list of rows on the phone
        const scope = view === phone ? ".k2-table-phone" : "[data-k2-part=Table] table";
        // a person scrolling down: the list's last drawn row comes into view, again until the end shows what is asked
        const toEnd = async (until: () => Promise<boolean>) => {
          for (let step = 0; step < 60 && !(await until()); step++) {
            await tab.evaluate((scope) => {
              const rows = document.querySelectorAll(`${scope} [data-virtual-index]`);
              rows[rows.length - 1]?.scrollIntoView({ block: "end" });
            }, scope);
            await tab.waitForTimeout(80);
          }
        };
        const failed = tab.locator(`${scope} [data-k2-part=Failed]`);
        await toEnd(async () => (await failed.count()) > 0);
        await failed.waitFor();
        // no page buttons: the list grows at its end
        expect(await tab.getByRole("button", { name: /^(Weiter|Zurück)$/ }).count()).toBe(0);
        expect(await tab.getByRole("link", { name: /^(Weiter|Zurück)$/ }).count()).toBe(0);
        fail = false;
        await failed.getByRole("button").click();
        for (let step = 0; step < 100 && seen.lists.length === 0; step++) await tab.waitForTimeout(50);
        await failed.waitFor({ state: "detached" });

        // while the third page loads, the rows at the end have a request's shape: its avatar where a request has it
        const loading = tab.locator(`${scope} [data-k2-part=Loading]`);
        await toEnd(async () => (await loading.count()) > 0);
        await loading.first().waitFor();
        const shape = await tab.evaluate((scope) => {
          const box = (element: Element | null | undefined) => {
            const rect = element?.getBoundingClientRect();
            return rect ? { left: Math.round(rect.left), width: Math.round(rect.width), height: Math.round(rect.height) } : null;
          };
          const rows = [...document.querySelectorAll(`${scope} [data-virtual-index]`)].filter(
            (row) => row.querySelector(".k2-av") && !row.querySelector("[data-k2-part=Loading]"),
          );
          const real = rows.at(-1);
          const placeholder = document.querySelector(`${scope} [data-k2-part=Loading] .k2-row`);
          return {
            avatar: box(real?.querySelector(".k2-av")),
            placeholder: box(placeholder?.querySelector(".k2-av")),
            name: box(
              [...(real?.querySelectorAll("*") ?? [])].find(
                (node) => node.children.length === 0 && /^Anfrage \d+$/.test(node.textContent ?? ""),
              ),
            ),
            line: box(placeholder?.querySelector(".k2-row-l1 .k2-skel")),
            row: box(real),
            loadingRow: box(placeholder),
          };
        }, scope);
        expect(shape.placeholder).toEqual(shape.avatar);
        // its line starts where the name does, and the loading row is as high as a request's
        expect(shape.line?.left).toBe(shape.name?.left);
        expect(shape.loadingRow?.height).toBe(shape.row?.height);
        release();
        const last = tab.getByText("Anfrage 250", { exact: true });
        await toEnd(async () => (await last.count()) > 0);
        await last.waitFor();
        // the failed page 2 never reached the server's answer; its retry and page 3 did, each once
        expect(seen.lists.map((query) => new URLSearchParams(query).get("page"))).toEqual(["2", "3"]);
        expect(await tab.locator(`${scope} [data-virtual-index]`).count()).toBeLessThan(100);
        if (view === wide) {
          // scrolled, the head stays over the rows, its sticky first cell too ("Anfrage" over the rows' sticky names)
          const covered = await tab.evaluate(() =>
            [...document.querySelectorAll("[data-k2-part=Table] table thead th")].flatMap((cell) => {
              const rect = cell.getBoundingClientRect();
              const top = document.elementFromPoint(rect.left + 8, rect.top + rect.height / 2);
              return top && cell.contains(top) ? [] : [cell.textContent];
            }),
          );
          expect(covered).toEqual([]);
        }
        await shoot(tab, `requests-end-light-${view.name}`);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 90_000);

  // The count of the statement is never cut for its chip (#6164): on the phone "1.204 warten" stands whole, and the chip
  // "1180 warten über eine Woche" stands whole beside it or, where it has no room there, on a line of its own; a line
  // under the count starts on its edge.
  test("on the phone the head's count stands whole beside its long chip", async () => {
    const { context, tab, errors } = await open(phone, "/app/accounts/requests", { worst: true });
    try {
      const row = tab.locator("[data-k2-part=StatusRow]");
      await row.locator(".k2-chip").first().waitFor();
      const found = await row.evaluate((element) => {
        const lead = element.querySelector<HTMLElement>(".k2-status-lead")!;
        const leadBox = lead.getBoundingClientRect();
        const marks = element.querySelector<HTMLElement>(".k2-status-marks")!.getBoundingClientRect();
        const chip = element.querySelector<HTMLElement>(".k2-status-marks .k2-chip")!.getBoundingClientRect();
        // the chips and the figures in sight (a figure without room wraps out of its line's box) under the count
        const facts = element.querySelector<HTMLElement>(".k2-status-facts")?.getBoundingClientRect();
        const shownFacts = [...element.querySelectorAll<HTMLElement>(".k2-status-facts .k2-fact")]
          .map((fact) => fact.getBoundingClientRect())
          .filter((fact) => facts !== undefined && fact.top >= facts.top - 0.5 && fact.bottom <= facts.bottom + 0.5);
        const below = [
          ...[...element.querySelectorAll<HTMLElement>(".k2-status-marks .k2-chip")].map((part) => part.getBoundingClientRect()),
          ...shownFacts,
        ].filter((part) => part.top >= leadBox.bottom - 0.5);
        return {
          lead: lead.textContent,
          whole: lead.scrollWidth <= lead.clientWidth,
          chip: chip.right <= marks.right + 0.5 && chip.bottom <= marks.bottom + 0.5 && chip.top >= marks.top - 0.5,
          edge: below.length === 0 || Math.abs(Math.min(...below.map((part) => part.left)) - leadBox.left) <= 0.5,
          held: element.getBoundingClientRect().bottom >= marks.bottom - 0.5,
        };
      });
      expect(found).toEqual({ lead: "1.204 warten", whole: true, chip: true, edge: true, held: true });
      await shoot(tab, "requests-head-light-390");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("on the phone a pending request opens its page, where it is created or denied", async () => {
    const { context, tab, errors } = await open(phone, "/app/accounts/requests");
    try {
      const row = tab.locator("[data-k2-part=Row]").filter({ hasText: REQUESTS[0]!.name }).first();
      expect(await row.locator("a").first().getAttribute("href")).toBe(`/app/accounts/users/new?request=${REQUESTS[0]!.id}`);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("“Ablehnen” asks in a v2 dialog with an optional reason, denies once, and shows the list again", async () => {
    const { context, tab, errors, seen } = await open(wide, "/app/accounts/requests");
    try {
      await tab.getByRole("button", { name: "Ablehnen" }).first().click();
      const dialog = tab.locator("[data-k2-part=Dialog]");
      await dialog.waitFor();
      expect(await dialog.getByRole("heading").first().textContent()).toBe("Kontoanfrage ablehnen");
      expect(await dialog.textContent()).toContain(REQUESTS[0]!.email);
      await dialog.getByRole("textbox").fill("Bitte über die Personalabteilung anfragen.");
      await shoot(tab, "requests-deny-light-1440");
      const before = seen.pages.length;
      await dialog.getByRole("button", { name: "Anfrage ablehnen" }).click();
      await tab.waitForFunction(() => !document.querySelector("[data-k2-part=Dialog]"));
      expect(seen.denied).toEqual([{ id: REQUESTS[0]!.id, body: { reason: "Bitte über die Personalabteilung anfragen." } }]);
      await tab.waitForFunction(() => document.querySelector("[data-k2-workspace]") !== null);
      expect(seen.pages.length).toBeGreaterThan(before);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a refused denial keeps the dialog open with the service's sentence; cancel denies nothing", async () => {
    const { context, tab, errors, seen } = await open(
      wide,
      "/app/accounts/requests",
      {},
      { status: 400, message: "Die Anfrage ist nicht mehr offen." },
    );
    try {
      await tab.getByRole("button", { name: "Ablehnen" }).nth(1).click();
      const dialog = tab.locator("[data-k2-part=Dialog]");
      await dialog.waitFor();
      await dialog.getByRole("button", { name: "Anfrage ablehnen" }).click();
      await dialog.getByText("Die Anfrage ist nicht mehr offen.").waitFor();
      expect(seen.denied).toEqual([{ id: REQUESTS[1]!.id, body: {} }]);
      await dialog.getByRole("button", { name: "Abbrechen" }).click();
      await tab.waitForFunction(() => !document.querySelector("[data-k2-part=Dialog]"));
      expect(seen.denied).toHaveLength(1);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
});
