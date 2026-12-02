import { afterAll, beforeAll, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { CloudRuntime, PeopleEntry, PeopleOverview, User } from "@k2b/cloud/contracts";
import type { AuthContext } from "@k2b/cloud/server";
import { accountsAppService } from "@k2b/cloud/services";
import { loadShellAssets, openShellPage, type ShellAssets } from "@k2b/cloud/ssr/shell-page.test-fixture";
import { measureV2Layout } from "@k2b/ui/v2/testing";
import { Hono } from "hono";
import type { Browser } from "playwright";
import { cloudShellSheets } from "../../../../../../scripts/fixtures/cloud-shell-sheets";
import { stubRailSnapshot } from "../../../../../../tests/fixtures/rail-snapshot";
import { launchBrowser, launchHookMs } from "../../../../../ui/test/browser";
import { registerSsrTestPlugin } from "../../../../../ui/test/ssr-test-plugin";
import type { PeopleScreenProps } from "./PeopleScreen";
import { emptyOverview, extremes, many, needing, others, overview, PEOPLE_NOW, page, worstOverview } from "./people.fixture";

// The real Personen page in the Cloud shell, from invented people: its first HTML with the shell's own stylesheets keeps
// the v2 layout rules at 1440, 1024 and 390 px. `CLOUD_PEOPLE_SHOTS=<dir>` also saves light pictures.
const root = mkdtempSync(join(tmpdir(), "people-shell-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { peoplePage } = await import("./page");
// after the compiler is registered: the navigation module renders JSX
const { adminNavigation } = await import("@k2b/cloud/ssr");
const { parsePeople, peopleQuery } = await import("./query");
const ui = resolve(import.meta.dir, "../../../../../ui");
const shots = process.env.CLOUD_PEOPLE_SHOTS;

const user = {
  id: "11111111-1111-4111-8111-111111111111",
  uid: "ada.renz",
  roles: ["user", "admin"],
  provider: "local",
  profile: "user",
  givenname: "Ada",
  sn: "Renz",
  displayName: "Ada Renz",
  mail: "ada.renz@example.test",
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
} satisfies User;
const runtime = {
  apps: [
    { id: "files", name: "Dateien", icon: "ti ti-folder", description: "", adminHref: "/admin/files", routes: ["/app/files"] },
    { id: "mail", name: "Mail", icon: "ti ti-mail", description: "", adminHref: "/admin/mail", routes: ["/app/mail"] },
    {
      id: "gateway-ops",
      name: "Observability",
      icon: "ti ti-heart-rate-monitor",
      description: "",
      routes: ["/admin/observability"],
      adminNav: [{ section: "observability", label: "O", links: [{ href: "/admin/observability", icon: "ti-x", label: "O" }] }],
    },
  ],
} as unknown as CloudRuntime;

type Data = { items: PeopleEntry[] | null; total?: number; next?: string; overview: PeopleOverview | null };
const worst: Data = {
  items: [...needing, ...extremes.filter((entry) => entry.need), ...extremes.filter((entry) => !entry.need), ...others],
  total: 12_480,
  overview: worstOverview,
};
const all: Data = { items: [...needing, ...others], total: 312, overview };

const firstHtml = async (search: string, data: Data) => {
  const spies = [
    stubRailSnapshot(),
    spyOn(accountsAppService.people, "overview").mockImplementation(async () => {
      if (!data.overview) throw new Error("unavailable");
      return { ok: true, data: data.overview };
    }),
    spyOn(accountsAppService.people, "list").mockImplementation(async () => {
      if (!data.items) throw new Error("unavailable");
      return { ok: true, data: page(data.items, data.total) };
    }),
  ];
  try {
    const app = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>();
    app.use("*", async (c, next) => {
      c.set("actor", { kind: "user", user });
      c.set("user", user);
      c.set("runtime", runtime);
      await next();
    });
    app.get("/admin/people", async (c, next) => (c.req.query("nav") === "" ? c.json(adminNavigation(c)) : next()));
    app.get("/admin/people", ...peoplePage);
    return await (await app.request(`/admin/people${search}`, { headers: { "Accept-Language": "de" } })).text();
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
};

/** The screen's harness: the real screen alive in the real page's island. */
const buildHarness = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "People.shell-harness.tsx")],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-people-shell",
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
  if (!build.success) throw new AggregateError(build.logs, "Personen shell harness build failed");
  return build.outputs[0]!.text();
};

/** The page with its screen alive; `api` answers the list's own requests. */
const openAlive = async (search: string, data: Data, width: number, api: object = page([])) => {
  const html = await firstHtml(search, data);
  const nav = JSON.parse(await firstHtml("?nav", data)) as PeopleScreenProps["nav"];
  const props: PeopleScreenProps = {
    nav,
    state: parsePeople(peopleQuery("de"), new URLSearchParams(search)),
    first: data.items ? page(data.items, data.total, data.next) : null,
    overview: data.overview,
    groupNames: [],
    now: PEOPLE_NOW,
    timeZone: "Europe/Berlin",
  };
  return openShellPage(browser, assets, {
    path: `/admin/people${search}`,
    html,
    width,
    extra: {
      html: `<script type="application/json" id="people-props">${JSON.stringify(props).replaceAll("<", "\\u003c")}</script><script src="/__people-harness.js"></script>`,
      files: {
        "/__people-harness.js": { type: "text/javascript; charset=utf-8", body: harness },
        "GET /api/admin/core/people": { type: "application/json", body: JSON.stringify(api) },
      },
    },
  });
};

let browser: Browser;
let assets: ShellAssets;
let harness: string;
beforeAll(async () => {
  setSystemTime(new Date(PEOPLE_NOW));
  assets = await loadShellAssets(
    await cloudShellSheets({ id: "core", css: resolve(import.meta.dir, "../../../styles/app.css") }, import.meta.dir),
  );
  harness = await buildHarness();
  if (shots) mkdirSync(shots, { recursive: true });
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  setSystemTime();
  await browser?.close();
});

describe("Personen in the Cloud shell", () => {
  test("the first picture keeps the v2 rules at 1920, 1440, 1024 and 390 px, in every state", async () => {
    const cases: [string, string, Data][] = [
      ["01-personen", "", all],
      ["02-gaeste", "?view=guests", { items: [...needing, ...others].filter((entry) => entry.kind === "guest"), total: 176, overview }],
      ["03-agenten", "?view=agents", { items: [...needing, ...others].filter((entry) => entry.kind === "agent"), total: 8, overview }],
      ["05-filter-aktiv", "?status=locked", { items: others.filter((entry) => entry.locked), overview }],
      ["31-agenten-leer", "?view=agents", { items: [], overview: emptyOverview }],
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
    for (const [name, search, data] of [
      ["01-personen", "", all],
      ["05-filter-aktiv", "?status=locked", { items: others.filter((entry) => entry.locked), overview }],
      ["38-worst", "", worst],
    ] satisfies [string, string, Data][])
      for (const width of [1920, 1440, 1024, 390]) {
        const { context, tab, errors } = await openAlive(search, data, width);
        try {
          if (shots) await tab.screenshot({ path: join(shots, `alive-${name}-${width}.png`) });
          const layout = await measureV2Layout(tab, { root: "[data-k2-workspace]" });
          expect({ name, width, problems: layout.problems }).toEqual({ name, width, problems: [] });
          // the first picture and the live screen stand at the same places
          const still = await openShellPage(browser, assets, {
            path: `/admin/people${search}`,
            html: await firstHtml(search, data),
            width,
          });
          try {
            const places = (page: typeof tab) =>
              page.evaluate(() =>
                [...document.querySelectorAll(".pl-hero, .pl-cols, .pl-row")]
                  .filter((element) => element.getClientRects().length > 0)
                  .slice(0, 12)
                  .map((element) => {
                    const box = element.getBoundingClientRect();
                    return [
                      element.className,
                      Math.round(box.top),
                      Math.round(box.left),
                      Math.round(box.width),
                      Math.round(box.height),
                    ].join(" ");
                  }),
              );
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
  }, 240_000);

  test("a long list mounts what is in view, loads the next page while scrolling and keeps each account once", async () => {
    const rows = many(230);
    const { context, tab, errors } = await openAlive(
      "",
      { items: rows.slice(0, 100), total: 230, next: "cursor", overview },
      1440,
      // the last row of the first page comes again: someone moved while the list loaded
      page(rows.slice(99), null),
    );
    try {
      const list = tab.getByRole("list", { name: "Personen" });
      // all-forms: the list mounts only what is in view, whatever its size
      expect(await list.getByRole("listitem").count()).toBeLessThan(40);
      const request = tab.waitForRequest((wanted) => wanted.url().includes("/api/admin/core/people?after=cursor"));
      await tab
        .locator(".k2-scroll")
        .first()
        .evaluate((element) => element.scrollTo(0, 3_600));
      await request;
      await tab
        .locator(".k2-scroll")
        .first()
        .evaluate((element) => element.scrollTo(0, element.scrollHeight));
      await list.getByRole("link", { name: "Person 00230" }).waitFor();
      expect(await list.getByRole("link", { name: "Person 00230" }).getAttribute("href")).toContain("/admin/people/");
      expect(await list.getByRole("listitem").last().getAttribute("aria-setsize")).toBe("230");
      // all-forms: also after the whole list is loaded
      expect(await list.getByRole("listitem").count()).toBeLessThan(40);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a search goes to the server and to the address, and back returns to the whole list", async () => {
    const found = others.filter((entry) => entry.name.startsWith("Hannah"));
    const { context, tab, errors } = await openAlive("", all, 1440, page(found));
    try {
      expect(await tab.locator(".k2-list-group:visible").allInnerTexts()).toEqual(["Brauchen dich\n5", "Alle anderen\n307"]);
      const search = tab.getByRole("searchbox", { name: "Name, E-Mail oder Kennung" });
      await search.focus();
      await search.fill("hannah");
      const request = tab.waitForRequest((wanted) => wanted.url().includes("/api/admin/core/people?q=hannah"));
      await search.press("Enter");
      await request;
      const list = tab.getByRole("list", { name: "Personen" });
      await list.getByRole("link", { name: "Ada Renz" }).waitFor({ state: "detached" });
      expect(await list.getByRole("link").allInnerTexts()).toEqual(["Hannah Stein"]);
      expect(new URL(tab.url()).searchParams.get("q")).toBe("hannah");
      // a narrowed list is one list by name, with how many of all it holds
      const heads = tab.locator(".k2-list-group:visible");
      expect(await heads.count()).toBe(0);
      expect(await tab.getByText("1 von 312").filter({ visible: true }).count()).toBe(1);
      await tab.goBack();
      await heads.first().waitFor();
      expect(new URL(tab.url()).search).toBe("");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a list that could not be loaded says so and loads on retry", async () => {
    const { context, tab, errors } = await openAlive("", { items: null, overview: null }, 1440, page([...needing, ...others], 22));
    try {
      await tab.getByText("Die Personen ließen sich nicht laden.").waitFor();
      await tab.getByRole("button", { name: "Erneut versuchen" }).click();
      await tab.getByRole("link", { name: "Ada Renz" }).waitFor();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
});
