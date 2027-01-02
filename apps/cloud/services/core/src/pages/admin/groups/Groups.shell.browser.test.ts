import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Administrators, CloudRuntime, GroupDirectoryEntry, GroupMembersPage, GroupRecord, User } from "@k2b/cloud/contracts";
import type { AuthContext } from "@k2b/cloud/server";
import { accountsAppService } from "@k2b/cloud/services";
import { openShellPage, type ShellAssets } from "@k2b/cloud/ssr/shell-page.test-fixture";
import { measureV2Layout } from "@k2b/ui/v2/testing";
import { Hono } from "hono";
import type { Browser, Locator, Page } from "playwright";
import { launchBrowser, launchHookMs, settled } from "../../../../../../../../packages/ui/test/browser";
import { registerSsrTestPlugin } from "../../../../../../../../packages/ui/test/ssr-test-plugin";
import { stubRailSnapshot } from "../../../../../../../../tests/fixtures/rail-snapshot";
import { axeViolations, buildHarness, openAlive, places, runtime, shellAssets, user } from "../people/directory-shell.test-fixture";
import type { GroupsScreenProps } from "./GroupsScreen";
import {
  administrators,
  directoryGroup,
  extremes,
  groups,
  house,
  houseRest,
  lonelyGroup,
  manyAdministrators,
  membersPage,
  page,
  workshop,
  worstGroup,
} from "./groups.fixture";
import { recordState } from "./query";

