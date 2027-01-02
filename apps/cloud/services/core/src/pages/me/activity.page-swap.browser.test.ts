import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, setSystemTime, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { User, UserNotificationHistoryItem } from "@k2b/cloud/contracts";
import { APPROVAL_COUNTS_PATH } from "@k2b/cloud/contracts/approval-paths";
import type { ApprovalPage } from "@k2b/cloud/contracts/approvals";
import * as server from "@k2b/cloud/server";
import * as services from "@k2b/cloud/services";
import * as approvalService from "@k2b/cloud/services/approvals";
import { SHELL_ORIGIN, type ShellAssets } from "@k2b/cloud/ssr/shell-page.test-fixture";
import { measureV2Layout, visibleTexts } from "@k2b/ui/v2/testing";
import { Hono } from "hono";
import type { Browser, Locator, Page } from "playwright";
import { buildIslands } from "../../../../../../../packages/ssr/src/build";
import { launchBrowser, launchHookMs, missedByFinger, pageErrors, settled } from "../../../../../../../packages/ui/test/browser";
import { registerSsrTestPlugin } from "../../../../../../../packages/ui/test/ssr-test-plugin";
import { stubRailSnapshot } from "../../../../../../../tests/fixtures/rail-snapshot";
import { axeViolations, shellAssets } from "../admin/people/directory-shell.test-fixture";
import * as fixture from "./account-pages.test-fixture";

// The activity of the account on a running page: the real page in the real shell with its islands and the shell's page
// swap, over an invented history of 80 entries. `CLOUD_ACTIVITY_SHOTS=<dir>` also saves pictures.
setDefaultTimeout(60_000);
const repository = resolve(import.meta.dir, "../../../../../../..");
registerSsrTestPlugin({ dev: true, rootDir: repository, componentRoots: [] });
const { default: handler } = await import("./activity.page");
const shots = process.env.CLOUD_ACTIVITY_SHOTS;

// Two days after the clocks went back in Berlin (25 October 2026, 03:00 to 02:00).
const now = "2026-10-27T10:00:00.000Z";
const HOUR = 3_600_000;

const person: User = {
  id: "00000000-0000-4000-8000-000000000042",
  uid: "jbeispiel",
  roles: ["local", "user"],
  provider: "local",
  profile: "user",
  givenname: "Jonas",
  sn: "Beispiel",
  displayName: "Jonas Beispiel",
  mail: "jonas.beispiel@example.test",
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
};

type Entry = (typeof fixture.accountEvents)[number];
const kinds = [
  ["webauthn_credential.authenticate", "Arbeitslaptop"],
  ["service_account_credential.authenticate", "Laptop-Skripte"],
  ["accounts.user.update", "Telefonnummer"],
  ["auth.pwa.device.enroll", "iPad Air"],
  ["webauthn_credential.create", "YubiKey 5C"],
] as const;
/** The first entries stand around midnight and the change of the clocks in Berlin; the rest goes back every 20 hours. */
const edges = [
  "2026-10-26T23:00:00.000Z", // 00:00 on the 27th in Berlin (+01:00)
  "2026-10-26T22:59:00.000Z", // 23:59 on the 26th
  "2026-10-25T01:30:00.000Z", // 02:30 on the 25th, the second time
  "2026-10-25T00:30:00.000Z", // 02:30 on the 25th, the first time
  "2026-10-24T22:00:00.000Z", // 00:00 on the 25th in Berlin (+02:00)
  "2026-10-24T21:59:00.000Z", // 23:59 on the 24th
];
const allEvents: Entry[] = Array.from({ length: 80 }, (_, index) => {
  const [action, context] = kinds[index % kinds.length]!;
  return {
    id: 1000 - index,
    createdAt: edges[index] ?? new Date(Date.parse(edges.at(-1)!) - (index - edges.length + 1) * 20 * HOUR).toISOString(),
    action,
    label: action,
    outcome: index === 5 || index === 30 ? "denied" : index === 31 ? "failed" : "allowed",
    context,
  };
});
const allDeliveries: UserNotificationHistoryItem[] = Array.from({ length: 60 }, (_, index) => {
  const model = fixture.deliveries[index % fixture.deliveries.length]!;
  const failed = index === 4 || index === 40;
  return {
    ...model,
    id: `00000000-0000-4000-8000-4${String(index).padStart(11, "0")}`,
    status: failed ? "failed" : model.status === "failed" ? "delivered" : model.status,
    errorCode: failed ? "provider_error" : null,
    errorMessage: failed ? "550 5.1.1 Mailbox unavailable" : null,
    createdAt: new Date(Date.parse(now) - (index + 1) * 5 * HOUR).toISOString(),
  };
});

/** What the services hold now, and whether they answer; each test starts from the same. */
let events = allEvents;
let deliveries = allDeliveries;
let approvals: ApprovalPage = fixture.openApprovals;
let broken = false;
/** How many approvals the person decided on the running page, as the shell's count sees it. */
let decided = 0;
/** While set, a page the browser swaps in waits for it. */
let gate: ReturnType<typeof Promise.withResolvers<void>> | undefined;

