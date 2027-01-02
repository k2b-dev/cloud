import { afterAll, beforeAll, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CloudRuntime, PeopleEntry, PeopleOverview } from "@k2b/cloud/contracts";
import type { AuthContext } from "@k2b/cloud/server";
import { accountsAppService, appApproval, coreSettings, pwaDevices, serviceAccountCredentials } from "@k2b/cloud/services";
import { openShellPage, type ShellAssets } from "@k2b/cloud/ssr/shell-page.test-fixture";
import { measureV2Layout } from "@k2b/ui/v2/testing";
import { Hono } from "hono";
import type { Browser, Locator, Page } from "playwright";
import { launchBrowser, launchHookMs, settled } from "../../../../../../../../packages/ui/test/browser";
import { dialogPlaces } from "../../../../../../../../packages/ui/test/dialog-places";
import { registerSsrTestPlugin } from "../../../../../../../../packages/ui/test/ssr-test-plugin";
import { stubRailSnapshot } from "../../../../../../../../tests/fixtures/rail-snapshot";
import { pinPageClock } from "../../me/account-pages.test-fixture";
import { axeViolations, buildHarness, openAlive, places, runtime, shellAssets, user } from "./directory-shell.test-fixture";
import type { PeopleScreenProps } from "./PeopleScreen";
import type { OpenPerson } from "./PersonRecordPane";
import {
  accountOpen,
  awayAdmin,
  emptyOverview,
  ending,
  extremes,
  fromFreeIpa,
  invitedGuest,
  lockedPerson,
  many,
  milan,
  needing,
  others,
  overview,
  PEOPLE_NOW,
  page,
  unreadParts,
  worstOverview,
  worstPerson,
} from "./people.fixture";
import { askPeopleApi } from "./people-api.test-fixture";

