import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { appAccentStyle, appV2InkStyle } from "@k2b/cloud/ssr/app-appearance";
import { measureV2Layout } from "@k2b/ui/v2/testing";
import type { Browser, Locator, Page } from "playwright";
import { hoverInPlace, launchBrowser, launchHookMs, pageErrors, settled } from "../../../../../../../packages/ui/test/browser";
import type {} from "./AgentsSidebar.browser-harness";
import { agentList, listedAgent } from "./agents.fixture";
import type { AgentList, ListedAgent } from "./agents-api";

// The sidebar with the agents of a person inside Cloud's shell. The test stands in for the server and answers the list.
// Set AGENTS_SHOTS=<dir> to keep the pictures.

const ui = resolve(import.meta.dir, "../../../../../../../packages/ui");
const cloud = resolve(import.meta.dir, "../../../../../../../packages/cloud");
const shots = process.env.AGENTS_SHOTS?.trim();
const ORIGIN = "https://cloud.example.test";
const BASE = "/app/assistant/agents";
const plum = "#8e1b6f";

const gustav = listedAgent({ id: "gustav", name: "Gustav", isDefault: true, picture: null, waiting: 1, working: true });
const recipes = listedAgent({ id: "recipes", name: "Recipes" });
const invoices = listedAgent({ id: "invoices", name: "Invoices", kind: "team", waiting: 2, working: true });
const handbook = listedAgent({ id: "handbook", name: "Handbook", kind: "private_chats" });
const stock = listedAgent({ id: "stock", name: "Stock", kind: "team" });
const usual = agentList({ agents: [gustav, recipes, handbook, invoices, stock], waiting: 6 });
const first = agentList({ agents: [{ ...gustav, waiting: 0, working: false }], waiting: 0 });
const worstNames = [
  `${"A very long name of an agent that answers questions about deliveries, invoices and the stock of all warehouses in the ".repeat(2).slice(0, 119)}.`,
  "Donaudampfschifffahrtselektrizitätenhauptbetriebswerkbauunterbeamtengesellschaftsrechnungsprüfungsassistentenverwaltung",
  "請求書と在庫を確認するアシスタント",
  "مساعد الفواتير والمخزون",
  "🧾 Invoices 🧑‍🔧 of the workshop",
  "Ö",
];
const worst = agentList({
  agents: [
    gustav,
    ...worstNames.map((name, index) =>
      listedAgent({
        id: `worst${index}`,
        name,
        kind: index % 2 ? "private_chats" : "team",
        waiting: index === 0 ? 12_345 : index,
        working: index < 2,
      }),
    ),
  ],
  waiting: 12_361,
});