const spies: { mockRestore(): void }[] = [];
beforeEach(() => {
  setSystemTime(new Date(now));
  events = allEvents;
  deliveries = allDeliveries;
  approvals = fixture.openApprovals;
  broken = false;
  decided = 0;
  spies.push(
    stubRailSnapshot(),
    spyOn(services.coreSettings, "get").mockResolvedValue(false as never),
    // as the service answers: the counts of the whole range beside the entries of one page and one outcome
    spyOn(services.audit, "listSelfServiceActivity").mockImplementation(async ({ days = 30, outcome, pagination }) => {
      if (broken) throw new Error("the database is away");
      const { page = 1, perPage = 25 } = pagination ?? {};
      const range = events.filter((entry) => Date.parse(entry.createdAt) >= Date.parse(now) - days * 24 * HOUR);
      const found = range.filter((entry) => !outcome || entry.outcome === outcome);
      return {
        items: found.slice((page - 1) * perPage, page * perPage),
        page,
        perPage,
        total: found.length,
        hasNext: page * perPage < found.length,
        outcomes: {
          denied: range.filter((entry) => entry.outcome === "denied").length,
          failed: range.filter((entry) => entry.outcome === "failed").length,
        },
      };
    }),
    spyOn(services.notifications.user.history, "list").mockImplementation(async ({ status, page, perPage }) => {
      if (broken) throw new Error("the database is away");
      const found = deliveries.filter((item) => !status || item.status === status);
      return {
        items: found.slice((page - 1) * perPage, page * perPage),
        total: found.length,
        failed: deliveries.filter((item) => item.status === "failed").length,
        page,
        perPage,
        totalPages: Math.ceil(found.length / perPage),
      };
    }),
    spyOn(server, "loadPendingApprovals").mockImplementation(async (_c, { app }) => {
      if (broken) throw new Error("the database is away");
      const items = approvals.items.filter((item) => !app || item.app.id === app);
      return app ? { ...approvals, items, count: items.length, elsewhere: approvals.items.length - items.length } : approvals;
    }),
    spyOn(approvalService, "countPending").mockImplementation(async () => ({ total: approvals.count + approvals.elsewhere, apps: {} })),
  );
});
afterEach(() => {
  gate?.resolve();
  gate = undefined;
  for (const spy of spies.splice(0)) spy.mockRestore();
  setSystemTime();
});

const pages = new Hono();
pages.use("*", async (c, next) => {
  c.set("user" as never, person as never);
  c.set("actor" as never, { kind: "user", user: person } as never);
  c.set("accessSubject" as never, { type: "user", userId: person.id } as never);
  c.set("credentialKind" as never, "session" as never);
  c.set("runtime" as never, { apps: fixture.runtimeApps } as never);
  await next();
});
pages.get("/me/activity", ...handler);

let browser: Browser;
let assets: ShellAssets;
let output: string;
beforeAll(async () => {
  output = mkdtempSync(join(tmpdir(), "core-activity-"));
  if (shots) mkdirSync(shots, { recursive: true });
  [assets] = await Promise.all([
    shellAssets(),
    buildIslands({
      pattern: "**/*.{island,client}.tsx",
      cwd: repository,
      componentRoots: [resolve(repository, "packages/cloud/src"), import.meta.dir],
      outdir: output,
      dev: true,
      verbose: false,
    }),
  ]);
}, 60_000);
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  try {
    await browser?.close();
  } finally {
    if (output) rmSync(output, { recursive: true, force: true });
  }
});

type View = { width: number; height: number };
const desktop: View = { width: 1440, height: 900 };
const phone: View = { width: 390, height: 844 };

/** Every island of the page is alive and the shell swaps pages. */
const alive = (page: Page) =>
  page.waitForFunction(
    () =>
      document.querySelector("[data-nav-announcer]") !== null &&
      [...document.querySelectorAll("solid-island,solid-client")].every(
        (island) => ![...island.childNodes].some((node) => node.nodeType === Node.COMMENT_NODE && node.nodeValue?.startsWith("ssr-props:")),
      ),
  );

type Options = { view?: View; locale?: "de" | "en"; scripts?: boolean; dark?: boolean; timeZone?: string };
/** Opens the activity at `query` on a running page; `scripts: false` keeps the first picture of the server. */
const open = async (query: string, options: Options = {}) => {
  const { view = desktop, locale = "en", timeZone = "Europe/Berlin" } = options;
  const touch = view.width < 600;
  const context = await browser.newContext({
    viewport: view,
    deviceScaleFactor: 1,
    isMobile: touch,
    hasTouch: touch,
    reducedMotion: "reduce",
    timezoneId: timeZone,
    colorScheme: options.dark ? "dark" : "light",
    javaScriptEnabled: options.scripts !== false,
  });
  await context.addCookies([
    { name: "cloud.timezone", value: timeZone, url: SHELL_ORIGIN },
    { name: "cloud.locale", value: locale, url: SHELL_ORIGIN },
    ...(options.dark ? [{ name: "theme", value: "dark", url: SHELL_ORIGIN }] : []),
  ]);
  /** The addresses the browser asked the server for, in order. */
  const asked: string[] = [];
  await context.route("**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== SHELL_ORIGIN) return route.abort("blockedbyclient");
    if (url.pathname.includes("/_ssr/")) {
      const file = Bun.file(join(output, url.pathname.split("/").at(-1)!));
      return (await file.exists())
        ? route.fulfill({ contentType: "text/javascript", body: await file.text() })
        : route.fulfill({ status: 404, body: "" });
    }
    if (url.pathname === "/me/activity") {
      asked.push(url.search);
      if (request.resourceType() !== "document") await gate?.promise;
      // cookie-store: WebKit leaves the header out of an intercepted request; the test and the server set these cookies, not the page
      const cookie = (await context.cookies(SHELL_ORIGIN)).map(({ name, value }) => `${name}=${value}`).join("; ");
      const response = await pages.request(url.href, { headers: { ...(await request.allHeaders()), cookie } });
      return route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: await response.text(),
      });
    }
    if (await assets.serve(route, url)) return;
    if (url.pathname === APPROVAL_COUNTS_PATH) {
      const total = approvals.count + approvals.elsewhere - decided;
      return route.fulfill({ json: { total, apps: {} } });
    }
    if (url.pathname.endsWith("/decision")) {
      decided += 1;
      return route.fulfill({ json: { status: "rejected" } });
    }
    return route.fulfill({ status: 204, body: "" });
  });
  const page = await context.newPage();
  const errors = pageErrors(page);
  await page.goto(`${SHELL_ORIGIN}/me/activity${query}`);
  if (options.scripts !== false) {
    await alive(page);
    await settled(page);
  }
  return { page, errors, asked, close: () => context.close() };
};