// The real Personen page in the Cloud shell, from invented people: its first HTML with the shell's own stylesheets keeps
// the v2 layout rules at 1440, 1024 and 390 px. `CLOUD_PEOPLE_SHOTS=<dir>` also saves light pictures.
const root = mkdtempSync(join(tmpdir(), "people-shell-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { peoplePage } = await import("./page");
// after the compiler is registered: the navigation module renders JSX
const { adminNavigation } = await import("@k2b/cloud/ssr");
const { parsePeople, peopleQuery } = await import("./query");
const shots = process.env.CLOUD_PEOPLE_SHOTS;

type Data = {
  items: PeopleEntry[] | null;
  total?: number;
  next?: string;
  overview: PeopleOverview | null;
  /** The account open beside the list; null: the address names one that does not exist. */
  open?: OpenPerson | null;
};
/** The lengths a new installation gives its accounts. */
const DEFAULT_DAYS = { person: 0, guest: 365 };
/** What the directory finds while someone types in a dialog. */
const DIRECTORY = {
  items: [
    {
      kind: "user",
      user: {
        id: "0193f2a4-71c8-7000-8000-000000000501",
        uid: "hannah.stein",
        displayName: "Hannah Stein",
        mail: "hannah.stein@solberg-kramer.example",
        profile: "user",
      },
    },
    {
      kind: "group",
      group: {
        id: "0193f2a4-71c8-7000-9000-000000000502",
        name: "aushilfen",
        description: "Saisonkräfte in Laden und Lager",
        provider: "local",
      },
    },
  ],
};
const missing = "0193f2a4-71c8-7000-8000-999999999999";
const pathOf = (data: Data) => (data.open === undefined ? "/admin/people" : `/admin/people/${data.open?.id ?? missing}`);
const gone = { ok: false as const, error: { code: "NOT_FOUND" as const, message: "", status: 404 as const } };
/** The keys as the service answers them. */
const keysOf = (open: OpenPerson | null | undefined) => ({
  items: (open?.keys?.items ?? []).map((key) => ({
    ...key,
    serviceAccount: { name: key.account },
    tokenPrefix: key.prefix.replace("cld_", "").replace("…", ""),
  })),
  total: open?.keys?.total ?? 0,
});
const worst: Data = {
  items: [...needing, ...extremes.filter((entry) => entry.need), ...extremes.filter((entry) => !entry.need), ...others],
  total: 12_480,
  overview: worstOverview,
};
const all: Data = { items: [...needing, ...others], total: 312, overview };

const firstHtml = async (search: string, data: Data) => {
  const setting = coreSettings.get;
  const spies = [
    stubRailSnapshot(),
    spyOn(coreSettings, "get").mockImplementation((async (key: string) =>
      key === "user.account.local_guest_expires_days"
        ? DEFAULT_DAYS.guest
        : key === "user.account.local_user_expires_days"
          ? DEFAULT_DAYS.person
          : setting(key)) as typeof coreSettings.get),
    spyOn(accountsAppService.people, "overview").mockImplementation(async () => {
      if (!data.overview) throw new Error("unavailable");
      return { ok: true, data: data.overview };
    }),
    spyOn(accountsAppService.people, "list").mockImplementation(async () => {
      if (!data.items) throw new Error("unavailable");
      return { ok: true, data: page(data.items, data.total) };
    }),
    spyOn(accountsAppService.people, "record").mockImplementation(async () =>
      data.open?.record ? { ok: true, data: data.open.record } : gone,
    ),
    spyOn(appApproval, "listUserDevices").mockImplementation((async () => {
      if (!data.open?.confirming) throw new Error("unavailable");
      return data.open.confirming;
    }) as unknown as typeof appApproval.listUserDevices),
    spyOn(pwaDevices, "listUserDevices").mockImplementation((async () => {
      if (!data.open?.phones) throw new Error("unavailable");
      return data.open.phones;
    }) as unknown as typeof pwaDevices.listUserDevices),
    spyOn(serviceAccountCredentials, "listOverview").mockImplementation((async () => {
      if (!data.open?.keys) throw new Error("unavailable");
      return keysOf(data.open);
    }) as unknown as typeof serviceAccountCredentials.listOverview),
  ];
  try {
    const app = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>();
    app.use("*", async (c, next) => {
      c.set("actor", { kind: "user", user });
      c.set("user", user);
      c.set("accessSubject", { type: "user", userId: user.id });
      c.set("credentialKind", "session");
      c.set("runtime", runtime);
      await next();
    });
    app.get("/admin/people", async (c, next) => (c.req.query("nav") === "" ? c.json(adminNavigation(c)) : next()));
    app.get("/admin/people", ...peoplePage);
    app.get("/admin/people/:id", ...peoplePage);
    return await (
      await app.request(`${search === "?nav" ? "/admin/people" : pathOf(data)}${search}`, { headers: { "Accept-Language": "de" } })
    ).text();
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
};

/** The page with its screen alive; `api` answers the list's own requests. */
const openPeople = async (search: string, data: Data, width: number, api: object = page([]), more: Record<string, object> = {}) => {
  const html = await firstHtml(search, data);
  const nav = JSON.parse(await firstHtml("?nav", data)) as PeopleScreenProps["nav"];
  const props: PeopleScreenProps = {
    nav,
    state: parsePeople(peopleQuery("de"), new URLSearchParams(search)),
    first: data.items ? page(data.items, data.total, data.next) : null,
    overview: data.overview,
    groupNames: [],
    open:
      data.open === undefined
        ? null
        : (data.open ?? { id: missing, record: null, failed: false, confirming: null, phones: null, keys: null }),
    now: PEOPLE_NOW,
    timeZone: "Europe/Berlin",
    defaultDays: DEFAULT_DAYS,
  };
  return openAlive(browser, assets, harness, {
    path: `${pathOf(data)}${search}`,
    html,
    width,
    screen: "PeopleScreen",
    props,
    api: { "/api/admin/core/people": api, ...more },
  });
};

let browser: Browser;
let assets: ShellAssets;
let harness: string;
beforeAll(async () => {
  setSystemTime(new Date(PEOPLE_NOW));
  assets = await shellAssets();
  harness = await buildHarness();
  if (shots) mkdirSync(shots, { recursive: true });
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  setSystemTime();
  await browser?.close();
});

test("an open account names the account and the state of each key, and not what the key reaches", async () => {
  const keysOn = async (open: OpenPerson) => {
    const text = (await firstHtml("", { ...all, open }))
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<[^>]+>/g, "\n")
      .replace(/\n+/g, "\n");
    return text.slice(text.indexOf(open.keys!.items[0]!.name));
  };
  const ofPerson = await keysOn(milan);
  const [working, stopped] = [
    ofPerson.slice(0, ofPerson.indexOf("Kalender-Abgleich")),
    ofPerson.slice(ofPerson.indexOf("Kalender-Abgleich")),
  ];
  expect(working).toContain("Dienstkonto Skripte Lager · cld_19bd…");
  expect(working).not.toContain("deaktiviert");
  expect(stopped).toContain("Dienstkonto Kalender · cld_19bd…");
  expect(stopped).toContain("Konto deaktiviert");
  // on the record of a service account, its name stands at the top and not at each key
  const ofAccount = await keysOn(accountOpen);
  expect(ofAccount).not.toContain("Dienstkonto Nachtlauf");
  expect(ofAccount.slice(ofAccount.indexOf("Jahresabschluss 2025"))).toContain("Abgelaufen");
});

/** The one request a press sent, once it is there; it leaves the list. */
const expectSent = async (sent: { deed: string; body: unknown }[], wanted: { deed: string; body: unknown }) => {
  const deadline = performance.now() + 5_000;
  while (sent.length === 0 && performance.now() < deadline) await Bun.sleep(25);
  expect(sent.splice(0)).toEqual([wanted]);
};

describe("Personen in the Cloud shell", () => {
  test("the first picture keeps the v2 rules at 1920, 1440, 1024 and 390 px, in every state", async () => {
    const cases: [string, string, Data][] = [
      ["01-personen", "", all],
      ["02-gaeste", "?view=guests", { items: [...needing, ...others].filter((entry) => entry.kind === "guest"), total: 176, overview }],
      [
        "03-dienstkonten",
        "?view=service-accounts",
        { items: [...needing, ...others].filter((entry) => entry.kind === "service_account"), total: 8, overview },
      ],
      ["05-filter-aktiv", "?status=locked", { items: others.filter((entry) => entry.locked), overview }],
      ["31-dienstkonten-leer", "?view=service-accounts", { items: [], overview: emptyOverview }],
      ["33-nichts-gefunden", "?q=muehlbauer", { items: [], overview }],
      ["36-fehler", "", { items: null, overview: null }],
      ["38-worst", "", worst],
    ];
    for (const [name, search, data] of cases) {
      const html = await firstHtml(search, data);
      for (const width of [1920, 1440, 1024, 390]) {
        const { context, tab, errors } = await openShellPage(browser, assets, { path: `/admin/people${search}`, html, width });
        try {
          if (shots) await tab.screenshot({ path: join(shots, `${name}-${width}.png`) });
          const layout = await measureV2Layout(tab, { root: "[data-k2-workspace]" });
          expect({ name, width, problems: layout.problems }).toEqual({ name, width, problems: [] });
          // nothing scrolls sideways, and every name shows
          expect(await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
          if (width === 1440) expect(await tab.locator('nav [aria-current="page"]').first().innerText()).toBe("Personen");
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }
    }
  }, 300_000);

  test("alive at 1440, 1024 and 390 px, the screen keeps the rules of its first picture", async () => {
    // the widest window shows each layout once
    for (const [name, search, data] of [
      ["01-personen", "", all],
      ["05-filter-aktiv", "?status=locked", { items: others.filter((entry) => entry.locked), overview }],
      ["38-worst", "", worst],
      ["06-person", "", { ...all, open: milan }],
      ["07-gast-endet", "", { ...all, open: ending }],
      ["08-gesperrt", "", { ...all, open: lockedPerson }],
      ["09-freeipa-konto", "", { ...all, open: fromFreeIpa }],
      ["10-admin-weg", "", { ...all, open: awayAdmin }],
      ["11-eingeladen", "", { ...all, open: invitedGuest }],
      ["12-dienstkonto", "", { ...all, open: accountOpen }],
      ["person-worst", "", { ...worst, open: worstPerson }],
      ["person-teile-fehlen", "", { ...all, open: unreadParts }],
      ["person-fehlt", "", { ...all, open: null }],
    ] satisfies [string, string, Data][])
      for (const width of name === "01-personen" || name === "06-person" ? [1920, 1440, 1024, 390] : [1440, 1024, 390]) {
        const { context, tab, errors } = await openPeople(search, data, width);
        try {
          if (shots) await tab.screenshot({ path: join(shots, `alive-${name}-${width}.png`) });
          const layout = await measureV2Layout(tab, { root: "[data-k2-workspace]" });
          expect({ name, width, problems: layout.problems }).toEqual({ name, width, problems: [] });
          if (width !== 1920) expect({ name, width, axe: await axeViolations(tab) }).toEqual({ name, width, axe: [] });
          // the first picture and the live screen stand at the same places
          const still = await openShellPage(browser, assets, {
            path: `${pathOf(data)}${search}`,
            html: await firstHtml(search, data),
            width,
          });
          try {
            expect(await places(tab)).toEqual(await places(still.tab));
            if (shots && name === "01-personen")
              await Bun.write(join(shots, `places-${width}.json`), JSON.stringify(await places(tab), null, 1));
          } finally {
            await still.context.close();
          }
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }
  }, 600_000);

  test("an account's head scrolls away with its page; wide, its line stays", async () => {
    // a long account in a narrow and a wide pane, and the phone: at 1440 px an account like Milan's fits without
    // scrolling, and its head stays
    for (const [width, open] of [
      [1440, worstPerson],
      [1024, worstPerson],
      [390, milan],
    ] as const) {
      const { context, tab, errors } = await openPeople("", { ...(width === 390 ? all : worst), open }, width);
      try {
        const pane = tab.locator(".k2-pane[data-detail]");
        await pane.locator(".k2-ohead").waitFor();
        if (shots) await tab.screenshot({ path: join(shots, `kopf-person-${width}.png`) });
        await pane.locator(":scope > .k2-scroll").evaluate((column) => column.scrollTo(0, column.scrollHeight));
        // wide the line comes; on the phone the head goes whole and no line comes (@k2b/ui Pane headScrolls)
        if (width === 390) {
          await tab.waitForFunction(() => {
            const pane = document.querySelector(".k2-pane[data-detail]")!;
            const column = pane.querySelector(":scope > .k2-scroll")!.getBoundingClientRect();
            return pane.querySelector(".k2-ohead")!.getBoundingClientRect().bottom <= column.top + 1;
          });
          expect(await pane.getAttribute("data-head-rolled")).toBeNull();
        } else await tab.locator(".k2-pane[data-detail][data-head-rolled]").waitFor();
        await settled(tab);
        const where = await pane.evaluate((element) => {
          const column = element.querySelector(":scope > .k2-scroll")!;
          const name = element.querySelector(".k2-ohead-line-name")!.getBoundingClientRect();
          return {
            // the page itself scrolled, and its head went with it, out of the column's sight
            scrolled: column.scrollTop > 0,
            gone: element.querySelector(".k2-ohead")!.getBoundingClientRect().bottom <= column.getBoundingClientRect().top + 1,
            // the line with the name is what stands on top at its name
            line: Boolean(document.elementFromPoint(name.left + name.width / 2, name.top + name.height / 2)?.closest(".k2-ohead-line")),
          };
        });
        // the phone's bar stays the way back, and no line comes there (no name to find on top)
        expect(width === 390 ? { ...where, line: true } : where).toEqual({ scrolled: true, gone: true, line: true });
        if (shots) await tab.screenshot({ path: join(shots, `gerollt-person-${width}.png`) });
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("just above the phone, 768 px, a name still has room", async () => {
    const { context, tab, errors } = await openPeople("", all, 768);
    try {
      if (shots) await tab.screenshot({ path: join(shots, "alive-01-personen-768.png") });
      const names = await tab
        .locator(".pl-row:visible .pl-name")
        .evaluateAll((cells) => cells.map((cell) => cell.getBoundingClientRect().width));
      expect(Math.min(...names)).toBeGreaterThanOrEqual(160);
      expect((await measureV2Layout(tab, { root: "[data-k2-workspace]" })).problems).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("an account's deeds ask first and go to Core: extend, remove from a group, delete", async () => {
    const id = ending.record!.id;
    const extended = { ...ending.record!, expires: "2027-03-03T23:59:59.000Z", need: null };
    const { context, tab, errors } = await openPeople("", { ...all, open: ending }, 1440, page(all.items!, all.total), {
      [`PUT /api/admin/core/people/${id}/last-day`]: {},
      [`/api/admin/core/people/${id}`]: extended,
    });
    try {
      await tab.evaluate(() => Reflect.set(window, "__stayed", true));
      await tab.getByRole("button", { name: "Verlängern" }).click();
      const extend = tab.getByRole("dialog", { name: "Konto verlängern" });
      await extend.waitFor();
      const set = tab.waitForRequest(
        (wanted) => wanted.method() === "PUT" && wanted.url().endsWith(`/api/admin/core/people/${id}/last-day`),
      );
      await extend.getByRole("button", { name: /^Bis .* verlängern$/ }).click();
      expect((await set).postDataJSON()).toEqual({ lastDay: "2027-03-03" });
      // the record reads the account again in place: the new last day stands in its head, the page did not load anew
      await extend.waitFor({ state: "hidden" });
      await tab.locator(".k2-ohead-fact").filter({ hasText: "Endet" }).getByText("03.03.2027").waitFor();
      expect(await tab.evaluate(() => Reflect.get(window, "__stayed"))).toBe(true);

      const group = ending.record!.groups[0]!;
      await tab.getByRole("button", { name: "Lager entfernen" }).click();
      const leave = tab.waitForRequest(
        (wanted) => wanted.method() === "DELETE" && wanted.url().endsWith(`/api/admin/core/groups/${group.id}/members/user/${id}`),
      );
      await tab.getByRole("button", { name: "Entfernen", exact: true }).click();
      await leave;

      await tab.getByRole("button", { name: "Löschen", exact: true }).click();
      const asked = tab.getByRole("dialog", { name: "Tom Oswald löschen?" }).or(tab.getByRole("alertdialog"));
      await asked.waitFor();
      // Deleting cannot be taken back: the agreeing button is red.
      expect(await asked.getByRole("button", { name: "Endgültig löschen" }).getAttribute("data-danger")).toBe("");
      const removal = tab.waitForRequest((wanted) => wanted.method() === "DELETE" && wanted.url().endsWith(`/api/admin/core/people/${id}`));
      await asked.getByRole("button", { name: "Endgültig löschen" }).click();
      await removal;
      expect(errors.filter((error) => !error.includes("404"))).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("every dialog of an account reads correctly at 1440 and 390 px", async () => {
    for (const width of [1440, 390]) {
      const { context, tab, errors } = await openPeople("", { ...all, open: ending }, width, page(all.items!, all.total), {
        [`POST /api/admin/core/people/${ending.record!.id}/login-token`]: {
          token: "t",
          magicLink: "https://cloud.example/auth/t/8K2F-QX41",
          expiresInSeconds: 900,
        },
        "/api/accounts/entities": DIRECTORY,
      });
      try {
        const shot = async (name: string, dialog: ReturnType<typeof tab.getByRole>) => {
          await dialog.waitFor();
          await settled(tab);
          if (shots) await tab.screenshot({ path: join(shots, `dialog-${name}-${width}.png`) });
          expect({ name, width, axe: await axeViolations(tab) }).toEqual({ name, width, axe: [] });
        };
        const close = async (dialog: ReturnType<typeof tab.getByRole>, button = "Abbrechen") => {
          await dialog.getByRole("button", { name: button, exact: true }).click();
          await dialog.waitFor({ state: "hidden" });
        };
        if (width === 1440) {
          await tab.getByRole("button", { name: "Bearbeiten" }).click();
          const edit = tab.getByRole("dialog", { name: "Tom Oswald bearbeiten" });
          await shot("bearbeiten", edit);
          await close(edit);
        }
        await tab.getByRole("button", { name: "Verlängern" }).click();
        const extend = tab.getByRole("dialog", { name: "Konto verlängern" });
        await shot("verlaengern", extend);
        await close(extend);
        await tab.getByRole("button", { name: "Zu Gruppe hinzufügen" }).click();
        const groupsDialog = tab.getByRole("dialog", { name: "Tom Oswald zu Gruppen hinzufügen" });
        await shot("zugruppe", groupsDialog);
        await close(groupsDialog);
        if (width === 1440) {
          await tab.getByRole("button", { name: "Weitere Aktionen" }).click();
          await tab.getByRole("menuitem", { name: "Anmeldetoken erstellen" }).click();
          const token = tab.getByRole("dialog", { name: "Anmeldetoken für Tom Oswald" });
          await shot("token", token);
          await close(token, "Fertig");
        }
        await tab.getByRole("button", { name: "Löschen", exact: true }).click();
        const removal = tab.getByRole("dialog", { name: "Tom Oswald löschen?" }).or(tab.getByRole("alertdialog"));
        await shot("loeschen", removal);
        await close(removal);
        expect(errors.filter((error) => !error.includes("404"))).toEqual([]);
      } finally {
        await context.close();
      }
    }
    for (const width of [1440, 390]) {
      const { context, tab, errors } = await openPeople("?view=guests", { ...all }, width, page([]), {
        "/api/accounts/entities": DIRECTORY,
      });
      try {
        const create = tab.getByRole("button", { name: "Neuer Gast" }).first();
        await create.click();
        const dialog = tab.getByRole("dialog", { name: "Neue Person" });
        await dialog.waitFor();
        await dialog.getByRole("button", { name: "Anlegen" }).click();
        await settled(tab);
        if (shots) await tab.screenshot({ path: join(shots, `dialog-neuer-gast-${width}.png`) });
        expect({ width, axe: await axeViolations(tab) }).toEqual({ width, axe: [] });
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 180_000);

  test("a welcome mail that did not go out is said, and a sign-in link goes out instead", async () => {
    const { context, tab, errors } = await openPeople("", { ...all }, 1440, page([]), {
      "/api/accounts/entities": DIRECTORY,
    });
    const made = "0193f2a4-71c8-7000-8000-000000000999";
    try {
      await tab.route("**/api/admin/core/people", (route) =>
        route.request().method() === "POST"
          ? route.fulfill({
              status: 201,
              contentType: "application/json",
              body: JSON.stringify({ id: made, uid: "jana.berg", invited: false }),
            })
          : route.fallback(),
      );
      const link = tab.waitForRequest(
        (wanted) => wanted.method() === "POST" && wanted.url().endsWith(`/api/admin/core/people/${made}/login-link`),
      );
      await tab.route(`**/api/admin/core/people/${made}/login-link`, (route) =>
        route.fulfill({ status: 200, contentType: "application/json", body: "null" }),
      );
      await tab.getByRole("button", { name: "Neue Person" }).first().click();
      const dialog = tab.getByRole("dialog", { name: "Neue Person" });
      await dialog.getByRole("textbox", { name: "Vorname" }).fill("Jana");
      await dialog.getByRole("textbox", { name: "Nachname" }).fill("Berg");
      await dialog.getByRole("textbox", { name: /E-Mail/ }).fill("jana.berg@holzwerk.example");
      await dialog.getByRole("button", { name: "Anlegen" }).click();
      // no silent end: the account stands, the mail did not go out, and the dialog offers the link
      await dialog.getByText("Jana Berg ist angelegt, aber die Willkommensmail ging nicht raus").waitFor();
      await dialog.getByRole("button", { name: "Anmeldelink senden" }).click();
      await link;
      await dialog.waitFor({ state: "hidden" });
      expect(errors.filter((error) => !error.includes("404"))).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  for (const width of [1440, 390])
    test(`${width} px: a last day that is no date invites, saves and extends nobody`, async () => {
      const id = ending.record!.id;
      const made = "0193f2a4-71c8-7000-8000-000000000999";
      const { context, tab, errors } = await openPeople("", { ...all, open: ending }, width, page(all.items!, all.total), {
        [`PUT /api/admin/core/people/${id}/last-day`]: {},
        [`PATCH /api/admin/core/people/${id}`]: {},
        [`/api/admin/core/people/${id}`]: ending.record!,
        "/api/accounts/entities": DIRECTORY,
      });
      try {
        const sent: { deed: string; body: unknown }[] = [];
        tab.on("request", (request) => {
          const { pathname } = new URL(request.url());
          if (request.method() !== "GET" && pathname.startsWith("/api/admin/core/people"))
            sent.push({ deed: `${request.method()} ${pathname}`, body: request.postDataJSON() });
        });
        /** The day of the dialog refuses its text on its button, also with a good day before; corrected, it is sent. */
        const refuse = async (dialog: Locator, button: string | RegExp, shot: string) => {
          const day = dialog.getByRole("textbox", { name: /^Endet|^Neuer letzter Tag/ });
          for (const before of ["30.11.2099", ""]) {
            await day.fill(before);
            await day.press("Tab");
            await day.fill("31.11.2027");
            await dialog.getByRole("button", { name: button }).click();
            await settled(tab);
            expect(sent).toEqual([]);
            await dialog.getByText(/^Kein gültiges Datum/).waitFor();
            expect(await day.evaluate((input) => input === document.activeElement)).toBe(true);
          }
          if (shots) await tab.screenshot({ path: join(shots, `dialog-refused-${shot}-${width}.png`) });
          await day.fill("30.11.2027");
          await dialog.getByRole("button", { name: button }).click();
          await dialog.waitFor({ state: "hidden" });
          return sent.splice(0);
        };

        await tab.getByRole("button", { name: "Verlängern" }).click();
        const extend = tab.getByRole("dialog", { name: "Konto verlängern" });
        await extend.getByText("Anderer Tag").click();
        expect(await refuse(extend, /^Bis .* verlängern$|^Verlängern$/, "verlaengern")).toEqual([
          { deed: `PUT /api/admin/core/people/${id}/last-day`, body: { lastDay: "2027-11-30" } },
        ]);

        if (width === 1440) {
          await tab.getByRole("button", { name: "Bearbeiten" }).click();
          const edit = tab.getByRole("dialog", { name: "Tom Oswald bearbeiten" });
          expect((await refuse(edit, "Speichern", "bearbeiten")).find((entry) => entry.deed.startsWith("PUT"))).toEqual({
            deed: `PUT /api/admin/core/people/${id}/last-day`,
            body: { lastDay: "2027-11-30" },
          });
        }
        expect(errors.filter((error) => !error.includes("404"))).toEqual([]);
      } finally {
        await context.close();
      }

      const list = await openPeople("", { ...all }, width, page([]), { "/api/accounts/entities": DIRECTORY });
      try {
        const invited: unknown[] = [];
        await list.tab.route("**/api/admin/core/people", (route) => {
          if (route.request().method() !== "POST") return route.fallback();
          invited.push(route.request().postDataJSON());
          return route.fulfill({
            status: 201,
            contentType: "application/json",
            body: JSON.stringify({ id: made, uid: "jana.berg", invited: true }),
          });
        });
        await list.tab.getByRole("button", { name: "Neue Person" }).first().click();
        const dialog = list.tab.getByRole("dialog", { name: "Neue Person" });
        await dialog.getByRole("textbox", { name: "Vorname" }).fill("Jana");
        await dialog.getByRole("textbox", { name: "Nachname" }).fill("Berg");
        await dialog.getByRole("textbox", { name: /E-Mail/ }).fill("jana.berg@holzwerk.example");
        const day = dialog.getByRole("textbox", { name: /^Endet/ });
        await day.fill("31.11.2027");
        await dialog.getByRole("button", { name: "Anlegen" }).click();
        await settled(list.tab);
        expect(invited).toEqual([]);
        await dialog.getByText(/^Kein gültiges Datum/).waitFor();
        expect(await day.evaluate((input) => input === document.activeElement)).toBe(true);
        if (shots) await list.tab.screenshot({ path: join(shots, `dialog-refused-neue-person-${width}.png`) });
        await day.fill("");
        await dialog.getByRole("button", { name: "Anlegen" }).click();
        await dialog.waitFor({ state: "hidden" });
        // emptied, the account has no last day
        expect(invited).toHaveLength(1);
        expect(invited[0]).not.toHaveProperty("lastDay");
        expect(list.errors).toEqual([]);
      } finally {
        await list.context.close();
      }
    }, 90_000);

  /** Every request to the accounts of this page, answered by `answer`; the first picture's own reads stay. */
  const answering = async (tab: Page, answer: (method: string) => { status: number; json?: unknown }) => {
    const sent: { deed: string; body: unknown }[] = [];
    await tab.route("**/api/admin/core/people**", (route) => {
      const request = route.request();
      if (request.method() === "GET") return route.fallback();
      sent.push({
        deed: `${request.method()} ${new URL(request.url()).pathname.slice("/api/admin/core/people".length)}`,
        body: request.postDataJSON(),
      });
      return route.fulfill({ json: null, ...answer(request.method()) });
    });
    return sent;
  };

  for (const width of [1440, 390]) {
    test(`${width} px: a new person or guest is sent as chosen, and nothing in the dialog moves`, async () => {
      const { context, tab, errors } = await openPeople("", all, width, page([]), { "/api/accounts/entities": DIRECTORY });
      try {
        await tab.evaluate(pinPageClock, Date.parse(PEOPLE_NOW));
        let refusal: { status: number; json: unknown } = { status: 500, json: { message: "Unerwartet" } };
        const sent = await answering(tab, () => refusal);
        await tab.getByRole("button", { name: "Neue Person" }).first().click();
        const dialog = tab.getByRole("dialog", { name: "Neue Person" });
        const house = dialog.getByRole("radio", { name: "Gehört zum Haus" });
        const guest = dialog.getByRole("radio", { name: "Gast von außen" });
        const first = dialog.getByRole("textbox", { name: "Vorname" });
        const last = dialog.getByRole("textbox", { name: "Nachname" });
        const email = dialog.getByRole("textbox", { name: /^E-Mail/ });
        const day = dialog.getByRole("textbox", { name: /^Endet am/ });
        const create = dialog.getByRole("button", { name: "Anlegen" });
        await dialog.waitFor();
        const before = await dialogPlaces(dialog);
        const top = () => dialog.locator(".k2-dialog-body").evaluate((body) => body.scrollTo(0, 0));
        const same = async (step: string) => {
          await top();
          expect({ step, ...(await dialogPlaces(dialog)) }).toEqual({ step, ...before });
          if (shots) await tab.screenshot({ path: join(shots, `new-person-${step}-${width}.png`) });
        };
        expect(await house.evaluate((input) => input === document.activeElement)).toBe(true);
        await same("house");
        // without a last day of its own the server ends a guest after 365 days: the field names that day
        expect(await day.inputValue()).toBe("");
        await tab.keyboard.press("ArrowRight");
        expect(await guest.isChecked()).toBe(true);
        expect(await day.inputValue()).toBe("02.12.2027");
        await same("guest");
        await create.click();
        expect(await dialog.getByText("Bitte ausfüllen.").count()).toBe(3);
        await same("missing");
        expect(sent).toEqual([]);
        await first.fill("Jana");
        await last.fill("Berg");
        await email.fill("jana.berg@holzwerk.example");
        await day.fill("31.11.2027");
        await create.click();
        await dialog.getByText(/^Kein gültiges Datum/).waitFor();
        await same("no-date");
        await day.fill("");
        for (const [name, status, message, field, words] of [
          ["taken", 409, "A local account with this email already exists.", "Ein anderes Konto hat diese Adresse.", ""],
          ["invalid", 400, "email: Invalid email address", "Keine gültige E-Mail-Adresse.", ""],
          ["group", 400, "Only existing Core groups can be chosen.", "Nur bestehende Gruppen von Core lassen sich wählen.", ""],
          [
            "category",
            403,
            "This account category is disabled. Contact an administrator.",
            "",
            "This account category is disabled. Contact an administrator.",
          ],
          ["lost", 500, undefined, "", "Das ging nicht. Versuch es noch einmal."],
        ] as const) {
          refusal = { status, json: { message } };
          await create.click();
          if (words) await dialog.getByRole("status").getByText(words).waitFor();
          if (field) await dialog.getByRole("alert").getByText(field).waitFor();
          await same(`refused-${name}`);
          expect([await first.inputValue(), await last.inputValue(), await email.inputValue()]).toEqual([
            "Jana",
            "Berg",
            "jana.berg@holzwerk.example",
          ]);
        }
        const names = { givenname: "Jana", sn: "Berg" };
        const mail = { email: "jana.berg@holzwerk.example" };
        // a guest whose day nobody named, and one whose day was emptied: the server's length counts
        expect(sent.splice(0).at(-1)).toEqual({ deed: "POST ", body: { kind: "guest", ...names, ...mail, invite: true } });
        await day.fill("30.06.2027");
        await create.click();
        await expectSent(sent, { deed: "POST ", body: { kind: "guest", ...names, ...mail, lastDay: "2027-06-30", invite: true } });
        await house.check();
        await dialog.getByRole("checkbox").uncheck();
        await create.click();
        await expectSent(sent, { deed: "POST ", body: { kind: "person", ...names, ...mail, lastDay: "2027-06-30", invite: false } });
        await day.fill("");
        await email.fill("");
        refusal = {
          status: 400,
          json: { message: "Local accounts need an email address. Administrators can allow accounts without one in the account settings." },
        };
        await create.click();
        await dialog.getByRole("status").getByText("Die Kontoeinstellungen erlauben keine Person ohne E-Mail-Adresse.").waitFor();
        await same("refused-no-address");
        await expectSent(sent, { deed: "POST ", body: { kind: "person", ...names, invite: false } });
        // a window as low as over an open keyboard: the content scrolls, the buttons stay
        await tab.setViewportSize({ width, height: 420 });
        await settled(tab);
        const foot = (await create.boundingBox())!;
        expect(foot.y + foot.height).toBeLessThanOrEqual(420);
        if (shots) await tab.screenshot({ path: join(shots, `new-person-low-${width}.png`) });
        await tab.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

    test(`${width} px: an account is changed as chosen, and nothing in the dialog moves`, async () => {
      const id = milan.record!.id;
      const { context, tab, errors } = await openPeople("", { ...all, open: milan }, width, page([]));
      try {
        await tab.evaluate(pinPageClock, Date.parse(PEOPLE_NOW));
        let refusal: { status: number; json: unknown } = { status: 400, json: { message: "Guest accounts need an email address." } };
        const sent = await answering(tab, () => refusal);
        await tab.getByRole("button", { name: "Bearbeiten" }).click();
        const dialog = tab.getByRole("dialog", { name: "Milan Horvat bearbeiten" });
        const day = dialog.getByRole("textbox", { name: /^Endet am/ });
        const save = dialog.getByRole("button", { name: "Speichern" });
        await dialog.waitFor();
        const before = await dialogPlaces(dialog);
        const same = async (step: string) => {
          await dialog.locator(".k2-dialog-body").evaluate((body) => body.scrollTo(0, 0));
          expect({ step, ...(await dialogPlaces(dialog)) }).toEqual({ step, ...before });
          if (shots) await tab.screenshot({ path: join(shots, `edit-${step}-${width}.png`) });
        };
        await same("house");
        await dialog.getByRole("radio", { name: "Gast von außen" }).check();
        // an account without an end gets the server's length with its new kind
        expect(await day.inputValue()).toBe("02.12.2027");
        await same("guest");
        const email = dialog.getByRole("textbox", { name: "E-Mail" });
        const address = await email.inputValue();
        await email.fill("");
        await save.click();
        await dialog.getByRole("alert").getByText("Bitte ausfüllen.").waitFor();
        await same("refused-no-address");
        const kept = { givenname: milan.record!.givenname, sn: milan.record!.sn, displayName: milan.record!.name };
        await expectSent(sent, { deed: `PATCH /${id}`, body: { ...kept, email: null, kind: "guest" } });
        await dialog.getByRole("textbox", { name: "Vorname" }).fill("");
        await save.click();
        await same("missing");
        expect(sent).toEqual([]);
        await dialog.getByRole("textbox", { name: "Vorname" }).fill(kept.givenname!);
        await email.fill(address);
        refusal = { status: 200, json: null };
        // nobody touched the day: it is not sent, and the server sets it with the kind
        await save.click();
        await dialog.waitFor({ state: "hidden" });
        expect(sent).toEqual([{ deed: `PATCH /${id}`, body: { ...kept, email: address, kind: "guest" } }]);
        expect(errors.filter((error) => !error.includes("404"))).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

    test(`${width} px: each reason of a refusal stands at its own field, and nothing moves`, async () => {
      // the real route judges what the dialogs send; every body here is refused before a service is asked
      const long = "Maximiliane-".repeat(17).slice(0, 201);
      for (const [data, open, title, send, shot] of [
        [{ ...all, open: milan }, "Bearbeiten", "Milan Horvat bearbeiten", "Speichern", "edit"],
        [all, "Neue Person", "Neue Person", "Anlegen", "new"],
      ] as const) {
        const { context, tab, errors } = await openPeople("", data, width, page([]));
        try {
          await tab.route("**/api/admin/core/people**", async (route) => {
            const request = route.request();
            if (request.method() === "GET") return route.fallback();
            const path = new URL(request.url()).pathname.slice("/api/admin/core/people".length);
            const response = await askPeopleApi(request.method(), path, request.postData());
            return route.fulfill({ status: response.status, json: await response.json() });
          });
          await tab.getByRole("button", { name: open }).first().click();
          const dialog = tab.getByRole("dialog", { name: title });
          const field = (name: string | RegExp) => dialog.getByRole("textbox", { name });
          const reason = async (name: string | RegExp) => {
            const id = (await field(name).getAttribute("aria-describedby")) ?? "";
            return {
              invalid: await field(name).getAttribute("aria-invalid"),
              words: (await Promise.all(id.split(" ").map((one) => dialog.locator(`[id="${one}"]`).innerText()))).join(" ").trim(),
            };
          };
          const wrong = (words: string) => ({ invalid: "true", words });
          await dialog.waitFor();
          const before = await dialogPlaces(dialog);
          const same = async (step: string) => {
            await dialog.locator(".k2-dialog-body").evaluate((body) => body.scrollTo(0, 0));
            expect({ step, ...(await dialogPlaces(dialog)) }).toEqual({ step, ...before });
            if (shots) await tab.screenshot({ path: join(shots, `reasons-${shot}-${step}-${width}.png`) });
          };
          await field("Vorname").fill(long.slice(0, 101));
          await field("Nachname").fill(long.slice(0, 101));
          await field(/^E-Mail/).fill("jana.berg");
          if (shot === "edit") await field("Angezeigter Name").fill(long);
          await dialog.getByRole("button", { name: send }).click();
          await dialog.getByText("Keine gültige E-Mail-Adresse.").waitFor();
          expect(await reason("Vorname")).toEqual(wrong("Höchstens 100 Zeichen."));
          expect(await reason("Nachname")).toEqual(wrong("Höchstens 100 Zeichen."));
          expect(await reason(/^E-Mail/)).toEqual(wrong("Keine gültige E-Mail-Adresse."));
          if (shot === "edit") expect(await reason("Angezeigter Name")).toEqual(wrong("Höchstens 200 Zeichen."));
          expect(await dialog.getByRole("status").allInnerTexts()).not.toContain("givenname");
          await same("all");
          // nothing of a pasted name is cut, and a corrected field loses only its own reason
          expect(await field("Vorname").inputValue()).toBe(long.slice(0, 101));
          await field("Vorname").fill("Jana");
          expect((await reason("Vorname")).invalid).toBeNull();
          expect((await reason("Nachname")).invalid).toBe("true");
          expect((await reason(/^E-Mail/)).invalid).toBe("true");
          await same("one-corrected");
          await tab.keyboard.press("Escape");
          await dialog.waitFor({ state: "hidden" });
          expect(errors.filter((error) => !/404|400/.test(error))).toEqual([]);
        } finally {
          await context.close();
        }
      }
    }, 60_000);

    test(`${width} px: an account is extended to the day its card and button name, and nothing moves`, async () => {
      const id = ending.record!.id;
      // months of different lengths: the card names the day that is sent, whatever the calendar makes of it
      for (const [expires, three, year] of [
        ["2026-12-03", "2027-03-03", "2027-12-03"],
        ["2027-11-30", "2028-03-01", "2028-11-30"],
        ["2028-02-29", "2028-05-29", "2029-03-01"],
      ] as const) {
        const open = { ...ending, record: { ...ending.record!, expires: `${expires}T23:59:59.000Z` } };
        const { context, tab, errors } = await openPeople("", { ...all, open }, width, page([]));
        try {
          const words = (iso: string) => iso.split("-").reverse().join(".");
          const refusal = { status: 400, json: { message: "The emergency admin account cannot have an expiration date." } };
          const sent = await answering(tab, () => refusal);
          await tab.getByRole("button", { name: "Verlängern" }).first().click();
          const dialog = tab.getByRole("dialog", { name: "Konto verlängern" });
          await dialog.getByText(`Tom Oswald · endet am ${words(expires)}`).waitFor();
          const before = await dialogPlaces(dialog);
          const same = async (step: string) => {
            expect({ expires, step, ...(await dialogPlaces(dialog)) }).toEqual({ expires, step, ...before });
            if (shots && expires === "2026-12-03") await tab.screenshot({ path: join(shots, `extend-${step}-${width}.png`) });
          };
          await same("three-months");
          const button = dialog.getByRole("button", { name: /verlängern$/ });
          for (const [card, lastDay] of [
            ["3 Monate", three],
            ["1 Jahr", year],
          ] as const) {
            await dialog.getByRole("radio", { name: card }).check();
            await dialog.getByText(`Bis ${words(lastDay)}`, { exact: true }).waitFor();
            expect(await button.innerText()).toBe(`Bis ${words(lastDay)} verlängern`);
            await same(card);
            await button.click();
            await dialog.getByRole("status").getByText("Das Notfallkonto kann keinen letzten Tag haben.").waitFor();
            await same(`${card} refused`);
            await expectSent(sent, { deed: `PUT /${id}/last-day`, body: { lastDay } });
          }
          await dialog.getByRole("radio", { name: "Anderer Tag" }).check();
          const day = dialog.getByRole("textbox", { name: "Neuer letzter Tag" });
          await day.fill("");
          await same("no day yet");
          await button.click();
          await dialog.getByRole("alert").getByText("Bitte ausfüllen.").waitFor();
          await same("no day");
          await day.fill("31.11.2029");
          await button.click();
          await dialog.getByText(/^Kein gültiges Datum/).waitFor();
          await same("no date");
          expect(sent).toEqual([]);
          // text that is no date holds up only the choice it belongs to
          await dialog.getByRole("radio", { name: "1 Jahr" }).check();
          await button.click();
          await expectSent(sent, { deed: `PUT /${id}/last-day`, body: { lastDay: year } });
          await dialog.getByRole("radio", { name: "Anderer Tag" }).check();
          await day.fill("30.06.2029");
          await day.press("Tab");
          expect(await button.innerText()).toBe("Bis 30.06.2029 verlängern");
          await same("another day");
          await button.click();
          await expectSent(sent, { deed: `PUT /${id}/last-day`, body: { lastDay: "2029-06-30" } });
          expect(errors.filter((error) => !error.includes("404"))).toEqual([]);
        } finally {
          await context.close();
        }
      }
    }, 90_000);
  }

  test("a long list mounts what is in view, loads the next page while scrolling and keeps each account once", async () => {
    const rows = many(230);
    const { context, tab, errors } = await openPeople(
      "",
      { items: rows.slice(0, 100), total: 230, next: "cursor", overview },
      1440,
      // the last row of the first page comes again: someone moved while the list loaded
      page(rows.slice(99), null),
    );
    const response = Promise.withResolvers<void>();
    try {
      const list = tab.getByRole("list", { name: "Personen" });
      // all-forms: the list mounts only what is in view, whatever its size
      expect(await list.getByRole("listitem").count()).toBeLessThan(40);
      // Hold page two until the first scroll has sent its request: request arrival is not rendered data.
      await tab.route("**/api/admin/core/people?after=cursor", async (route) => {
        await response.promise;
        await route.fulfill({ json: page(rows.slice(99), null) });
      });
      const request = tab.waitForRequest((wanted) => wanted.url().includes("/api/admin/core/people?after=cursor"));
      await tab
        .locator(".k2-scroll")
        .first()
        .evaluate((element) => element.scrollTo(0, 3_600));
      await request;
      expect(await list.getByRole("listitem").first().getAttribute("aria-setsize")).toBe("-1");
      response.resolve();
      // The final scroll needs the appended rows and their new height, not just a sent request.
      await list.locator('[role="listitem"][aria-setsize="231"]').first().waitFor();
      await tab
        .locator(".k2-scroll")
        .first()
        .evaluate((element) => element.scrollTo(0, element.scrollHeight));
      await list.getByText("Person 00230").waitFor();
      // the empty search scrolled away, and the column headings stay at the top of the list's column
      expect(
        await tab.evaluate(() => {
          const heads = document.querySelector(".pl-cols")!;
          return Math.round(heads.getBoundingClientRect().top - heads.closest(".k2-scroll")!.getBoundingClientRect().top);
        }),
      ).toBe(0);
      // 230 accounts and the one head "Alle anderen": every entry counts
      expect(await list.getByRole("listitem").last().getAttribute("aria-setsize")).toBe("231");
      // all-forms: also after the whole list is loaded
      expect(await list.getByRole("listitem").count()).toBeLessThan(40);
      expect(errors).toEqual([]);
    } finally {
      response.resolve();
      await context.close();
    }
  }, 60_000);

  test("a search goes to the server and to the address, and back returns to the whole list", async () => {
    const found = others.filter((entry) => entry.name.startsWith("Hannah"));
    const { context, tab, errors } = await openPeople("", all, 1440, page(found));
    try {
      expect(await tab.locator(".k2-list-group:visible").allInnerTexts()).toEqual(["Brauchen dich\n5", "Alle anderen\n307"]);
      // A prior visit to this list is already in history. Editing this visit must leave it untouched.
      const visits = await tab.evaluate(() => {
        history.pushState(history.state, "", location.href);
        return history.length;
      });
      const search = tab.locator(".k2-fbar-search").getByRole("searchbox", { name: "Name, E-Mail oder Kennung" });
      await search.focus();
      await search.fill("hannah");
      const request = tab.waitForRequest((wanted) => wanted.url().includes("/api/admin/core/people?q=hannah"));
      await search.press("Enter");
      await request;
      const list = tab.getByRole("list", { name: "Personen" });
      // The old names leave while the new window is still loading. Wait for the result, too.
      await list.getByText("Ada Renz").waitFor({ state: "detached" });
      await list.locator(".pl-t").filter({ hasText: "Hannah Stein" }).waitFor();
      expect(await list.locator(".pl-t:visible").allInnerTexts()).toEqual(["Hannah Stein"]);
      expect(new URL(tab.url()).searchParams.get("q")).toBe("hannah");
      // a narrowed list is one list by name, with how many of all it holds
      const heads = tab.locator(".k2-list-group:visible");
      expect(await heads.count()).toBe(0);
      const count = tab.locator('.k2-tab[aria-current="page"]:visible .k2-tab-count');
      expect(await count.innerText()).toBe("1 von 312");
      expect(await tab.locator(".k2-fbar-results:visible").count()).toBe(0);
      expect(await tab.evaluate(() => history.length)).toBe(visits);
      await tab.goBack();
      await heads.first().waitFor();
      expect(await count.innerText()).toBe("312");
      expect(new URL(tab.url()).search).toBe("");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("an empty filter reset keeps the open person and view without a document or history entry", async () => {
    const people = others.filter((entry) => entry.kind === "person");
    const { context, tab, errors } = await openPeople("?view=people&admin=yes", { items: [], overview, open: milan }, 1440, page(people));
    try {
      const visits = await tab.evaluate(() => history.length);
      const documents: string[] = [];
      tab.on("request", (request) => {
        if (request.isNavigationRequest()) documents.push(request.url());
      });
      const state = tab.locator('.k2-state:has(> .k2-ill[data-name="filter"])');
      const reset = state.getByRole("link", { name: "die Filter zurücksetzen" });
      const url = new URL(tab.url());
      url.searchParams.delete("admin");
      expect(await reset.getAttribute("href")).toBe(url.pathname + url.search);
      const answer = Promise.withResolvers<void>();
      await tab.route("**/api/admin/core/people?**", async (route) => {
        await answer.promise;
        await route.fallback();
      });
      const request = tab.waitForRequest("**/api/admin/core/people?**");
      await reset.press("Enter");
      await request;
      // The empty result stays until the next one is here.
      await tab.locator("html[data-nav-pending]").waitFor({ state: "attached" });
      expect(await state.innerText()).toContain("Niemand passt zu diesen Filtern.");
      answer.resolve();
      await tab.waitForURL(url.href);
      await tab.getByRole("list", { name: "Personen" }).getByText("Hannah Stein").waitFor();
      expect(documents).toEqual([]);
      expect(await tab.evaluate(() => history.length)).toBe(visits);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a people tab uses the directory query and Back returns to the previous account kind", async () => {
    const guests = others.filter((entry) => entry.kind === "guest");
    const { context, tab, errors } = await openPeople("", all, 1440, page(guests));
    try {
      const visits = await tab.evaluate(() => history.length);
      const requests: string[] = [];
      await tab.route("**/api/admin/core/people**", async (route) => {
        const url = new URL(route.request().url());
        requests.push(url.searchParams.get("kind") ?? "all");
        return route.fulfill({ json: page(url.searchParams.has("kind") ? guests : [...needing, ...others]) });
      });
      const link = tab.locator('.k2-tab[href*="view=guests"]:visible');
      await link.press("Enter");
      await tab.waitForURL((url) => url.searchParams.get("view") === "guests");
      const list = tab.getByRole("list", { name: "Personen" });
      await list.getByText("Karim Haddad").waitFor();
      expect(await tab.evaluate(() => history.length)).toBe(visits + 1);
      await tab.goBack();
      await list.getByText("Ada Renz").waitFor();
      expect(new URL(tab.url()).search).toBe("");
      expect(requests).toEqual(["guest", "all"]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a failed people search keeps the address and retries only the requested name", async () => {
    const { context, tab, errors } = await openPeople("", all, 1440);
    try {
      const requests: string[] = [];
      await tab.route("**/api/admin/core/people**", async (route) => {
        requests.push(new URL(route.request().url()).searchParams.get("q") ?? "");
        if (requests.length === 1) return route.fulfill({ status: 503 });
        return route.fulfill({ json: page(others.filter((entry) => entry.name.startsWith("Hannah"))) });
      });
      const search = tab.locator(".k2-fbar-search").getByRole("searchbox");
      const visits = await tab.evaluate(() => history.length);
      await search.fill("hannah");
      await search.press("Enter");
      const retry = tab.getByRole("button", { name: "Erneut versuchen" });
      await retry.waitFor();
      expect(new URL(tab.url()).search).toBe("");
      expect(requests).toEqual(["hannah"]);
      await retry.click();
      await tab.getByRole("list", { name: "Personen" }).getByText("Hannah Stein").waitFor();
      expect(new URL(tab.url()).searchParams.get("q")).toBe("hannah");
      expect(await tab.evaluate(() => history.length)).toBe(visits);
      expect(requests).toEqual(["hannah", "hannah"]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a list that could not be loaded says so and loads on retry", async () => {
    const { context, tab, errors } = await openPeople("", { items: null, overview: null }, 1440, page([...needing, ...others], 22));
    try {
      await tab.locator('.k2-state:has(> .k2-ill[data-name="error"])').getByText("Die Personen ließen sich nicht laden.").waitFor();
      await tab.getByRole("button", { name: "Erneut versuchen" }).click();
      await tab.getByRole("list", { name: "Personen" }).getByText("Ada Renz").waitFor();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
});
