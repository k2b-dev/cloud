import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { WidgetResponse, WidgetStreamLine } from "@k2b/cloud/contracts";
import type { Browser, Locator, Page } from "playwright";
import { launchBrowser, missedByFinger, offLook, settled } from "../../../../../../packages/ui/test/browser";
import { dialogPlaces } from "../../../../../../packages/ui/test/dialog-places";
import { inSmallWindow } from "../../../../../../packages/ui/test/dialog-small-window";
import type { DashboardAppSummary, DashboardBoardEntry, DashboardCatalogWidget, DashboardSettings } from "../shared";

import type { DashboardHomeProps } from "./dashboard-home";

// Whether a widget that answers late, fails, is resized, dragged or added moves another one is a layout result of
// the shipped cascade, so this runs the real dashboard island in a browser against a server that streams invented
// widgets line by line and records what the board saves.

const ui = resolve(import.meta.dir, "../../../../../../packages/ui");
const entry = resolve(import.meta.dir, "dashboard-home.browser-harness.tsx");

const widget = (
  key: string,
  title: string,
  sizes: DashboardCatalogWidget["sizes"],
  defaultSize: DashboardCatalogWidget["defaultSize"],
  suggest: boolean,
): DashboardCatalogWidget => ({
  key,
  appId: key.split("/")[0]!,
  appName: key.split("/")[0]!.replace(/^./, (letter) => letter.toUpperCase()),
  appIcon: "ti ti-box",
  appHref: `/app/${key.split("/")[0]}`,
  title,
  description: `${title}, as a test widget.`,
  sizes,
  defaultSize,
  suggest,
});
const catalog: DashboardCatalogWidget[] = [
  {
    ...widget("spaces/today", "Today", ["medium", "large"], "large", true),
    settings: {
      space: { kind: "resource", label: "Space", type: "spaces.space" },
      done: { kind: "toggle", label: "Show done" },
      note: { kind: "text", label: "Note", maxLength: 40 },
    },
  },
  widget("notebooks/recent", "Recent notes", ["medium", "large"], "medium", true),
  {
    ...widget("weather/current", "Weather", ["small", "medium", "large"], "small", true),
    settings: {
      place: {
        kind: "choice",
        label: "Place",
        options: [
          { label: "Hamburg", value: "hamburg" },
          { label: "Berlin", value: "berlin" },
        ],
        default: "hamburg",
      },
    },
  },
  widget("gateway/health", "Platform health", ["small", "medium"], "small", true),
  widget("quotes/quote", "Quote of the hour", ["small", "medium"], "medium", false),
  widget("venue/today", "Venue today", ["small", "medium", "large"], "medium", true),
];

const board = [
  { id: "spaces/today", key: "spaces/today", size: "large" },
  { id: "notebooks/recent", key: "notebooks/recent", size: "medium" },
  { id: "weather/current", key: "weather/current", size: "small" },
  { id: "gateway/health", key: "gateway/health", size: "small" },
  { id: "quotes/quote", key: "quotes/quote", size: "medium" },
] as const;
const baseProps: DashboardHomeProps = {
  greeting: "Hi, Mara",
  timeZone: "UTC",
  today: "Saturday, October 10",
  apps: [],
  legalLinks: [],
  shortcuts: [{ id: "handbook", kind: "link", title: "Handbook", href: "/handbook", icon: "ti ti-book" }],
  catalog,
  board: [...board],
  // Third on the saved board, between the recent notes and the weather.
  kept: [{ id: "stopped/app", key: "stopped/app", size: "small", index: 2 }],
  followsDefault: false,
};

const list = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ label: `Item ${index + 1}`, sub: "Detail", meta: "today", href: "/app/x" }));
const responses: Record<string, WidgetResponse> = {
  "spaces/today": { title: "Today", meta: "3 open", href: "/app/spaces", blocks: [{ kind: "list", items: list(3), grow: true }] },
  // Longer than its frame: it scrolls inside the widget instead of growing it.
  "notebooks/recent": { title: "Recent notes", blocks: [{ kind: "list", items: list(12), grow: true }] },
  "weather/current": { title: "Weather", blocks: [{ kind: "hero", title: "14°C", subtitle: "Hamburg", icon: "ti ti-sun" }] },
  "gateway/health": { title: "Platform health", blocks: [{ kind: "status", tone: "ok", title: "All apps run" }] },
  "quotes/quote": { title: "Quote of the hour", blocks: [{ kind: "hero", title: "Stay curious.", subtitle: "Ada" }] },
  "venue/today": { title: "Front desk", blocks: [{ kind: "status", tone: "info", title: "Closed now" }] },
};
const ok = (entry: Asked): WidgetStreamLine => ({
  type: "widget",
  id: entry.id,
  key: entry.key,
  status: "ok",
  ms: 5,
  widget: { ...responses[entry.key]!, ...(entry.settings?.place ? { title: `Weather ${entry.settings.place}` } : {}) },
});

const gate = () => {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
};

type Asked = DashboardBoardEntry;
type Answer = (asked: Asked[], write: (line: WidgetStreamLine) => void) => Promise<void>;
const answerAll: Answer = async (asked, write) => {
  for (const entry of asked)
    write(responses[entry.key] ? ok(entry) : { type: "widget", id: entry.id, key: entry.key, status: "error", ms: 5 });
};
let answer: Answer = answerAll;
let props = baseProps;
/**
 * The widget requests in the order they arrived. The page changes before its fetch reaches this server, so a test never
 * reads the newest one: it notes `requests.count` before a step and awaits the request that step causes with
 * `requests.next(count)`.
 */