const main = (page: Page) => page.locator("main");
const texts = {
  en: {
    tabs: ["History", "Notifications", "Approvals"],
    denied: "2 denied",
    failed: "1 failed",
    undelivered: "2 failed",
    older: "Older",
    newer: "Newer",
    page: "Page 1 of 4",
    search: "Search this page",
    loading: "Loading...",
    failure: "These entries could not be loaded. Your filters stay as they are. Retry",
    empty: "No activity in this time range.",
    none: "No notification deliveries found.",
    noMatch: "No matching entries on this page. You can clear the search.",
    noFiltered: "No entry matches this filter. You can show all entries.",
    gone: "This entry is no longer on this page.",
    close: "Close details",
  },
  de: {
    tabs: ["Verlauf", "Benachrichtigungen", "Freigaben"],
    denied: "2 abgelehnt",
    failed: "1 fehlgeschlagen",
    undelivered: "2 fehlgeschlagen",
    older: "Ältere",
    newer: "Neuere",
    page: "Seite 1 von 4",
    search: "Auf dieser Seite suchen",
    loading: "Wird geladen...",
    failure: "Die Einträge konnten nicht geladen werden. Deine Filter bleiben, wie sie sind. Erneut versuchen",
    empty: "Keine Aktivitäten in diesem Zeitraum.",
    none: "Keine Zustellungen gefunden.",
    noMatch: "Keine passenden Einträge auf dieser Seite. Du kannst die Suche leeren.",
    noFiltered: "Kein Eintrag passt zu diesem Filter. Du kannst alle Einträge zeigen.",
    gone: "Der Eintrag ist auf dieser Seite nicht mehr verfügbar.",
    close: "Details schließen",
  },
} as const;
const locales = ["en", "de"] as const;

/** The three tabs as links, and the one that is open. */
const tabs = (page: Page, locale: "en" | "de" = "en") =>
  texts[locale].tabs.map((name) =>
    main(page)
      .getByRole("link", { name: new RegExp(`^${name}`) })
      .last(),
  );
const openTab = async (page: Page, locale: "en" | "de" = "en") => {
  const current = await Promise.all(tabs(page, locale).map((link) => link.getAttribute("aria-current")));
  return texts[locale].tabs.filter((_, index) => current[index]);
};
const button = (page: Page, name: string) => main(page).getByRole("button", { name, exact: true });
const rowLinks = (page: Page) => main(page).locator('a[href*="entry="]').filter({ visible: true });
/** The entries a person sees, by their id and in their order. */
const entries = (page: Page) =>
  rowLinks(page).evaluateAll((links) => links.map((link) => new URL((link as HTMLAnchorElement).href).searchParams.get("entry")!));
const ids = (list: readonly { id: number | string }[]) => list.map((entry) => String(entry.id));
const within = (days: number) => allEvents.filter((entry) => Date.parse(entry.createdAt) >= Date.parse(now) - days * 24 * HOUR);
/** The page of `query` arrived in place and is alive. */
const arrived = async (page: Page, query: string) => {
  await page.waitForFunction((wanted) => decodeURIComponent(location.search) === wanted, query);
  await page.waitForFunction(() => !document.querySelector("[data-nav-pending]"));
  await alive(page);
  await settled(page);
};
const press = (target: Locator, view: View) => (view === phone ? target.tap() : target.click());
/** Waits until `target` has the focus: the page puts it there once the new entries stand. */
const focused = async (page: Page, target: Locator) => {
  const element = await target.elementHandle();
  await page.waitForFunction((wanted) => wanted === document.activeElement, element);
};
/** Whether the number `name` shows that it filters the list. */
const ring = (page: Page, name: string) =>
  button(page, name).evaluate((element) => getComputedStyle(element.closest("[data-problem]")!).boxShadow !== "none");
const inSight = (target: Locator) =>
  target.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return box.top > 0 && box.bottom <= innerHeight;
  });
/** The words of the page's column, as a person reads them. */
const words = async (page: Page) => (await main(page).innerText()).replace(/\s+/g, " ");

