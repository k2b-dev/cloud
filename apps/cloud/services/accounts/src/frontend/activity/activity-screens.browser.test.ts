import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describeV2Page, measureV2Layout } from "@k2b/ui/v2/testing";
import tailwind from "bun-plugin-tailwind";
import type { Browser, BrowserContext, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../../../../../../packages/ui/test/browser";
import "../../../../../../../packages/ui/test/solid-ssr-preload";
import { BATCH_ID, batch, RECIPIENTS, recipient } from "../notifications/render-fixture";
import { DELETED, REMINDERS } from "./render-fixture";

// An administrator works on the activity page on v2: filters the audit log, switches the kind, starts a notification
// batch beside the list and sends a draft after a second look. The test stands in for the server: every page answers
// with the harness, which renders the screen of the address from invented samples, and the API answers from the test.
const root = mkdtempSync(join(tmpdir(), "accounts-activity-browser-"));
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const ui = resolve(import.meta.dir, "../../../../../../../packages/ui");
const origin = "https://cloud.example.test";
const shots = process.env.CLOUD_ACCOUNTS_V2_SHOTS;

const buildHarness = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "ActivityScreens.browser-harness.tsx")],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-activity-screens-test",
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
  if (!build.success) throw new AggregateError(build.logs, "Activity screens harness build failed");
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
type State = { worst?: boolean; huge?: boolean; empty?: boolean; status?: "draft" | "running" | "completed_with_errors" };

const page = (state: State) =>
  `<!doctype html><html lang="de" class="light" data-state='${JSON.stringify(state)}'><head><meta charset="utf-8">` +
  `<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="${origin}/tabler-icons.css">` +
  `<style>${css}</style><style>html,body{height:100%;margin:0}#root{position:fixed;inset:0;display:flex}</style></head>` +
  `<body class="k2b-ui k2-ui" data-k2-host-navigation><div id="root"></div><script src="/harness.js"></script></body></html>`;

type Seen = { pages: string[]; previews: unknown[]; created: unknown[]; finalized: unknown[]; retried: string[]; entities: string[] };

