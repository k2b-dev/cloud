import { afterAll, beforeAll, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { resolve } from "node:path";
import { ok } from "@k2b/stdlib";
import { Hono } from "hono";
import type { Page, WebSocketRoute } from "playwright";
import { launchHookMs, pageErrors } from "../../../../../../../packages/ui/test/browser";
import {
  columnMounted,
  type PageSwapApp,
  type PageSwapEnvironment,
  pageSwapContract,
  startPageSwapApp,
} from "../../../../../../../scripts/fixtures/page-swap-app";
import type { V2RecordView } from "../../v2/record-views";

declare global {
  interface Window {
    /** What the page did with the last change of someone else. */
    gridsRefresh?: Promise<string>;
  }
}
setDefaultTimeout(60_000);
type Table = V2RecordView["table"];
const appRoot = resolve(import.meta.dir, "../../..");
await import("./_harness/ssr-test-plugin");
const { deliveryBase } = await import("./code/base-page.test-fixture");
const { homePage } = await import("./bases/page");
const { basePage } = await import("./code/page");
const { default: recordPage } = await import("./record/page");
const recordViews = await import("../../v2/record-views");
const access = await import("../../v2/access");
const { gridsLive } = await import("../../v2/live");
const { WERKSTATT_BASE } = await import("./_fixtures/bases");
const { v2Paths } = await import("./paths");
const delivery = deliveryBase();
const members = spyOn(access, "requireBase").mockResolvedValue(null);
/** What is stored of the one record the test reads: an order with a day and a time that are still open. */
let stored = { id: 7, revision: 1, state: "draft", titel: "Bremse", beginn: null, created_at: "2026-12-01T08:00:00Z", created_by: "" };
// the live events count the record's revisions, so a page reads on from what it shows
const cursor = spyOn(gridsLive, "cursor").mockImplementation(async () => String(stored.revision));
const record = spyOn(recordViews, "recordView").mockImplementation(async () => {
  const table: Table = {
    name: "auftraege",
    label: "Aufträge",
    fields: [
      { name: "titel", label: "Titel", type: "text" },
      { name: "beginn", label: "Beginn", type: "date", time: true },
    ],
    rules: {},
  };
  return ok({
    base: WERKSTATT_BASE,
    table,
    tables: [table],
    schemaVersion: 1,
    record: stored,
    titles: {},
    titleField: null,
    factFields: null,
    people: {},
    history: [],
    changes: 0,
  });
});
const first = v2Paths.base(WERKSTATT_BASE.id);
const second = delivery.address;
const failurePath = "/app/grids/offline";
let app: PageSwapApp;
beforeAll(async () => {
  app = await startPageSwapApp({
    appRoot,
    livePath: "/api/grids/live",
    componentRoots: [resolve(appRoot, "src")],
    stylesheet: resolve(appRoot, "src/styles/app.css"),
    app: {
      id: "grids",
      name: "Grids",
      icon: "ti ti-table",
      description: "Grids",
      routes: ["/app/grids"],
      nav: { href: "/app/grids", section: "primary" },
    },
    routes: new Hono<PageSwapEnvironment>()
      .use("*", async (c, next) => {
        const user = c.get("user");
        if (!user) throw new Error("Missing test user");
        c.set("actor", { kind: "user", user });
        c.set("accessSubject", { type: "user", userId: user.id });
        c.set("credentialKind", "session");
        await next();
      })
      .get("/app/grids/:baseId", ...homePage)
      .get("/app/grids/:baseId/-/seiten", ...basePage)
      .get("/app/grids/:baseId/:tableId/:recordId", ...recordPage)
      .get("/code/c_kultur/lieferung", (c) => c.html("<!doctype html><h1>Lieferung erfassen</h1>")),
    failurePath,
  });
}, launchHookMs + 30_000);
afterAll(async () => {
  members.mockRestore();
  cursor.mockRestore();
  record.mockRestore();
  delivery.mockRestore();
  await app?.close();
});
pageSwapContract(
  "Grids",
  () => app,
  {
    phoneMenu: true,
    first,
    second,
    toSecond: `[data-nav-root] a[href="${second}"]`,
    toFirst: `[data-nav-root] a[href="${first}"]`,
    ready: async (page, path) => {
      if (path === second)
        await page.frameLocator('iframe[title="Lieferung erfassen"]').getByRole("heading", { name: "Lieferung erfassen" }).waitFor();
      else await page.locator("[data-nav-root] h1").filter({ hasText: WERKSTATT_BASE.name }).first().waitFor();
    },
    regions: ['[data-k2-part="Nav"]', '[data-k2-part="Pane"]', 'iframe[title="Lieferung erfassen"]'],
  },
  failurePath,
);

const recordPath = v2Paths.record(WERKSTATT_BASE.id, "auftraege", String(stored.id));
const beginn = (page: Page) => {
  const parts = page.getByRole("group", { name: "Beginn" }).getByRole("textbox");
  return { day: parts.first(), time: parts.last(), shown: async () => [await parts.first().inputValue(), await parts.last().inputValue()] };
};
const unsavedBar = (page: Page) => page.getByRole("region", { name: "Unsaved changes" });
/** A page in English and UTC at `width`; `run` fails the test on an error of the page. */
const withRecordPage = async (width: number, run: (page: Page) => Promise<void>) => {
  const context = await app.browser.newContext({ viewport: { width, height: 900 }, locale: "en", timezoneId: "UTC" });
  try {
    await context.addCookies([{ name: "cloud.timezone", value: "UTC", url: app.origin }]);
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    const errors = pageErrors(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};
/** A link of the page, pressed: the page swaps in place, as from a list. */
const follow = (page: Page, href: string) =>
  page.evaluate((href) => {
    const link = document.createElement("a");
    link.href = href;
    document.querySelector("[data-nav-root]")!.append(link);
    link.click();
    link.remove();
  }, href);

// text that the field does not take reaches no value: leaving has to ask for it all the same (#6693)
for (const [kind, day, time] of [
  ["a day without its time", "12/01/2026", ""],
  ["a time without its day", "", "10:15 AM"],
  ["text that is no date", "11/31/2026", ""],
] as const)
  for (const width of [1440, 390])
    test(`Grids, ${width} px: leaving a record with ${kind} asks first, and staying keeps it`, () =>
      withRecordPage(width, async (page) => {
        await page.routeWebSocket("**/api/grids/live", () => {});
        await page.goto(`${app.origin}${first}`);
        await columnMounted(page);
        const open = async () => {
          await follow(page, recordPath);
          await beginn(page).day.waitFor();
          await columnMounted(page);
        };
        const type = async () => {
          await beginn(page).day.fill(day);
          await beginn(page).time.fill(time);
          await beginn(page).time.press("Tab");
          await unsavedBar(page).filter({ hasText: "1 change" }).waitFor();
        };
        const question = page.getByRole("alertdialog", { name: "Leave without saving?" });
        for (const leave of [() => page.evaluate(() => history.back()), () => follow(page, first)]) {
          await open();
          await type();
          await leave();
          await question.getByText("1 change will be lost.").waitFor();
          await question.getByRole("button", { name: "Cancel" }).click();
          await question.waitFor({ state: "detached" });
          expect(new URL(page.url()).pathname).toBe(recordPath);
          expect(await beginn(page).shown()).toEqual([day, time]);

          await leave();
          await question.getByRole("button", { name: "Leave" }).click();
          await page.waitForURL(`**${first}`);
          await beginn(page).day.waitFor({ state: "detached" });
        }

        // a reload is the browser's: it asks with its own question, and only while there is text to lose
        await open();
        await type();
        const asked: string[] = [];
        page.once("dialog", (dialog) => {
          asked.push(dialog.type());
          void dialog.dismiss();
        });
        await page.evaluate(() => location.reload());
        await page.waitForTimeout(300);
        expect(asked).toEqual(["beforeunload"]);
        expect(await beginn(page).shown()).toEqual([day, time]);
        await unsavedBar(page).getByRole("button", { name: "Discard" }).click();
        await unsavedBar(page).waitFor({ state: "detached" });
        expect(await beginn(page).shown()).toEqual(["", ""]);
        await page.reload();
        await beginn(page).day.waitFor();
      }));

test("Grids: a change of someone else waits while a record's date has only its day; the text stays", () =>
  withRecordPage(1440, async (page) => {
    /** The page's subscription now: a page that read again subscribes again from what it read. */
    let live: { socket: WebSocketRoute; id: string; from: number } | undefined;
    const send = (revision: number) =>
      live!.socket.send(
        JSON.stringify({
          t: "event",
          id: live!.id,
          cursor: String(revision),
          data: { type: "record.saved", table: "auftraege", record: stored.id, revision },
        }),
      );
    await page.routeWebSocket("**/api/grids/live", (socket) => {
      socket.onMessage((raw) => {
        const message = JSON.parse(String(raw));
        if (message.t !== "sub") return;
        live = { socket, id: message.id, from: Number(message.after) };
        socket.send(JSON.stringify({ t: "ready", id: message.id, cursor: message.after }));
        if (live.from < stored.revision) send(stored.revision);
      });
    });
    await page.goto(`${app.origin}${recordPath}`);
    await columnMounted(page);
    const { day, shown } = beginn(page);
    const title = page.locator("#gv-f-titel");
    const showsTitle = (titel: string) =>
      page.waitForFunction((titel) => document.querySelector<HTMLInputElement>("#gv-f-titel")?.value === titel, titel);
    const subscribed = async () => {
      while (live?.from !== stored.revision) await page.waitForTimeout(20);
    };
    /** Someone else saves a title; resolves with what the page did once it has read the record again. */
    const saves = async (titel: string) => {
      stored = { ...stored, titel, revision: stored.revision + 1 };
      await page.evaluate(() => {
        window.gridsRefresh = new Promise((resolve) => {
          for (const type of ["ssr:nav-refresh-deferred", "ssr:nav-swapped"]) addEventListener(type, () => resolve(type), { once: true });
        });
      });
      send(stored.revision);
      return page.evaluate(() => window.gridsRefresh);
    };
    await subscribed();
    // nothing typed: the page shows the new title at once
    expect(await saves("Bremse vorn")).toBe("ssr:nav-swapped");
    await showsTitle("Bremse vorn");
    await subscribed();

    // also while someone still types in the field
    await day.fill("12/01/2026");
    expect(await saves("Bremse hinten")).toBe("ssr:nav-refresh-deferred");
    expect([await day.inputValue(), await title.inputValue()]).toEqual(["12/01/2026", "Bremse vorn"]);
    await day.press("Tab");
    expect(await saves("Bremse links")).toBe("ssr:nav-refresh-deferred");
    expect(await shown()).toEqual(["12/01/2026", ""]);
    expect(await title.inputValue()).toBe("Bremse vorn");

    // once the text is gone, the page shows what is stored now
    await unsavedBar(page).filter({ hasText: "1 change" }).waitFor();
    await unsavedBar(page).getByRole("button", { name: "Discard" }).click();
    await showsTitle("Bremse links");
    expect(await shown()).toEqual(["", ""]);
  }));