let browser: Browser;
let css: string;
let script: string;
beforeAll(async () => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const tailwind = (await import(Bun.resolveSync("bun-plugin-tailwind", cloud))).default;
  const harness = async () => {
    const build = await Bun.build({
      entrypoints: [resolve(import.meta.dir, "AgentsSidebar.browser-harness.tsx")],
      target: "browser",
      format: "esm",
      conditions: ["browser"],
      plugins: [
        {
          name: "agents-sidebar",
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
    if (!build.success) throw new AggregateError(build.logs, "Could not bundle the page with the agents.");
    return build.outputs.find((output) => output.kind === "entry-point")!.text();
  };
  const sheet = async (path: string) => {
    const output = await Bun.build({ entrypoints: [path], plugins: [tailwind] });
    if (!output.success) throw new AggregateError(output.logs, `Could not compile ${path}.`);
    return output.outputs[0]!.text();
  };
  const [bundled, app, global, launched] = await Promise.all([
    harness(),
    sheet(resolve(import.meta.dir, "../../styles/app.css")),
    sheet(resolve(cloud, "src/styles/global.css")),
    launchBrowser(),
  ]);
  const fonts = ["onest.css", "tabler.css"]
    .map((file) => readFileSync(resolve(ui, "dist", file), "utf8").replace(/url\((["']?)(?:\.\/)?(?!data:|https?:)/g, "url($1/ui/"))
    .join("\n");
  const v2Css = readFileSync(fileURLToPath(import.meta.resolve("@k2b/ui/v2.css")), "utf8");
  css = [fonts, "@layer properties, theme, base, components, utilities;", app, global, v2Css].join("\n");
  script = bundled;
  browser = launched;
  if (shots) mkdirSync(shots, { recursive: true });
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/** What the server answers. A test changes it while the page is open. */
type Server = { list: AgentList; status: number; held?: Promise<void>; reads: number };
type Scene = { initial?: AgentList; list?: AgentList; status?: number; held?: Promise<void>; locale?: "en" | "de"; expected?: RegExp };

const withPage = async (width: 1440 | 390, place: string, scene: Scene, run: (page: Page, server: Server) => Promise<void>) => {
  const phone = width === 390;
  const context = await browser.newContext({
    viewport: { width, height: phone ? 844 : 900 },
    isMobile: phone,
    hasTouch: phone,
    reducedMotion: "reduce",
    locale: scene.locale ?? "en",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5_000);
  const errors = pageErrors(page);
  const server: Server = { list: scene.list ?? scene.initial ?? usual, status: scene.status ?? 200, held: scene.held, reads: 0 };
  await page.route(`${ORIGIN}/**`, async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === "/harness.js") return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: script });
    if (pathname === "/harness.css") return route.fulfill({ contentType: "text/css; charset=utf-8", body: css });
    if (pathname.startsWith("/ui/")) return route.fulfill({ path: resolve(ui, "dist", pathname.slice(4)) });
    if (pathname === "/api/ai/agents") {
      server.reads++;
      await server.held;
      return server.status === 200
        ? route.fulfill({ json: server.list })
        : route.fulfill({ status: server.status, json: { message: "No answer" } });
    }
    if (!pathname.startsWith("/app/")) return route.fulfill({ status: 404, body: "" });
    const harness = { locale: scene.locale ?? "en", initial: scene.initial };
    return route.fulfill({
      contentType: "text/html; charset=utf-8",
      body:
        `<!doctype html><html lang="${harness.locale}" class="light"><head><meta charset="utf-8">` +
        `<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/harness.css"></head>` +
        `<body class="k2b-ui app-accent-scope" data-k2b-primary="ai" style="margin:0;${[appAccentStyle(plum), appV2InkStyle(plum)].filter(Boolean).join(";")}"><div id="root"></div>` +
        `<script>window.agentsHarness = ${JSON.stringify(harness).replace(/</g, "\\u003c")};</script>` +
        `<script type="module" src="/harness.js"></script></body></html>`,
    });
  });
  try {
    await page.goto(`${ORIGIN}${BASE}${place}`);
    await page.waitForFunction(() => document.body.dataset.ready === "true");
    await settled(page);
    await run(page, server);
    expect(errors.filter((error) => !scene.expected?.test(error))).toEqual([]);
  } finally {
    await context.close();
  }
};

const shoot = async (page: Page, name: string) => {
  if (!shots) return;
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.screenshot({ path: resolve(shots, `${name}.png`) });
};
const sidebar = (page: Page) => page.getByRole("navigation", { name: "Agents" });
const rows = (page: Page) => sidebar(page).locator(".k2-nav-groups .k2-ni");
const names = (page: Page) => rows(page).locator(".k2-ni-name").allTextContents();
const rowOf = (page: Page, name: string): Locator =>
  rows(page).filter({ has: page.locator(".k2-ni-name").getByText(name, { exact: true }) });
/** Nothing is cut, stands on something else or leaves its column. */
const expectTidy = async (page: Page) => expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);

test("the rows in their order, each with its name, its kind, what waits, and which one is open", async () => {
  await withPage(1440, "/invoices", { initial: usual }, async (page) => {
    expect(await names(page)).toEqual(["Gustav", "Recipes", "Waits for you", "Skills", "Handbook", "Invoices", "Threads", "Stock"]);
    const heard = await rows(page).evaluateAll((entries) =>
      entries.map((entry) => [entry.getAttribute("aria-label") ?? "", entry.getAttribute("aria-current")]),
    );
    expect(heard).toEqual([
      ["Gustav, your agent, 1 thing waits for you, works right now", null],
      ["Recipes, your agent", null],
      ["", null],
      ["", null],
      ["Handbook, shared agent with private chats", null],
      ["Invoices, shared agent, 2 things wait for you, works right now", "page"],
      ["", null],
      ["Stock, shared agent", null],
    ]);
    expect(await sidebar(page).getByRole("link", { name: "Waits for you 6" }).count()).toBe(1);
    expect(
      await rowOf(page, "Handbook")
        .getByRole("img", { name: "Every person has a chat of their own with this agent, which only they can see.", includeHidden: true })
        .count(),
    ).toBe(1);
    // Only the default agent without a picture of its own has the sign of the Assistant.
    expect(
      await rows(page)
        .locator(".k2-mk")
        .evaluateAll((marks) => marks.map((mark) => mark.querySelector("img") !== null)),
    ).toEqual([false, true, true, true, true]);
    await expectTidy(page);
    await shoot(page, "agents-1440");
  });
}, 30_000);

for (const width of [1440, 390] as const)
  test(`${width} px: pictures, names and numbers each stand on one edge, and the focus frame has the size of the row`, async () => {
    await withPage(width, width === 390 ? "" : "/invoices", { initial: usual }, async (page) => {
      const column = (await page.locator(".k2-ws-side").boundingBox())!;
      const edges = await rows(page).evaluateAll((entries) =>
        entries.map((entry) => {
          const box = entry.getBoundingClientRect();
          const picture = entry.firstElementChild!.getBoundingClientRect();
          const count = entry.querySelector(".k2-ni-count")?.getBoundingClientRect();
          return {
            nested: entry.hasAttribute("data-level"),
            left: box.left,
            right: box.right,
            height: box.height,
            centre: picture.left + picture.width / 2,
            name: entry.querySelector(".k2-ni-name")!.getBoundingClientRect().left,
            number: count?.right,
          };
        }),
      );
      const top = edges.filter(({ nested }) => !nested);
      const same = (values: (number | undefined)[]) => [...new Set(values.filter((value) => value !== undefined))].length;
      expect([same(top.map(({ centre }) => centre)), same(top.map(({ name }) => name)), same(edges.map(({ number }) => number))]).toEqual([
        1, 1, 1,
      ]);
      for (const { left, right, height } of edges) {
        expect(left - column.x).toBe(8);
        expect(Math.abs(column.x + column.width - right - 8)).toBeLessThanOrEqual(1);
        expect(height).toBe(width === 390 ? 48 : 32);
      }

      // Every control, first under the mouse and then with the keyboard: nothing moves, and the frame is the row itself.
      const controls = sidebar(page).locator("a:visible, button:visible");
      const look = (control: Locator) =>
        control.evaluate((element) => {
          const { x, y, width: wide, height } = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          // the nearest box that cuts what reaches over it
          let cut = element.parentElement;
          while (cut && getComputedStyle(cut).overflowX === "visible") cut = cut.parentElement;
          const room = cut?.getBoundingClientRect();
          return {
            box: [x, y, wide, height],
            shadow: style.boxShadow,
            lines: [style.borderTopWidth, style.borderBottomWidth, style.outlineStyle],
            room: room ? Math.min(x - room.left, room.right - x - wide) : 0,
            focused: element === document.activeElement,
          };
        });
      const count = await controls.count();
      expect(count).toBe(width === 390 ? 7 : 9);
      await page.mouse.move(0, 0);
      await settled(page);
      const before = [];
      for (let index = 0; index < count; index++) before.push(await look(controls.nth(index)));
      if (width === 1440)
        for (let index = 0; index < count; index++) {
          await hoverInPlace(controls.nth(index));
          await settled(page);
          const hovered = await look(controls.nth(index));
          expect(hovered.box).toEqual(before[index]!.box);
        }
      await page.mouse.move(0, 0);
      await controls.first().focus();
      for (let index = 0; index < count; index++) {
        if (index > 0) await page.keyboard.press("Tab");
        await settled(page);
        const focused = await look(controls.nth(index));
        expect(focused.focused).toBe(true);
        expect(focused.box).toEqual(before[index]!.box);
        // the frame is 3 px wide around the background, and nothing cuts it or draws a line through it
        expect(focused.shadow).toContain("0px 0px 0px 3px");
        expect(focused.room).toBeGreaterThanOrEqual(3);
        expect(focused.lines).toEqual(before[index]!.lines);
      }
      await shoot(page, `agents-focus-${width}`);
    });
  }, 30_000);

test("the keyboard alone reaches every row in its order, opens an agent, its threads and the search", async () => {
  await withPage(1440, "", { initial: usual }, async (page) => {
    const active = () =>
      page.evaluate(() => {
        const at = document.activeElement as HTMLElement;
        return at.querySelector(".k2-ni-name")?.textContent ?? at.getAttribute("aria-label");
      });
    await sidebar(page).getByRole("button", { name: "Search" }).focus();
    await page.keyboard.press("Enter");
    expect(await page.evaluate(() => window.agentsSearches.length)).toBe(1);
    const order: (string | null | undefined)[] = [];
    for (let index = 0; index < 7; index++) {
      await page.keyboard.press("Tab");
      order.push(await active());
    }
    expect(order).toEqual(["Gustav", "Recipes", "Waits for you", "Skills", "Handbook", "Invoices", "Stock"]);
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Enter");
    await rowOf(page, "Threads").waitFor();
    // The focus stays on the row that was opened, and its threads are the next stop.
    expect(await active()).toBe("Invoices");
    expect(new URL(page.url()).pathname).toBe(`${BASE}/invoices`);
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await page.waitForURL(`**${BASE}/invoices/threads`);
    await page.waitForFunction(() => document.querySelector('.k2-ni[aria-current="page"]')?.textContent === "Threads");
    expect(await active()).toBe("Threads");
    expect(await sidebar(page).locator('[aria-current="page"]').count()).toBe(1);
  });
}, 30_000);

test("an agent with private chats opens without a way to threads", async () => {
  await withPage(1440, "", { initial: usual }, async (page) => {
    await rowOf(page, "Handbook").click();
    await page.waitForFunction(() => document.querySelector('.k2-ni[aria-current="page"]')?.textContent?.startsWith("Handbook"));
    expect(await rowOf(page, "Threads").count()).toBe(0);
  });
}, 20_000);

for (const width of [1440, 390] as const) {
  test(`${width} px: without data of the server the list loads, and its rows come`, async () => {
    const answer = Promise.withResolvers<void>();
    await withPage(width, "", { list: usual, held: answer.promise }, async (page) => {
      const status = sidebar(page).getByRole("status");
      expect(await status.textContent()).toBe("Agents are loading");
      expect(await names(page)).toEqual(["Waits for you", "Skills"]);
      expect(await sidebar(page).getByText("None yet").count()).toBe(0);
      await expectTidy(page);
      await shoot(page, `agents-loading-${width}`);
      answer.resolve();
      await rowOf(page, "Gustav").waitFor();
      expect(await status.count()).toBe(0);
    });
  }, 20_000);

  test(`${width} px: the first visit shows the own agent and says that none is shared`, async () => {
    await withPage(width, "", { initial: first }, async (page) => {
      expect(await names(page)).toEqual(["Gustav", "Waits for you", "Skills"]);
      expect(await sidebar(page).getByText("None yet").isVisible()).toBe(true);
      expect(await rows(page).locator(".k2-ni-count").count()).toBe(0);
      await expectTidy(page);
      await shoot(page, `agents-first-${width}`);
    });
  }, 20_000);

  test(`${width} px: long names, other scripts and emoji stay on one line inside their row`, async () => {
    await withPage(width, width === 390 ? "" : "/worst0", { initial: worst }, async (page) => {
      const heights = await rows(page).evaluateAll((entries) => entries.map((entry) => entry.getBoundingClientRect().height));
      expect(new Set(heights)).toEqual(new Set([width === 390 ? 48 : 32]));
      const cut = await rows(page).evaluateAll((entries) => entries.filter((entry) => entry.scrollWidth > entry.clientWidth).length);
      expect(cut).toBe(0);
      expect(await rows(page).first().getAttribute("aria-label")).toContain("Gustav");
      // A screen reader hears the whole name.
      expect(await sidebar(page).getByRole("link", { name: worstNames[0] }).count()).toBe(1);
      await expectTidy(page);
      await shoot(page, `agents-worst-${width}`);
    });
  }, 20_000);

  test(`${width} px: a failed first read says so, and another try brings the list`, async () => {
    await withPage(width, "", { status: 500, expected: /500/ }, async (page, server) => {
      await sidebar(page).getByText("Loading the agents failed").waitFor();
      expect(await sidebar(page).getByRole("status").count()).toBe(0);
      expect(await sidebar(page).getByText("None yet").count()).toBe(0);
      await expectTidy(page);
      await shoot(page, `agents-failed-${width}`);
      server.status = 200;
      await sidebar(page).getByRole("button", { name: "Try again" }).click();
      await rowOf(page, "Gustav").waitFor();
      await sidebar(page).getByText("Loading the agents failed").waitFor({ state: "detached" });
    });
  }, 20_000);

  test(`${width} px: a failed refresh keeps the rows and says that they may be out of date`, async () => {
    await withPage(width, "", { initial: usual, status: 500, expected: /500/ }, async (page, server) => {
      const before = await names(page);
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await sidebar(page).getByText("this list may be out of date", { exact: false }).waitFor();
      expect(await names(page)).toEqual(before);
      await expectTidy(page);
      await shoot(page, `agents-stale-${width}`);
      server.status = 200;
      server.list = agentList({ agents: [gustav], waiting: 1 });
      await sidebar(page).getByRole("button", { name: "Try again" }).click();
      await rowOf(page, "Stock").waitFor({ state: "detached" });
      expect(await sidebar(page).getByRole("button", { name: "Try again" }).count()).toBe(0);
    });
  }, 20_000);
}

test("changes appear while the page is open: a live message, a new agent, a new name and a number", async () => {
  await withPage(1440, "/recipes", { initial: usual }, async (page, server) => {
    // The rows of agents that stay are the same elements, so the focus stays where it was.
    await rowOf(page, "Recipes").focus();
    server.list = agentList({
      agents: [
        gustav,
        { ...recipes, name: "Recipes and menus", waiting: 3 },
        listedAgent({ id: "travel", name: "Travel" }),
        handbook,
        invoices,
        stock,
      ],
      waiting: 9,
    });
    await page.evaluate(() => window.agentsLive());
    await rowOf(page, "Travel").waitFor();
    expect(await names(page)).toEqual([
      "Gustav",
      "Recipes and menus",
      "Threads",
      "Travel",
      "Waits for you",
      "Skills",
      "Handbook",
      "Invoices",
      "Stock",
    ]);
    expect(await rowOf(page, "Recipes and menus").locator(".k2-ni-count").textContent()).toBe("3");
    expect(await rowOf(page, "Waits for you").locator(".k2-ni-count").textContent()).toBe("9");
    expect(await page.evaluate(() => document.activeElement?.querySelector(".k2-ni-name")?.textContent)).toBe("Recipes and menus");
    expect(await page.evaluate(() => window.agentsGone)).toEqual([]);
  });
}, 20_000);

test("coming back to the window reads the list once", async () => {
  await withPage(1440, "", { initial: first }, async (page, server) => {
    expect(server.reads).toBe(0);
    server.list = usual;
    await page.evaluate(() => {
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await rowOf(page, "Stock").waitFor();
    expect(server.reads).toBe(1);
  });
}, 20_000);

test("an open agent that somebody may not use any more leaves the list: the page is told once, and the sidebar jumps nowhere", async () => {
  await withPage(1440, "/invoices", { initial: usual }, async (page, server) => {
    server.list = agentList({ agents: usual.agents.filter(({ id }) => id !== "invoices"), waiting: 4 });
    await page.evaluate(() => window.agentsLive());
    await rowOf(page, "Invoices").waitFor({ state: "detached" });
    expect(await page.evaluate(() => window.agentsGone)).toEqual(["invoices"]);
    expect(new URL(page.url()).pathname).toBe(`${BASE}/invoices`);
    expect(await sidebar(page).locator('[aria-current="page"]').count()).toBe(0);
    // The same answer again is no second loss.
    await page.evaluate(() => window.agentsLive());
    await settled(page);
    expect(await page.evaluate(() => window.agentsGone)).toEqual(["invoices"]);
  });
}, 20_000);

test("an address with an unknown agent is told to the page, too", async () => {
  await withPage(1440, "/unknown", { initial: usual }, async (page) => {
    expect(await page.evaluate(() => window.agentsGone)).toEqual(["unknown"]);
    expect(await names(page)).not.toContain("Threads");
  });
}, 20_000);

test("390 px: the list is a page of its own, and the head of an open agent leads to its threads and back to the list", async () => {
  await withPage(390, "", { initial: usual }, async (page) => {
    const side = page.locator(".k2-ws-side");
    expect(await side.isVisible()).toBe(true);
    await expectTidy(page);
    await shoot(page, "agents-390");
    await rowOf(page, "Invoices").tap();
    await side.waitFor({ state: "hidden" });
    const main = page.locator(".k2-ws-main");
    const heading = main.getByRole("heading", { name: "Invoices" });
    expect(await heading.isVisible()).toBe(true);
    expect(await main.locator(".k2-mk img").first().isVisible()).toBe(true);
    await expectTidy(page);
    await shoot(page, "agents-head-390");
    await main.getByRole("button", { name: "Pages of Invoices" }).tap();
    await page
      .getByRole("menuitem", { name: "Threads" })
      .or(page.getByRole("menuitemradio", { name: "Threads" }))
      .tap();
    await page.waitForURL(`**${BASE}/invoices/threads`);
    await page.goBack();
    await page.goBack();
    await side.waitFor({ state: "visible" });
    await rowOf(page, "Handbook").tap();
    await side.waitFor({ state: "hidden" });
    // An agent with private chats has one page, so its head offers no others.
    expect(await main.getByRole("button", { name: "Pages of Handbook" }).count()).toBe(0);
    await page.getByRole("link", { name: "Agents" }).filter({ visible: true }).first().tap();
    await side.waitFor({ state: "visible" });
    expect(new URL(page.url()).pathname).toBe(BASE);
  });
}, 30_000);

test("the texts are there in German, too", async () => {
  await withPage(1440, "/rechnungen", { initial: germanList(), locale: "de" }, async (page) => {
    const nav = page.getByRole("navigation", { name: "Agenten" });
    expect(await nav.locator(".k2-ni-name").allTextContents()).toEqual(["Gustav", "Wartet auf dich", "Skills", "Rechnungen", "Vorgänge"]);
    expect(await nav.locator(".k2-nav-label").textContent()).toBe("Geteilt");
    await shoot(page, "agents-de-1440");
  });
}, 20_000);

const germanList = (): AgentList => {
  const shared: ListedAgent = listedAgent({ id: "rechnungen", name: "Rechnungen", kind: "team", waiting: 2 });
  return agentList({ agents: [gustav, shared], waiting: 3 });
};