describe.if(Boolean(shots))("pictures", () => {
  test("the activity in every state", async () => {
    const scenes: {
      name: string;
      query: string;
      empty?: boolean;
      broken?: boolean;
      loading?: boolean;
      end?: boolean;
      retrying?: boolean;
      dark?: boolean;
    }[] = [
      { name: "history", query: "?kind=sign-ins&activityDays=90" },
      { name: "history-entry", query: `?kind=sign-ins&entry=${allEvents[5]!.id}` },
      { name: "history-gone", query: "?kind=sign-ins&entry=1" },
      { name: "history-denied", query: "?kind=sign-ins&outcome=denied" },
      { name: "history-end", query: "?kind=sign-ins&activityDays=90", end: true },
      { name: "history-page-2", query: "?kind=sign-ins&activityDays=90&page=2" },
      { name: "history-no-match", query: "?kind=sign-ins&find=xyz" },
      { name: "history-empty", query: "?kind=sign-ins&activityDays=7", empty: true },
      { name: "history-error", query: "?kind=sign-ins", broken: true },
      { name: "approvals-error", query: "?app=mail", broken: true },
      { name: "approvals-retrying", query: "?app=mail", broken: true, retrying: true },
      { name: "approvals-all-error", query: "?list=all", broken: true },
      { name: "history-entry-error", query: `?kind=sign-ins&entry=${allEvents[5]!.id}`, broken: true },
      { name: "history-loading", query: "?kind=sign-ins&activityDays=90", loading: true },
      { name: "notifications", query: "?kind=deliveries" },
      { name: "notifications-failed", query: "?kind=deliveries&status=failed" },
      { name: "notifications-entry", query: `?kind=deliveries&entry=${allDeliveries[4]!.id}` },
      { name: "approvals", query: "" },
      { name: "approvals-all", query: "?list=all" },
      { name: "history-dark", query: "?kind=sign-ins&activityDays=90", dark: true },
    ];
    for (const scene of scenes)
      for (const view of [desktop, phone]) {
        events = scene.empty ? [] : allEvents;
        broken = scene.broken === true;
        const opened = await open(scene.query, { view, dark: scene.dark }).catch((error: unknown) => {
          console.error(`${scene.name} ${view.width}: ${String(error).slice(0, 200)}`);
        });
        if (!opened) continue;
        try {
          if (scene.loading) {
            gate = Promise.withResolvers();
            await button(opened.page, texts.en.denied).click();
            await main(opened.page).locator('[aria-busy="true"]').first().waitFor({ state: "attached" });
          }
          if (scene.retrying) {
            gate = Promise.withResolvers();
            await button(opened.page, "Retry").click();
            await loadingStatus(opened.page).waitFor({ state: "attached" });
          }
          if (scene.end) await main(opened.page).getByRole("link", { name: texts.en.older }).scrollIntoViewIfNeeded();
          await opened.page.screenshot({ path: join(shots!, `${scene.name}-${view.width}.png`) });
        } finally {
          // the answer held back arrives before the page closes
          gate?.resolve();
          gate = undefined;
          await opened.page.waitForFunction(() => !document.querySelector("[data-nav-pending]"));
          await opened.close();
        }
      }
  }, 240_000);
});

describe("every address of before opens its tab, its filter and its entry", () => {
  const cases: { query: string; tab: string; shown: string[]; says?: RegExp }[] = [
    { query: "", tab: "Approvals", shown: ids(fixture.openApprovals.items) },
    { query: "?kind=open", tab: "Approvals", shown: ids(fixture.openApprovals.items) },
    { query: "?app=mail", tab: "Approvals", shown: ids(fixture.openApprovals.items.slice(0, 1)) },
    { query: "?find=Einladung", tab: "Approvals", shown: ids(fixture.openApprovals.items.slice(0, 1)) },
    {
      query: `?entry=${fixture.openApprovals.items[1]!.id}`,
      tab: "Approvals",
      shown: ids(fixture.openApprovals.items),
      says: /Karten verschieben/,
    },
    { query: "?list=all", tab: "Approvals", shown: [], says: /Einladung senden.*Karten verschieben/ },
    { query: "?kind=sign-ins", tab: "History", shown: ids(within(30).slice(0, 25)) },
    { query: "?kind=sign-ins&activityDays=7", tab: "History", shown: ids(within(7)), says: /Last 7 days/ },
    { query: "?activityDays=90&kind=sign-ins", tab: "History", shown: ids(allEvents.slice(0, 25)), says: /Last 90 days/ },
    { query: "?kind=sign-ins&activityDays=90&page=2", tab: "History", shown: ids(allEvents.slice(25, 50)), says: /Page 2 of 4/ },
    { query: "?kind=sign-ins&status=failed", tab: "History", shown: ids(within(30).slice(0, 25)) },
    {
      query: "?kind=sign-ins&find=yubikey",
      tab: "History",
      shown: ids(
        within(30)
          .slice(0, 25)
          .filter((e) => e.context === "YubiKey 5C"),
      ),
    },
    { query: `?kind=sign-ins&entry=${allEvents[5]!.id}`, tab: "History", shown: ids(within(30).slice(0, 25)), says: /Check sign-in/ },
    { query: "?kind=deliveries", tab: "Notifications", shown: ids(allDeliveries.slice(0, 25)) },
    ...(["delivered", "pending", "sending", "deferred", "failed", "suppressed"] as const).map((status) => ({
      query: `?status=${status}&kind=deliveries`,
      tab: "Notifications",
      shown: ids(allDeliveries.filter((item) => item.status === status).slice(0, 25)),
      says: {
        delivered: /is Delivered/,
        pending: /is Pending/,
        sending: /is Sending/,
        deferred: /is Waiting/,
        failed: /is Failed/,
        suppressed: /is Not sent/,
      }[status],
    })),
    // a page that the list no longer has shows its last one
    { query: "?status=failed&page=2&kind=deliveries", tab: "Notifications", shown: ids([allDeliveries[4]!, allDeliveries[40]!]) },
    {
      query: `?kind=deliveries&entry=${allDeliveries[4]!.id}`,
      tab: "Notifications",
      shown: ids(allDeliveries.slice(0, 25)),
      says: /The delivery service reported an error/,
    },
  ];
  for (const opened of texts.en.tabs)
    test(opened, async () => {
      const { page, errors, close } = await open("");
      try {
        const wrong: string[] = [];
        for (const { query, tab, shown, says } of cases.filter((entry) => entry.tab === opened)) {
          await page.goto(`${SHELL_ORIGIN}/me/activity${query}`);
          await alive(page);
          const found = { tab: await openTab(page), shown: await entries(page), says: !says || says.test(await words(page)) };
          if (!Bun.deepEquals(found, { tab: [tab], shown, says: true })) wrong.push(`${query}: ${JSON.stringify(found)}`);
          // the tab of the approvals counts them on every tab
          if ((await tabs(page)[2]!.innerText()).replace(/\s+/g, " ") !== "Approvals 2") wrong.push(`${query}: no count of the approvals`);
        }
        expect(wrong).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await close();
      }
    });
});

