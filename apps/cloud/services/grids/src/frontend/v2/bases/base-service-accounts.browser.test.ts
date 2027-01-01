import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs, settled } from "../../../../../../../../packages/ui/test/browser";
import { FIXTURE_NOW, WERKSTATT_ACCOUNT_ACCESS, WERKSTATT_ACCOUNTS, WERKSTATT_BASE } from "../_fixtures/bases";
import {
  axeViolations,
  buildV2Browser,
  expectClean,
  openV2,
  origin,
  phone,
  shoot,
  startV2Browser,
  stopV2Browser,
  v2BuildMs,
  wide,
} from "../v2.browser-fixture";

// The service accounts of a base in its settings, beside the list of who has access. The test stands in for Grids and for
// the routes that Cloud adds to it. Invented names only.

beforeAll(buildV2Browser, v2BuildMs);
beforeAll(() => startV2Browser(process.env.GRIDS_V2_SHOTS), launchHookMs);
afterAll(stopV2Browser);

const ACCESS = `/app/grids/${WERKSTATT_BASE.id}/einstellungen/zugriff?konten`;
const API = `/api/grids/bases/${WERKSTATT_BASE.id}/access`;
const OWN = `/api/grids/_cloud/service-accounts/base/${WERKSTATT_BASE.id}`;
const words = {
  de: {
    list: "Wer Zugriff hat",
    section: "Dienstkonten",
    edit: "Zugriff bearbeiten",
    paused: "Ruht: Dieser Eintrag gibt gerade keinen Zugriff.",
    lead: "Wer Zugriff hat, sieht jede Tabelle der Base.",
    tabs: "Bereiche der Einstellungen",
    access: /Zugriff/,
    read: /^Ansehen/,
    manage: /Verwalten/,
    save: "Speichern",
    unsaved: "Ungespeicherte Änderungen",
    needsManage: "Dafür musst du die Base verwalten.",
    reason: "Dieses Dienstkonto gehört zu etwas anderem und kann diese Base deshalb höchstens bearbeiten.",
    failed: "Der Zugriff ließ sich nicht ändern.",
  },
  en: {
    list: "Who has access",
    section: "Service accounts",
    edit: "Edit access",
    paused: "Paused: this entry gives no access now.",
    lead: "Whoever has access sees every table of the base.",
    tabs: "Areas of the settings",
    access: /Access/,
    read: /^View/,
    manage: /Manage/,
    save: "Save",
    unsaved: "Unsaved changes",
    needsManage: "This needs Manage on the base.",
    reason: "This service account belongs to something else, so it can edit this base at most.",
    failed: "The access could not be changed.",
  },
} as const;
const languages = ["de", "en"] as const;

/** Only the page's Date starts at the moment of the fixtures; its timers run as always. */
const pinPageClock = (at: number) => {
  const RealDate = Date;
  const offset = at - RealDate.now(); // real clock: the page's distance to the pinned instant
  class PinnedDate extends RealDate {
    constructor(...args: ConstructorParameters<DateConstructor> | []) {
      if (args.length === 0)
        super(RealDate.now() + offset); // real clock: flows from the pinned instant
      else super(...(args as ConstructorParameters<DateConstructor>));
    }
    static override now() {
      return RealDate.now() + offset; // real clock: flows from the pinned instant
    }
  }
  globalThis.Date = PinnedDate as DateConstructor;
};

type Refusal = { status: number; json: unknown };
/**
 * Grids and the routes that Cloud adds to it, as far as the settings can tell. `refusal` answers every change of access;
 * without one the person has the level `after` once they saved.
 */
