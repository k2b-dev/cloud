import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Browser, BrowserContextOptions, Page } from "playwright";
import { launchBrowser, pageErrors, settled } from "../../../../../../../../packages/ui/test/browser";
import {
  KEPT_NOW,
  keptAdminNav,
  keptDateConfig,
  keptPerDay,
  keptRecord,
  keptRows,
  keptWorstRecord,
  keptWorstRows,
} from "../../../../test/fixtures/mail-admin-kept";
import {
  mailboxesEmptyProps,
  mailboxesHugeProps,
  mailboxesProps,
  mailboxesWorstProps,
} from "../../../../test/fixtures/mail-admin-mailboxes";
import { securityProps, securityWorstProps } from "../../../../test/fixtures/mail-admin-security";
import type { KeptHarnessOptions } from "./mail-admin.browser-harness";

// Cloud administration › Mail › Kept on v2: the list selects and downloads, keeps the search in the address, and
// keeps its shape with the worst data and a full page; the record shows kept mail without loading anything from the
// network, and stops keeping with a reason, a refusal staying visible in the dialog.
const ui = resolve(import.meta.dir, "../../../../../../../../packages/ui");
const buildHarness = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "mail-admin.browser-harness.tsx")],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "mail-admin-kept",
        setup(builder) {
          builder.onLoad({ filter: /\.tsx$/ }, async ({ path }) => {
            const result = await transformAsync(await Bun.file(path).text(), {
              filename: path,
              babelrc: false,
              configFile: false,
              presets: [typescript, [solid, { generate: "dom", hydratable: false }]],
            });
            if (!result?.code) throw new Error(`Could not compile ${path}`);
            return { contents: result.code, loader: "js" };
          });
        },
      },
    ],
  });
  if (!build.success) throw new AggregateError(build.logs, "Kept admin harness build failed");
  return build.outputs[0]!.text();
};

const buildCss = async (): Promise<string> => {
  const tailwind = (
    await import(Bun.resolveSync("bun-plugin-tailwind", resolve(import.meta.dir, "../../../../../../../../packages/cloud")))
  ).default;
  const builds = await Promise.all(
    [
      resolve(import.meta.dir, "../../../../../../../../packages/cloud/src/styles/global.css"),
      resolve(import.meta.dir, "../../../styles/app.css"),
    ].map((entry) => Bun.build({ entrypoints: [entry], plugins: [tailwind] })),
  );
  for (const build of builds) if (!build.success) throw new AggregateError(build.logs, "Kept admin CSS failed");
  return (await Promise.all(builds.flatMap((build) => build.outputs.map((output) => output.text())))).join("\n");
};

type Recorded = { method: string; path: string; body: unknown };
const requests: Recorded[] = [];
let refuseNext = false;
let harness: string;
let css: string;
let server: ReturnType<typeof Bun.serve>;
let browser: Browser;
const uiDist = resolve(ui, "dist");

// The frame the v2 Mail tests measure in: a 56 px rail and an 8 px card inset from 768 px, the phone bar above.
const frame = `html,body{margin:0;height:100%}
.v2-shell{position:fixed;inset:8px 8px 8px 56px;display:flex}
.v2-shell>main{display:flex;flex:1;min-width:0;min-height:0;flex-direction:column}
@media (max-width:1023px){.v2-shell{inset:52px 0 0 0}}`;

beforeAll(async () => {
  [harness, css] = await Promise.all([buildHarness(), buildCss()]);
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/harness.js") return new Response(harness, { headers: { "Content-Type": "text/javascript; charset=utf-8" } });
      if (url.pathname === "/styles.css") return new Response(css, { headers: { "Content-Type": "text/css; charset=utf-8" } });
      if (url.pathname.startsWith("/ui/") && !url.pathname.includes(".."))
        return new Response(Bun.file(resolve(uiDist, url.pathname.slice(4))));
      // Security: every change is recorded; a value the server refuses comes back with its reason
      if (url.pathname.startsWith("/api/mail/admin/security")) {
        const text = await request.text();
        const body = text ? JSON.parse(text) : null;
        requests.push({ method: request.method, path: url.pathname, body });
        // a report's decision is answered once as the gateway does when it stops waiting: no reason the page could show
        if (refuseNext && url.pathname.startsWith("/api/mail/admin/security/reports/")) {
          refuseNext = false;
          return Response.json({ title: "Gateway Timeout", status: 504, code: "upstream_timeout" }, { status: 504 });
        }
        if (body?.value === "nicht gültig" || body?.name === "Ab" || body?.trustedAuthservIds?.includes("abgelehnt"))
          return Response.json({ message: "Der Server lehnt diesen Wert ab." }, { status: 400 });
        return Response.json({});
      }
      // Mailboxes: the storage refresh is queued, a mailbox's access loads for its dialog
      if (url.pathname === "/api/mail/admin/storage/reconcile") {
        requests.push({ method: request.method, path: url.pathname, body: null });
        return Response.json({ queued: true });
      }
      if (/^\/api\/mail\/admin\/mailboxes\/[^/]+\/access$/.test(url.pathname)) {
        requests.push({ method: request.method, path: url.pathname, body: null });
        return Response.json([]);
      }
      if (url.pathname.startsWith("/api/mail/admin/kept")) {
        const text = await request.text();
        requests.push({ method: request.method, path: url.pathname, body: text ? JSON.parse(text) : null });
        if (refuseNext) {
          refuseNext = false;
          return Response.json(
            { code: "FORBIDDEN", message: "Only a Cloud administrator can stop keeping a conversation" },
            { status: 403 },
          );
        }
        if (request.method === "DELETE") return Response.json({ conversationId: "Con0001", released: true });
        return new Response(JSON.stringify({ schema: "cloud.mail.kept-conversations/v1", conversations: [] }), {
          headers: {
            "Content-Type": "application/json",
            "Content-Disposition": 'attachment; filename="kept-conversations-2026-11-26.json"',
          },
        });
      }
      // every page of the admin area answers with the same empty frame: a link or a search that opens one lands here
      return new Response(
        `<!doctype html><html lang="de" class="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/ui/plex.css"><link rel="stylesheet" href="/ui/tabler.css"><link rel="stylesheet" href="/styles.css"><style>${frame}</style></head><body class="k2b-ui" data-theme="light"><div class="v2-shell"><main class="k2-ui" id="root"></main></div><script src="/harness.js"></script></body></html>`,
        { headers: { "Content-Type": "text/html; charset=utf-8" } },
      );
    },
  });
  browser = await launchBrowser();
}, 180_000);
afterAll(async () => {
  await browser?.close();
  await server?.stop(true);
});