const requests = (() => {
  const recorded: Asked[][] = [];
  const waiters = new Set<(asked: Asked[], index: number) => void>();
  return {
    get count() {
      return recorded.length;
    },
    push(asked: Asked[]) {
      const index = recorded.length;
      recorded.push(asked);
      for (const waiter of waiters) waiter(asked, index);
    },
    next(from: number, matches: (asked: Asked[]) => boolean = () => true): Promise<Asked[]> {
      const arrived = recorded.slice(from).find(matches);
      if (arrived) return Promise.resolve(arrived);
      return new Promise((resolve, reject) => {
        const waiter = (asked: Asked[], index: number) => {
          if (index < from || !matches(asked)) return;
          clearTimeout(timer);
          waiters.delete(waiter);
          resolve(asked);
        };
        const timer = setTimeout(() => {
          waiters.delete(waiter);
          reject(new Error(`Timed out waiting for requests.next(${from}); arrived since ${from}: ${JSON.stringify(recorded.slice(from))}`));
        }, 5_000);
        waiters.add(waiter);
      });
    },
  };
})();
/** What the page sent to Cloud's form route, and how that route answers. */
type SentForm = { id: string; values: Record<string, unknown>; confirmation?: string };
const forms: SentForm[] = [];
let formAnswer: (sent: SentForm) => unknown | Promise<unknown> = () => ({ status: "failed" });
const saved: DashboardSettings[] = [];
const scripts: string[] = [];
/** Holds the answer to a save until the test opens it. */
let saveGate: Promise<void> | undefined;
let saveStatus = 200;

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
beforeAll(async () => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [entry],
    target: "browser",
    format: "esm",
    splitting: true,
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-dom",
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
  if (!build.success) throw new AggregateError(build.logs, "Could not bundle the dashboard harness.");
  const assets = new Map(
    await Promise.all(
      build.outputs.map(async (output) => [new URL(output.path, "http://harness.test/").pathname, await output.text()] as const),
    ),
  );
  const entryPath = new URL(build.outputs.find((output) => output.kind === "entry-point")!.path, "http://harness.test/").pathname;
  const tailwind = (await import(Bun.resolveSync("bun-plugin-tailwind", resolve(import.meta.dir, "../../../../../../packages/cloud"))))
    .default;
  // as a Cloud page links them: the app's own sheet first, the shared one after it (#4411)
  const stylesheets = [
    resolve(import.meta.dir, "../styles/app.css"),
    resolve(import.meta.dir, "../../../../../../packages/cloud/src/styles/global.css"),
  ];
  // the page's content is the v2 scope, as `Layout ui="v2"` makes it
  const v2 = await Bun.file(resolve(ui, "src/v2/v2.css")).text();
  const outputs = await Promise.all(
    stylesheets.map(async (path) => {
      const output = await Bun.build({ entrypoints: [path], plugins: [tailwind] });
      if (!output.success) throw new AggregateError(output.logs, `Could not compile ${path}.`);
      return output.outputs[0]!.text();
    }),
  );
  // The fonts Core serves: text wraps and icons take their height as on a real page.
  const uiDist = resolve(ui, "dist");
  const icons = await Bun.file(resolve(uiDist, "tabler.css")).text();
  const iconFont = /tabler-icons-[\w-]+\.woff2/.exec(icons)![0];
  const fonts = [
    (await Bun.file(resolve(uiDist, "onest.css")).text()).replaceAll("./fonts/", "/fonts/"),
    icons.replace(/\.\/tabler-icons-[\w-]+\.woff2/, `/${iconFont}`),
  ];
  const css = ["@layer properties, theme, base, components, utilities;", ...fonts, ...outputs, v2].join("\n");
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (request) => {
      const url = new URL(request.url);
      const script = assets.get(url.pathname);
      if (script !== undefined) {
        scripts.push(url.pathname);
        return new Response(script, { headers: { "content-type": "text/javascript" } });
      }
      if (url.pathname.startsWith("/fonts/") || url.pathname === `/${iconFont}`)
        return new Response(Bun.file(resolve(uiDist, url.pathname.slice(1))), { headers: { "content-type": "font/woff2" } });
      if (url.pathname === "/") {
        const lang = url.searchParams.get("lang") ?? "en";
        return new Response(
          `<!doctype html><html lang="${lang}" class="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
            `<style>${css}</style></head><body class="k2b-ui" style="margin:0"><div id="root" class="k2-ui" style="position:fixed;inset:0;display:flex"></div>` +
            `<script>window.dashboardProps = ${JSON.stringify(props)}</script><script type="module" src="${entryPath}"></script></body></html>`,
          { headers: { "content-type": "text/html; charset=utf-8" } },
        );
      }
      if (url.pathname === "/api/dashboard/settings" && request.method === "PUT") {
        saved.push(await request.json());
        await saveGate;
        return Response.json({ ok: saveStatus === 200 }, { status: saveStatus });
      }
      if (url.pathname === "/api/capabilities/v1/forms" && request.method === "POST") {
        const sent = (await request.json()) as SentForm;
        forms.push(sent);
        return Response.json(await formAnswer(sent));
      }
      if (url.pathname !== "/api/widgets/v1" || request.method !== "POST") return new Response(null, { status: 404 });
      const asked = ((await request.json()) as { widgets: Asked[] }).widgets;
      requests.push(asked);
      const encoder = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        async start(controller) {
          const write = (line: WidgetStreamLine) => controller.enqueue(encoder.encode(`${JSON.stringify(line)}\n`));
          write({ type: "start", widgets: asked.map(({ id }) => id) });
          await answer(asked, write);
          write({ type: "done", status: "partial" });
          controller.close();
        },
      });
      return new Response(body, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" } });
    },
  });
  browser = await launchBrowser();
}, 120_000);
afterAll(async () => {
  await browser?.close();
  server?.stop(true);
});

type View = { width: number; height: number; touch: boolean };
const desktop: View = { width: 1440, height: 900, touch: false };
const phone: View = { width: 390, height: 844, touch: true };
const shots = process.env.CLOUD_DASHBOARD_SHOTS;
const shoot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: resolve(shots, `${name}.png`) });
};

/** Holds the page's `Date` at one instant; timers and frames stay real. */
const pinDate = (at: number) => {
  const RealDate = Date;
  class PinnedDate extends RealDate {
    constructor(...args: ConstructorParameters<DateConstructor> | []) {
      if (args.length === 0) super(at);
      else super(...(args as ConstructorParameters<DateConstructor>));
    }
    static override now() {
      return at;
    }
  }
  globalThis.Date = PinnedDate as DateConstructor;
};

const open = async (view: View, options: { lang?: string; props?: DashboardHomeProps; engine?: Browser; now?: number } = {}) => {
  props = options.props ?? baseProps;
  const context = await (options.engine ?? browser).newContext({
    viewport: { width: view.width, height: view.height },
    isMobile: view.touch,
    hasTouch: view.touch,
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5_000);
  if (options.now !== undefined) await page.addInitScript(pinDate, options.now);
  // what assistive technology hears, kept: the live regions say each news once and then let it go
  await page.addInitScript(() => {
    const said: string[] = [];
    Object.assign(window, { said });
    new MutationObserver((changes) => {
      for (const change of changes)
        for (const node of change.addedNodes)
          if (node.parentElement?.closest("[data-k2-news], [aria-live]") && node.textContent) said.push(node.textContent);
    }).observe(document, { childList: true, subtree: true });
  });
  await page.goto(`http://127.0.0.1:${server.port}/?lang=${options.lang ?? "en"}`);
  await page.locator("[data-k2-board-tile], .k2-board-empty").first().waitFor();
  return { page, close: () => context.close() };
};

/** Every tile's box, in document order, its size, and whether the page scrolls sideways. */
const layout = (page: Page) =>
  page.evaluate(() => {
    const tiles = Array.from(document.querySelectorAll<HTMLElement>(".k2-board-grid > [data-k2-board-tile]"));
    return {
      boxes: tiles.map((tile) => {
        const rect = tile.getBoundingClientRect();
        return [
          tile.dataset.k2BoardTile,
          Math.round(rect.left),
          Math.round(rect.top),
          Math.round(rect.width),
          Math.round(rect.height),
        ] as const;
      }),
      order: tiles.map((tile) => `${tile.dataset.k2BoardTile}:${tile.dataset.size}`),
      overflow: document.documentElement.scrollWidth - window.innerWidth,
    };
  });
const tile = (page: Page, id: string) => page.locator(`.k2-board-grid > [data-k2-board-tile="${id}"]`);
/** Waits until a tile shows its answer: no placeholder rows and no failure in it. */
const answered = (page: Page, id: string) =>
  page.waitForFunction((id) => {
    const body = document.querySelector(`[data-k2-board-tile="${id}"] .k2-board-body`);
    return !!body && !body.querySelector("[data-k2-part='Loading'], [data-k2-part='Failed']") && body.childElementCount > 0;
  }, id);
const allLoaded = async (page: Page) => {
  for (const { id } of board) await answered(page, id);
};
/** Waits until assistive technology has heard `text`. */
const announced = (page: Page, text: string) =>
  page.waitForFunction((expected) => (window as unknown as { said: string[] }).said.some((said) => said.includes(expected)), text);

describe("the dashboard on v2 in a browser", () => {
  test("a capability widget draws its bound view at desktop and phone widths", async () => {
    answer = async (asked, write) => {
      for (const entry of asked)
        write({
          type: "widget",
          id: entry.id,
          key: entry.key,
          status: "ok",
          ms: 1,
          widget: {
            title: "Today",
            headline: "Ready for today",
            // for a page opened before views; this one draws the view alone
            blocks: [{ kind: "status", tone: "info", title: "Reload the page" }],
            view: {
              version: 1,
              blocks: [
                { kind: "Text", text: "A capability widget answer" },
                { kind: "Link", label: "Open the app", href: "/app/spaces" },
              ],
            },
          },
        });
    };
    for (const view of [desktop, phone]) {
      const { page, close } = await open(view, {
        props: {
          ...baseProps,
          catalog: [{ ...catalog[0]!, capability: true, settings: { note: { kind: "text", label: "Note", default: "Overview" } } }],
          board: [board[0]],
          kept: [],
        },
      });
      try {
        await answered(page, "spaces/today");
        const blocks = tile(page, "spaces/today").locator('[data-host="widget"]');
        expect(await blocks.textContent()).toContain("A capability widget answer");
        expect(await blocks.locator("a").getAttribute("href")).toBe("/app/spaces");
        expect(await blocks.evaluate((element) => getComputedStyle(element).display)).toBe("flex");
        expect((await layout(page)).overflow).toBeLessThanOrEqual(1);
        await page.getByRole("button", { name: "Arrange dashboard" }).click();
        await tile(page, "spaces/today").getByRole("button", { name: "Settings: Today" }).click();
        const dialog = page.getByRole("dialog", { name: "Customize Today" });
        await dialog.waitFor();
        expect(await dialog.getByRole("textbox", { name: "Note" }).inputValue()).toBe("Overview");
      } finally {
        await close();
      }
    }
  });
  test("a widget's form checks, keeps its view while in use, and its answer replaces the view", async () => {
    const formId = "8a1f0d2e-6b9c-4d3a-9f1e-2c4b5a6d7e8f";
    let reloaded = false;
    answer = async (asked, write) => {
      for (const entry of asked)
        write({
          type: "widget",
          id: entry.id,
          key: entry.key,
          status: "ok",
          ms: 1,
          widget: {
            title: "Today",
            blocks: [],
            ...(reloaded
              ? { view: { version: 1, blocks: [{ kind: "Text", text: "A newer answer" }] } }
              : {
                  formId,
                  view: {
                    version: 1,
                    blocks: [
                      {
                        kind: "Form",
                        id: "quick",
                        title: "Quick note",
                        fields: [{ kind: "text", name: "text", label: "Note", required: true }],
                        submit: "Save",
                        then: { action: "spaces.action.note" },
                      },
                    ],
                  },
                }),
          },
        });
    };
    const capabilityProps: DashboardHomeProps = {
      ...baseProps,
      catalog: [{ ...catalog[0]!, capability: true }],
      board: [board[0]],
      kept: [],
    };
    const { page, close } = await open(desktop, { props: capabilityProps });
    try {
      await answered(page, "spaces/today");
      const note = tile(page, "spaces/today").getByRole("textbox", { name: "Note" });
      // an empty required field is checked in the browser: nothing is sent, the field says why and takes the focus
      await tile(page, "spaces/today").getByRole("button", { name: "Save" }).click();
      await tile(page, "spaces/today").getByText("Fill in this field.").waitFor();
      expect(await note.evaluate((input) => input === document.activeElement)).toBeTrue();
      expect(forms).toHaveLength(0);

      // a changed form keeps its view: a newer answer, here from a new size, waits until the form is left
      await note.fill("Milk");
      reloaded = true;
      await page.getByRole("button", { name: "Arrange dashboard" }).click();
      const asked = requests.count;
      await tile(page, "spaces/today").getByRole("radio", { name: "Medium" }).click();
      await requests.next(asked);
      await page.getByRole("button", { name: "Done" }).first().click();
      await page.locator(".k2-board-tools").first().waitFor({ state: "detached" });
      await settled(page);
      expect(await note.inputValue()).toBe("Milk");
      expect(await tile(page, "spaces/today").textContent()).not.toContain("A newer answer");
      await note.fill("");
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await tile(page, "spaces/today").getByText("A newer answer").waitFor();
    } finally {
      await close();
    }

    // sent, the form's answer replaces the widget's view in its tile
    reloaded = false;
    formAnswer = () => ({ status: "done", view: { version: 1, blocks: [{ kind: "Text", text: "Saved: Milk" }] }, summary: "Saved" });
    const second = await open(desktop, { props: capabilityProps });
    try {
      await answered(second.page, "spaces/today");
      await tile(second.page, "spaces/today").getByRole("textbox", { name: "Note" }).fill("Milk");
      await tile(second.page, "spaces/today").getByRole("button", { name: "Save" }).click();
      await tile(second.page, "spaces/today").getByText("Saved: Milk").waitFor();
      expect(forms).toEqual([{ id: formId, values: { text: "Milk" } }]);
    } finally {
      answer = answerAll;
      formAnswer = () => ({ status: "failed" });
      await second.close();
    }
  }, 60_000);

  for (const [view, size] of [
    [desktop, "medium"],
    [desktop, "small"],
    [phone, "medium"],
    [phone, "small"],
  ] as const)
    test(`a form in a ${size} tile at ${view.width} px holds its date fields and their open calendar`, async () => {
      const formId = "8a1f0d2e-6b9c-4d3a-9f1e-2c4b5a6d7e8f";
      const block = {
        kind: "Form",
        id: "rent",
        title: "Rent a bike",
        fields: [
          { kind: "date", name: "day", label: "Rental day", max: "2026-12-31", value: "2026-12-04" },
          { kind: "datetime", name: "pickup", label: "Pick-up" },
        ],
        submit: "Rent",
        then: { action: "bikes.action.rent" },
      } as const;
      answer = async (asked, write) => {
        for (const entry of asked)
          write({
            type: "widget",
            id: entry.id,
            key: entry.key,
            status: "ok",
            ms: 1,
            widget: { title: "Bikes", blocks: [], formId, view: { version: 1, blocks: [{ ...block, fields: [...block.fields] }] } },
          });
      };
      forms.length = 0;
      const { page, close } = await open(view, {
        now: Date.parse("2026-12-09T08:00:00Z"),
        props: {
          ...baseProps,
          today: "Wednesday, December 9",
          timeZone: "Asia/Kolkata",
          catalog: [{ ...catalog[0]!, sizes: ["small", "medium"], capability: true }],
          board: [{ ...board[0], size }],
          kept: [],
        },
      });
      const name = (state: string) => `dashboard-form-${size}-${state}-${view.width}`;
      const press = (target: Locator) => (view.touch ? target.tap() : target.click());
      try {
        await answered(page, "spaces/today");
        const widget = tile(page, "spaces/today");
        const day = widget.getByRole("textbox", { name: "Rental day" });
        const pickup = widget.getByRole("group", { name: "Pick-up" });
        await day.waitFor();
        await settled(page);
        await shoot(page, name("empty"));
        // both parts of the time stay inside the tile and are wide enough for what they show
        const cut = await widget.evaluate((node) => {
          const edge = node.getBoundingClientRect();
          return [...node.querySelectorAll<HTMLElement>(".k2-input")]
            .filter((input) => {
              const box = input.getBoundingClientRect();
              return box.left < edge.left || box.right > edge.right;
            })
            .map((input) => input.textContent);
        });
        expect(cut).toEqual([]);

        await press(widget.locator('[data-field="day"]').getByRole("button", { name: "Open calendar" }));
        const calendar = page.locator(".k2-dpop");
        await calendar.waitFor();
        await settled(page);
        const box = (await calendar.boundingBox())!;
        expect(box.x >= 0 && box.y >= 0 && box.x + box.width <= view.width && box.y + box.height <= view.height).toBeTrue();
        // nothing of the tile lies over the calendar or cuts it off
        const last = calendar.locator('[data-value="2026-12-31"]');
        expect(
          await last.evaluate((node) => {
            const { x, y, width, height } = node.getBoundingClientRect();
            return node.contains(document.elementFromPoint(x + width / 2, y + height / 2));
          }),
        ).toBeTrue();
        await shoot(page, name("calendar"));
        await press(last);
        await calendar.waitFor({ state: "detached" });
        await pickup.getByRole("textbox", { name: "Day" }).fill("12/30/2026");
        const time = pickup.getByRole("textbox", { name: "Time" });
        await time.fill("12:30 PM");
        await time.press("Tab");
        await settled(page);
        // every part shows all it holds, beside each other or, in a narrow tile, one below the other
        const cutOff = (input: HTMLInputElement) => input.scrollWidth > input.clientWidth;
        for (const part of [day, pickup.getByRole("textbox", { name: "Day" }), time]) expect(await part.evaluate(cutOff)).toBeFalse();
        const parts = await pickup.locator(".k2-input").evaluateAll((all) => all.map((part) => part.getBoundingClientRect().top));
        expect(parts[1]! > parts[0]!).toBe(size === "small" && view.touch);
        await shoot(page, name("filled"));
        await day.fill("01/01/2027");
        const send = widget.getByRole("button", { name: "Rent", exact: true });
        await press(send);
        await widget.getByText("Enter 12/31/2026 or earlier.").waitFor();
        expect(forms).toHaveLength(0);
        await settled(page);
        await shoot(page, name("error"));
        await day.fill("12/31/2026");
        await press(send);
        await widget.getByText("Your entry didn't go through. Try again.").waitFor();
        // half past twelve in a zone with half an hour
        expect(forms).toEqual([{ id: formId, values: { day: "2026-12-31", pickup: "2026-12-30T07:00:00.000Z" } }]);
      } finally {
        answer = answerAll;
        await close();
      }
    }, 30_000);

  for (const { touch, lang, label } of [
    { touch: false, lang: "en", label: "Expected moment of returning it to the main station" },
    { touch: true, lang: "en", label: "Expected moment of returning it to the main station" },
    { touch: false, lang: "de", label: "Voraussichtlicher Rückgabezeitpunkt an der Fahrradhauptstation" },
    { touch: true, lang: "de", label: "Voraussichtlicher Rückgabezeitpunkt an der Fahrradhauptstation" },
  ])
    test(`a form shows every day, time, label and message whole at each width of a tile (${lang}, ${touch ? "finger" : "mouse"})`, async () => {
      const said = { label, hint: label, required: true } as const;
      const block = {
        kind: "Form",
        id: "rent",
        title: "Rent a bike",
        fields: [
          { kind: "text", name: "note", ...said },
          { kind: "date", name: "day", ...said, max: "2028-08-20", value: "2028-08-20" },
          { kind: "datetime", name: "back", ...said, max: "2028-08-20T10:08:00Z", value: "2028-08-20T10:08:00Z" },
        ],
        submit: "Rent",
        then: { action: "bikes.action.rent" },
      } as const;
      answer = async (asked, write) => {
        for (const entry of asked)
          write({
            type: "widget",
            id: entry.id,
            key: entry.key,
            status: "ok",
            ms: 1,
            widget: {
              title: "Bikes",
              blocks: [],
              formId: "8a1f0d2e-6b9c-4d3a-9f1e-2c4b5a6d7e8f",
              view: { version: 1, blocks: [{ ...block, fields: [...block.fields] }] },
            },
          });
      };
      const { page, close } = await open(
        { width: 320, height: 844, touch },
        {
          lang,
          now: Date.parse("2026-12-09T08:00:00Z"),
          props: {
            ...baseProps,
            catalog: [{ ...catalog[0]!, sizes: ["small"], capability: true }],
            board: [{ ...board[0], size: "small" }],
            kept: [],
          },
        },
      );
      try {
        await answered(page, "spaces/today");
        const widget = tile(page, "spaces/today");
        // the widest days and times, and the field's own words about them
        const texts = lang === "de" ? ["28.08.2028", "28.08.2028", "20:08"] : ["08/28/2028", "08/28/2028", "10:08 PM"];
        const inputs = widget.locator("[data-kind='date'] input, [data-kind='datetime'] input");
        await inputs.first().waitFor();
        /** What stands around each input, on a page and in the shell of the phone apps, where all of it is larger. */
        const looks = () =>
          widget.evaluate((node) => {
            const look = (element: Element) => {
              const { color, fontSize, fontWeight, lineHeight } = getComputedStyle(element);
              return [color, fontSize, fontWeight, lineHeight].join(" ");
            };
            const read = () =>
              ["text", "date", "datetime"].map((kind) => {
                const field = node.querySelector(`[data-kind="${kind}"]`)!;
                const message =
                  field.querySelector(".k2b-field__error, .k2-field-message") ?? field.querySelector(".k2b-field__description")!;
                return {
                  label: look(field.querySelector("label, .k2-field-label")!),
                  message: look(message),
                  input: getComputedStyle(field.querySelector("input")!).fontSize,
                };
              });
            const clocks = () => look(node.querySelector(".cloud-blocks__form-clocks")!);
            const page = { fields: read(), clocks: clocks() };
            document.documentElement.setAttribute("data-k2b-mobile-shell", "");
            const height = (kind: string) =>
              node.querySelector(`[data-kind="${kind}"] :is(.k2-input, .k2b-input-frame, .k2b-text-input)`)!.getBoundingClientRect().height;
            // wide enough for a day and its calendar button on one line
            node.style.width = "400px";
            const shell = { fields: read(), clocks: clocks(), heights: ["text", "date", "datetime"].map(height) };
            node.style.width = "";
            document.documentElement.removeAttribute("data-k2b-mobile-shell");
            return { page, shell };
          });
        await settled(page);
        const hints = await looks();
        for (const { fields, clocks } of [hints.page, hints.shell]) {
          expect(fields).toEqual([fields[0]!, fields[0]!, fields[0]!]);
          // the line about a change of the clocks reads as a hint
          expect(clocks).toBe(fields[0]!.message);
        }
        expect(hints.shell.fields[0]!.message).not.toBe(hints.page.fields[0]!.message);
        // in the shell every field is as high as the text field
        expect(new Set(hints.shell.heights).size).toBe(1);
        for (const [index, text] of texts.entries()) {
          await inputs.nth(index).fill(text);
          await inputs.nth(index).press("Tab");
        }
        await widget.getByRole("button", { name: "Rent", exact: true }).click();
        await widget.locator(".k2-field-message[data-error]").nth(1).waitFor();
        await settled(page);
        await shoot(page, `dashboard-form-narrow-${lang}-${touch ? "finger" : "mouse"}`);
        const errors = await looks();
        for (const { fields } of [errors.page, errors.shell]) expect(fields).toEqual([fields[0]!, fields[0]!, fields[0]!]);
        const found = await widget.evaluate((node) => {
          const narrowest = node.getBoundingClientRect().width;
          const field = (kind: string) => node.querySelector<HTMLElement>(`[data-kind="${kind}"]`)!;
          const height = (element: Element) => Math.round(element.getBoundingClientRect().height);
          const cut: string[] = [];
          const beside: boolean[] = [];
          for (let width = narrowest; width < 680; width += 4) {
            node.style.width = `${width}px`;
            const say = (what: string) => cut.push(`${what} at ${Math.round(width)} px`);
            for (const input of node.querySelectorAll<HTMLInputElement>(".k2-input > input"))
              if (input.scrollWidth > input.clientWidth) say(`${input.value}: ${input.clientWidth} of ${input.scrollWidth} px`);
            for (const kind of ["date", "datetime"]) {
              const labels = [field("text").querySelector("label")!, field(kind).querySelector(".k2-field-label")!];
              if (height(labels[0]!) !== height(labels[1]!)) say(`the label of ${kind}: ${labels.map(height).join(" and ")} px high`);
              for (const part of field(kind).querySelectorAll<HTMLElement>(".k2-field-label, .k2-field-message, .k2-input, .k2-input-end"))
                if (
                  part.scrollWidth > part.clientWidth + 1 ||
                  part.getBoundingClientRect().right > field(kind).getBoundingClientRect().right + 0.5
                )
                  say(`${part.className} of ${kind}`);
            }
            const [day, time] = [...field("datetime").querySelectorAll(".k2-input")].map((part) => part.getBoundingClientRect().top);
            beside.push(day === time);
          }
          return { narrowest, cut, turns: beside.filter((now, at) => at > 0 && now !== beside[at - 1]).length };
        });
        expect(found.narrowest).toBeLessThan(150);
        expect(found.cut).toEqual([]);
        // below each other in a narrow place, beside each other in a wide one, and nothing in between
        expect(found.turns).toBe(1);
      } finally {
        answer = answerAll;
        await close();
      }
    }, 30_000);

  for (const { touch, lang } of [
    { touch: false, lang: "en" },
    { touch: true, lang: "en" },
    { touch: false, lang: "de" },
    { touch: true, lang: "de" },
  ])
    test(`a form with every kind of field breaks no word that has room (${lang}, ${touch ? "finger" : "mouse"})`, async () => {
      const options = [
        { value: "city", label: "City bike" },
        { value: "cargo", label: "Cargo bike with a box" },
      ];
      const said = { hint: "What the shop should know", required: true } as const;
      const block = {
        kind: "Form",
        id: "rent",
        title: "Rent a bike",
        fields: [
          { kind: "text", name: "text", label: "Your name", ...said },
          { kind: "markdown", name: "markdown", label: "Note for the shop", value: "Some **words**", ...said },
          { kind: "multiline", name: "multiline", label: "Where you go", value: "To the lake", ...said },
          { kind: "number", name: "from", label: "First day", unit: "km", ...said },
          { kind: "number", name: "to", label: "Second day", unit: "km", ...said },
          { kind: "choice", mode: "one", name: "one", label: "Kind of bike", options, ...said },
          { kind: "choice", mode: "many", name: "many", label: "Other bikes", options, ...said },
          { kind: "date", name: "day", label: "Rental day", ...said },
          { kind: "datetime", name: "back", label: "Back by", ...said },
        ],
        submit: "Rent",
        then: { action: "bikes.action.rent" },
      } as const;
      answer = async (asked, write) => {
        for (const entry of asked)
          write({
            type: "widget",
            id: entry.id,
            key: entry.key,
            status: "ok",
            ms: 1,
            widget: {
              title: "Bikes",
              blocks: [],
              formId: "8a1f0d2e-6b9c-4d3a-9f1e-2c4b5a6d7e8f",
              view: {
                version: 1,
                blocks: [
                  {
                    ...block,
                    fields: block.fields.map((field) =>
                      field.kind === "choice" ? { ...field, options: [...field.options] } : { ...field },
                    ),
                  },
                ],
              },
            },
          });
      };
      const { page, close } = await open(
        { width: 320, height: 844, touch },
        {
          lang,
          props: {
            ...baseProps,
            catalog: [{ ...catalog[0]!, sizes: ["small"], capability: true }],
            board: [{ ...board[0], size: "small" }],
            kept: [],
          },
        },
      );
      try {
        await answered(page, "spaces/today");
        const widget = tile(page, "spaces/today");
        await widget.locator("[data-kind='date'] input").waitFor();
        await widget.locator("[data-kind='markdown'] textarea").waitFor();
        await settled(page);
        /**
         * Each word of the form itself that stands on more than one line although it had room, with the width of the tile.
         * What a person writes is not read: Markdown breaks long words on its own, in a font of the machine.
         */
        const broken = () =>
          widget.evaluate((node) => {
            const form = node.querySelector("form")!;
            const whole = document.createElement("style");
            whole.textContent = "[data-whole] * { overflow-wrap: normal !important; }";
            document.head.append(whole);
            const lines = (range: Range) => new Set([...range.getClientRects()].map((line) => Math.round(line.top))).size;
            /** Kept whole, the word stays inside everything around it. */
            const hasRoom = (range: Range, text: Node) => {
              form.setAttribute("data-whole", "");
              const { right } = range.getBoundingClientRect();
              let fits = true;
              for (let around = text.parentElement!; around !== form; around = around.parentElement!)
                if (right > around.getBoundingClientRect().right + 0.5) fits = false;
              form.removeAttribute("data-whole");
              return fits;
            };
            const found = new Set<string>();
            let read = 0;
            const narrowest = node.getBoundingClientRect().width;
            // up to a width with two fields beside each other
            for (let width = narrowest; width < 480; width += 8) {
              node.style.width = `${width}px`;
              const texts = document.createTreeWalker(form, NodeFilter.SHOW_TEXT);
              for (let text = texts.nextNode(); text; text = texts.nextNode()) {
                if (text.parentElement!.closest("textarea, .k2b-markdown-editor__preview")) continue;
                const range = document.createRange();
                range.selectNodeContents(text);
                const oneLine = lines(range) < 2;
                for (const word of text.textContent!.matchAll(/[^\s-]+/g)) {
                  read += 1;
                  if (oneLine) continue;
                  range.setStart(text, word.index);
                  range.setEnd(text, word.index + word[0].length);
                  if (lines(range) > 1 && hasRoom(range, text)) found.add(`${word[0]} at ${Math.round(width)} px`);
                }
              }
            }
            node.style.width = "";
            whole.remove();
            return { found: [...found], read };
          });
        const hints = await broken();
        expect(hints.read).toBeGreaterThan(1_000);
        expect(hints.found).toEqual([]);
        await widget.getByRole("button", { name: "Rent", exact: true }).click();
        await widget.locator(".k2-field-message[data-error]").nth(1).waitFor();
        await settled(page);
        expect((await broken()).found).toEqual([]);
      } finally {
        answer = answerAll;
        await close();
      }
    }, 30_000);

  test("other settings end a widget's form: its entry is asked about, and a late answer never shows in the new view", async () => {
    // the widget is about the item its settings name; every answer issues a form of its own for it
    const issued = new Map<string, string>();
    let ready: Promise<void> | undefined;
    answer = async (asked, write) => {
      await ready;
      for (const entry of asked) {
        const item = String(entry.settings?.item ?? "first");
        const formId = crypto.randomUUID();
        issued.set(formId, item);
        write({
          type: "widget",
          id: entry.id,
          key: entry.key,
          status: "ok",
          ms: 1,
          widget: {
            title: "Today",
            blocks: [],
            formId,
            view: {
              version: 1,
              blocks: [
                {
                  kind: "Form",
                  id: "quick",
                  title: `Note for ${item}`,
                  fields: [{ kind: "text", name: "text", label: "Entry", required: true }],
                  submit: "Save",
                  then: { action: "spaces.action.note" },
                },
              ],
            },
          },
        });
      }
    };
    forms.length = 0;
    const { page, close } = await open(desktop, {
      props: {
        ...baseProps,
        catalog: [
          {
            ...catalog[0]!,
            capability: true,
            settings: {
              item: {
                kind: "choice",
                label: "Item",
                options: ["first", "second", "third"].map((value) => ({ label: value, value })),
                default: "first",
              },
            },
          },
        ],
        board: [{ ...board[0], settings: { item: "first" } }],
        kept: [],
      },
    });
    const widget = tile(page, "spaces/today");
    // by its place: a widget's content rests while the board is arranged
    const field = widget.locator('[data-field="text"] input');
    const choose = async (item: string) => {
      await widget.getByRole("button", { name: /^Settings: / }).click();
      const dialog = page.getByRole("dialog", { name: /^Customize / });
      await dialog.waitFor();
      await dialog.getByRole("radio", { name: item }).click();
      await dialog.getByRole("button", { name: "Apply" }).click();
      return dialog;
    };
    const question = page.locator("[data-k2-part='Dialog'][data-alert]", { hasText: "Discard your entry?" });
    try {
      await widget.getByText("Note for first").waitFor();
      await field.fill("Milk");
      await page.getByRole("button", { name: "Arrange dashboard" }).click();

      // keeping the entry keeps the settings as they were chosen, still open
      const dialog = await choose("second");
      await question.getByRole("button", { name: "Cancel" }).click();
      await question.waitFor({ state: "detached" });
      await dialog.waitFor();
      expect(await field.inputValue()).toBe("Milk");

      // discarding it takes the old form away before the new answer is there
      const slow = gate();
      ready = slow.opened;
      const asked = requests.count;
      await dialog.getByRole("button", { name: "Apply" }).click();
      await question.getByRole("button", { name: "Discard" }).click();
      await dialog.waitFor({ state: "detached" });
      expect((await requests.next(asked))[0]!.settings).toEqual({ item: "second" });
      expect(await widget.locator("form").count()).toBe(0);
      slow.open();
      await widget.getByText("Note for second").waitFor();
      expect(await field.inputValue()).toBe("");
      await page.getByRole("button", { name: "Done" }).first().click();
      await page.locator(".k2-board-tools").first().waitFor({ state: "detached" });

      // what is entered now belongs to the new settings; its answer arrives after they changed once more
      const running = gate();
      formAnswer = async () => {
        await running.opened;
        return { status: "done", summary: "Saved for second", view: { version: 1, blocks: [{ kind: "Text", text: "Second is saved" }] } };
      };
      await field.fill("Bread");
      await widget.getByRole("button", { name: "Save" }).click();
      await widget.getByText("Sending…").waitFor();
      await page.getByRole("button", { name: "Arrange dashboard" }).click();
      const again = await choose("third");
      await question.getByRole("button", { name: "Discard" }).click();
      await again.waitFor({ state: "detached" });
      await widget.getByText("Note for third").waitFor();
      running.open();
      await page.locator(".k2-toast", { hasText: "Saved for second" }).waitFor();
      expect(await widget.textContent()).toContain("Note for third");
      expect(await widget.textContent()).not.toContain("Second is saved");
      expect(forms.map(({ id, values }) => ({ item: issued.get(id), values }))).toEqual([{ item: "second", values: { text: "Bread" } }]);

      // an entry whose outcome stays unclear names what it was sent for, not what the widget is about by then
      await page.getByRole("button", { name: "Done" }).first().click();
      await page.locator(".k2-board-tools").first().waitFor({ state: "detached" });
      const lost = gate();
      formAnswer = async () => {
        await lost.opened;
        return { status: "unknown" };
      };
      await field.fill("Eggs");
      await widget.getByRole("button", { name: "Save" }).click();
      await widget.getByText("Sending…").waitFor();
      await page.getByRole("button", { name: "Arrange dashboard" }).click();
      const last = await choose("first");
      await question.getByRole("button", { name: "Discard" }).click();
      await last.waitFor({ state: "detached" });
      await widget.getByText("Note for first").waitFor();
      lost.open();
      const unclear = page.locator(".k2-toast", { hasText: "Check in the app whether your entry in" });
      await unclear.waitFor();
      expect(await unclear.textContent()).toContain("· third went through");
    } finally {
      answer = answerAll;
      formAnswer = () => ({ status: "failed" });
      await close();
    }
  }, 60_000);

  test("streams every widget into its tile in its size; a failing app says so in its tile and retries alone", async () => {
    for (const view of [desktop, phone]) {
      const retried = gate();
      let failedOnce = false;
      answer = async (asked, write) => {
        for (const entry of asked) {
          if (entry.key === "notebooks/recent" && !failedOnce) {
            failedOnce = true;
            write({ type: "widget", id: entry.id, key: entry.key, status: "timeout", ms: 5 });
            continue;
          }
          if (entry.key === "notebooks/recent") await retried.opened;
          write(ok(entry));
        }
      };
      const { page, close } = await open(view);
      try {
        for (const { id } of board.filter(({ id }) => id !== "notebooks/recent")) await answered(page, id);
        const failed = tile(page, "notebooks/recent").locator("[data-k2-part='Failed']");
        await failed.waitFor();
        expect(await failed.textContent()).toContain("Notebooks is not responding right now.");
        const before = await layout(page);
        const asked = requests.count;
        await tile(page, "notebooks/recent").getByRole("button", { name: "Retry" }).click();
        expect(await requests.next(asked)).toEqual([{ id: "notebooks/recent", key: "notebooks/recent", size: "medium" }]);
        retried.open();
        await answered(page, "notebooks/recent");
        // on a wide board every tile keeps its box through loading, failure and answer
        if (view === desktop) expect((await layout(page)).boxes).toEqual(before.boxes);
        expect((await layout(page)).overflow).toBeLessThanOrEqual(0);
      } finally {
        answer = answerAll;
        await close();
      }
    }
  }, 60_000);

  test("lays the board out in four columns at 1440 and in two on the phone, in reading order", async () => {
    for (const view of [desktop, phone]) {
      const { page, close } = await open(view);
      try {
        await allLoaded(page);
        const boxes = Object.fromEntries(
          (await layout(page)).boxes.map(([key, left, top, width, height]) => [key, { left, top, width, height }]),
        );
        const today = boxes["spaces/today"]!;
        const weather = boxes["weather/current"]!;
        const health = boxes["gateway/health"]!;
        const notes = boxes["notebooks/recent"]!;
        expect(weather.top).toBe(health.top);
        expect(weather.width).toBe(health.width);
        if (view === phone) {
          expect(today.width).toBe(notes.width);
          expect(weather.width).toBeLessThan(notes.width / 2);
          expect(notes.top).toBeGreaterThan(today.top);
        } else {
          expect(today.height).toBe(172 * 2 + 16);
          expect(notes.top).toBe(today.top);
          expect(notes.height).toBe(172);
        }
        expect((await layout(page)).overflow).toBeLessThanOrEqual(0);
      } finally {
        await close();
      }
    }
  }, 30_000);

  test("Anpassen moves no tile; the keyboard moves and removes, a size asks again, Done saves without a reload", async () => {
    for (const view of [desktop, phone]) {
      const { page, close } = await open(view);
      try {
        await allLoaded(page);
        await page.evaluate(() => Object.assign(window, { sameDocument: true }));
        const before = await layout(page);
        await page.getByRole("button", { name: "Arrange dashboard" }).click();
        await page.locator(".k2-board-tools").first().waitFor();
        // the button stands in the foot line, so pressing it scrolled the page down to it: compare from the top again
        await page.evaluate(() => {
          for (const element of document.querySelectorAll<HTMLElement>("*")) if (element.scrollTop > 0) element.scrollTop = 0;
        });
        await settled(page);
        expect((await layout(page)).boxes).toEqual(before.boxes);
        // widget content rests while the board is arranged
        expect(
          await tile(page, "spaces/today")
            .locator(".k2-board-body")
            .evaluate((body) => (body as HTMLElement).inert),
        ).toBeTrue();

        await tile(page, "spaces/today").focus();
        await page.keyboard.press("Space");
        await page.keyboard.press("ArrowRight");
        await page.keyboard.press("Space");
        expect((await layout(page)).order.slice(0, 2)).toEqual(["notebooks/recent:medium", "spaces/today:large"]);
        await tile(page, "notebooks/recent").getByRole("button", { name: "Move Recent notes back", exact: true }).click();
        expect((await layout(page)).order[0]).toBe("spaces/today:large");

        await tile(page, "quotes/quote").focus();
        await page.keyboard.press("Delete");
        expect((await layout(page)).order).not.toContain("quotes/quote:medium");
        await announced(page, "Quote of the hour removed");

        const asked = requests.count;
        await tile(page, "weather/current").getByRole("radio", { name: "Medium" }).click();
        await page.locator('[data-k2-board-tile="weather/current"][data-size="medium"]').waitFor();
        expect(await requests.next(asked)).toEqual([{ id: "weather/current", key: "weather/current", size: "medium" }]);

        await page.getByRole("button", { name: "Done" }).first().click();
        await page.locator(".k2-board-tools").first().waitFor({ state: "detached" });
        expect(saved.at(-1)).toEqual({
          shortcuts: baseProps.shortcuts,
          board: [
            { id: "spaces/today", key: "spaces/today", size: "large" },
            { id: "notebooks/recent", key: "notebooks/recent", size: "medium" },
            // A widget the page could not show keeps its place on the saved board.
            { id: "stopped/app", key: "stopped/app", size: "small" },
            { id: "weather/current", key: "weather/current", size: "medium" },
            { id: "gateway/health", key: "gateway/health", size: "small" },
          ],
        });
        expect(await page.evaluate(() => "sameDocument" in window)).toBeTrue();
        await announced(page, "Dashboard saved");
      } finally {
        await close();
      }
    }
  }, 60_000);

  test("a failed board save keeps the arrangement and retries once from its toast", async () => {
    const hold = gate();
    const { page, close } = await open(desktop);
    try {
      await allLoaded(page);
      await page.getByRole("button", { name: "Arrange dashboard" }).click();
      await tile(page, "quotes/quote").getByRole("button", { name: "Remove Quote of the hour" }).click();
      saveGate = hold.opened;
      saveStatus = 503;
      const count = saved.length;
      const done = page.getByRole("button", { name: "Done", exact: true }).first();
      await done.click();
      await page.locator("button[aria-busy=true]").first().waitFor();
      expect(saved.length).toBe(count + 1);
      hold.open();
      await page.getByText("Could not save the dashboard.", { exact: true }).waitFor();
      expect(await page.locator(".k2-board-tools").count()).toBeGreaterThan(0);
      expect((await layout(page)).order).not.toContain("quotes/quote:medium");
      saveStatus = 200;
      await page.getByRole("button", { name: "Try again" }).click();
      await page.locator(".k2-board-tools").first().waitFor({ state: "detached" });
      expect(saved.length).toBe(count + 2);
    } finally {
      hold.open();
      saveGate = undefined;
      saveStatus = 200;
      await close();
    }
  }, 30_000);

  test("a failed save followed by Cancel makes the toast retry send nothing", async () => {
    const { page, close } = await open(desktop);
    try {
      await allLoaded(page);
      await page.getByRole("button", { name: "Arrange dashboard" }).click();
      await tile(page, "quotes/quote").getByRole("button", { name: "Remove Quote of the hour" }).click();
      saveStatus = 503;
      const count = saved.length;
      await page.getByRole("button", { name: "Done", exact: true }).first().click();
      await page.getByText("Could not save the dashboard.", { exact: true }).waitFor();
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
      await page.getByRole("button", { name: "Try again" }).click();
      await page.getByRole("button", { name: "Arrange dashboard" }).waitFor();
      expect(saved.length).toBe(count + 1);
      expect((await layout(page)).order).toEqual(board.map(({ key, size }) => `${key}:${size}`));
      expect(await page.locator(".k2-board-tools").count()).toBe(0);
    } finally {
      saveStatus = 200;
      await close();
    }
  }, 30_000);

  test("Cancel restores the board and the shortcuts; Reset follows the default board again", async () => {
    const { page, close } = await open(desktop);
    try {
      await allLoaded(page);
      await page.getByRole("button", { name: "Arrange dashboard" }).click();
      await tile(page, "quotes/quote").getByRole("button", { name: "Remove Quote of the hour" }).click();
      await page.getByRole("button", { name: "Remove Handbook" }).click();
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
      expect((await layout(page)).order).toEqual(board.map(({ key, size }) => `${key}:${size}`));
      await page.getByRole("link", { name: "Handbook" }).waitFor();

      const count = saved.length;
      await page.getByRole("button", { name: "Arrange dashboard" }).click();
      await page.getByRole("button", { name: "Reset to the default board" }).click();
      await page.getByRole("button", { name: "Done" }).first().click();
      await page.locator(".k2-board-tools").first().waitFor({ state: "detached" });
      expect(saved.length).toBe(count + 1);
      expect(saved.at(-1)!.board).toBeNull();
    } finally {
      await close();
    }
  }, 30_000);

  test("the gallery suggests, lists all, adds in the chosen size at the end, and keeps a plain widget once only", async () => {
    const { page, close } = await open(desktop);
    try {
      await allLoaded(page);
      await page.getByRole("button", { name: "Arrange dashboard" }).click();
      await page.getByRole("button", { name: "Add widget" }).click();
      const dialog = page.getByRole("dialog", { name: "Add widget" });
      await dialog.waitFor();
      // on the board already: said, not offered again; a widget with settings can stand there twice
      await dialog.getByText("On the board").first().waitFor();
      expect(await dialog.getByRole("button", { name: "Add Recent notes" }).count()).toBe(0);
      expect(await dialog.getByRole("button", { name: "Add Today" }).count()).toBe(1);
      const venue = dialog.getByRole("button", { name: "Add Venue today" });
      await dialog.getByRole("radiogroup", { name: "Size for Venue today" }).getByRole("radio", { name: "Large" }).click();
      const asked = requests.count;
      await venue.click();
      await dialog.waitFor({ state: "detached" });
      expect((await layout(page)).order.at(-1)).toBe("venue/today:large");
      expect(await requests.next(asked)).toEqual([{ id: "venue/today", key: "venue/today", size: "large" }]);
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
    } finally {
      await close();
    }
  }, 30_000);

  test("Settings of a widget apply a choice, and the widget is asked again with it", async () => {
    const { page, close } = await open(desktop);
    try {
      await allLoaded(page);
      await page.getByRole("button", { name: "Arrange dashboard" }).click();
      await tile(page, "weather/current").getByRole("button", { name: "Settings: Weather" }).click();
      const dialog = page.getByRole("dialog", { name: "Customize Weather" });
      await dialog.waitFor();
      await dialog.getByRole("radio", { name: "Berlin" }).click();
      const asked = requests.count;
      await dialog.getByRole("button", { name: "Apply" }).click();
      expect(await requests.next(asked)).toEqual([
        { id: "weather/current", key: "weather/current", size: "small", settings: { place: "berlin" } },
      ]);
      // the tile names the entry with what was chosen
      await page.locator('[data-k2-board-tile="weather/current"][aria-label="Weather · Berlin, Weather"]').waitFor();
    } finally {
      await close();
    }
  }, 30_000);

  test("a link shortcut is added in its dialog and saved with the board", async () => {
    const { page, close } = await open(desktop);
    try {
      await allLoaded(page);
      await page.getByRole("button", { name: "Shortcut" }).click();
      const dialog = page.getByRole("dialog", { name: "Add shortcut" });
      await dialog.waitFor();
      await dialog.getByRole("textbox", { name: "Title" }).fill("Wiki");
      await dialog.getByRole("textbox", { name: "Address" }).fill("example.org/wiki");
      await dialog.getByRole("button", { name: /^Icon/ }).click();
      await page.getByRole("searchbox", { name: "Search" }).fill("book");
      await page.getByRole("gridcell", { name: "Book", exact: true }).click();
      await dialog.getByRole("button", { name: "Icon Book" }).waitFor();
      await dialog.getByRole("button", { name: "Add", exact: true }).click();
      await dialog.waitFor({ state: "detached" });
      await page.getByRole("button", { name: "Done" }).first().click();
      await page.locator(".k2-board-tools").first().waitFor({ state: "detached" });
      expect(saved.at(-1)!.shortcuts.at(-1)).toMatchObject({
        kind: "link",
        title: "Wiki",
        href: "https://example.org/wiki",
        icon: "ti ti-book",
      });
    } finally {
      await close();
    }
  }, 30_000);

  const shortcutApps: DashboardAppSummary[] = [
    { id: "spaces", name: "Spaces", icon: "ti ti-layout-kanban", href: "/app/spaces", description: "Plan work" },
    { id: "files", name: "Files", icon: "ti ti-folders", href: "/app/files", description: "Keep files" },
  ];
  for (const view of [desktop, phone])
    test(`at ${view.width} px a shortcut leads to an app or a website, and nothing moves while a person chooses and types`, async () => {
      const { page, close } = await open(view, { props: { ...baseProps, apps: shortcutApps } });
      try {
        await allLoaded(page);
        const start = page.getByRole("button", { name: "Shortcut" });
        await start.click();
        const dialog = page.getByRole("dialog", { name: "Add shortcut" });
        await dialog.waitFor();
        const app = dialog.getByRole("radio", { name: "To an app" });
        const website = dialog.getByRole("radio", { name: "To a website" });
        const title = dialog.getByRole("textbox", { name: "Title" });
        const address = dialog.getByRole("textbox", { name: "Address" });
        const add = dialog.getByRole("button", { name: "Add", exact: true });
        expect(await app.isChecked()).toBe(true);
        // the first focus is the question's
        expect(await app.evaluate((input) => input === document.activeElement)).toBe(true);
        expect(await title.count()).toBe(0);
        const before = await dialogPlaces(dialog);
        await shoot(page, `shortcut-app-${view.width}`);
        await page.keyboard.press("ArrowRight");
        expect(await website.isChecked()).toBe(true);
        expect(await dialogPlaces(dialog)).toEqual(before);
        expect(await add.isDisabled()).toBe(true);
        await title.fill("Wiki");
        await address.fill("ftp://example.org");
        // the hint's words turn into the error's, at the field and in the hint's place
        await dialog.getByRole("alert").getByText("Use a web address").waitFor();
        expect(await dialogPlaces(dialog)).toEqual(before);
        expect(await add.isDisabled()).toBe(true);
        await shoot(page, `shortcut-error-${view.width}`);
        // the other kind and back: nothing typed is lost
        await app.check();
        expect(await dialogPlaces(dialog)).toEqual(before);
        await website.check();
        expect([await title.inputValue(), await address.inputValue()]).toEqual(["Wiki", "ftp://example.org"]);
        await address.fill("example.org/wiki");
        expect(await dialogPlaces(dialog)).toEqual(before);
        await shoot(page, `shortcut-website-${view.width}`);
        expect(await inSmallWindow(dialog)).toEqual({ buttons: true, end: true });
        // Cancel and Escape close it, and what was typed is there again
        await dialog.getByRole("button", { name: "Cancel" }).click();
        await dialog.waitFor({ state: "detached" });
        await start.click();
        await dialog.waitFor();
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "detached" });
        await start.click();
        await dialog.waitFor();
        expect([await title.inputValue(), await address.inputValue()]).toEqual(["Wiki", "example.org/wiki"]);
        await add.click();
        await dialog.waitFor({ state: "detached" });
        await start.click();
        await app.check();
        await dialog.getByRole("combobox", { name: "App" }).click();
        await page.getByRole("option", { name: "Files", exact: true }).click();
        await add.click();
        await dialog.waitFor({ state: "detached" });
        await page.getByRole("button", { name: "Done" }).first().click();
        await page.locator(".k2-board-tools").first().waitFor({ state: "detached" });
        // what is saved is what the dialog saved before it had cards
        const id = expect.any(String);
        expect(saved.at(-1)!.shortcuts.slice(-2)).toEqual([
          { id, kind: "link", title: "Wiki", href: "https://example.org/wiki", icon: "ti ti-link" },
          { id, kind: "app", appId: "files" },
        ]);
      } finally {
        await close();
      }
    }, 60_000);

  test("what the server render answered is not asked again", async () => {
    const { page, close } = await open(desktop, {
      props: {
        ...baseProps,
        answered: {
          "spaces/today": ok({ id: "spaces/today", key: "spaces/today", size: "large" }) as Extract<WidgetStreamLine, { type: "widget" }>,
        },
      },
    });
    try {
      const asked = await requests.next(requests.count - 1);
      expect(asked.map((entry) => entry.id)).not.toContain("spaces/today");
      await allLoaded(page);
    } finally {
      await close();
    }
  }, 30_000);

  test("an empty board offers the gallery in its room, with the sizes as a quiet segmented control", async () => {
    for (const view of [desktop, phone]) {
      const { page, close } = await open(view, { props: { ...baseProps, board: [], kept: [] } });
      try {
        await page.locator(".k2-board-empty").getByRole("button", { name: "Add widget" }).click();
        const sizes = page.getByRole("dialog", { name: "Add widget" }).getByRole("radiogroup").first();
        await sizes.waitFor();
        await settled(page);
        expect(await offLook(sizes.getByRole("radio"))).toEqual([]);
        // as high as the button beside it and in one line with it, so it covers no words of its row
        const [track, add] = await sizes.evaluate((element) =>
          [element, element.nextElementSibling!]
            .map((part) => part.getBoundingClientRect())
            .map((box) => [box.height, box.top + box.height / 2]),
        );
        expect(track![0]).toBe(add![0]!);
        expect(Math.abs(track![1]! - add![1]!)).toBeLessThanOrEqual(1);
        // a finger still gets 44 px in height
        if (view.touch) {
          const short = (await missedByFinger(sizes.getByRole("radio"))).filter((miss) => !/up 21\.5, down 21\.5/.test(miss));
          expect(short).toEqual([]);
        }
      } finally {
        await close();
      }
    }
  }, 30_000);

  test("speaks German", async () => {
    const { page, close } = await open(phone, { lang: "de" });
    try {
      await allLoaded(page);
      await page.getByRole("button", { name: "Dashboard anpassen" }).click();
      await tile(page, "weather/current").getByRole("radio", { name: "Mittel" }).waitFor();
      await tile(page, "weather/current").getByRole("button", { name: "Einstellen: Weather" }).waitFor();
      // on the phone Fertig floats as the main action; the head keeps the quieter deeds
      await page.getByRole("button", { name: "Fertig" }).first().waitFor();
      await page.getByRole("button", { name: "Abbrechen", exact: true }).click();
      await page.locator(".k2-board-tools").first().waitFor({ state: "detached" });
    } finally {
      await close();
    }
  }, 30_000);
});