for (const view of [desktop, phone])
  for (const locale of locales)
    test(`${view.width} px ${locale}: a number filters the whole range and a second press shows everything again`, async () => {
      const t = texts[locale];
      const { page, errors, close } = await open("?kind=sign-ins", { view, locale });
      try {
        const everything = ids(within(30).slice(0, 25));
        expect(await openTab(page, locale)).toEqual([t.tabs[0]]);
        for (const [name, outcome] of [
          [t.denied, "denied"],
          [t.failed, "failed"],
        ] as const) {
          expect(await button(page, name).getAttribute("aria-pressed")).toBe("false");
          await press(button(page, name), view);
          await arrived(page, `?outcome=${outcome}&kind=sign-ins`);
          // both numbers still count the whole range; the second failure of the range stands on its second page
          expect(await button(page, t.denied).getAttribute("aria-pressed")).toBe(String(outcome === "denied"));
          expect(await button(page, t.failed).getAttribute("aria-pressed")).toBe(String(outcome === "failed"));
          expect(await entries(page)).toEqual(ids(within(30).filter((entry) => entry.outcome === outcome)));
          // a ring shows which number is on
          expect([await ring(page, t.denied), await ring(page, t.failed)]).toEqual([outcome === "denied", outcome === "failed"]);
          // the keyboard goes on from the number
          await focused(page, button(page, name));
          if (view === desktop) await page.keyboard.press("Enter");
          else await press(button(page, name), view);
          await arrived(page, "?kind=sign-ins");
          expect(await button(page, name).getAttribute("aria-pressed")).toBe("false");
          expect(await entries(page)).toEqual(everything);
        }
        await press(tabs(page, locale)[1]!, view);
        await arrived(page, "?kind=deliveries");
        await press(button(page, t.undelivered), view);
        await arrived(page, "?status=failed&kind=deliveries");
        expect(await entries(page)).toEqual(ids(allDeliveries.filter((item) => item.status === "failed")));
        await page.reload();
        await alive(page);
        expect(await button(page, t.undelivered).getAttribute("aria-pressed")).toBe("true");
        await press(button(page, t.undelivered), view);
        await arrived(page, "?kind=deliveries");
        expect(await entries(page)).toEqual(ids(allDeliveries.slice(0, 25)));
        expect(errors).toEqual([]);
      } finally {
        await close();
      }
    });