// The page clock stands still (KEPT_NOW), so motion that waits on it would never end: menus and sheets stand at once.
const desktop: BrowserContextOptions = { viewport: { width: 1440, height: 900 }, acceptDownloads: true, reducedMotion: "reduce" };
const phone: BrowserContextOptions = {
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
  acceptDownloads: true,
  reducedMotion: "reduce",
};

const open = async (context: BrowserContextOptions, options: KeptHarnessOptions, before?: (page: Page) => Promise<unknown>) => {
  requests.length = 0;
  const page = await (await browser.newContext(context)).newPage();
  await page.clock.install({ time: new Date(KEPT_NOW) });
  await before?.(page);
  page.setDefaultTimeout(10_000);
  const errors = pageErrors(page);
  await page.goto(`${server.url.href}admin/mail/kept`);
  // the props cross into the page as JSON, as the server hands an island its props
  await page.evaluate((json) => window.mountKept(json), JSON.stringify(options));
  await settled(page);
  return Object.assign(page, { errors });
};

const list = (overrides: Partial<NonNullable<KeptHarnessOptions["list"]>> = {}): KeptHarnessOptions => ({
  locale: "de",
  list: {
    nav: keptAdminNav(),
    dateConfig: keptDateConfig,
    rows: keptRows(),
    total: 214,
    perDay: keptPerDay(),
    failure: null,
    query: "",
    cursor: null,
    nextCursor: null,
    ...overrides,
  },
});
const record = (overrides: Partial<NonNullable<KeptHarnessOptions["record"]>> = {}): KeptHarnessOptions => ({
  locale: "de",
  record: { listHref: "/admin/mail/kept", nav: keptAdminNav(), record: keptRecord(), dateConfig: keptDateConfig, ...overrides },
});

/** How far the page reaches beyond its window sideways; 0 when nothing scrolls the page itself. */
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

const scrollToEnd = (page: Page) =>
  page
    .locator("[data-virtual-index]:visible")
    .first()
    .evaluate((row) => {
      for (let parent = row.parentElement; parent; parent = parent.parentElement) {
        if (parent.scrollHeight > parent.clientHeight && /^(auto|scroll)$/.test(getComputedStyle(parent).overflowY)) {
          parent.scrollTop = parent.scrollHeight;
          return;
        }
      }
      throw new Error("Missing scroll container");
    });

describe("Mail admin continuation", () => {
  for (const view of [desktop, phone]) {
    test(`kept at ${view.viewport?.width}px keeps a selection through a failed read and exports across batches`, async () => {
      const reads: URL[] = [];
      const page = await open(view, list({ nextCursor: "c2", rows: keptRows(50), query: "Nord", total: 51 }), async (tab) => {
        await tab.route("**/api/mail/admin/kept?*", (route) => {
          reads.push(new URL(route.request().url()));
          if (reads.length === 1) return route.fulfill({ status: 503, json: {} });
          return route.fulfill({
            json: {
              total: 51,
              nextCursor: null,
              items: [
                {
                  mailboxId: "Box051",
                  conversationId: "Con0051",
                  mailboxDeleted: false,
                  mailboxName: "Nord",
                  subject: "Nachgeladener Vertrag",
                  sender: null,
                  lastMessageAt: null,
                  keptAt: KEPT_NOW,
                  keptBy: { kind: "user", id: "User01", displayName: "Ada" },
                  messageCount: 1,
                },
              ],
            },
          });
        });
      });
      try {
        expect(await page.locator("[data-virtual-index]").count()).toBeGreaterThan(0);
        await page
          .getByRole("checkbox", { name: /Gewährleistung Lastenrad LR-2207/ })
          .first()
          .check();
        await page.getByRole("button", { name: "Auswahl als JSON herunterladen" }).first().waitFor();
        await settled(page);
        await scrollToEnd(page);
        await page.getByRole("button", { name: "Erneut versuchen" }).click();
        const last = page.getByRole("checkbox", { name: /Nachgeladener Vertrag/ });
        await last.first().check();
        expect(reads.map((url) => [url.searchParams.get("cursor"), url.searchParams.get("q")])).toEqual([
          ["c2", "Nord"],
          ["c2", "Nord"],
        ]);
        await page.getByText("2 ausgewählt").first().waitFor();
        await Promise.all([
          page.waitForEvent("download"),
          page.getByRole("button", { name: "Auswahl als JSON herunterladen" }).first().click(),
        ]);
        expect(requests[0]?.body).toEqual({
          items: [
            { mailboxId: "Box002", conversationId: "Con0002" },
            { mailboxId: "Box051", conversationId: "Con0051" },
          ],
        });
        if (view === desktop) {
          await page.getByRole("checkbox", { name: "Alle geladenen Unterhaltungen auswählen" }).first().click();
          await page
            .getByText(/Höchstens 50 pro Download/)
            .first()
            .waitFor();
          expect(await page.getByRole("button", { name: "Auswahl als JSON herunterladen" }).first().isDisabled()).toBe(true);
        }
        await page.getByRole("button", { name: "Auswahl aufheben" }).first().click();
        expect(await page.getByRole("searchbox", { name: "Aufbewahrte Unterhaltungen durchsuchen" }).inputValue()).toBe("Nord");
        expect(page.errors).toEqual([]);
      } finally {
        await page.context().close();
      }
    }, 60_000);

    test(`mailboxes at ${view.viewport?.width}px keep the query and reach the last mailbox`, async () => {
      const reads: URL[] = [];
      const page = await open(view, { locale: "de", mailboxes: { ...mailboxesHugeProps(), query: "Nord" } }, async (tab) => {
        await tab.route("**/api/mail/admin/operations?*", (route) => {
          reads.push(new URL(route.request().url()));
          return route.fulfill({
            json: {
              mailboxes: [
                {
                  mailboxId: "Box051",
                  mailboxName: "Nachgeladene Verwaltung",
                  health: "active",
                  sync: { lastAt: KEPT_NOW },
                  access: { administrators: 1, total: 2 },
                  storage: null,
                  attentionCount: 0,
                },
              ],
              nextCursor: null,
            },
          });
        });
      });
      try {
        expect(await page.locator("[data-virtual-index]").count()).toBeGreaterThan(0);
        await scrollToEnd(page);
        await page.getByText("Nachgeladene Verwaltung", { exact: true }).filter({ visible: true }).first().waitFor();
        expect(reads.map((url) => [url.searchParams.get("cursor"), url.searchParams.get("q"), url.searchParams.get("limit")])).toEqual([
          ["next", "Nord", "50"],
        ]);
        expect(await page.locator("[data-virtual-index]:visible").count()).toBeLessThan(50);
        expect(page.errors).toEqual([]);
      } finally {
        await page.context().close();
      }
    }, 60_000);
  }

  test("a denied continuation closes the kept list and clears the selection", async () => {
    const page = await open(desktop, list({ nextCursor: "c2", rows: keptRows(50) }), async (tab) => {
      await tab.route("**/api/mail/admin/kept?*", (route) => route.fulfill({ status: 403, json: {} }));
    });
    try {
      expect(await page.locator("[data-virtual-index]").count()).toBeGreaterThan(0);
      await page
        .getByRole("checkbox", { name: /Gewährleistung Lastenrad LR-2207/ })
        .first()
        .check();
      await settled(page);
      await scrollToEnd(page);
      await page.getByText("Du hast keinen Zugriff mehr auf die Mail-Verwaltung. Erneut versuchen", { exact: true }).waitFor();
      expect(await page.locator("[data-virtual-index]").count()).toBe(0);
      expect(await page.getByRole("button", { name: "Auswahl als JSON herunterladen" }).count()).toBe(0);
    } finally {
      await page.context().close();
    }
  }, 60_000);
});

