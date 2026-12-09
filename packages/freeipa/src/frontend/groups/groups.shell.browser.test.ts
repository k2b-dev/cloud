import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { CloudRuntime, User } from "@k2b/cloud/contracts";
import type { AuthContext } from "@k2b/cloud/server";
import { loadShellAssets, openShellPage, type ShellAssets } from "@k2b/cloud/ssr/shell-page.test-fixture";
import { measureV2Layout } from "@k2b/ui/v2/testing";
import { Hono } from "hono";
import type { Browser, Page } from "playwright";
import { cloudShellSheets } from "../../../../../scripts/fixtures/cloud-shell-sheets";
import { stubRailSnapshot } from "../../../../../tests/fixtures/rail-snapshot";
import { launchBrowser, launchHookMs, settled } from "../../../../ui/test/browser";
import { registerSsrTestPlugin } from "../../../../ui/test/ssr-test-plugin";
import { groupService } from "../../backend/groups";
import type { GroupOverview, GroupsScreenProps } from "./GroupsScreen";
import { APPS, GROUPS, person, WERKSTATT_MEMBERS, werkstatt } from "./groups-fixture";

// The groups page in the real shell, from invented groups (the mockup's): the first HTML with the shell's own
// stylesheets, and what a click opens through the real screen. They keep the v2 layout rules at 1440 and 390 px.
// `CLOUD_FREEIPA_GROUPS_SHOTS=<dir>` also saves what the window shows, light and at 1440 dark.
const root = mkdtempSync(join(tmpdir(), "freeipa-groups-shell-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { groupsPage } = await import("./groups.page");
const shots = process.env.CLOUD_FREEIPA_GROUPS_SHOTS;
const ui = resolve(import.meta.dir, "../../../../ui");

type Role = "admin" | "manager" | "reader";
const userOf = (role: Role): User => ({
  id: "11111111-1111-4111-8111-111111111111",
  uid: { admin: "aren", manager: "mhorvat", reader: "lhartwig" }[role],
  roles: role === "admin" ? ["user", "admin"] : ["user"],
  provider: "local",
  profile: "user",
  givenname: "Ada",
  sn: "Renz",
  displayName: "Ada Renz",
  mail: "ada.renz@example.org",
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
});

// This app and the apps of a group's access, as the registry lists them.
const app = (id: string, name: string, icon: string, accent: string) => ({
  id,
  name,
  icon: `ti ti-${icon}`,
  description: "",
  routes: [`/app/${id}`],
  appearance: { accent },
});
const runtime = {
  apps: [
    {
      ...app("freeipa", "FreeIPA", "server", "#7e22ce"),
      adminHref: "/admin/freeipa",
      routes: ["/admin/freeipa", "/app/freeipa", "/share/freeipa"],
    },
    ...Object.entries(APPS).map(([id, sign]) => app(id, sign.name, sign.icon, sign.color)),
  ],
} as unknown as CloudRuntime;

type Fail = { ok: false; error: { code: "facts_unavailable" | "not_owner" | "unavailable"; message: string } };
type Visit = {
  path: string;
  role?: Role;
  list?: { groups: typeof GROUPS; next: string | null } | Fail;
  overview?: GroupOverview;
  pending?: { people: number; changes: number; failures: string[]; message: string | null };
};

const managerList = () => GROUPS.map((group) => ({ ...group, canManage: group.canManage }));
const readerList = () => GROUPS.map((group) => ({ ...group, canManage: false }));
const adminList = () => GROUPS.map((group) => ({ ...group, canManage: true }));

/** The first HTML of a visit, as the page renders it from the invented groups. */
const firstHtml = async (visit: Visit) => {
  const role = visit.role ?? "admin";
  const user = userOf(role);
  const list = visit.list ?? { groups: role === "admin" ? adminList() : role === "manager" ? managerList() : readerList(), next: null };
  const spies = [
    stubRailSnapshot(),
    spyOn(groupService, "list").mockResolvedValue("ok" in list ? list : { ok: true, data: list }),
    spyOn(groupService, "overview").mockResolvedValue(
      visit.overview ? { ok: true, data: visit.overview } : { ok: false, error: { code: "not_found", message: "not_found" } },
    ),
    spyOn(groupService, "pending").mockResolvedValue({
      ok: true,
      data: visit.pending ?? { people: 14, changes: 14, failures: [], message: null },
    }),
  ];
  try {
    const hono = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>();
    hono.use("*", async (c, next) => {
      c.set("actor", { kind: "user", user });
      c.set("user", user);
      c.set("runtime", runtime);
      await next();
    });
    hono.get("/app/freeipa/groups", ...groupsPage);
    hono.get("/app/freeipa/groups/:id", ...groupsPage);
    const response = await hono.request(visit.path, { headers: { "Accept-Language": "de" } });
    expect(response.status).toBe(200);
    return await response.text();
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
};

/** The screen of this page, built for the browser: the harness renders it into the page's island. */
const buildShellHarness = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "GroupsScreen.shell-harness.tsx")],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-freeipa-groups-shell",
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
  if (!build.success) throw new AggregateError(build.logs, "Groups shell harness build failed");
  return build.outputs[0]!.text();
};