const serve = async (tab: Page, refusal?: Refusal, after: "admin" | "write" = "admin") => {
  const calls: string[] = [];
  await tab.addInitScript(pinPageClock, Date.parse(FIXTURE_NOW));
  await tab.route(`${origin}/api/**`, async (route) => {
    const { pathname } = new URL(route.request().url());
    const method = route.request().method();
    if (pathname === "/api/resources/types/grids.base/service-accounts")
      return route.fulfill({ json: { path: "/api/grids/_cloud/service-accounts/base", levels: ["read", "write", "admin"] } });
    if (pathname === OWN) {
      calls.push(`${method} accounts`);
      const items = WERKSTATT_ACCOUNTS.map(({ id, name, level, lastUsedAt, code }) => ({
        id,
        name,
        level,
        avatarHash: null,
        status: "active",
        createdAt: "2026-11-02T08:00:00.000Z",
        key: code
          ? null
          : { id: id.replace(/^9{8}/, "88888888"), state: "active", createdAt: "2026-11-02T08:00:00Z", expiresAt: null, lastUsedAt },
        managedBy: code ? { appId: "core", for: { type: "core.code", id: "werkstatt" }, lastRunAt: "2026-11-29T14:02:00Z" } : null,
      }));
      return route.fulfill({
        json: { items, pagination: { page: 1, per_page: 50, total: items.length, total_pages: 1, has_next: false } },
      });
    }
    if (pathname === `/api/grids/bases/${WERKSTATT_BASE.id}`) {
      calls.push("GET base");
      return route.fulfill({ json: { ...WERKSTATT_BASE, permission: after } });
    }
    if (pathname === API && method === "GET") {
      calls.push("GET access");
      return route.fulfill({ json: WERKSTATT_ACCOUNT_ACCESS });
    }
    if (pathname.startsWith(API)) {
      calls.push(`${method} access`);
      return refusal ? route.fulfill(refusal) : route.fulfill({ json: null });
    }
    return route.fulfill({ status: 404, json: { message: "Not found" } });
  });
  return calls;
};
const open = async (view: typeof wide, address: string, refusal?: Refusal, after?: "admin" | "write") => {
  let calls: string[] = [];
  const opened = await openV2(view, address, async (tab) => {
    calls = await serve(tab, refusal, after);
  });
  return { ...opened, calls };
};
/** The names that a list shows, one per row. */
const namesIn = async (tab: Page, list: string) =>
  (await tab.getByRole("list", { name: list, exact: true }).getByRole("listitem").allInnerTexts()).map(
    (text) =>
      text
        .split("\n")
        .map((line) => line.trim())
        .find((line) => line.length > 2) ?? "",
  );

/** The numbers in the tab and above the list of who has access. */
const counts = (tab: Page, t: (typeof words)[keyof typeof words]) =>
  Promise.all([
    tab.getByRole("navigation", { name: t.tabs }).getByRole("link", { name: t.access }).locator("em").innerText(),
    tab.getByRole("heading", { name: t.list }).locator("em").innerText(),
  ]);