describe("Admin › Mail › Kept on v2", () => {
  test("a kept record goes back to the same search and page", async () => {
    const page = await open(desktop, list({ query: "A & B", cursor: "next+2" }));
    try {
      expect(await page.locator('a[href="/admin/mail/kept/Box001/Con0001?q=A+%26+B&cursor=next%2B2"]').count()).toBeGreaterThan(0);
    } finally {
      await page.context().close();
    }
    const href = "/admin/mail/kept?q=A+%26+B&cursor=next%2B2";
    const detail = await open(phone, record({ listHref: href }));
    try {
      expect(await detail.locator(`a[href="${href}"]`).filter({ visible: true }).count()).toBe(1);
    } finally {
      await detail.context().close();
    }
  }, 30_000);

  test("downloads a selection as one JSON file, and a failed download stays visible with a retry", async () => {
    const page = await open(desktop, list());
    try {
      const table = page.getByRole("table", { name: "Aufbewahrte Unterhaltungen" });
      await table.waitFor();
      // a column head's name also carries the grip beside it, so its words are read as text
      const heads = (await table.getByRole("columnheader").allInnerTexts()).map((text) => text.trim()).filter(Boolean);
      expect(heads).toEqual(["Unterhaltung", "Postfach", "Aufbewahrt von", "Absender", "Aufbewahrt seit"]);
      await page.getByText("214 aufbewahrte Unterhaltungen").waitFor();
      await page.getByText("2 aus gelöschten Postfächern").waitFor();

      await page.getByRole("checkbox", { name: "„Gewährleistung Lastenrad LR-2207“ auswählen" }).check();
      await page.getByRole("checkbox", { name: "„Mahnung Rechnung 2026-0412, dritte Stufe“ auswählen" }).check();
      await page.getByText("2 ausgewählt").waitFor();
      const saved = page.waitForEvent("download");
      await page.getByRole("button", { name: "Auswahl als JSON herunterladen" }).click();
      expect((await saved).suggestedFilename()).toBe("kept-conversations-2026-11-26.json");
      expect(requests).toEqual([
        {
          method: "POST",
          path: "/api/mail/admin/kept/export",
          body: {
            items: [
              { mailboxId: "Box002", conversationId: "Con0002" },
              { mailboxId: "Box003", conversationId: "Con0003" },
            ],
          },
        },
      ]);

      // all of the page, then a refusal: the server's reason stays in a toast that offers to try again
      await page.getByRole("checkbox", { name: "Alle geladenen Unterhaltungen auswählen" }).first().check();
      await page.getByText("18 ausgewählt").waitFor();
      refuseNext = true;
      await page.getByRole("button", { name: "Auswahl als JSON herunterladen" }).click();
      await page.getByText("Only a Cloud administrator can stop keeping a conversation").waitFor();
      await page.getByRole("button", { name: "Erneut versuchen" }).waitFor();
      expect(page.errors).toEqual([]);
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("keeps the search in the address, and every row opens its record", async () => {
    const page = await open(desktop, list({ query: "", cursor: null }));
    try {
      const row = page.getByRole("link", { name: "Kündigung Mietvertrag Lindenstraße 14" }).first();
      expect(await row.getAttribute("href")).toBe("/admin/mail/kept/Box001/Con0001");
      expect(await page.getByRole("link", { name: "Nächste Seite" }).count()).toBe(0);

      const searched = page.waitForURL("**/admin/mail/kept?q=Lindenstra%C3%9Fe");
      const search = page.getByRole("searchbox", { name: "Aufbewahrte Unterhaltungen durchsuchen" });
      await search.fill("  Lindenstraße ");
      await search.press("Enter");
      await searched;
      // The harness page has no page swap, so the search is a document load, which aborts the view transition the
      // stylesheet opts into; the Cloud shell swaps the page in place instead.
      expect(page.errors.filter((error) => !error.startsWith("InvalidStateError: Transition was aborted"))).toEqual([]);
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("says when nothing is kept, when nothing matches, and when the list failed", async () => {
    const empty = await open(desktop, list({ rows: [], total: 0, nextCursor: null }));
    try {
      await empty.getByText("Wenn jemand in Mail eine Unterhaltung aufbewahrt, erscheint sie hier.").waitFor();
      await empty.locator('[data-k2-part="Illustration"][data-name="folder"]').waitFor();
      expect(await empty.getByRole("checkbox", { name: "Alle geladenen Unterhaltungen auswählen" }).count()).toBe(0);
    } finally {
      await empty.context().close();
    }
    const none = await open(desktop, list({ rows: [], total: 214, query: "Nordpol", nextCursor: null }));
    try {
      await none.getByText("Keine Treffer für „Nordpol“. Du kannst die Suche leeren.", { exact: true }).waitFor();
      await none.locator('[data-k2-part="Illustration"][data-name="search"]').waitFor();
      expect(await none.getByRole("link", { name: "die Suche leeren", exact: true }).getAttribute("href")).toBe("/admin/mail/kept");
    } finally {
      await none.context().close();
    }
    const failed = await open(
      desktop,
      list({
        rows: [],
        total: null,
        failure: "Zeitüberschreitung",
        nextCursor: null,
      }),
    );
    try {
      await failed.getByText("Die aufbewahrten Unterhaltungen konnten nicht geladen werden. Erneut versuchen", { exact: true }).waitFor();
      expect(await failed.locator(".k2-state-title").count()).toBe(0);
      await failed.locator('[data-k2-part="Illustration"][data-name="error"]').waitFor();
      await failed.getByRole("button", { name: "Erneut versuchen", exact: true }).waitFor();
      expect(failed.errors).toEqual([]);
    } finally {
      await failed.context().close();
    }
  }, 30_000);

  test("keeps its shape with the worst data and a full page, on the desktop and the phone", async () => {
    for (const context of [desktop, phone]) {
      const worst = await open(context, list({ rows: keptWorstRows() }));
      try {
        await worst.getByText("关于合同续签的通知").filter({ visible: true }).first().waitFor();
        expect(await overflow(worst)).toBeLessThanOrEqual(0);
        expect(worst.errors).toEqual([]);
      } finally {
        await worst.context().close();
      }
      // a page holds at most 50 rows (the service's page), whatever the total
      const full = await open(context, list({ rows: keptRows(50), total: 12_840 }));
      try {
        await full.getByText("12.840 aufbewahrte Unterhaltungen").filter({ visible: true }).first().waitFor();
        expect(await overflow(full)).toBeLessThanOrEqual(0);
        expect(await full.evaluate(() => document.querySelectorAll("#root *").length)).toBeLessThan(context === phone ? 4_000 : 6_000);
        expect(full.errors).toEqual([]);
      } finally {
        await full.context().close();
      }
    }
  }, 60_000);

  test("on the phone the table becomes rows, and a box takes a tap", async () => {
    const page = await open(phone, list());
    try {
      const rows = page.getByRole("list", { name: "Aufbewahrte Unterhaltungen" });
      await rows.getByText("Kündigung Mietvertrag Lindenstraße 14").waitFor();
      // no table on the phone: the role query sees only what is shown (and the rows above have arrived)
      expect(await page.getByRole("table").count()).toBe(0);
      await rows.getByRole("checkbox", { name: "Gewährleistung Lastenrad LR-2207" }).tap();
      await page.getByText("1 ausgewählt").waitFor();
      expect(await overflow(page)).toBeLessThanOrEqual(0);
      expect(page.errors).toEqual([]);
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("shows the record without loading remote content, with its figures, delivery states and history", async () => {
    const tracker: string[] = [];
    const page = await open(desktop, record(), (page) =>
      page.route("https://tracker.example.org/**", (route) => {
        tracker.push(route.request().url());
        return route.fulfill({ status: 204 });
      }),
    );
    try {
      await page.getByText("Kündigung Mietvertrag Lindenstraße 14").first().waitFor();
      await page.getByText("von Jana Berger").waitFor();
      await page.getByText("Box001/Con0001").waitFor();
      await page.getByText("Übergabeprotokoll-Entwurf.pdf").waitFor();
      await page.frameLocator("iframe").first().getByText("fristgerecht zum 31. Dezember 2026").waitFor();
      // a cancelled outgoing copy never reads as sent; a refusal in the history is marked
      await page.getByText("Nicht gesendet (abgebrochen)").waitFor();
      await page.getByText("Gesendet", { exact: true }).waitFor();
      await page.getByText("Aufhebung der Aufbewahrung abgelehnt").waitFor();
      // nothing needs attention: no band above the figures
      expect(await page.getByRole("note").count()).toBe(0);
      expect(tracker).toEqual([]);
      expect(page.errors).toEqual([]);
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("warns when the record shows fewer messages than are kept, and says when it is not kept", async () => {
    const long = await open(desktop, record({ record: { ...keptRecord(), messageCount: 64 } }));
    try {
      await long.getByText("Die neuesten 3 von 64 Nachrichten werden angezeigt.", { exact: false }).waitFor();
    } finally {
      await long.context().close();
    }
    const gone = await open(desktop, record({ record: undefined, missing: { notFound: true } }));
    try {
      await gone
        .getByText("Diese Unterhaltung wird nicht aufbewahrt oder existiert nicht mehr. Du kannst zur Liste zurückkehren.", { exact: true })
        .waitFor();
      expect(await gone.getByRole("link", { name: "zur Liste zurückkehren", exact: true }).getAttribute("href")).toBe("/admin/mail/kept");
      expect(gone.errors).toEqual([]);
    } finally {
      await gone.context().close();
    }
  }, 30_000);

  test("stops keeping with a reason; a refusal stays in the dialog", async () => {
    for (const context of [desktop, phone]) {
      const page = await open(context, record());
      try {
        // the download stays in the head on the phone too
        await page.getByRole("button", { name: "Als JSON herunterladen" }).waitFor();
        refuseNext = true;
        await page.getByRole("button", { name: "Weitere Aktionen" }).click();
        await page.getByRole("menuitem", { name: "Aufbewahrung aufheben" }).click();
        const dialog = page.getByRole("dialog", { name: "Aufbewahrung aufheben?" });
        await dialog.getByRole("button", { name: "Aufbewahrung aufheben" }).click();
        await dialog.getByText("Only a Cloud administrator can stop keeping a conversation").waitFor();
        expect(requests.at(-1)).toEqual({ method: "DELETE", path: "/api/mail/admin/kept/Box001/Con0001", body: {} });

        await dialog.getByLabel("Begründung (optional)").fill("  Frist abgelaufen  ");
        const left = page.waitForURL("**/admin/mail/kept");
        await dialog.getByRole("button", { name: "Aufbewahrung aufheben" }).click();
        await left;
        expect(requests.at(-1)).toEqual({
          method: "DELETE",
          path: "/api/mail/admin/kept/Box001/Con0001",
          body: { reason: "Frist abgelaufen" },
        });
        expect(page.errors).toEqual([]);
      } finally {
        await page.context().close();
      }
    }
  }, 60_000);
});

describe("Admin › Mail › Mailboxes on v2", () => {
  const mailboxes = (overrides: Parameters<typeof mailboxesProps>[0] = {}): KeptHarnessOptions => ({
    locale: "de",
    mailboxes: mailboxesProps(overrides),
  });

  test("shows the figures and every mailbox without sideways scroll, on the desktop and the phone", async () => {
    for (const context of [desktop, phone]) {
      const page = await open(context, mailboxes());
      try {
        await page.getByText("12 von 12 Postfächern").waitFor();
        await page.getByText("Ohne Verwaltung").filter({ visible: true }).first().waitFor();
        await page.getByText("Rechnungseingang").filter({ visible: true }).first().waitFor();
        await page.getByText("Kontakte", { exact: true }).waitFor();
        expect(await overflow(page)).toBeLessThanOrEqual(0);
        expect(page.errors).toEqual([]);
      } finally {
        await page.context().close();
      }
    }
  }, 60_000);

  test("opens a mailbox's access, also from its row on the phone, and queues the storage refresh", async () => {
    for (const context of [desktop, phone]) {
      const page = await open(context, mailboxes());
      try {
        await page.getByRole("button", { name: "Personal" }).filter({ visible: true }).first().click();
        await page.getByRole("dialog").waitFor();
        expect(requests.at(-1)).toEqual({ method: "GET", path: "/api/mail/admin/mailboxes/Mbx005/access", body: null });
        await page.keyboard.press("Escape");
        await page.getByRole("dialog").waitFor({ state: "hidden" });

        await page.getByRole("button", { name: "Weitere Aktionen" }).click();
        await page.getByRole("menuitem", { name: "Speicherbestand aktualisieren" }).click();
        await page.locator('[data-k2-part="Toast"]').getByText("Speicherabgleich eingeplant").waitFor();
        expect(requests.at(-1)).toEqual({ method: "POST", path: "/api/mail/admin/storage/reconcile", body: null });
        expect(page.errors).toEqual([]);
      } finally {
        await page.context().close();
      }
    }
  }, 60_000);

  test("says when nothing matches, and keeps the page when a part could not load", async () => {
    const none = await open(desktop, mailboxes({ rows: [], query: "Nordpol" }));
    try {
      await none.getByText("Keine Treffer für „Nordpol“. Du kannst die Suche leeren.", { exact: true }).waitFor();
      expect(await none.getByRole("link", { name: "die Suche leeren", exact: true }).getAttribute("href")).toBe("/admin/mail");
    } finally {
      await none.context().close();
    }
    const partial = await open(
      desktop,
      mailboxes({
        failure: "Der Speicher ist nicht erreichbar.",
        figures: { mailboxes: 12, withoutAdministrator: 2, attention: 16, storage: null },
      }),
    );
    try {
      await partial.getByText("Der Speicher ist nicht erreichbar.").waitFor();
      await partial.getByText("Verwaltung").filter({ visible: true }).first().waitFor();
      expect(partial.errors).toEqual([]);
    } finally {
      await partial.context().close();
    }
  }, 30_000);
});

describe("Mail security continuation", () => {
  for (const view of ["reports", "rules", "identities"] as const) {
    test(`${view} load a filtered second batch, link to the detail and drop all rows on denial`, async () => {
      const fixture = securityProps(view);
      const { reports, rules, identities } = fixture;
      if (!("rows" in reports && "rows" in rules && "rows" in identities)) throw new Error("Missing security fixtures");
      const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
      const batch = <T>(row: (n: number) => T) => Array.from({ length: 50 }, (_, index) => row(index + 1));
      const report = reports.rows[0]!;
      const rule = rules.rows[0]!;
      const identity = identities.rows[0]!;
      const next = (n: number) =>
        view === "reports"
          ? { ...report.report, id: id(n), senderAddress: `nord-${n}@example.org` }
          : view === "rules"
            ? { ...rule.policy, id: id(n), value: `nord-${n}.example.org` }
            : { ...identity, id: id(n), name: `Nord-${n}` };
      const path = view === "reports" ? "reports" : view === "rules" ? "policies" : "protected-identities";
      const reads: URL[] = [];
      const page = await open(
        view === "identities" ? phone : desktop,
        {
          locale: "de",
          security: {
            ...fixture,
            searches: { ...fixture.searches, [view]: "Nord" },
            nextCursor: "50",
            reports: { total: 130, rows: batch((n) => ({ ...report, report: { ...report.report, id: id(n) } })) },
            rules: { total: 130, rows: batch((n) => ({ ...rule, policy: { ...rule.policy, id: id(n) } })) },
            identities: { total: 130, rows: batch((n) => ({ ...identity, id: id(n) })) },
          },
        },
        async (tab) => {
          await tab.route(`**/api/mail/admin/security/${path}?*`, (route) => {
            reads.push(new URL(route.request().url()));
            if (reads.length > 1) return route.fulfill({ status: 403, json: {} });
            return route.fulfill({ json: Array.from({ length: 51 }, (_, n) => next(n + 51)) });
          });
        },
      );
      try {
        expect(await page.locator("[data-virtual-index]:visible").count()).toBeGreaterThan(0);
        await scrollToEnd(page);
        const link = page.locator(`a[href*="open=${id(51)}"]:visible`).first();
        await link.waitFor();
        expect(await link.getAttribute("href")).toContain(`${view}=Nord`);
        expect(await page.locator("[data-virtual-index]:visible").count()).toBeLessThan(50);
        await scrollToEnd(page);
        await page.getByText("Du hast keinen Zugriff mehr auf die Mail-Verwaltung. Erneut versuchen", { exact: true }).waitFor();
        expect(reads.map((url) => ["q", "offset", "limit"].map((key) => url.searchParams.get(key)))).toEqual([
          ["Nord", "50", "51"],
          ["Nord", "100", "51"],
        ]);
        expect(await page.locator("[data-virtual-index]").count()).toBe(0);
        expect(page.errors).toEqual([]);
      } finally {
        await page.context().close();
      }
    }, 60_000);
  }
});

describe("Admin › Mail › Security on v2", () => {
  const security = (...args: Parameters<typeof securityProps>): KeptHarnessOptions => ({ locale: "de", security: securityProps(...args) });
  /**
   * A saved change refreshes the page in place (`refreshCurrentPath`): its address is fetched again, only after the save
   * answered. The address does not change (the harness answers every page at the same one), so waiting for it would
   * end at once, before the save is even sent (the WebKit merge group of #4324).
   */
  const reloaded = (page: Page) =>
    page.waitForResponse((response) => response.request().method() === "GET" && new URL(response.url()).pathname === "/admin/mail/kept");
  /** Opens a dialog from "+" or "⋯" in the head, as a person does. */
  const fromHead = async (page: Page, menu: string, item: string) => {
    await page.getByRole("button", { name: menu, exact: true }).click();
    await page.getByRole("menuitem", { name: item }).click();
    return page.getByRole("dialog");
  };
  /** Cancel closes the dialog without a request, and the focus goes back to the button that opened its menu. */
  const cancelReturnsFocus = async (page: Page, menu: string, item: string) => {
    const before = requests.length;
    const dialog = await fromHead(page, menu, item);
    await dialog.getByRole("button", { name: "Abbrechen" }).click();
    await dialog.waitFor({ state: "hidden" });
    await page.waitForFunction((name) => document.activeElement?.getAttribute("aria-label") === name, menu);
    expect(requests.length).toBe(before);
  };

  test("shows the figures and the three lists as tabs, each in its own address", async () => {
    for (const context of [desktop, phone]) {
      const page = await open(context, security());
      try {
        if (context === phone) {
          // The head stays inside the phone, its actions too (#6294: the list pane kept its desktop minimum of 520 px and
          // put both past the edge). Beside them not even the open tab has room, so the menu tab stands for it, with its
          // line, and lists it as the open view (frame.md, Tabs).
          for (const name of ["Regel hinzufügen", "Weitere Aktionen"]) {
            const box = await page.getByRole("button", { name, exact: true }).boundingBox();
            expect([name, box !== null && box.x >= 0 && box.x + box.width <= 390]).toEqual([name, true]);
          }
          const more = page.locator('.k2-tabs-nav > .k2-tab[data-k2-more][aria-current="page"]');
          await more.waitFor();
          await more.click();
          await page.getByRole("menuitemcheckbox", { name: /^Meldungen/, checked: true }).waitFor();
          await page.keyboard.press("Escape");
          await page.getByRole("menuitemcheckbox", { name: /^Meldungen/ }).waitFor({ state: "hidden" });
        } else {
          await page
            .getByRole("link", { name: /^Meldungen/ })
            .filter({ visible: true })
            .first()
            .waitFor();
        }
        await page.getByText("rechnung@paypal-konto-sicherheit.example.org").filter({ visible: true }).first().waitFor();
        // every report shows its state as dot and word (a cell that returned nothing once left the column empty)
        await page.getByText("In Prüfung", { exact: true }).filter({ visible: true }).first().waitFor();
        expect(await overflow(page)).toBeLessThanOrEqual(0);
        expect(page.errors).toEqual([]);
      } finally {
        await page.context().close();
      }
    }
    const rules = await open(desktop, security("rules", { searches: { reports: "paypal", rules: "", identities: "" } }));
    try {
      await rules.getByText("login-microsoft-verify.example.org").filter({ visible: true }).first().waitFor();
      // the tabs keep the other lists' searches in their addresses
      expect(await rules.locator('a[href="/admin/mail/security?reports=paypal"]').count()).toBe(1);
      expect(await rules.locator('a[href="/admin/mail/security?view=identities&reports=paypal"]').count()).toBe(1);
    } finally {
      await rules.context().close();
    }
  }, 60_000);

  test("a failed decision on a report says what failed and why, and can be made again", async () => {
    // the decisions stand in the "⋯" of the opened report
    const { reports } = securityProps();
    if (!("rows" in reports)) throw new Error("Missing report fixtures");
    const page = await open(desktop, security("reports", { open: reports.rows[0]!.report.id }));
    try {
      await page.getByRole("button", { name: /^Weitere Aktionen für / }).click();
      await page.getByRole("menuitem", { name: "Phishing bestätigen" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByLabel("Interne Notiz").fill("Geprüft");
      const confirm = dialog.getByRole("button", { name: "Bestätigen" });

      refuseNext = true;
      await confirm.click();
      await dialog.getByText("Speichern fehlgeschlagen").waitFor();
      await dialog
        .getByText("Der Server hat mit Fehler 504 geantwortet. Lade die Seite neu, um den Status der Meldung zu prüfen.")
        .waitFor();

      await page.route("**/api/mail/admin/security/reports/*", (route) => route.abort(), { times: 1 });
      await confirm.click();
      await dialog.getByText("Der Server hat nicht geantwortet. Prüfe die Verbindung und versuche es erneut.").waitFor();

      const done = reloaded(page);
      await confirm.click();
      await done;
      expect(requests.at(-1)).toMatchObject({ method: "PATCH", body: { status: "confirmed", resolutionNote: "Geprüft" } });
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("the rule dialog asks for a value, shows the server's refusal, saves, and gives the focus back on cancel", async () => {
    const page = await open(desktop, security());
    try {
      await cancelReturnsFocus(page, "Regel hinzufügen", "Regel hinzufügen");
      const dialog = await fromHead(page, "Regel hinzufügen", "Regel hinzufügen");
      await dialog.getByRole("button", { name: "Regel hinzufügen" }).click();
      await dialog.getByText("Bitte ausfüllen").waitFor();
      expect(requests.filter((entry) => entry.path.startsWith("/api/mail/admin/security"))).toEqual([]);

      await dialog.getByLabel("Adresse oder Domain").fill("nicht gültig");
      await dialog.getByRole("button", { name: "Regel hinzufügen" }).click();
      await dialog.getByText("Der Server lehnt diesen Wert ab.").waitFor();
      expect(await dialog.getByLabel("Adresse oder Domain").inputValue()).toBe("nicht gültig");

      await dialog.getByLabel("Adresse oder Domain").fill("phish.example.org");
      await dialog.getByLabel("Begründung").fill("  Welle vom Montag  ");
      const done = reloaded(page);
      await dialog.getByRole("button", { name: "Regel hinzufügen" }).click();
      await done;
      expect(requests.at(-1)).toEqual({
        method: "POST",
        path: "/api/mail/admin/security/policies",
        body: { disposition: "deny", target: "sender_domain", value: "phish.example.org", note: "Welle vom Montag", enabled: true },
      });
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("the identity dialog needs a name and domains, keeps a refusal, and saves the domains as a list", async () => {
    const page = await open(desktop, security("identities"));
    try {
      await cancelReturnsFocus(page, "Regel hinzufügen", "Identität schützen");
      const dialog = await fromHead(page, "Regel hinzufügen", "Identität schützen");
      await dialog.getByRole("button", { name: "Identität schützen" }).click();
      expect(await dialog.getByText("Bitte ausfüllen").count()).toBe(2);

      await dialog.getByLabel("Sichtbarer Absendername").fill("Ab");
      await dialog.getByLabel("Zulässige Absender-Domains").fill("werkstatt.example.org");
      await dialog.getByRole("button", { name: "Identität schützen" }).click();
      await dialog.getByText("Der Server lehnt diesen Wert ab.").waitFor();

      await dialog.getByLabel("Sichtbarer Absendername").fill("Mira Solberg");
      await dialog.getByLabel("Zulässige Absender-Domains").fill("werkstatt.example.org, , lohn.example.org ");
      const done = reloaded(page);
      await dialog.getByRole("button", { name: "Identität schützen" }).click();
      await done;
      expect(requests.at(-1)).toEqual({
        method: "POST",
        path: "/api/mail/admin/security/protected-identities",
        body: { name: "Mira Solberg", allowedDomains: ["werkstatt.example.org", "lohn.example.org"], note: null, enabled: true },
      });
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("the authentication dialog starts from the saved names, refuses more than 20, and saves", async () => {
    const page = await open(desktop, security());
    try {
      await cancelReturnsFocus(page, "Weitere Aktionen", "Authentifizierung");
      const dialog = await fromHead(page, "Weitere Aktionen", "Authentifizierung");
      const field = dialog.getByLabel("Namen der Authentifizierungsserver");
      expect(await field.inputValue()).toBe("mx.werkstatt.example.org");
      await field.fill(Array.from({ length: 21 }, (_, index) => `mx${index}.example.org`).join(", "));
      await dialog.getByRole("button", { name: "Speichern" }).click();
      await dialog.getByText("Höchstens 20 Einträge").waitFor();

      await field.fill("abgelehnt");
      await dialog.getByRole("button", { name: "Speichern" }).click();
      await dialog.getByText("Der Server lehnt diesen Wert ab.").waitFor();

      await field.fill("mx.werkstatt.example.org, mx2.werkstatt.example.org");
      const done = reloaded(page);
      await dialog.getByRole("button", { name: "Speichern" }).click();
      await done;
      expect(requests.at(-1)).toEqual({
        method: "PATCH",
        path: "/api/mail/admin/security/settings",
        body: { trustedAuthservIds: ["mx.werkstatt.example.org", "mx2.werkstatt.example.org"] },
      });
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("a report's decision keeps its note and gives the focus back, and deleting a rule asks first", async () => {
    // the deeds of a report stand in the head of its detail, which the address opens
    const page = await open(desktop, security("reports", { open: "00000000-0000-4000-8000-000000000002" }));
    try {
      const deeds = page.getByRole("button", { name: "Weitere Aktionen für ceo@werkstatt-mail.example.org" }).filter({ visible: true });
      // cancel gives the focus back to the row's "⋯"
      await deeds.click();
      await page.getByRole("menuitem", { name: "Phishing bestätigen" }).click();
      let dialog = page.getByRole("dialog", { name: "Phishing-Meldung bestätigen" });
      expect(await dialog.getByLabel("Interne Notiz").inputValue()).toBe("Rückfrage bei der Buchhaltung läuft");
      await dialog.getByRole("button", { name: "Abbrechen" }).click();
      await dialog.waitFor({ state: "hidden" });
      await page.waitForFunction(
        () => document.activeElement?.getAttribute("aria-label") === "Weitere Aktionen für ceo@werkstatt-mail.example.org",
      );

      await deeds.click();
      await page.getByRole("menuitem", { name: "Phishing bestätigen" }).click();
      dialog = page.getByRole("dialog", { name: "Phishing-Meldung bestätigen" });
      await dialog.getByLabel("Interne Notiz").fill("Bestätigt: gefälschte Geschäftsführung");
      const done = reloaded(page);
      await dialog.getByRole("button", { name: "Bestätigen" }).click();
      await done;
      expect(requests.at(-1)).toEqual({
        method: "PATCH",
        path: "/api/mail/admin/security/reports/00000000-0000-4000-8000-000000000002",
        body: { status: "confirmed", resolutionNote: "Bestätigt: gefälschte Geschäftsführung" },
      });
    } finally {
      await page.context().close();
    }

    const rules = await open(desktop, security("rules", { open: "00000000-0000-4000-8000-000000000102" }));
    try {
      await rules
        .getByRole("button", { name: "Weitere Aktionen für login-microsoft-verify.example.org" })
        .filter({ visible: true })
        .click();
      await rules.getByRole("menuitem", { name: "Regel löschen" }).click();
      const question = rules.getByRole("alertdialog");
      await question.getByText("login-microsoft-verify.example.org löschen?").waitFor();
      const done = reloaded(rules);
      await question.getByRole("button", { name: "Regel löschen" }).click();
      await done;
      expect(requests.at(-1)).toEqual({
        method: "DELETE",
        path: "/api/mail/admin/security/policies/00000000-0000-4000-8000-000000000102",
        body: null,
      });
      expect(rules.errors.filter((error) => !error.startsWith("InvalidStateError: Transition was aborted"))).toEqual([]);
    } finally {
      await rules.context().close();
    }
  }, 60_000);
});

describe("Admin › Mail at its limits (break-ui)", () => {
  // The worst data each page meets (the fixtures name the limits they come from): the page never scrolls sideways,
  // nothing throws, and the long values stay readable where they stand.
  const states: [string, KeptHarnessOptions, string][] = [
    ["mailboxes at their limits", { locale: "de", mailboxes: mailboxesWorstProps() }, "客户服务 · 售后支持"],
    ["500 mailboxes, a full page", { locale: "de", mailboxes: mailboxesHugeProps() }, "IT-Service 12"],
    ["no mailbox", { locale: "de", mailboxes: mailboxesEmptyProps() }, "Sobald jemand ein Postfach anlegt, steht es hier."],
    ["security reports at their limits", { locale: "de", security: securityWorstProps("reports") }, "j@x.de"],
    ["security rules at their limits", { locale: "de", security: securityWorstProps("rules") }, "312 Regeln pausiert"],
    [
      "protected identities at their limits",
      { locale: "de", security: securityWorstProps("identities") },
      "niederlassung-20.northwind-industries-holdings.example.org",
    ],
    ["a kept record at its limits", record({ record: keptWorstRecord() }), "王秀英"],
  ];
  for (const [name, options, text] of states)
    test(name, async () => {
      for (const context of [desktop, phone]) {
        const page = await open(context, options);
        try {
          await page.getByText(text).filter({ visible: true }).first().waitFor();
          expect(await overflow(page)).toBeLessThanOrEqual(0);
          expect(page.errors).toEqual([]);
        } finally {
          await page.context().close();
        }
      }
    }, 60_000);
});

describe("Admin › Mail › Security detail beside the list", () => {
  const rule = "00000000-0000-4000-8000-000000000101";
  const identity = "00000000-0000-4000-8000-000000000201";

  test("a row opens its detail in the address; the detail holds the whole value and note, and closes to the list", async () => {
    const page = await open(desktop, { locale: "de", security: securityWorstProps("rules") });
    try {
      // a row of one line links to its detail, the other searches kept
      const href = await page
        .getByRole("link", { name: /rechnungsabteilung-zahlungsverkehr/ })
        .first()
        .getAttribute("href");
      expect(href).toBe(`/admin/mail/security?view=rules&open=${rule}`);
    } finally {
      await page.context().close();
    }
    const opened = await open(desktop, { locale: "de", security: { ...securityWorstProps("rules"), open: rule } });
    try {
      // the value the row cuts stands whole, and the note of 500 characters wraps
      await opened
        .getByText(/northwind-industries-holdings\.example\.org$/)
        .filter({ visible: true })
        .last()
        .waitFor();
      await opened.getByText("Begründung Begründung", { exact: false }).filter({ visible: true }).last().waitFor();
      expect(await opened.getByRole("link", { name: "Schließen" }).getAttribute("href")).toBe("/admin/mail/security?view=rules");
      expect(await overflow(opened)).toBeLessThanOrEqual(0);
      expect(opened.errors).toEqual([]);
    } finally {
      await opened.context().close();
    }
  }, 60_000);

  test("on the phone the detail is the page, with the way back to the list", async () => {
    const page = await open(phone, { locale: "de", security: { ...securityWorstProps("identities"), open: identity } });
    try {
      // all twenty allowed domains stand in the detail, not one cut line
      await page.getByText("niederlassung-20.northwind-industries-holdings.example.org").filter({ visible: true }).first().waitFor();
      const back = page.getByRole("link", { name: "Phishing-Schutz" }).filter({ visible: true }).first();
      expect(await back.getAttribute("href")).toBe("/admin/mail/security?view=identities");
      expect(await overflow(page)).toBeLessThanOrEqual(0);
      expect(page.errors).toEqual([]);
    } finally {
      await page.context().close();
    }
  }, 30_000);
});