let browser: Browser;
let assets: ShellAssets;
let harness: string;
beforeAll(async () => {
  assets = await loadShellAssets(
    await cloudShellSheets({ id: "freeipa", css: resolve(import.meta.dir, "../../styles/app.css"), v2Page: true }, import.meta.dir),
  );
  harness = await buildShellHarness();
  if (shots) mkdirSync(shots, { recursive: true });
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const json = (value: unknown) => JSON.stringify(value).replaceAll("<", "\\u003c");

/** Measures the open page and saves its picture; at 1440 also dark. */
const check = async (tab: Page, name: string, width: number, rootSelector: string) => {
  const layout = await measureV2Layout(tab, { root: rootSelector });
  expect({ name, width, problems: layout.problems }).toEqual({ name, width, problems: [] });
  expect(await tab.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  if (!shots) return;
  await tab.screenshot({ path: join(shots, `${name}-light-${width}.png`) });
  if (width !== 1440) return;
  await tab.evaluate(() => document.documentElement.classList.replace("light", "dark"));
  await settled(tab);
  await tab.screenshot({ path: join(shots, `${name}-dark-${width}.png`) });
};

const WERKSTATT = "/app/freeipa/groups/g-werkstatt";
const fail = (code: Fail["error"]["code"]): Fail => ({ ok: false, error: { code, message: code } });

describe("the FreeIPA groups in the Cloud shell", () => {
  test("the first pictures keep the v2 rules at 1440 and 390 px, without a loader", async () => {
    const cases: [string, Visit][] = [
      ["01-liste-admin", { path: "/app/freeipa/groups" }],
      ["02-liste-verwalter", { path: "/app/freeipa/groups", role: "manager" }],
      [
        "03-bin-mitglied-nur-direkt",
        {
          path: "/app/freeipa/groups?scope=direct",
          role: "manager",
          list: { groups: managerList().filter((g) => ["bereitschaft", "vpn-nutzer"].includes(g.handle)), next: null },
        },
      ],
      ["05-gruppe-admin", { path: WERKSTATT, overview: werkstatt({ admin: true }) }],
      ["06-gruppe-verwalter", { path: WERKSTATT, role: "manager", overview: werkstatt() }],
      ["07-gruppe-lesend", { path: WERKSTATT, role: "reader", overview: werkstatt({ canManage: false }) }],
      ["08-direkt", { path: `${WERKSTATT}?members=direct`, overview: werkstatt({ admin: true, direct: true }) }],
      [
        "09-uebernahme",
        { path: WERKSTATT, overview: { ...werkstatt({ admin: true }), pending: { people: 12, changes: 12, failures: [], message: null } } },
      ],
      [
        "10-uebernahme-haengt",
        {
          path: WERKSTATT,
          overview: {
            ...werkstatt({ admin: true }),
            pending: { people: 2, changes: 2, failures: ["handle_taken", "remove_admin_first"], message: null },
          },
        },
      ],
      ["16-keine-posix-gruppe", { path: WERKSTATT, overview: werkstatt({ admin: true, gid: null }) }],
      ["22-suche-leer", { path: "/app/freeipa/groups?search=kunden", list: { groups: [], next: null } }],
      [
        "23-geloescht-laeuft-noch",
        {
          path: "/app/freeipa/groups?deleted=g-werkstatt&name=werkstatt",
          list: { groups: adminList().filter((g) => g.handle !== "werkstatt"), next: null },
        },
      ],
      ["24-neu-einlesen", { path: "/app/freeipa/groups", list: fail("facts_unavailable") }],
      ["25-noch-nicht", { path: "/app/freeipa/groups", list: fail("not_owner") }],
      ["26-gibt-es-nicht", { path: "/app/freeipa/groups/g-weg" }],
    ];
    for (const [name, visit] of cases) {
      const html = await firstHtml(visit);
      // the first picture is the whole page: no placeholder, no busy region
      expect(html).not.toContain('aria-busy="true"');
      expect(html).not.toContain("fg-skel");
      for (const width of [1440, 390]) {
        const { context, tab, errors } = await openShellPage(browser, assets, { path: visit.path, html, width });
        try {
          await check(tab, name, width, "[data-k2-workspace]");
          if (name === "05-gruppe-admin") {
            // the mark beside the name says it is a POSIX group, and the facts do not repeat the GID
            expect(await tab.locator(".fg-oline .fg-posix").innerText()).toBe("POSIX · GID 10012");
            expect(await tab.locator(".fg-facts").innerText()).not.toContain("GID");
            // on a wide screen the deeds stand beside the name and its mark; on the phone the head has no row of deeds:
            // the floating button takes "Mitglied", the way back the close, and "Bearbeiten" and "…" stand at its end
            const line = await tab.locator(".fg-oline").boundingBox();
            if (width === 1440) {
              const deeds = await tab.locator(".fg-acts").boundingBox();
              expect(line && deeds && deeds.x >= line.x + line.width).toBe(true);
            } else {
              await tab.locator(".fg-acts").waitFor({ state: "hidden" });
              const back = await tab.locator('[data-k2-part="Back"]').boundingBox();
              for (const name of ["Bearbeiten", "Weitere Aktionen für werkstatt"]) {
                const deed = await tab.locator('[data-k2-part="Back"]').getByRole("button", { name }).boundingBox();
                expect(back && deed && deed.y >= back.y && deed.y + deed.height <= back.y + back.height).toBe(true);
              }
            }
            // the mockup's density: a member is a 40 px row at every width, its × answers on 44 px
            expect((await tab.locator(".fg-mrow:has(button.fg-x)").first().boundingBox())?.height).toBe(40);
            expect(
              await tab
                .locator("button.fg-x")
                .first()
                .evaluate((x) => {
                  const area = getComputedStyle(x, "::after");
                  return x.getBoundingClientRect().height - Number.parseFloat(area.top) - Number.parseFloat(area.bottom);
                }),
            ).toBe(44);
          }
          if (name === "16-keine-posix-gruppe") expect(await tab.locator(".fg-oline .fg-posix").innerText()).toBe("keine POSIX-Gruppe");
          if (name === "01-liste-admin" && width === 1440) {
            expect(await tab.locator('[aria-current="page"]').first().innerText()).toBe("Gruppen");
            // the list names the bare GID in its own column, as the mockup does; the words stay in the group's head
            expect(await tab.getByRole("columnheader", { name: "GID" }).count()).toBe(1);
            expect(await tab.locator(".fg-gtable > tbody .fg-c-gid").first().innerText()).toBe("10001");
            expect(await tab.locator(".fg-gtable .fg-posix").count()).toBe(0);
          }
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }
    }
  }, 600_000);

  test("what the group opens: adding, the POSIX question and its mark in place, editing, deleting, a refused removal", async () => {
    const admin = werkstatt({ admin: true, gid: null });
    const html = await firstHtml({ path: WERKSTATT, overview: admin });
    const listHtml = await firstHtml({ path: "/app/freeipa/groups" });
    const props: GroupsScreenProps = {
      admin: true,
      scope: "all",
      search: "",
      list: { groups: adminList(), next: null },
      open: { id: "g-werkstatt", direct: false, overview: admin },
      deleted: null,
      apps: APPS,
    };
    const done = (gid: number | null) => ({
      group: {
        externalId: "g-werkstatt",
        handle: "werkstatt",
        description: "Monteure, Termine und Aufträge",
        gidNumber: gid,
        excluded: false,
      },
      pending: { people: 0, changes: 0, failures: [], message: null },
      notice: null,
      warning: null,
    });
    const cases = [
      "13-hinzufuegen",
      "15-bearbeiten",
      "16-posix-bestaetigen",
      "17-posix-fertig",
      "18-neue-gruppe-vergeben",
      "19-loeschen",
      "11-admin-zuerst",
      "11b-admin-zuerst-details",
      "12-freeipa-antwortet-nicht",
    ] as const;
    for (const name of cases) {
      // a new group starts from the list: the sidebar's "Neue Gruppe", on the phone the floating one
      const onList = name === "18-neue-gruppe-vergeben";
      for (const width of [1440, 390]) {
        const { context, tab, errors } = await openShellPage(browser, assets, {
          path: onList ? "/app/freeipa/groups" : WERKSTATT,
          html: onList ? listHtml : html,
          width,
          extra: {
            html: `<script type="application/json" id="harness-props">${json(onList ? { ...props, open: null } : props)}</script><script src="/__shell-harness.js"></script>`,
            files: {
              "/__shell-harness.js": { type: "text/javascript; charset=utf-8", body: harness },
              "PUT /api/freeipa/groups/g-werkstatt/posix": { type: "application/json", body: JSON.stringify(done(10061)) },
              "GET /api/freeipa/groups/g-werkstatt/overview": {
                type: "application/json",
                body: JSON.stringify(werkstatt({ admin: true, gid: name === "17-posix-fertig" ? 10061 : null })),
              },
              "GET /api/freeipa/groups/g-werkstatt/pending": {
                type: "application/json",
                body: JSON.stringify({ people: 0, changes: 0, failures: [], message: null }),
              },
              "POST /api/freeipa/groups": {
                type: "application/json",
                status: 409,
                body: JSON.stringify({ code: "handle_taken", message: "taken", suggestion: "projekt-2" }),
              },
              "DELETE /api/freeipa/groups/g-werkstatt/members":
                name === "12-freeipa-antwortet-nicht"
                  ? { type: "application/json", status: 503, body: JSON.stringify({ code: "directory_unavailable", message: "down" }) }
                  : {
                      type: "application/json",
                      status: 409,
                      body: JSON.stringify({ code: "remove_admin_first", message: "admin", accounts: [person("fthal")] }),
                    },
            },
          },
        });
        // the members of werkstatt as the API answers them: all of them, or with ?direct=true only the direct ones
        await tab.route("**/api/freeipa/groups/g-werkstatt/members?*", (route) => {
          if (route.request().method() !== "GET") return route.fallback();
          const direct = new URL(route.request().url()).searchParams.get("direct") === "true";
          const users = direct ? WERKSTATT_MEMBERS.filter((m) => m.via === null) : WERKSTATT_MEMBERS;
          return route.fulfill({ contentType: "application/json", body: JSON.stringify({ users, groups: [admin.contained[1]] }) });
        });
        await tab.route("**/api/freeipa/groups/candidates*", (route) => {
          const kind = new URL(route.request().url()).searchParams.get("kind");
          const items =
            kind === "user"
              ? ["lgerber", "hberg", "aweber"].map(person)
              : [
                  {
                    externalId: "g-bereitschaft",
                    handle: "bereitschaft",
                    description: "Notdienst am Wochenende",
                    gidNumber: null,
                    excluded: false,
                  },
                ];
          return route.fulfill({ contentType: "application/json", body: JSON.stringify({ items, next: null }) });
        });
        try {
          await tab.waitForSelector("body[data-ready]", { state: "attached" });
          let rootSelector = "[role=dialog]";
          // the head's "…" on a wide screen, the one at the way back's end on the phone
          const more = () => tab.getByRole("button", { name: "Weitere Aktionen für werkstatt" }).and(tab.locator(":visible")).click();
          if (name === "13-hinzufuegen") {
            // on the phone the floating button stands for the head's "Mitglied"
            const add = width === 1440 ? "Mitglied zu werkstatt hinzufügen" : "Mitglied";
            await tab.getByRole("button", { name: add, exact: true }).and(tab.locator(":visible")).first().click();
            await tab.getByRole("dialog").getByText("Hanna Berg").waitFor();
            await tab.getByRole("dialog").getByText("schon drin").first().waitFor();
          } else if (name === "15-bearbeiten") {
            await tab.getByRole("button", { name: "Bearbeiten" }).and(tab.locator(":visible")).click();
            await tab.getByRole("dialog").waitFor();
          } else if (name === "16-posix-bestaetigen" || name === "17-posix-fertig") {
            await more();
            await tab.getByRole("menuitem", { name: "Zur POSIX-Gruppe machen" }).click();
            await tab.getByRole("dialog").getByText("FreeIPA vergibt die GID.", { exact: false }).waitFor();
            if (name === "17-posix-fertig") {
              // the mark changes its words in place: the head keeps its size and nothing under it moves
              // (the column's height follows the mocked member list read again, so only its place counts)
              const place = () =>
                tab.evaluate(() =>
                  [".fg-ohead", ".fg-mcol"].map((selector) => {
                    const box = document.querySelector(selector)?.getBoundingClientRect();
                    return box && { x: box.x, y: box.y, width: box.width, height: selector === ".fg-ohead" ? box.height : 0 };
                  }),
                );
              const before = await place();
              await tab.getByRole("dialog").getByRole("button", { name: "POSIX-Gruppe machen" }).click();
              await tab.getByRole("dialog").waitFor({ state: "detached" });
              await tab.locator(".fg-oline .fg-posix", { hasText: "POSIX · GID 10061" }).waitFor();
              expect(await place()).toEqual(before);
              // the toast in its region: WebKit also keeps the announcer's copy of the words in the page
              await tab
                .getByRole("region", { name: "Benachrichtigungen" })
                .getByText("werkstatt ist jetzt eine POSIX-Gruppe · GID 10061")
                .waitFor();
              rootSelector = "[data-k2-workspace]";
            }
          } else if (name === "18-neue-gruppe-vergeben") {
            await tab.getByRole("button", { name: "Neue Gruppe" }).and(tab.locator(":visible")).first().click();
            const dialog = tab.getByRole("dialog");
            await dialog.getByLabel("Name").fill("projekt");
            await dialog.getByRole("button", { name: "Anlegen" }).click();
            await dialog.getByText("Der Name ist schon vergeben.").waitFor();
            await dialog.getByRole("button", { name: "projekt-2 nehmen" }).waitFor();
          } else if (name === "19-loeschen") {
            await more();
            await tab.getByRole("menuitem", { name: "Löschen" }).click();
            await tab.getByRole("dialog").getByText("23 Freigaben").waitFor();
          } else if (name === "11-admin-zuerst" || name === "11b-admin-zuerst-details") {
            await tab.getByRole("button", { name: "bereitschaft entfernen" }).click();
            await tab.getByText("Erst Admin-Rechte entziehen").first().waitFor();
            rootSelector = "[data-k2-workspace]";
            if (name === "11b-admin-zuerst-details") {
              await tab.getByRole("button", { name: "Details" }).click();
              await tab.getByRole("dialog").getByText("Felix Thal").waitFor();
              rootSelector = "[role=dialog]";
            }
          } else {
            await tab.getByRole("button", { name: "Paul Becker entfernen" }).click();
            await tab.getByText("FreeIPA antwortet nicht. Vielleicht schon entfernt.").waitFor();
            rootSelector = "[data-k2-workspace]";
          }
          await settled(tab);
          await check(tab, name, width, rootSelector);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }
    }
  }, 600_000);

  test("a long list keeps only the rows in view in the page and reads the next page before its end", async () => {
    const many = (from: number, count: number) =>
      Array.from({ length: count }, (_, index) => ({
        ...adminList()[0]!,
        externalId: `g-${from + index}`,
        handle: `gruppe-${String(from + index).padStart(3, "0")}`,
      }));
    const first = { groups: many(1, 100), next: "p2" };
    const html = await firstHtml({ path: "/app/freeipa/groups", list: first });
    const props: GroupsScreenProps = { admin: true, scope: "all", search: "", list: first, open: null, deleted: null, apps: APPS };
    for (const width of [1440, 390]) {
      const { context, tab, errors } = await openShellPage(browser, assets, {
        path: "/app/freeipa/groups",
        html,
        width,
        extra: {
          html: `<script type="application/json" id="harness-props">${json(props)}</script><script src="/__shell-harness.js"></script>`,
          files: {
            "/__shell-harness.js": { type: "text/javascript; charset=utf-8", body: harness },
            "GET /api/freeipa/groups": { type: "application/json", body: JSON.stringify({ groups: many(101, 30), next: null }) },
          },
        },
      });
      try {
        await tab.locator("body[data-ready]").waitFor();
        await tab.getByRole("link", { name: "gruppe-001" }).waitFor();
        const rows = () => tab.locator(".fg-gtable > tbody > .fg-grow").count();
        expect(await rows()).toBeLessThan(60);
        // to the list's end: the second page comes before it, and the window still holds only some rows
        for (let step = 0; step < 40 && !(await tab.getByRole("link", { name: "gruppe-130" }).count()); step++) {
          await tab.locator(".fg-gtable").evaluate((table) => {
            let scroller = table.parentElement;
            while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
            scroller?.scrollBy(0, 600);
          });
          await tab.waitForTimeout(50);
        }
        await tab.getByRole("link", { name: "gruppe-130" }).waitFor();
        expect(await rows()).toBeLessThan(60);
        expect(await tab.locator(".fg-gtable").getAttribute("aria-rowcount")).toBe("131");
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 120_000);
});