describe("The service accounts of a base", () => {
  test("who manages the base finds them in a section of their own, the Code included, and every other entry in the list", async () => {
    for (const view of [wide, phone])
      for (const language of languages) {
        const t = words[language];
        const { context, tab, errors } = await open(view, `${ACCESS}&lang=${language}`);
        try {
          await tab.getByText("Wochenbericht", { exact: true }).waitFor();
          expect(await namesIn(tab, t.section)).toEqual(["Waage", "Wochenbericht", "Code von Werkstatt"]);
          const listed = await namesIn(tab, t.list);
          expect(listed.slice(0, 4)).toEqual(["Anna Roth", "Jonas Weber", "Mia Lindqvist", "Buchhaltung"]);
          expect(listed.slice(-2)).toEqual(["Lagerabgleich", "Nachtlauf"]);
          // The counts in the tab and above the list say what stands there: an account with two entries is one row.
          expect(listed).toHaveLength(7);
          expect(await counts(tab, t)).toEqual(["7", "7"]);
          await tab.getByText(t.lead, { exact: false }).waitFor();
          const paused = tab.getByRole("listitem").filter({ hasText: "Nachtlauf" });
          expect(await paused.innerText()).toContain(t.paused);
          expect(await tab.getByRole("listitem").filter({ hasText: "Lagerabgleich" }).innerText()).not.toContain(t.paused);
          await shoot(tab, `base-accounts-${language}-${view.name}`);
          await tab.getByText("Code von Werkstatt", { exact: true }).scrollIntoViewIfNeeded();
          await shoot(tab, `base-accounts-section-${language}-${view.name}`);
          // the section takes both columns of the page, so its list is at least as wide as the other one
          const [section, list] = await Promise.all(
            [t.section, t.list].map((name) => tab.getByRole("list", { name, exact: true }).evaluate((element) => element.clientWidth)),
          );
          expect(section!).toBeGreaterThanOrEqual(list!);
          await expectClean(tab);
          expect((await axeViolations(tab, "#root")).filter((found) => !found.startsWith("heading-order:"))).toEqual([]);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }
  }, 90_000);

  test("somebody with Edit gets no section, asks for no account and sees all of them in the list", async () => {
    for (const view of [wide, phone])
      for (const language of languages) {
        const t = words[language];
        const { context, tab, errors, calls } = await open(view, `${ACCESS}&as=write&lang=${language}`);
        try {
          const listed = await namesIn(tab, t.list);
          expect(listed).toEqual(expect.arrayContaining(["Waage", "Wochenbericht", "Lagerabgleich", "Nachtlauf"]));
          expect(await counts(tab, t)).toEqual([String(listed.length), String(listed.length)]);
          expect(await tab.getByRole("heading", { name: t.section }).count()).toBe(0);
          expect(await tab.getByRole("button", { name: t.edit }).count()).toBe(0);
          await shoot(tab, `base-accounts-editor-${language}-${view.name}`);
          expect(calls).toEqual([]);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }
  }, 60_000);

  /** Lets the account of another object manage the base in the access dialog and saves. */
  const change = async (tab: Page, t: (typeof words)[keyof typeof words]) => {
    await tab.getByRole("button", { name: t.edit }).click();
    const dialog = tab.getByRole("dialog").first();
    await dialog.getByText("Lagerabgleich").waitFor();
    await dialog.locator('[data-k2-part="Row"]').filter({ hasText: "Lagerabgleich" }).getByRole("button", { name: t.read }).click();
    await tab.getByRole("menuitemradio", { name: t.manage }).click();
    await dialog.getByRole("region", { name: t.unsaved }).getByRole("button", { name: t.save }).click();
    return dialog;
  };

  test("a refused change shows the reason of the server, and the general sentence when it has none", async () => {
    for (const view of [wide, phone])
      for (const language of languages) {
        const t = words[language];
        for (const [name, status, body, says] of [
          ["reason", 403, { code: "ACCOUNT_MANAGES_ONLY_ITS_OBJECT", message: t.reason }, t.reason],
          ["missing", 404, { code: "NOT_FOUND", message: `404 ${t.reason}` }, `404 ${t.reason}`],
          ["level", 403, { code: "FORBIDDEN", message: "Access denied" }, t.needsManage],
          ["silent", 404, "Not found", t.failed],
          ["other", 400, { code: "BAD_INPUT", message: "English only" }, t.failed],
        ] as const) {
          const { context, tab, errors, calls } = await open(view, `${ACCESS}&lang=${language}`, { status, json: body });
          try {
            const dialog = await change(tab, t);
            await dialog.getByText(says, { exact: false }).waitFor();
            if (name === "reason") await shoot(tab, `base-accounts-refused-${language}-${view.name}`);
            expect(calls.filter((call) => call.endsWith(" access"))).toEqual(["GET access", "PATCH access"]);
            // Nothing changed, so the list behind the dialog still says what is stored.
            expect(await tab.locator('[data-k2-canvas] [data-k2-part="Row"]').filter({ hasText: "Lagerabgleich" }).innerText()).toMatch(
              language === "de" ? /Ansehen/ : /View/,
            );
            expect(errors.filter((error) => !error.includes(String(status)))).toEqual([]);
          } finally {
            await context.close();
          }
        }
      }
  }, 120_000);

  test("after a change in the access dialog the section reads its accounts again", async () => {
    const { context, tab, errors, calls } = await open(wide, ACCESS);
    try {
      await tab.getByText("Wochenbericht", { exact: true }).waitFor();
      expect(calls).toEqual(["GET accounts"]);
      const again = tab.waitForResponse((response) => new URL(response.url()).pathname === OWN);
      const dialog = await change(tab, words.de);
      await dialog.waitFor({ state: "detached" });
      await again;
      await settled(tab);
      expect(calls.sort()).toEqual(["GET access", "GET access", "GET accounts", "GET accounts", "GET base", "PATCH access"]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("somebody who gives up Manage sees the page of an editor at once and asks for no accounts any more", async () => {
    for (const view of [wide, phone])
      for (const language of languages) {
        const t = words[language];
        const { context, tab, errors, calls } = await open(view, `${ACCESS}&lang=${language}`, undefined, "write");
        try {
          await tab.getByText("Wochenbericht", { exact: true }).waitFor();
          const dialog = await change(tab, t);
          await dialog.waitFor({ state: "detached" });
          await tab.getByRole("button", { name: t.edit }).waitFor({ state: "detached" });
          expect(await tab.getByRole("heading", { name: t.section }).count()).toBe(0);
          const listed = await namesIn(tab, t.list);
          expect(listed).toEqual(expect.arrayContaining(["Waage", "Wochenbericht", "Code von Werkstatt"]));
          expect(await counts(tab, t)).toEqual([String(listed.length), String(listed.length)]);
          await settled(tab);
          expect(await tab.locator(".k2-toast").count()).toBe(0);
          expect(calls.sort()).toEqual(["GET access", "GET access", "GET accounts", "GET base", "PATCH access"]);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }
  }, 60_000);
});