for (const view of [desktop, phone])
  test(`${view.width} px: four pages hold every entry once, start at the top, and Back and reload return`, async () => {
    const { page, errors, close } = await open("?kind=sign-ins&activityDays=90", { view });
    try {
      const seen = [await entries(page)];
      expect(await words(page)).toContain("Page 1 of 4");
      /** The first entry of the page is in sight and has the focus. */
      const startsAtTop = async () => {
        await focused(page, rowLinks(page).first());
        expect(await inSight(rowLinks(page).first())).toBe(true);
      };
      for (const next of [2, 3, 4]) {
        const older = main(page).getByRole("link", { name: "Older" });
        await older.scrollIntoViewIfNeeded();
        await press(older, view);
        await arrived(page, `?activityDays=90&kind=sign-ins&page=${next}`);
        expect(await words(page)).toContain(`Page ${next} of 4`);
        await startsAtTop();
        seen.push(await entries(page));
      }
      expect(seen.map((list) => list.length)).toEqual([25, 25, 25, 5]);
      expect(seen.flat()).toEqual(ids(allEvents));
      expect(await main(page).getByRole("link", { name: "Older" }).count()).toBe(0);
      await page.reload();
      await alive(page);
      expect(await entries(page)).toEqual(seen[3]!);
      await page.goBack();
      await arrived(page, "?activityDays=90&kind=sign-ins&page=3");
      expect(await entries(page)).toEqual(seen[2]!);
      const newer = main(page).getByRole("link", { name: "Newer" });
      await newer.scrollIntoViewIfNeeded();
      await press(newer, view);
      await arrived(page, "?activityDays=90&kind=sign-ins&page=2");
      expect(await entries(page)).toEqual(seen[1]!);
      await startsAtTop();
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

test("an entry that arrives while a person reads page 1 hides none of them on the way to page 2", async () => {
  const { page, close } = await open("?kind=sign-ins&activityDays=90");
  try {
    const first = await entries(page);
    events = [{ ...allEvents[0]!, id: 2000, createdAt: now }, ...allEvents];
    await main(page).getByRole("link", { name: "Older" }).click();
    await arrived(page, "?activityDays=90&kind=sign-ins&page=2");
    // everything moved down by one: the last entry of page 1 stands on page 2 again, and none was skipped
    expect([...new Set([...first, ...(await entries(page))])]).toEqual(ids(allEvents.slice(0, 49)));
  } finally {
    await close();
  }
});

/** The headings of the days and the times under each, as the table or the phone's list shows them. */
const daysOf = async (page: Page) => {
  return main(page).locator("time, .k2-group-label").filter({ visible: true }).allInnerTexts();
};
for (const view of [desktop, phone])
  test(`${view.width} px: the days are the person's days, around midnight and the change of the clocks`, async () => {
    const berlin = ["Today", "00:00", "Yesterday", "23:59", "Oct 25, 2026", "02:30", "02:30", "00:00", "Oct 24, 2026", "23:59"];
    // three hours behind UTC, all of them still on the day before
    const saoPaulo = ["Yesterday", "20:00", "19:59", "Oct 24, 2026", "22:30", "21:30", "19:00", "18:59"];
    for (const [timeZone, expected] of [
      ["Europe/Berlin", berlin],
      ["America/Sao_Paulo", saoPaulo],
    ] as const) {
      const first = await open("?kind=sign-ins", { view, timeZone, scripts: false });
      const live = await open("?kind=sign-ins", { view, timeZone });
      try {
        expect((await daysOf(live.page)).slice(0, expected.length)).toEqual([...expected]);
        // the picture of the server says the same as the running page
        expect(await words(first.page)).toBe(await words(live.page));
      } finally {
        await first.close();
        await live.close();
      }
    }
  });

test("a day that goes on over two pages has its heading on both", async () => {
  // 30 entries of one day
  events = allEvents.slice(0, 30).map((entry, index) => ({
    ...entry,
    createdAt: new Date(Date.parse("2026-10-20T20:00:00.000Z") - index * 60_000).toISOString(),
  }));
  const { page, close } = await open("?kind=sign-ins");
  try {
    expect((await daysOf(page))[0]).toBe("Oct 20, 2026");
    await main(page).getByRole("link", { name: "Older" }).click();
    await arrived(page, "?kind=sign-ins&page=2");
    expect((await daysOf(page))[0]).toBe("Oct 20, 2026");
    expect(await entries(page)).toHaveLength(5);
  } finally {
    await close();
  }
});

for (const locale of locales)
  test(`${locale}: loading, a failure, an empty range and no match each say their own thing`, async () => {
    const t = texts[locale];
    const { page, close } = await open("?kind=sign-ins&activityDays=7", { locale });
    try {
      // loading: said to assistive technology, with placeholders in the rows' place
      gate = Promise.withResolvers<void>();
      await tabs(page, locale)[0]!.waitFor();
      await button(page, locale === "en" ? "1 denied" : "1 abgelehnt").click();
      await main(page).getByRole("status").filter({ hasText: t.loading }).first().waitFor({ state: "attached" });
      expect(await main(page).locator('table[aria-busy="true"]').count()).toBe(1);
      gate.resolve();
      gate = undefined;
      await arrived(page, "?activityDays=7&outcome=denied&kind=sign-ins");

      // a failure keeps the tabs and the filter, and trying again shows the entries
      broken = true;
      await page.reload();
      await alive(page);
      expect(await words(page)).toContain(t.failure);
      expect(await openTab(page, locale)).toEqual([t.tabs[0]]);
      expect(await words(page)).toContain(locale === "en" ? "Last 7 days" : "Letzte 7 Tage");
      broken = false;
      await main(page)
        .getByRole("button", { name: locale === "en" ? "Retry" : "Erneut versuchen" })
        .click();
      await rowLinks(page).first().waitFor();
      expect(await entries(page)).toEqual(ids(within(7).filter((entry) => entry.outcome === "denied")));

      // no match of the search, and the way out
      await page.goto(`${SHELL_ORIGIN}/me/activity?kind=sign-ins&find=xyz`);
      await alive(page);
      expect(await main(page).getByRole("searchbox", { name: t.search }).inputValue()).toBe("xyz");
      expect(await words(page)).toContain(t.noMatch);
      await main(page)
        .getByRole("link", { name: locale === "en" ? "clear the search" : "die Suche leeren" })
        .click();
      await arrived(page, "?kind=sign-ins");
      expect(await entries(page)).toHaveLength(25);

      // no match of the filter, although there are entries
      await page.goto(`${SHELL_ORIGIN}/me/activity?kind=deliveries&status=sending`);
      await alive(page);
      expect(await words(page)).toContain(t.noFiltered);

      // nothing happened
      events = [];
      deliveries = [];
      for (const [query, text] of [
        ["?kind=sign-ins", t.empty],
        ["?kind=deliveries", t.none],
      ] as const) {
        await page.goto(`${SHELL_ORIGIN}/me/activity${query}`);
        await alive(page);
        expect(await words(page)).toContain(text);
        // no number stands where nothing went wrong
        expect(await main(page).locator("[aria-pressed]").count()).toBe(0);
      }
      expect(new Set([t.loading, t.failure, t.empty, t.none, t.noMatch, t.noFiltered]).size).toBe(6);
    } finally {
      await close();
    }
  });

/** The words that say nothing is there; a page that still loads never says them. */
const nothingThere = [texts.en.empty, texts.en.none, "No open approvals", "No matching entries", "No entry matches"];
const loadingStatus = (page: Page) => main(page).getByRole("status").filter({ hasText: texts.en.loading }).first();

for (const [tab, queries] of [
  [
    "History",
    ["?kind=sign-ins&activityDays=90&page=3", "?kind=sign-ins&activityDays=90&page=2&entry=970", "?kind=sign-ins&outcome=denied"],
  ],
  ["Notifications", ["?kind=deliveries&page=2", "?kind=deliveries&status=failed", "?kind=deliveries&page=2&find=mail"]],
  [
    "Approvals",
    ["", "?app=mail", "?list=all", "?app=mail&list=all", `?app=mail&entry=${fixture.openApprovals.items[0]!.id}`, "?find=Einladung"],
  ],
] as const)
  test(`${tab}: trying again after a failure loads exactly the address that failed`, async () => {
    const { page, errors, close } = await open("");
    try {
      for (const query of queries) {
        await page.goto(`${SHELL_ORIGIN}/me/activity${query}`);
        await alive(page);
        const wanted = await words(page);
        broken = true;
        await page.reload();
        await alive(page);
        expect(await words(page)).toContain(texts.en.failure);
        broken = false;
        gate = Promise.withResolvers<void>();
        await main(page).getByRole("button", { name: "Retry" }).click();
        await loadingStatus(page).waitFor({ state: "attached" });
        const meanwhile = await words(page);
        expect(nothingThere.filter((text) => meanwhile.includes(text))).toEqual([]);
        gate.resolve();
        gate = undefined;
        await main(page).getByText("could not be loaded").waitFor({ state: "detached" });
        await arrived(page, decodeURIComponent(query));
        expect({ query, words: await words(page) }).toEqual({ query, words: wanted });
      }
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

test("a search on a page that could not be read keeps its page and its app", async () => {
  const { page, close } = await open("");
  try {
    for (const [query, found] of [
      ["?app=mail", "?app=mail&find=xyz"],
      ["?activityDays=90&kind=sign-ins&page=3", "?activityDays=90&kind=sign-ins&page=3&find=xyz"],
    ] as const) {
      broken = true;
      await page.goto(`${SHELL_ORIGIN}/me/activity${query}`);
      await alive(page);
      broken = false;
      await main(page).getByRole("searchbox").fill("xyz");
      await page.keyboard.press("Enter");
      await arrived(page, found);
      // the way out of the search loads; it does not go on saying that nothing matches
      gate = Promise.withResolvers<void>();
      await main(page).getByRole("link", { name: "clear the search" }).click();
      await loadingStatus(page).waitFor({ state: "attached" });
      expect(await words(page)).not.toContain("No matching entries");
      gate.resolve();
      gate = undefined;
      await arrived(page, query);
      expect(await rowLinks(page).count()).toBeGreaterThan(0);
    }
  } finally {
    await close();
  }
});

for (const view of [desktop, phone])
  test(`${view.width} px: details open beside the table, close again, and say when the entry is gone`, async () => {
    const { page, errors, close } = await open("?kind=sign-ins", { view });
    try {
      const denied = allEvents[5]!;
      const link = main(page).locator(`a[href*="entry=${denied.id}"]`).filter({ visible: true });
      if (view === desktop) {
        await link.focus();
        await page.keyboard.press("Enter");
      } else await link.tap();
      await arrived(page, `?kind=sign-ins&entry=${denied.id}`);
      expect(await words(page)).toContain("Oct 24, 2026 · 23:59");
      // beside the table on the desktop, a page of its own on the phone
      expect(await rowLinks(page).count()).toBe(view === desktop ? 25 : 0);
      if (view === desktop) {
        expect(await main(page).locator("table").filter({ visible: true }).count()).toBe(1);
        await main(page).getByRole("link", { name: texts.en.close }).click();
      } else await main(page).getByRole("link", { name: "Activity" }).tap();
      await arrived(page, "?kind=sign-ins");
      expect(await rowLinks(page).count()).toBe(25);
      await page.goBack();
      await arrived(page, `?kind=sign-ins&entry=${denied.id}`);
      expect(await words(page)).toContain("Oct 24, 2026 · 23:59");
      events = allEvents.filter((entry) => entry.id !== denied.id);
      await page.reload();
      await alive(page);
      expect(await words(page)).toContain(texts.en.gone);
      expect(await words(page)).not.toContain("Check sign-in");
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

test("opening an entry far down keeps the list where it is, on the first and on the second page", async () => {
  const { page, close } = await open("?kind=sign-ins&activityDays=90");
  try {
    for (const query of ["?activityDays=90&kind=sign-ins", "?activityDays=90&kind=sign-ins&page=2"]) {
      if (query.endsWith("2")) {
        await main(page).getByRole("link", { name: "Older" }).click();
        await arrived(page, query);
      }
      const last = rowLinks(page).last();
      await last.scrollIntoViewIfNeeded();
      const id = (await entries(page)).at(-1);
      await last.click();
      await arrived(page, `${query}&entry=${id}`);
      expect(await inSight(rowLinks(page).last())).toBe(true);
      await main(page).getByRole("link", { name: texts.en.close }).click();
      await arrived(page, query);
    }
  } finally {
    await close();
  }
});

test("a decided approval leaves the count of its tab and of the sidebar", async () => {
  const { page, close } = await open(`?entry=${fixture.openApprovals.items[0]!.id}`);
  try {
    expect((await tabs(page)[2]!.innerText()).replace(/\s+/g, " ")).toBe("Approvals 2");
    await button(page, "Nicht ausführen").click();
    await page.waitForFunction(() => /Approvals\s*1/.test(document.querySelector("main")?.textContent ?? ""));
    expect(await words(page)).toContain("1 open");
  } finally {
    await close();
  }
});

test("the numbers stand in a row of their own above the search, and the search right above the table", async () => {
  for (const view of [desktop, { width: 1024, height: 768 }, phone, { width: 320, height: 640 }] as const)
    for (const locale of locales) {
      const { page, close } = await open("?kind=sign-ins", { view, locale });
      try {
        const box = async (target: Locator) => (await target.boundingBox())!;
        const search = await box(main(page).getByRole("searchbox", { name: texts[locale].search }));
        const number = await box(button(page, texts[locale].denied));
        const row = await box(rowLinks(page).first());
        expect(number.y + number.height).toBeLessThanOrEqual(search.y);
        expect(search.y + search.height).toBeLessThan(row.y);
        // the words are whole, and nothing makes the page wider than the window
        expect(await visibleTexts(main(page).locator("[data-problem]"))).toEqual([texts[locale].denied, texts[locale].failed]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
        if (view.width < 600) expect(await missedByFinger(main(page).locator("[data-problem] button"))).toEqual([]);
      } finally {
        await close();
      }
    }
});

for (const view of [desktop, phone])
  for (const scrolled of [0, 30])
    test(`${view.width} px, scrolled by ${scrolled}: the search and the first entry keep their place when a filter leaves no number above them`, async () => {
      // nothing was denied or failed in the last 7 days, so the row with the numbers goes with that filter
      events = allEvents.map((entry, index) => (index === 5 ? { ...entry, outcome: "allowed" } : entry));
      for (const answer of ["quick", "slow", "failed"] as const) {
        const { page, close } = await open("?kind=sign-ins", { view });
        try {
          const filters = main(page).locator(".k2-filters");
          const numbers = main(page).locator("[data-problem]");
          /** The top of the bar, and where the entries begin below it. */
          const places = async () => {
            const bar = (await filters.boundingBox())!;
            const first = (await rowLinks(page).count()) > 0 ? (await rowLinks(page).first().boundingBox())!.y : undefined;
            return { bar: bar.y, first: first === undefined ? undefined : first - bar.height };
          };
          if (scrolled)
            await filters.evaluate((element, by) => {
              let scroller = element.parentElement!;
              while (!/auto|scroll/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement!;
              scroller.scrollTop = by;
            }, scrolled);
          await settled(page);
          const before = await places();
          expect(await numbers.count()).toBe(2);

          await press(filters.getByRole("button", { name: /Filter/ }).first(), view);
          await settled(page);
          await press(
            page.getByRole("menuitem", { name: "Time range" }).or(page.locator(".k2-fsheet-row", { hasText: "Time range" })),
            view,
          );
          await settled(page);
          gate = Promise.withResolvers<void>();
          broken = answer === "failed";
          await press(
            page
              .getByRole("option", { name: "Last 7 days" })
              .or(page.getByRole("radio", { name: "Last 7 days" }))
              .or(page.getByRole("menuitemradio", { name: "Last 7 days" }))
              .first(),
            view,
          );
          const arrives = async () => {
            gate?.resolve();
            gate = undefined;
            await arrived(page, "?activityDays=7&kind=sign-ins");
          };
          // the answer comes while the filter is still open, or long after the person left it
          if (answer === "quick") await arrives();
          await settled(page);
          await page.keyboard.press("Escape");
          await settled(page);
          await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
          await settled(page);
          if (answer !== "quick") {
            expect((await places()).bar, `${answer}: while it loads`).toBeCloseTo(before.bar, 0);
            await arrives();
          }
          expect(await numbers.count(), answer).toBe(0);
          const after = await places();
          expect(after.bar, answer).toBeCloseTo(before.bar, 0);
          if (answer === "failed") expect(await words(page)).toContain(texts.en.failure);
          else expect(after.first, answer).toBeCloseTo(before.first!, 0);
        } finally {
          await close();
        }
        broken = false;
      }
    });

for (const view of [desktop, phone])
  test(`${view.width} px: every tab keeps the rules of the interface and of accessibility`, async () => {
    const findings: string[] = [];
    for (const query of [
      "?kind=sign-ins&activityDays=90",
      `?kind=sign-ins&entry=${allEvents[5]!.id}`,
      "?kind=sign-ins&entry=1",
      "?kind=deliveries&status=failed",
      "",
    ]) {
      const { page, close } = await open(query, { view, locale: "de" });
      try {
        const layout = await measureV2Layout(page, { root: "[data-k2-workspace]" });
        for (const problem of layout.problems) findings.push(`${query} ${view.width} layout: ${problem}`);
        for (const violation of await axeViolations(page)) findings.push(`${query} ${view.width} axe: ${violation}`);
      } finally {
        await close();
      }
    }
    expect(findings).toEqual([]);
  });