// The real Gruppen page in the Cloud shell, from invented groups. `CLOUD_PEOPLE_SHOTS=<dir>` also saves light pictures.
const root = mkdtempSync(join(tmpdir(), "groups-shell-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { groupsPage } = await import("./page");
// after the compiler is registered: the navigation module renders JSX
const { adminNavigation } = await import("@k2b/cloud/ssr");
const shots = process.env.CLOUD_PEOPLE_SHOTS;

const manager = { ...user, roles: ["user", "group-manager"], manages: ["lager"], managesGroupIds: [groups[6]!.id] } satisfies User;
type Open = { record: GroupRecord; members: GroupMembersPage };
type Data = {
  items: GroupDirectoryEntry[] | null;
  administrators: Administrators | null;
  as?: User;
  /** The group open beside the list; null: the address names one that does not exist. */
  open?: Open | null;
};
const all: Data = { items: groups, administrators };
const worst: Data = { items: [...extremes, ...groups], administrators: manyAdministrators };
const managed: Data = { items: groups.slice(6, 9).map((group) => ({ ...group, apps: [] })), administrators: null, as: manager };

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
const missing = "0193f2a4-71c8-7000-9000-999999999999";
const pathOf = (data: Data) => (data.open === undefined ? "/admin/groups" : `/admin/groups/${data.open?.record.id ?? missing}`);

const firstHtml = async (search: string, data: Data) => {
  const spies = [
    stubRailSnapshot(),
    spyOn(accountsAppService.people, "administrators").mockImplementation(async () => {
      if (!data.administrators) throw new Error("unavailable");
      return { ok: true, data: data.administrators };
    }),
    spyOn(accountsAppService.group, "directory").mockImplementation(async () => {
      if (!data.items) throw new Error("unavailable");
      return { ok: true, data: page(data.items) };
    }),
    spyOn(accountsAppService.group, "record").mockImplementation(async () =>
      data.open ? { ok: true, data: data.open.record } : { ok: false, error: { code: "NOT_FOUND", message: "", status: 404 } },
    ),
    spyOn(accountsAppService.group, "everyone").mockImplementation(async () =>
      data.open ? { ok: true, data: data.open.members } : { ok: false, error: { code: "NOT_FOUND", message: "", status: 404 } },
    ),
  ];
  try {
    const app = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>();
    app.use("*", async (c, next) => {
      c.set("actor", { kind: "user", user: data.as ?? user });
      c.set("user", data.as ?? user);
      c.set("accessSubject", { type: "user", userId: (data.as ?? user).id });
      c.set("credentialKind", "session");
      c.set("runtime", runtime);
      await next();
    });
    app.get("/admin/groups", async (c, next) => (c.req.query("nav") === "" ? c.json(adminNavigation(c)) : next()));
    app.get("/admin/groups", ...groupsPage);
    app.get("/admin/groups/:id", ...groupsPage);
    return await (
      await app.request(`${search === "?nav" ? "/admin/groups" : pathOf(data)}${search}`, { headers: { "Accept-Language": "de" } })
    ).text();
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
};

const openGroups = async (
  search: string,
  data: Data,
  width: number,
  api: object = page([]),
  members: object = membersPage([]),
  more: Record<string, object> = {},
) => {
  const html = await firstHtml(search, data);
  const props: GroupsScreenProps = {
    nav: data.as ? null : (JSON.parse(await firstHtml("?nav", data)) as NonNullable<GroupsScreenProps["nav"]>),
    search: new URLSearchParams(search).get("q") ?? "",
    first: data.items ? page(data.items) : null,
    administrators: data.administrators,
    apps: Object.fromEntries(runtime.apps.map((app) => [app.id, { name: app.name, icon: app.icon.replace("ti ti-", "") }])),
    open:
      data.open === undefined
        ? null
        : {
            id: data.open?.record.id ?? missing,
            record: data.open?.record ?? null,
            failed: false,
            members: data.open?.members ?? null,
            ...recordState(new URLSearchParams(search)),
          },
  };
  return openAlive(browser, assets, harness, {
    path: `${pathOf(data)}${search}`,
    html,
    width,
    screen: "GroupsScreen",
    props,
    api: {
      "/api/admin/core/groups": api,
      ...(data.open ? { [`/api/admin/core/groups/${data.open.record.id}/members`]: members } : {}),
      ...more,
    },
  });
};

let browser: Browser;
let assets: ShellAssets;
let harness: string;
beforeAll(async () => {
  assets = await shellAssets();
  harness = await buildHarness();
  if (shots) mkdirSync(shots, { recursive: true });
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

describe("Gruppen in the Cloud shell", () => {
  test("first picture and live screen keep the v2 rules and their places at every width, in every state", async () => {
    // the widest window shows each layout once
    for (const [name, search, data] of [
      ["23-gruppen", "", all],
      ["32-gruppen-leer", "", { items: [], administrators }],
      ["33-gruppen-nichts", "?q=muehlbauer", { items: [], administrators }],
      ["36-gruppen-fehler", "", { items: null, administrators: null }],
      ["38-gruppen-worst", "", worst],
      ["verwalter", "", managed],
      ["24-gruppe", "", { ...all, open: workshop }],
      ["24-gruppe-details", "?details=", { ...all, open: workshop }],
      ["26-freeipa-gruppe", "", { ...all, open: directoryGroup }],
      ["47-gruppe-312", "", { ...all, open: house }],
      ["gruppe-worst", "", { ...worst, open: worstGroup }],
      ["gruppe-worst-details", "?details=", { ...worst, open: worstGroup }],
      ["gruppe-leer", "", { ...worst, open: lonelyGroup }],
      ["gruppe-fehlt", "", { ...all, open: null }],
      ["verwalter-gruppe", "", { ...managed, open: { ...workshop, record: { ...workshop.record, opens: null } } }],
    ] satisfies [string, string, Data][])
      for (const width of name === "23-gruppen" || name === "24-gruppe" ? [1920, 1440, 1024, 390] : [1440, 1024, 390]) {
        const { context, tab, errors } = await openGroups(search, data, width);
        const still = await openShellPage(browser, assets, {
          path: `${pathOf(data)}${search}`,
          html: await firstHtml(search, data),
          width,
        });
        try {
          if (shots) await tab.screenshot({ path: join(shots, `alive-${name}-${width}.png`) });
          for (const picture of [still.tab, tab])
            expect({
              name,
              width,
              problems: (await measureV2Layout(picture, { root: "[data-k2-workspace]" })).problems,
              sideways: await picture.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
            }).toEqual({ name, width, problems: [], sideways: 0 });
          expect(await places(tab)).toEqual(await places(still.tab));
          if (width !== 1920) expect({ name, width, axe: await axeViolations(tab) }).toEqual({ name, width, axe: [] });
          // one way back on the phone: the pane's own, so the record's × gives way
          if (data.open) await tab.getByRole("link", { name: "Schließen" }).waitFor({ state: width !== 390 ? "visible" : "hidden" });
          if (shots && name === "23-gruppen")
            await Bun.write(join(shots, `places-gruppen-${width}.json`), JSON.stringify(await places(tab), null, 1));
          expect([...errors, ...still.errors]).toEqual([]);
        } finally {
          await context.close();
          await still.context.close();
        }
      }
  }, 600_000);

  test("a group's members load on while scrolling, once each, and a search narrows them on the server", async () => {
    const { context, tab, errors } = await openGroups("", { ...all, open: house }, 1440, page([]), houseRest);
    try {
      const members = tab.getByRole("list", { name: "Mitglieder" });
      await members.getByText("Person 001").waitFor();
      expect(await members.locator(".pl-line:visible").count()).toBeLessThan(60);
      await tab.locator(".k2-pane[data-detail] > .k2-scroll").evaluate((column) => column.scrollTo(0, column.scrollHeight));
      await members
        .getByText(/^Person 10\d$/)
        .first()
        .waitFor();
      await tab.locator(".k2-pane[data-detail] > .k2-scroll").evaluate((column) => column.scrollTo(0, column.scrollHeight));
      await members.getByText("Person 312").waitFor();

      const search = tab.getByRole("searchbox", { name: "Mitglied suchen" });
      await search.fill("person 2");
      const request = tab.waitForRequest((wanted) => wanted.url().includes("/members?q=person"));
      await search.press("Enter");
      await request;
      await tab.waitForURL((url) => url.searchParams.get("member") === "person 2");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a group's head scrolls away: wide its line stays, what sticks stands under it, and the members are drawn where they show", async () => {
    for (const width of [1440, 390]) {
      const { context, tab, errors } = await openGroups("", { ...all, open: house }, width, page([]), houseRest);
      try {
        const pane = tab.locator(".k2-pane[data-detail]");
        const members = tab.getByRole("list", { name: "Mitglieder" });
        await members.getByText("Person 001").waitFor();
        if (shots) await tab.screenshot({ path: join(shots, `kopf-gruppe-${width}.png`) });
        await pane.locator(":scope > .k2-scroll").evaluate((column) => column.scrollTo(0, 900));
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
          const box = (selector: string) => element.querySelector(selector)!.getBoundingClientRect();
          const column = box(":scope > .k2-scroll");
          const tabs = box(".pl-gtabs");
          const head = box('.pl-sec[data-kind="members"] > header');
          // what stands just under the members' head, in the middle of the list
          const list = box(".pl-gmem");
          const under = document.elementFromPoint(list.left + list.width / 2, head.bottom + 30);
          const name = box(".k2-ohead-line-name");
          const details = box(".pl-ctx");
          const first = element.querySelector(".pl-ctx h2")!.getBoundingClientRect();
          return {
            // wide, the details stay beside the members, right under the line, their first heading on top there
            details: details.height > 0 ? Math.round(details.top) : null,
            detailsSeen:
              details.height > 0 &&
              Boolean(document.elementFromPoint(first.left + first.width / 2, first.top + first.height / 2)?.closest(".pl-ctx")),
            column: Math.round(column.top),
            line: Math.round(box(".k2-ohead-line").bottom),
            tabs: tabs.height > 0 ? Math.round(tabs.top) : null,
            tabsEnd: Math.round(tabs.bottom),
            head: Math.round(head.top),
            gone: box(".k2-ohead").bottom <= column.top + 1,
            row: Boolean(under?.closest(".pl-line")),
            // the line is what stands on top at its name
            shown: Boolean(document.elementFromPoint(name.left + name.width / 2, name.top + name.height / 2)?.closest(".k2-ohead-line")),
          };
        });
        // wide, the members' head sticks right under the line; on the phone, where no line comes, the parts' tabs stick
        // at the column's top and the members' head under them
        if (width === 390)
          expect({ tabs: where.tabs, head: where.head, gone: where.gone, row: where.row }).toEqual({
            tabs: where.column,
            head: where.tabsEnd,
            gone: true,
            row: true,
          });
        else
          expect({
            head: where.head,
            details: where.details,
            detailsSeen: where.detailsSeen,
            gone: where.gone,
            row: where.row,
            shown: where.shown,
          }).toEqual({
            head: where.line,
            details: where.line,
            detailsSeen: true,
            gone: true,
            row: true,
            shown: true,
          });
        expect(await members.locator(".pl-line:visible").count()).toBeLessThan(60);
        if (shots) await tab.screenshot({ path: join(shots, `gerollt-gruppe-${width}.png`) });
        expect(await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("an administrator adds members in a dialog, takes a direct member out after asking, and the record reads again in place", async () => {
    const anika = workshop.members.items.find((entry) => entry.name === "Anika Weber")!;
    const after = membersPage(
      workshop.members.items.filter((entry) => entry.id !== anika.id),
      { all: 13, direct: 6 },
    );
    const id = workshop.record.id;
    const { context, tab, errors } = await openGroups("", { ...all, open: workshop }, 1440, page(groups), after, {
      [`DELETE /api/admin/core/groups/${id}/members/user/${anika.id}`]: {},
      [`/api/admin/core/groups/${id}`]: workshop.record,
    });
    try {
      await tab.getByRole("button", { name: "Mitglied", exact: true }).click();
      const dialog = tab.getByRole("dialog", { name: "Mitglieder für Werkstatt" });
      await dialog.waitFor();
      // the label names who can be added; the hint in the field is short enough to stand whole beside chosen names
      expect(await dialog.getByRole("combobox").getAttribute("placeholder")).toBe("Name suchen");
      await dialog.getByRole("button", { name: "Abbrechen" }).click();
      await dialog.waitFor({ state: "hidden" });
      // only who stands in the group directly can be taken out here
      expect(await tab.getByRole("button", { name: "Aylin Falk entfernen" }).count()).toBe(0);
      await tab.evaluate(() => Reflect.set(window, "__stayed", true));
      await tab.getByRole("button", { name: "Anika Weber entfernen" }).click();
      const asked = tab.getByRole("alertdialog").or(tab.getByRole("dialog", { name: "Anika Weber aus Werkstatt entfernen?" }));
      await asked.waitFor();
      expect(await asked.getByRole("button", { name: "Entfernen" }).getAttribute("data-danger")).toBe("");
      await asked.getByRole("button", { name: "Entfernen" }).click();
      // the members are read again in place: Anika is gone, the count says 13, and the page did not load anew
      await tab.getByRole("list", { name: "Mitglieder" }).getByText("Anika Weber").waitFor({ state: "detached" });
      await tab.locator(".k2-ohead-fact").filter({ hasText: "Mitglieder" }).getByText("13").waitFor();
      expect(await tab.evaluate(() => Reflect.get(window, "__stayed"))).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("every dialog of a group reads correctly at 1440 and 390 px", async () => {
    for (const width of [1440, 390]) {
      const { context, tab, errors } = await openGroups("", { ...all, open: workshop }, width, page(groups), membersPage([]), {
        "/api/accounts/entities": DIRECTORY,
      });
      try {
        const shot = async (name: string, dialog: ReturnType<typeof tab.getByRole>) => {
          await dialog.waitFor();
          await settled(tab);
          if (shots) await tab.screenshot({ path: join(shots, `dialog-${name}-${width}.png`) });
          expect({ name, width, axe: await axeViolations(tab) }).toEqual({ name, width, axe: [] });
        };
        const close = async (dialog: ReturnType<typeof tab.getByRole>) => {
          await dialog.getByRole("button", { name: "Abbrechen", exact: true }).click();
          await dialog.waitFor({ state: "hidden" });
        };
        await tab.getByRole("button", { name: "Mitglied", exact: true }).first().click();
        const members = tab.getByRole("dialog", { name: "Mitglieder für Werkstatt" });
        await shot("mitglied", members);
        await close(members);
        if (width === 1440) {
          await tab.getByRole("button", { name: "Bearbeiten" }).click();
          const edit = tab.getByRole("dialog", { name: "Werkstatt bearbeiten" });
          await shot("gruppe-bearbeiten", edit);
          await close(edit);
          await tab.getByRole("button", { name: "Verwalter", exact: true }).click();
          const managers = tab.getByRole("dialog", { name: "Verwalter für Werkstatt" });
          await shot("verwalter", managers);
          await close(managers);
          await tab.getByRole("button", { name: "Weitere Aktionen" }).click();
          await tab.getByRole("menuitem", { name: "Gruppe löschen" }).click();
          const removal = tab.getByRole("dialog", { name: "Werkstatt löschen?" }).or(tab.getByRole("alertdialog"));
          await shot("gruppe-loeschen", removal);
          expect(await removal.getByRole("button", { name: "Endgültig löschen" }).getAttribute("data-danger")).toBe("");
          await close(removal);
        }
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
    for (const width of [1440, 390]) {
      const { context, tab, errors } = await openGroups("", all, width, page(groups), membersPage([]), {
        "/api/accounts/entities": DIRECTORY,
      });
      try {
        await tab.getByRole("button", { name: "Neue Gruppe" }).first().click();
        const dialog = tab.getByRole("dialog", { name: "Neue Gruppe" });
        await dialog.waitFor();
        await dialog.getByRole("textbox", { name: "Gruppe" }).fill("Einkauf und Lager");
        await settled(tab);
        if (shots) await tab.screenshot({ path: join(shots, `dialog-neue-gruppe-${width}.png`) });
        expect({ width, axe: await axeViolations(tab) }).toEqual({ width, axe: [] });
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 180_000);

  test("a new group locks its fields while it sends, names who is missing under the name it was made with, and adds them on a second try", async () => {
    const { context, tab, errors } = await openGroups("", all, 1440, page(groups), membersPage([]), {
      "/api/accounts/entities": DIRECTORY,
    });
    const made = "0193f2a4-71c8-7000-9000-000000000999";
    const adds: number[] = [];
    // the first answer about Hannah waits until the test has looked at the dialog
    const slow = Promise.withResolvers<void>();
    try {
      // the group stands; Hannah is refused once, then taken in
      await tab.route("**/api/admin/core/groups", (route) =>
        route.request().method() === "POST"
          ? route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ id: made }) })
          : route.fallback(),
      );
      await tab.route(`**/api/admin/core/groups/${made}/members`, async (route) => {
        adds.push(adds.length);
        if (adds.length === 1) {
          await slow.promise;
          return route.fulfill({ status: 403, contentType: "application/json", body: JSON.stringify({ message: "Keine Berechtigung." }) });
        }
        return route.fulfill({ status: 201, contentType: "application/json", body: "{}" });
      });
      await tab.getByRole("button", { name: "Neue Gruppe" }).first().click();
      const dialog = tab.getByRole("dialog", { name: "Neue Gruppe" });
      await dialog.getByRole("textbox", { name: "Gruppe" }).fill("Einkauf");
      await dialog.getByRole("combobox", { name: /Mitglieder/ }).fill("hannah");
      await tab.getByRole("option", { name: /Hannah Stein/ }).click();
      // listen before the press: the group is made at once, so its first member request can come before any later wait
      const filling = tab.waitForRequest((wanted) => wanted.url().endsWith(`/api/admin/core/groups/${made}/members`));
      await dialog.getByRole("button", { name: "Gruppe anlegen" }).click();
      // while the group is made and filled, nothing in the dialog can change what is being sent
      await filling;
      const name = dialog.getByRole("textbox", { name: "Gruppe" });
      expect(await name.isDisabled()).toBe(true);
      expect(await dialog.getByRole("textbox", { name: /Wofür/ }).isDisabled()).toBe(true);
      expect(await dialog.getByRole("combobox").count()).toBe(2);
      for (const search of await dialog.getByRole("combobox").all()) expect(await search.isDisabled()).toBe(true);
      expect(await dialog.getByRole("button", { name: "Entfernen: Hannah Stein" }).isDisabled()).toBe(true);
      slow.resolve();
      // no silent end: the dialog says the group stands and who is missing, and why
      // the notice comes with the names it is about, never before them
      const notice = dialog.locator('[data-k2-part="Notice"]').filter({ hasText: "Einkauf ist angelegt, aber nicht alle sind dabei" });
      await notice.waitFor();
      expect(await notice.textContent()).toContain("Hannah Stein (Mitglied): Keine Berechtigung.");
      await dialog.getByRole("button", { name: "Erneut versuchen" }).click();
      await dialog.waitFor({ state: "hidden" });
      expect(adds).toHaveLength(2);
      expect(errors.filter((error) => !error.includes("404"))).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("group choices keep matching labels distinct by identifier", async () => {
    const directory = {
      items: ["bro-leitung", "buero-leitung"].map((name, index) => ({
        kind: "group",
        group: { id: `0193f2a4-71c8-7000-9000-00000000099${index}`, provider: "local", name, label: "Büro Leitung", description: null },
      })),
    };
    for (const width of [390, 1440]) {
      const { context, tab, errors } = await openGroups("", all, width, page(groups), membersPage([]), {
        "/api/accounts/entities": directory,
      });
      try {
        await tab.getByRole("button", { name: "Neue Gruppe" }).first().click();
        const dialog = tab.getByRole("dialog", { name: "Neue Gruppe" });
        await dialog.getByRole("textbox", { name: "Gruppe", exact: true }).fill("Team Einkauf");
        await dialog.getByRole("combobox", { name: /Mitglieder/ }).fill("leitung");
        const options = tab.getByRole("option");
        await options.first().waitFor();
        expect(await options.count()).toBe(2);
        expect(await options.nth(0).textContent()).toContain("Büro Leitung");
        expect(await options.nth(0).textContent()).toContain("bro-leitung");
        expect(await options.nth(1).textContent()).toContain("Büro Leitung");
        expect(await options.nth(1).textContent()).toContain("buero-leitung");
        await settled(tab);
        if (shots) await tab.screenshot({ path: join(shots, `picker-after-light-${width}.png`) });
        expect(errors.filter((error) => !error.includes("404"))).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("a typed group label reaches creation verbatim and survives a reload in the real shell", async () => {
    const saved = { ...groups[0]!, id: "0193f2a4-71c8-7000-9000-000000000998", name: "bro-leitung", label: "Büro Leitung" };
    for (const width of [390, 1440]) {
      const persisted = { ...all, items: [saved, ...groups] };
      const { context, tab, errors } = await openGroups("", persisted, width, page(persisted.items), membersPage([]), {
        "/api/accounts/entities": DIRECTORY,
      });
      let submitted: unknown;
      try {
        await tab.route("**/api/admin/core/groups", (route) => {
          if (route.request().method() !== "POST") return route.fallback();
          submitted = route.request().postDataJSON();
          return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify(saved) });
        });
        // Keep the new record load within this fixture; the directory is the persisted snapshot.
        await tab.route(`**/api/admin/core/groups/${saved.id}`, (route) =>
          route.fulfill({ status: 404, contentType: "application/json", body: "{}" }),
        );
        await tab.getByRole("button", { name: "Neue Gruppe" }).first().click();
        const dialog = tab.getByRole("dialog", { name: "Neue Gruppe" });
        await dialog.getByRole("textbox", { name: "Gruppe" }).fill(saved.label);
        await settled(tab);
        if (shots) await tab.screenshot({ path: join(shots, `create-after-light-${width}.png`) });
        await dialog.getByRole("button", { name: "Gruppe anlegen" }).click();
        await dialog.waitFor({ state: "hidden" });
        expect(submitted).toEqual({ name: saved.label });
        // the new group's page opens by itself; leaving before it did would cross the two navigations
        await tab.waitForURL(`**/admin/groups/${saved.id}`);
        // Back to the directory, then a document reload: the SSR snapshot carries the same label.
        await tab.goto(new URL("/admin/groups", tab.url()).href);
        await tab.getByRole("list", { name: "Gruppen" }).getByText(saved.label, { exact: true }).waitFor();
        await tab.reload();
        await tab.getByRole("list", { name: "Gruppen" }).getByText(saved.label, { exact: true }).waitFor();
        await settled(tab);
        if (shots) await tab.screenshot({ path: join(shots, `groups-after-light-${width}.png`) });
        expect(await tab.getByRole("list", { name: "Gruppen" }).getByText(saved.name, { exact: true }).count()).toBe(0);
        expect(errors.filter((error) => !error.includes("404"))).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 90_000);

  test("a narrow record shows its members or its details, and the address says which", async () => {
    const { context, tab, errors } = await openGroups("", { ...all, open: workshop }, 1024);
    try {
      const parts = tab.getByRole("navigation", { name: "Bereiche der Gruppe" });
      await tab.getByRole("list", { name: "Mitglieder" }).waitFor();
      await parts.getByRole("link", { name: "Details" }).click();
      await tab.getByRole("heading", { name: "Enthaltene Gruppen" }).waitFor();
      await tab.getByRole("list", { name: "Mitglieder" }).waitFor({ state: "hidden" });
      expect(new URL(tab.url()).searchParams.has("details")).toBe(true);
      await parts.getByRole("link", { name: "Mitglieder" }).click();
      await tab.getByRole("list", { name: "Mitglieder" }).waitFor();
      expect(new URL(tab.url()).search).toBe("");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a narrow record's members keep their place across the details, a reload and back", async () => {
    const { context, tab, errors } = await openGroups("", { ...all, open: house }, 1024, page([]), houseRest);
    try {
      const column = tab.locator(".k2-pane[data-detail] > .k2-scroll");
      const parts = tab.getByRole("navigation", { name: "Bereiche der Gruppe" });
      const members = tab.getByRole("list", { name: "Mitglieder" });
      await members.getByText("Person 001").waitFor();
      await column.evaluate((element) => element.scrollTo(0, 1500));
      await members
        .getByText(/^Person 03\d$/)
        .first()
        .waitFor();
      await settled(tab);
      const place = await column.evaluate((element) => element.scrollTop);
      expect(place).toBeGreaterThan(1000);
      // the column comes back to the members' place, within a few px (the list restores after its rows are measured)
      const back = (offset: number) =>
        tab
          .waitForFunction(
            (offset) => Math.abs((document.querySelector(".k2-pane[data-detail] > .k2-scroll")?.scrollTop ?? -1) - offset) <= 4,
            offset,
          )
          .catch(async (error: unknown) => {
            throw new Error(`the members' place is ${await column.evaluate((element) => element.scrollTop)}, not ${offset}`, {
              cause: error,
            });
          });
      // the details are shorter than the members: the column takes their height, and the members' place stays theirs
      await parts.getByRole("link", { name: "Details" }).click();
      await tab.getByRole("heading", { name: "Enthaltene Gruppen" }).waitFor();
      await settled(tab);
      await parts.getByRole("link", { name: "Mitglieder" }).click();
      await members.waitFor();
      await settled(tab);
      await back(place);
      await tab.reload();
      await members
        .getByText(/^Person 03\d$/)
        .first()
        .waitFor();
      await settled(tab);
      await back(place);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  /**
   * The visible group heads once they say `want`, or what they say when 5 s (Playwright's expect timeout) have passed:
   * the list draws a group's head with its rows, not before them, so one read can come too early (#5373).
   */
  const headsOnceThey = async (tab: Page, want: readonly string[]) => {
    const heads = tab.locator(".k2-list-group:visible");
    const until = performance.now() + 5_000;
    let said = await heads.allInnerTexts();
    while (JSON.stringify(said) !== JSON.stringify(want) && performance.now() < until) {
      await tab.evaluate(() => new Promise(requestAnimationFrame));
      said = await heads.allInnerTexts();
    }
    return said;
  };

  test("each empty search clears in its own pane and keeps the query in the other one", async () => {
    const empty = { ...workshop, members: membersPage([]) };
    const { context, tab, errors } = await openGroups(
      "?q=leer&member=fehlt",
      { ...all, items: [], open: empty },
      1440,
      page(groups),
      workshop.members,
    );
    try {
      const visits = await tab.evaluate(() => history.length);
      const list = tab.locator('.k2-state:has(> .k2-ill[data-name="search"])').filter({ hasText: "Keine Gruppe passt" });
      const members = tab.locator('.k2-state:has(> .k2-ill[data-name="search"])').filter({ hasText: "Kein Mitglied passt" });
      // Until the answer is here, each pane still says what its last search found, never that nothing is there.
      const clearing = async (pane: Locator, path: string, stays: string, result: Locator, address: string) => {
        const answer = Promise.withResolvers<void>();
        await tab.route(path, async (route) => {
          await answer.promise;
          await route.fallback();
        });
        const before = tab.url();
        const request = tab.waitForRequest(path);
        await pane.getByRole("button", { name: "die Suche leeren" }).press("Enter");
        await request;
        await tab.locator("html[data-nav-pending]").waitFor({ state: "attached" });
        expect(await pane.innerText()).toContain(stays);
        expect(tab.url()).toBe(before);
        answer.resolve();
        await result.waitFor();
        await tab.waitForURL((url) => url.search === address);
        expect(await pane.count()).toBe(0);
      };
      const groupList = tab.getByRole("list", { name: "Gruppen", exact: true });
      await clearing(list, "**/api/admin/core/groups", "„leer“", groupList, "?member=fehlt");
      await clearing(members, "**/api/admin/core/groups/*/members", "„fehlt“", tab.getByRole("list", { name: "Mitglieder" }), "");
      expect(await tab.evaluate(() => history.length)).toBe(visits);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a search goes to the server and to the address, and back returns to every group", async () => {
    const { context, tab, errors } = await openGroups("", all, 1440, page(groups));
    const response = Promise.withResolvers<void>();
    try {
      await tab.route("**/api/admin/core/groups?q=lager", async (route) => {
        await response.promise;
        await route.fulfill({ json: page(groups.filter((group) => group.name === "lager")) });
      });
      const every = ["Core\n9", "FreeIPA\n3\nIn FreeIPA verwalten"];
      expect(await headsOnceThey(tab, every)).toEqual(every);
      // A prior visit to this list is already in history. Editing this visit must leave it untouched.
      const visits = await tab.evaluate(() => {
        history.pushState(history.state, "", location.href);
        return history.length;
      });
      const search = tab.getByRole("searchbox", { name: "Gruppe suchen" });
      const request = tab.waitForRequest("**/api/admin/core/groups?q=lager");
      await search.focus();
      await search.fill("lager");
      await search.press("Enter");
      await request;
      // The old rows can leave as soon as the placeholders appear. Only the result commits the address.
      expect(new URL(tab.url()).search).toBe("");
      response.resolve();
      const filtered = ["Core\n1"];
      expect(await headsOnceThey(tab, filtered)).toEqual(filtered);
      expect(new URL(tab.url()).searchParams.get("q")).toBe("lager");
      const list = tab.getByRole("list", { name: "Gruppen", exact: true });
      expect(await list.locator(".pl-t:visible").allInnerTexts()).toEqual(["Lager"]);
      expect(await tab.evaluate(() => history.length)).toBe(visits);
      await Promise.all([tab.waitForRequest("**/api/admin/core/groups"), tab.goBack()]);
      expect(await headsOnceThey(tab, every)).toEqual(every);
      expect(new URL(tab.url()).search).toBe("");
      await tab.goForward();
      expect(await headsOnceThey(tab, filtered)).toEqual(filtered);
      expect(new URL(tab.url()).searchParams.get("q")).toBe("lager");
      expect(await tab.evaluate(() => history.length)).toBe(visits);
      expect(errors).toEqual([]);
    } finally {
      response.resolve();
      await context.close();
    }
  }, 60_000);
});