const open = async (view: View, address: string, state: State = {}) => {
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
  const seen: Seen = { pages: [], previews: [], created: [], finalized: [], retried: [], entities: [] };
  await tab.route(`${origin}/**`, async (route) => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    if (url.pathname.startsWith("/app/accounts/activity")) {
      seen.pages.push(`${url.pathname}${url.search}`);
      return route.fulfill({ contentType: "text/html; charset=utf-8", body: page(state) });
    }
    if (url.pathname === "/api/accounts/entities") {
      seen.entities.push(url.search);
      const kinds = url.searchParams.get("kinds") ?? "";
      const items = kinds.includes("group")
        ? [{ kind: "group", group: { id: "33333333-3333-4333-8333-000000000001", name: "Verkauf", provider: "local" } }]
        : [
            {
              kind: "user",
              user: { id: RECIPIENTS[0]!.userId, uid: "milan.horvat", displayName: "Milan Horvat", mail: "milan@solberg-kramer.example" },
            },
          ];
      return route.fulfill({ json: { items } });
    }
    if (url.pathname === "/api/accounts/notifications/batches/preview" && method === "POST") {
      seen.previews.push(route.request().postDataJSON());
      return route.fulfill({
        json: { targetCount: 12, deliverableCount: 11, skippedNoEmailCount: 1, duplicateCount: 0, recipientHash: "r-1" },
      });
    }
    if (url.pathname === "/api/accounts/notifications/batches" && method === "POST") {
      seen.created.push(route.request().postDataJSON());
      return route.fulfill({ status: 201, json: { id: BATCH_ID } });
    }
    if (url.pathname === `/api/accounts/notifications/batches/${BATCH_ID}/finalize`) {
      seen.finalized.push(route.request().postDataJSON());
      return route.fulfill({ json: { ok: true } });
    }
    if (url.pathname.includes("/retry")) {
      seen.retried.push(url.pathname);
      return route.fulfill({ json: { ok: true } });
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
  if (shots) await tab.screenshot({ path: join(shots, `b-${name}.png`) });
};

const expectClean = async (tab: Page) => {
  // a row under the pointer shows its hover frame; the rules judge the resting page
  await tab.mouse.move(0, 0);
  const outline = await describeV2Page(tab, "#root");
  // the whole outline names each problem when one is found
  expect(outline.includes("Problems (") ? outline : "").toBe("");
  const layout = await measureV2Layout(tab, { root: "[data-k2-workspace]" });
  expect(layout.problems).toEqual([]);
};

/** The entries a list shows: table rows, or the sentences of the audit log. */
const ENTRY = '[data-k2-part="Table"] tbody tr, [data-k2-part="Digest.Entry"]';
const rows = (tab: Page) => tab.locator(ENTRY).count();

describe("the activity page on v2", () => {
  test("every screen keeps the v2 rules at 1440, 1024 and 390 px, also with worst-case data", async () => {
    const screens: [string, string, State][] = [
      ["audit", "/app/accounts/activity", {}],
      ["audit-worst", "/app/accounts/activity", { worst: true }],
      ["notifications", "/app/accounts/activity?kind=notifications", {}],
      ["notifications-worst", "/app/accounts/activity?kind=notifications", { worst: true }],
      ["new-batch", "/app/accounts/activity?kind=notifications&new=1", {}],
      ["batch", `/app/accounts/activity/notifications/${BATCH_ID}`, {}],
      ["batch-worst", `/app/accounts/activity/notifications/${BATCH_ID}`, { worst: true }],
      ["batch-draft", `/app/accounts/activity/notifications/${BATCH_ID}`, { status: "draft" }],
      ["reminders", "/app/accounts/activity?kind=reminders", {}],
      ["deleted", "/app/accounts/activity?kind=deleted&entry=77777777-7777-4777-8777-000000000002", {}],
    ];
    for (const [name, address, state] of screens) {
      for (const view of [wide, narrow, phone]) {
        const { context, tab, errors } = await open(view, address, state);
        try {
          await shoot(tab, `${name}-light-${view.name}`);
          await expectClean(tab);
          if (name === "audit") {
            const changes = tab.locator('[data-k2-part="Digest.Entry"]');
            expect(await changes.first().locator("time").getAttribute("datetime")).toBe("2026-11-20T15:30:00.000Z");
            expect(await changes.first().getByRole("link").getAttribute("href")).toBe(
              "/app/accounts/users/55555555-5555-4555-8555-000000000100",
            );
            for (const reason of ["Nur Administratoren dürfen Passwörter zurücksetzen.", "SMTP: connection refused"]) {
              const note = changes.getByText(reason, { exact: true }).first();
              expect(
                await note.evaluate((n) => n.clientWidth > 0 && n.scrollWidth <= n.clientWidth && n.scrollHeight <= n.clientHeight),
              ).toBe(true);
            }
          }
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }
    }
  }, 300_000);

  // The log draws in a Canvas, whose inside `measureV2Layout` leaves to the page: only this test sees its edges.
  for (const view of [wide, narrow, phone])
    test(`${view.width} px: search, quick filters, days, events and pagination of the audit log share both edges`, async () => {
      const edge = view.touch ? 16 : 20;
      const states: Record<string, State> = { dense: {}, worst: { worst: true }, huge: { huge: true }, empty: { empty: true } };
      for (const [name, state] of Object.entries(states)) {
        const { context, tab, errors } = await open(view, "/app/accounts/activity", state);
        try {
          await tab.getByRole("link", { name: "Fehlgeschlagen", exact: true }).waitFor();
          const seen = await tab.evaluate(() => {
            const log = document.querySelector('[data-scroll-preserve="accounts-audit"]')!;
            const start = log.getBoundingClientRect().left;
            // a scroll bar that takes room (WebKit) stands beside the log, not in it
            const end = start + log.clientWidth;
            /** How far what the parts show stays from the start and the end of the log; each distance once. */
            const insets = (parts: string) => {
              const boxes = [...log.querySelectorAll(parts)].map((part) => {
                const shown = document.createRange();
                shown.selectNodeContents(part);
                return shown.getBoundingClientRect();
              });
              return {
                left: [...new Set(boxes.map((box) => Math.round(box.left - start)))],
                right: [...new Set(boxes.map((box) => Math.round(end - box.right)))],
              };
            };
            const quick = insets('a[href*="outcome=failed"], a[href*="automatic=yes"]');
            const days = insets("h3");
            const events = insets('[data-k2-part="Digest.Entry"] > .k2-row');
            return {
              search: insets(".k2-fbar-search").left,
              quick: { count: quick.left.length, start: Math.min(...quick.left), end: Math.min(...quick.right) },
              days: days.left,
              signs: insets('[data-k2-part="Digest.Entry"] .k2-row-lead').left,
              times: insets('[data-k2-part="Digest.Entry"] time').right,
              pager: insets(':has(> a[href*="after="])'),
              closest: Math.min(...[quick, days, events].flatMap((part) => [...part.left, ...part.right])),
              sideways: log.scrollWidth - log.clientWidth,
            };
          });
          const listed = state.empty ? [] : [edge];
          const paged = state.worst || state.huge ? [edge] : [];
          expect(seen, `${name} at ${view.width} px`).toEqual({
            search: [edge],
            // beside the search they end above the times; on the phone they start under it
            quick: view.touch ? { count: 2, start: edge, end: expect.any(Number) } : { count: 2, start: expect.any(Number), end: edge },
            days: listed,
            signs: listed,
            // on the phone the time follows the name under the sentence
            times: view.touch ? expect.any(Array) : listed,
            pager: { left: paged, right: paged },
            closest: edge,
            sideways: 0,
          });
          await shoot(tab, `audit-edges-${name}-light-${view.name}`);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }
    }, 60_000);

  test("lists of thousands of entries keep a bounded DOM", async () => {
    for (const [address, most] of [
      ["/app/accounts/activity", 100],
      ["/app/accounts/activity?kind=notifications", 50],
      [`/app/accounts/activity/notifications/${BATCH_ID}`, 100],
    ] as const) {
      const { context, tab, errors } = await open(wide, address, { huge: true });
      try {
        await tab
          .locator(ENTRY)
          .first()
          .waitFor({ state: "attached" })
          .catch(async (cause) => {
            throw new Error(`no rows: ${JSON.stringify(errors)} ${(await tab.locator("#root").textContent())?.slice(0, 400)}`, { cause });
          });
        const ready = Number(await tab.evaluate(() => document.documentElement.dataset.renderMs));
        const elements = await tab.evaluate(() => document.querySelectorAll("*").length);
        // The time depends on the runner, so it is only logged; the size of the page does not (#6660).
        console.info(`[scale] ${address}: rendered in ${ready} ms, ${elements} elements`);
        expect(await rows(tab)).toBeLessThanOrEqual(most);
        expect(elements).toBeLessThan(8_000);
        const forward = tab.getByRole("link", { name: "Weiter" });
        if (address === "/app/accounts/activity") await forward.first().waitFor();
        else {
          expect(await forward.count()).toBe(0);
          expect(await tab.locator("[data-virtual-index]:visible").count()).toBeGreaterThan(0);
          expect(await rows(tab)).toBeLessThan(most);
        }
        await shoot(
          tab,
          `huge-${address.includes("kind=") ? "notifications" : address.includes("/notifications/") ? "batch" : "audit"}-light-1440`,
        );
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 120_000);

  for (const view of [wide, phone])
    for (const recipients of [false, true])
      test(`${view.width} px: scrolling through ${recipients ? "recipients" : "batches"} keeps the status, retries and reaches the last row`, async () => {
        const size = recipients ? 100 : 50;
        const status = recipients ? "error" : "completed";
        const path = recipients
          ? `/app/accounts/activity/notifications/${BATCH_ID}?status=${status}`
          : `/app/accounts/activity?kind=notifications&status=${status}`;
        const url = "/api/accounts/notifications/batches" + (recipients ? `/${BATCH_ID}/recipients` : "");
        const { tab, context, seen, errors } = await open(view, path, { huge: true });
        try {
          const queries: string[] = [];
          await tab.route(`**${url}?**`, (route) => {
            const { search, searchParams } = new URL(route.request().url());
            queries.push(search);
            if (queries.length === 1) return route.fulfill({ status: 503, json: { message: "Unavailable" } });
            const page = Number(searchParams.get("page"));
            const start = (page - 1) * size;
            const total = 2 * size + 3;
            const indexes = Array.from({ length: Math.min(size, total - start) }, (_, index) => start + index);
            return route.fulfill({
              json: {
                pagination: { page, per_page: size, total, total_pages: 3, has_next: page < 3 },
                ...(recipients
                  ? { recipients: indexes.map((index) => recipient(index, "error", "failed", { displayName: `Person ${index}` })) }
                  : { batches: indexes.map((index) => batch(index, { subject: `Versand ${index}`, status: "completed" })) }),
              },
            });
          });
          // A recipient table scrolls together with the delivery summary above it.
          const viewport = tab
            .locator(
              view.touch
                ? ".k2-ws-main > .k2-split"
                : recipients
                  ? ".k2-pane > .k2-scroll:has(.k2-table-scroll:visible)"
                  : ".k2-table-scroll:visible",
            )
            .first();
          const toEnd = () =>
            viewport.evaluate((el) => {
              el.scrollTop = el.scrollHeight;
            });
          const row = (index: number) =>
            tab.locator(`[data-virtual-index="${index}"]:visible`).filter({ hasText: `${recipients ? "Person" : "Versand"} ${index}` });
          await toEnd();
          const retry = tab.getByRole("button", { name: "Erneut versuchen" });
          await retry.waitFor();
          expect(queries).toHaveLength(1);
          expect(await tab.locator(`[data-virtual-index="${size - 1}"]:visible`).count()).toBe(1);
          await retry.click();
          await row(size).waitFor();
          // Retry moves the focus to the first new row on the next frame.
          await settled(tab);
          await toEnd();
          const last = row(size * 2 + 2);
          await last.waitFor();
          expect(queries[0]).toBe(queries[1]);
          expect(queries.map((query) => Object.fromEntries(new URLSearchParams(query)))).toEqual(
            [2, 2, 3].map((page) => ({ page: String(page), per_page: String(size), status })),
          );
          expect(await tab.locator("[data-virtual-index]:visible").count()).toBeLessThan(size);
          expect(seen.pages).toEqual([path]);
          if (recipients) {
            expect(await last.textContent()).toContain("E-Mail: Fehlgeschlagen");
            if (!view.touch) {
              await last.getByRole("button", { name: "Aktionen für Person 202" }).click();
              const retry = tab.waitForRequest((request) => request.url().endsWith("/retry"));
              await tab.getByRole("menuitem", { name: "Erneut senden" }).click();
              await retry;
              expect(seen.retried).toEqual([`${url}/${recipient(202, "error", "failed").userId}/retry`]);
            }
          } else expect(await last.locator("a").first().getAttribute("href")).toBe(`/app/accounts/activity/notifications/${batch(102).id}`);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }, 60_000);

  test("a saved batch page continues with its filter and shows a batch crossing the page boundary once", async () => {
    const path = "/app/accounts/activity?kind=notifications&status=completed&page=2";
    const { tab, context, seen, errors } = await open(wide, path, { huge: true });
    try {
      const calls: string[] = [];
      await tab.route("**/api/accounts/notifications/batches?**", (route) => {
        calls.push(new URL(route.request().url()).search);
        return route.fulfill({
          json: {
            batches: [
              batch(49, { subject: "Aktualisierter Versand", status: "completed" }),
              batch(50, { subject: "Letzter Versand", status: "completed" }),
            ],
            pagination: { page: 3, per_page: 50, total: 102, total_pages: 3, has_next: false },
          },
        });
      });
      const start = tab.getByRole("link", { name: "Vom Anfang anzeigen" });
      expect(Object.fromEntries(new URL((await start.getAttribute("href"))!, origin).searchParams)).toEqual({
        kind: "notifications",
        status: "completed",
      });
      await tab.locator(".k2-pane > .k2-scroll:has(.k2-table-scroll:visible)").evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      await tab.locator('tr[data-virtual-index="50"]').filter({ hasText: "Letzter Versand" }).waitFor();
      expect(await tab.locator('tr[data-virtual-index="49"]').textContent()).toContain("Aktualisierter Versand");
      expect(calls.map((search) => Object.fromEntries(new URLSearchParams(search)))).toEqual([
        { page: "3", per_page: "50", status: "completed" },
      ]);
      expect(seen.pages).toEqual([path]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a bounced mail stays visible on later pages and losing access hides every recipient", async () => {
    const { tab, context, errors } = await open(wide, `/app/accounts/activity/notifications/${BATCH_ID}`, { huge: true });
    try {
      await tab.route("**/api/accounts/notifications/batches/*/recipients?**", (route) => {
        const page = Number(new URL(route.request().url()).searchParams.get("page"));
        if (page === 3) return route.fulfill({ status: 403, json: {} });
        if (page === 1)
          return route.fulfill({
            json: {
              recipients: [recipient(0, "sent", "sent", { displayName: "Wieder sichtbar" })],
              pagination: { page: 1, per_page: 100, total: 1, total_pages: 1, has_next: false },
            },
          });
        return route.fulfill({
          json: {
            recipients: Array.from({ length: 100 }, (_, i) =>
              recipient(100 + i, "sent", i === 0 ? "bounced" : "sent", { displayName: `Person ${100 + i}` }),
            ),
            pagination: { page: 2, per_page: 100, total: 201, total_pages: 3, has_next: true },
          },
        });
      });
      const end = () =>
        tab.locator(".k2-pane > .k2-scroll:has(.k2-table-scroll:visible)").evaluate((el) => {
          el.scrollTop = el.scrollHeight;
        });
      await end();
      const entry = tab.locator('tr[data-virtual-index="100"]').filter({ hasText: "Person 100" });
      await entry.waitFor();
      expect(await entry.textContent()).toContain("E-Mail: Unzustellbar");
      await end();
      await tab.getByRole("button", { name: "Erneut versuchen" }).waitFor();
      expect(await tab.locator("[data-virtual-index]").count()).toBe(0);
      await tab.getByRole("button", { name: "Erneut versuchen" }).click();
      await tab.locator('tr[data-virtual-index="0"]').filter({ hasText: "Wieder sichtbar" }).waitFor();
      expect(await tab.locator("tr[data-virtual-index]").count()).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  for (const view of [wide, phone])
    test(`${view.width} px: a delivery that is sent again shows its new time and how often it was tried, in the row that stays`, async () => {
      const { tab, context, seen, errors } = await open(view, `/app/accounts/activity/notifications/${BATCH_ID}`, { huge: true });
      tab.on("console", (message) => {
        if (message.type() === "error") errors.push(message.text());
      });
      try {
        // the server's answer before and after the retry: the row's time gets a second text, and its status loses one
        const answer = (again: boolean) =>
          Array.from({ length: 3 }, (_, index) =>
            index === 1 && !again
              ? recipient(101, "error", "failed", { displayName: "Person 101", attemptCount: 1, sentAt: "2026-11-20T07:10:00.000Z" })
              : recipient(100 + index, "sent", "sent", {
                  displayName: `Person ${100 + index}`,
                  attemptCount: index === 1 ? 2 : 1,
                  sentAt: index === 1 ? "2026-11-20T07:25:00.000Z" : "2026-11-20T07:10:00.000Z",
                }),
          );
        await tab.route("**/api/accounts/notifications/batches/*/recipients?**", (route) => {
          const page = Number(new URL(route.request().url()).searchParams.get("page"));
          const recipients =
            page === 1
              ? Array.from({ length: 100 }, (_, index) => recipient(index, "sent", "sent", { displayName: `Person ${index}` }))
              : answer(seen.retried.length > 0);
          return route.fulfill({
            json: { recipients, pagination: { page, per_page: 100, total: 103, total_pages: 2, has_next: page < 2 } },
          });
        });
        // the shell's refresh finds the page unchanged, so the screen reads its loaded rows again
        await tab.evaluate(() =>
          Object.assign(globalThis, { [Symbol.for("@k2b/ssr/nav-swap")]: { refresh: () => Promise.resolve("refreshed") } }),
        );
        await tab
          .locator(view.touch ? ".k2-ws-main > .k2-split" : ".k2-pane > .k2-scroll:has(.k2-table-scroll:visible)")
          .first()
          .evaluate((element) => {
            element.scrollTop = element.scrollHeight;
          });
        const row = tab.locator('[data-virtual-index="101"]:visible').filter({ hasText: "Person 101" });
        await row.waitFor();
        await settled(tab);
        const element = await row.elementHandle();
        const texts = () =>
          row.evaluate((row) =>
            row.matches("tr")
              ? [...row.querySelectorAll(":scope > td")]
                  .slice(2, 4)
                  .map((cell) => [...cell.querySelectorAll<HTMLElement>(".k2-cell-line")].map((line) => line.innerText.trim()))
              : [...row.querySelectorAll<HTMLElement>(".k2-row-time, .k2-row-marks")].map((part) => part.innerText.trim()),
          );
        expect(await texts()).toEqual(
          view.touch ? ["20. Nov. 2026, 08:10", "Fehler"] : [["Fehler", "E-Mail: Fehlgeschlagen"], ["20. Nov. 2026, 08:10"]],
        );
        await shoot(tab, `batch-before-retry-light-${view.name}`);
        if (view.touch) await tab.getByRole("button", { name: "Fehlgeschlagene erneut senden" }).first().click();
        else {
          await row.getByRole("button", { name: "Aktionen für Person 101" }).click();
          await tab.getByRole("menuitem", { name: "Erneut senden" }).click();
        }
        await row.filter({ hasText: "08:25" }).waitFor();
        await settled(tab);
        await shoot(tab, `batch-after-retry-light-${view.name}`);
        expect(await texts()).toEqual(
          view.touch ? ["20. Nov. 2026, 08:25", "Gesendet"] : [["Gesendet"], ["20. Nov. 2026, 08:25", "2 Versuche"]],
        );
        expect(await element?.evaluate((row) => row.isConnected)).toBe(true);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  for (const view of [wide, phone])
    for (const deleted of [false, true])
      test(`${view.width} px: scrolling through the ${deleted ? "deletion" : "reminder"} history preserves search, filter and record`, async () => {
        const kind = deleted ? "deleted" : "reminders";
        const filter: Record<string, string> = deleted ? { reason: "manual_delete" } : { status: "pending" };
        const path = `/app/accounts/activity?kind=${kind}&q=team&${deleted ? "reason=manual_delete" : "status=pending"}`;
        const { tab, context, seen, errors } = await open(view, path, { huge: true });
        try {
          const queries: string[] = [];
          const item = deleted ? { ...DELETED[1]!, displayName: "Team Nord" } : { ...REMINDERS[2]!, displayName: "Team Nord" };
          await tab.route(`**/api/accounts/audit/${deleted ? "deleted-accounts" : "reminders"}?**`, (route) => {
            queries.push(new URL(route.request().url()).search);
            return route.fulfill({
              json: { items: [item], pagination: { page: 2, per_page: 100, total: 101, total_pages: 2, has_next: false } },
            });
          });
          expect(await tab.getByRole("link", { name: "Weiter", exact: true }).count()).toBe(0);
          const viewport = tab
            .locator(
              view.touch && deleted
                ? ".k2-ws-main > .k2-split"
                : ".k2-pane > .k2-scroll:has(.k2-table-scroll:visible, .k2-table-phone:visible)",
            )
            .last();
          await viewport.evaluate((el) => {
            el.scrollTop = el.scrollHeight;
          });
          const row = tab.locator('[data-virtual-index="100"]:visible').filter({ hasText: "Team Nord" });
          await row.waitFor();
          expect(queries.map((search) => Object.fromEntries(new URLSearchParams(search)))).toEqual([
            { page: "2", per_page: "100", search: "team", ...filter },
          ]);
          expect(await tab.locator("[data-virtual-index]:visible").count()).toBeLessThan(100);
          expect(seen.pages).toEqual([path]);
          if (deleted) {
            const link = row.locator("a").first();
            expect(Object.fromEntries(new URL((await link.getAttribute("href"))!, origin).searchParams)).toEqual({
              kind,
              q: "team",
              reason: "manual_delete",
              page: "2",
              entry: item.id,
            });
            await link.click();
            await tab.getByText("Austritt zum 31.10.", { exact: true }).first().waitFor();
          } else expect(await row.textContent()).toContain("Ausstehend");
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }, 60_000);

  test("a filter of the audit log writes the address and the log shows its events", async () => {
    const { context, tab, errors, seen } = await open(wide, "/app/accounts/activity");
    try {
      const all = await rows(tab);
      await tab.getByRole("button", { name: "Filter", exact: true }).click();
      await tab.getByRole("menuitem", { name: /Ergebnis/ }).click();
      await tab.getByRole("option", { name: /Abgelehnt/ }).click();
      await tab.waitForFunction(() => new URL(location.href).searchParams.get("outcome") === "denied");
      await tab.waitForFunction(([selector, count]) => document.querySelectorAll(selector).length < count, [ENTRY, all] as const);
      expect(seen.pages.at(-1)).toContain("outcome=denied");
      expect(await tab.locator('[data-k2-part="Digest"]').first().textContent()).toContain("Abgelehnt");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("another kind opens with its own filters and none of the audit log's", async () => {
    const { context, tab, errors } = await open(wide, "/app/accounts/activity?outcome=denied");
    try {
      // the kinds are the head's tabs: another one opens its own list, without the audit log's filters
      await tab
        .locator("[data-k2-part=Tabs]")
        .getByRole("link", { name: /Benachrichtigungen/ })
        .click();
      await tab.waitForFunction(() => location.search === "?kind=notifications");
      await tab.getByRole("link", { name: "Neue Benachrichtigung" }).first().waitFor();
      expect(await tab.locator("[data-k2-part=Table]").textContent()).toContain("Wartungsfenster heute Nacht");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("“New notification” opens the form beside the list; a draft is created after a fresh preview and opens", async () => {
    const { context, tab, errors, seen } = await open(wide, "/app/accounts/activity?kind=notifications");
    try {
      await tab.getByRole("link", { name: "Neue Benachrichtigung" }).first().click();
      await tab.waitForFunction(() => new URL(location.href).searchParams.get("new") === "1");
      const form = tab.locator("[data-k2-part=Pane]").filter({ hasText: "Neuer Benachrichtigungslauf" }).last();
      await form.getByRole("textbox", { name: /Betreff/ }).fill("Inventur am Samstag");
      await form.getByRole("textbox", { name: /Inhalt/ }).fill("Bitte bis 10 Uhr da sein.");
      await form.getByRole("combobox").first().fill("mi");
      await tab.getByRole("option", { name: /Milan Horvat/ }).click();
      await tab.waitForFunction(() => document.body.textContent?.includes("11"));
      expect(seen.previews.at(-1)).toEqual({ selection: { userIds: [RECIPIENTS[0]!.userId], groupIds: [] } });
      await shoot(tab, "new-batch-filled-light-1440");
      await form.getByRole("button", { name: "Entwurf erstellen" }).click();
      await tab.waitForFunction((id) => location.pathname.endsWith(id), BATCH_ID);
      expect(seen.created).toEqual([
        {
          subject: "Inventur am Samstag",
          bodyMarkdown: "Bitte bis 10 Uhr da sein.",
          selection: { userIds: [RECIPIENTS[0]!.userId], groupIds: [] },
        },
      ]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a failed recipient review keeps the draft, reports once and retries from the button", async () => {
    for (const view of [wide, phone]) {
      const { context, tab, errors, seen } = await open(view, `/app/accounts/activity/notifications/${BATCH_ID}`, { status: "draft" });
      const release = Promise.withResolvers<void>();
      let attempts = 0;
      try {
        await tab.route("**/api/accounts/notifications/batches/preview", async (route) => {
          attempts++;
          if (attempts > 1) return route.fallback();
          await release.promise;
          return route.fulfill({ status: 503, json: { message: "Die Empfänger konnten nicht geprüft werden." } });
        });
        const review = tab.getByRole("button", { name: "Versand prüfen" }).first();
        await review.click();
        await tab.waitForFunction(() => document.querySelector('[data-k2-part="Button"][aria-busy="true"]') !== null);
        expect(await review.isDisabled()).toBe(true);
        expect(await tab.locator('[data-k2-part="Dialog"]').count()).toBe(0);
        await shoot(tab, `batch-review-busy-light-${view.name}`);
        release.resolve();
        const failure = tab.getByText("Die Empfänger konnten nicht geprüft werden.", { exact: true });
        await failure.waitFor();
        expect(await failure.count()).toBe(1);
        expect(await review.getAttribute("aria-busy")).toBeNull();
        await shoot(tab, `batch-review-failed-light-${view.name}`);
        await tab.getByRole("button", { name: "Erneut versuchen" }).click();
        await tab.locator('[data-k2-part="Dialog"]').waitFor();
        expect(attempts).toBe(2);
        expect(seen.previews).toHaveLength(1);
        expect(errors).toEqual([]);
      } finally {
        release.resolve();
        await context.close();
      }
    }
  }, 60_000);

  test("a draft is sent after a second look, and a failed recipient is sent again", async () => {
    const draft = await open(wide, `/app/accounts/activity/notifications/${BATCH_ID}`, { status: "draft" });
    try {
      await draft.tab.getByRole("button", { name: "Versand prüfen" }).first().click();
      const dialog = draft.tab.locator("[data-k2-part=Dialog]");
      await dialog.waitFor();
      const send = dialog.getByRole("button", { name: "Versand starten" });
      expect(await send.isDisabled()).toBe(true);
      await dialog.getByRole("checkbox").check();
      await shoot(draft.tab, "batch-finalize-light-1440");
      await send.click();
      await draft.tab.waitForFunction(() => !document.querySelector("[data-k2-part=Dialog]"));
      expect(draft.seen.finalized).toEqual([
        { expectedSelectionHash: "hash-0", expectedDeliverableCount: 11, expectedRecipientHash: "r-1" },
      ]);
      expect(draft.errors).toEqual([]);
    } finally {
      await draft.context.close();
    }
    const sent = await open(wide, `/app/accounts/activity/notifications/${BATCH_ID}`);
    try {
      // the failed recipient's deeds: its delivery error, then sending it again
      const name = RECIPIENTS[3]!.displayName;
      await sent.tab.getByRole("button", { name: `Aktionen für ${name}` }).click();
      await sent.tab.getByRole("menuitem", { name: "Zustellungsfehler" }).click();
      const error = sent.tab.locator("[data-k2-part=Dialog]");
      await error.waitFor().catch(async (failure) => {
        await shoot(sent.tab, "debug-error-dialog");
        throw failure;
      });
      expect(await error.textContent()).toContain("550 5.1.1 mailbox unavailable");
      await shoot(sent.tab, "batch-error-light-1440");
      await error.getByRole("button", { name: "Schließen" }).first().click();
      await sent.tab.getByRole("button", { name: `Aktionen für ${name}` }).click();
      // a sent-again recipient shows the batch again from the server (here: the same page)
      const retry = sent.tab.waitForRequest((request) => request.url().includes("/retry"));
      await sent.tab.getByRole("menuitem", { name: "Erneut senden" }).click();
      await retry;
      expect(sent.seen.retried).toEqual([`/api/accounts/notifications/batches/${BATCH_ID}/recipients/${RECIPIENTS[3]!.userId}/retry`]);
      expect(sent.errors).toEqual([]);
    } finally {
      await sent.context.close();
    }
  }, 60_000);
});
