import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { launchBrowser, pageErrors, settled } from "../../../../packages/ui/test/browser";
import { registerSsrTestPlugin } from "../../../../packages/ui/test/ssr-test-plugin";

// The UI topic pages in a browser, from the real server: every recipe and each of its states stands live on its own
// route, and the Example on topic 2 switches state, width and code without moving the page.
type Browser = Awaited<ReturnType<typeof launchBrowser>>;
type Page = Awaited<ReturnType<Browser["newPage"]>>;

registerSsrTestPlugin(await import("../../ssr"));
// `CLOUD_DOCS_DEMO_SHOTS=<dir>` saves light pictures of the demo screens whose head scrolls away, at their top and scrolled.
const shots = process.env.CLOUD_DOCS_DEMO_SHOTS;
await (await import("../../build-assets")).buildAssets();
const { recipeNames, recipeStates } = await import("./recipes");
const { default: app } = await import("../../server");

let browser: Browser | undefined;
let server: ReturnType<typeof Bun.serve> | undefined;
let origin: string;
beforeAll(async () => {
  browser = await launchBrowser();
  server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => app.fetch(request) });
  origin = `http://127.0.0.1:${server.port}`;
}, 120_000);
afterAll(async () => {
  try {
    await browser?.close();
  } finally {
    server?.stop(true);
  }
});

const open = async (path: string, width = 1440) => {
  const page: Page = await browser!.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
  const errors = pageErrors(page);
  await page.goto(`${origin}${path}`, { waitUntil: "networkidle" });
  return { page, errors };
};

describe("recipe route", () => {
  for (const name of recipeNames)
    for (const state of ["", ...Object.keys(recipeStates(name))])
      test(`${name}${state ? ` · ${state}` : ""} hydrates and stands ready`, async () => {
        const { page, errors } = await open(`/en/ui/v2/recipe/${name}${state ? `?state=${state}` : ""}`);
        try {
          await page.waitForSelector(".ui-v2-recipe[data-recipe='ready']", { timeout: 10_000 });
          expect(await page.locator("[data-k2-workspace]").count()).toBe(1);
          expect(errors).toEqual([]);
        } finally {
          await page.close();
        }
      }, 30_000);

  test("a recipe speaks the language of its sample text, also in the library's own words", async () => {
    const { page, errors } = await open("/en/ui/v2/recipe/table?state=failed");
    try {
      await page.waitForSelector(".ui-v2-recipe[data-recipe='ready']");
      expect(await page.getAttribute("html", "lang")).toBe("de");
      expect(await page.getByRole("button", { name: "Erneut versuchen" }).count()).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);

  test("a demo screen speaks German like its data, its filters included", async () => {
    const { page, errors } = await open("/en/ui/v2/screen/articles?status=received,verified");
    try {
      await page.getByRole("group", { name: "Filter" }).first().waitFor();
      await settled(page);
      expect(await page.getAttribute("html", "lang")).toBe("de");
      expect(await page.getByRole("button", { name: /^Filter Status entfernen$/ }).count()).toBeGreaterThan(0);
      expect(await page.getByRole("button", { name: /^Remove filter/ }).count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);

  test("an unknown recipe or state is not found", async () => {
    expect((await fetch(`${origin}/en/ui/v2/recipe/nothing`)).status).toBe(404);
    expect((await fetch(`${origin}/en/ui/v2/recipe/table?state=nothing`)).status).toBe(404);
    for (const name of ["__proto__", "constructor", "toString"]) {
      expect((await fetch(`${origin}/en/ui/v2/recipe/table?state=${name}`)).status).toBe(404);
      expect((await fetch(`${origin}/en/ui/v2/recipe/${name}`)).status).toBe(404);
      expect((await fetch(`${origin}/en/ui/v2/screen/${name}`)).status).toBe(404);
    }
  });
});

describe("Example on Lists and tables", () => {
  test("switches state, code and width, and its view never moves the page", async () => {
    const { page, errors } = await open("/en/ui/v2/lists-and-tables");
    try {
      const example = page.locator("figure.ui-example#table");
      await page.locator("figure.ui-example#table[data-measured]").waitFor();
      // Introductory text can put the switches below the fold. Measure after bringing them into view,
      // so the first click does not include Playwright's own scroll to the target.
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      await example.evaluate((node) => node.scrollIntoView({ block: "center", behavior: "instant" }));
      await settled(page);
      const box = (selector: string) => example.locator(selector).boundingBox();
      const view = await box(".ui-example__stage");
      const bar = await box(".ui-example__bar");
      const below = await page.locator("figure.ui-example#list-detail").boundingBox();

      // Preview and Code are v2 Tabs (they switch views), named as one group; the values are segmented controls
      const tabs = example.getByRole("navigation", { name: /preview or code/ });
      expect(await tabs.getByRole("button", { name: "Preview" }).getAttribute("aria-current")).toBe("page");
      expect(await example.getByRole("radiogroup", { name: "State" }).count()).toBe(1);
      expect(await example.getByRole("radiogroup", { name: "Width" }).count()).toBe(1);

      // the state: the frame loads the recipe's state, and nothing moves
      await example.getByRole("radio", { name: "Empty" }).click();
      const frame = example.locator("iframe");
      expect(await frame.getAttribute("src")).toBe("/en/ui/v2/recipe/table?state=empty");
      const inside = page.frameLocator("figure.ui-example#table iframe");
      await inside.locator(".ui-v2-recipe[data-recipe='ready']").waitFor();
      await settled(page);
      expect(await inside.locator("[data-k2-part='Empty']").count()).toBe(1);
      expect(await box(".ui-example__stage")).toEqual(view);
      expect(await page.locator("figure.ui-example#list-detail").boundingBox()).toEqual(below);

      // the width and scale stand in the meta line under the frame, never over the screen
      const scale = await box(".ui-example__scale");
      expect((scale?.y ?? 0) >= (view?.y ?? 0) + (view?.height ?? 0)).toBe(true);

      // the code: the whole recipe in the same place and size as the screen; the toolbar keeps its height
      await tabs.getByRole("button", { name: "Code" }).click();
      await example.locator(".ui-example__code").waitFor();
      await settled(page);
      expect(await tabs.getByRole("button", { name: "Code" }).getAttribute("aria-current")).toBe("page");
      expect(await example.locator(".ui-example__stage").isHidden()).toBe(true);
      expect(await example.locator(".ui-example__code").innerText()).toContain("export const states");
      expect(await box(".ui-example__code")).toEqual(view);
      expect(await box(".ui-example__bar")).toEqual(bar);
      expect(await page.locator("figure.ui-example#list-detail").boundingBox()).toEqual(below);

      // back to the screen, then the width: 390 stands 1:1 as a phone
      await tabs.getByRole("button", { name: "Preview" }).click();
      await example.getByRole("radio", { name: "390" }).click();
      await page.locator("figure.ui-example#table[data-phone]").waitFor();
      await settled(page);
      expect(Math.round((await frame.boundingBox())?.width ?? 0)).toBe(390);

      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("a phone page shows the phone width from the start", async () => {
    const { page, errors } = await open("/en/ui/v2/lists-and-tables", 390);
    try {
      const example = page.locator("figure.ui-example#table");
      await page.locator("figure.ui-example#table[data-measured]").waitFor();
      await settled(page);
      expect(await example.getByRole("radio", { name: "390" }).getAttribute("aria-checked")).toBe("true");
      const frame = await example.locator("iframe").boundingBox();
      const figure = await example.boundingBox();
      expect((frame?.width ?? 0) <= (figure?.width ?? 0) + 1).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);
});

describe("Example switches", () => {
  for (const width of [1440, 390])
    test(`every segment keeps its words whole and off the group's edge at ${width} px`, async () => {
      // Dialogs and overlays has the longest state names ("Members", "Confirm")
      const { page, errors } = await open("/en/ui/v2/dialogs-and-overlays", width);
      try {
        await page.locator("figure.ui-example[data-measured]").first().waitFor();
        await settled(page);
        const cramped = await page.evaluate(() =>
          [...document.querySelectorAll<HTMLElement>(".ui-example__bar .k2b-segmented-control")].flatMap((group) => {
            const edge = group.getBoundingClientRect();
            return [...group.querySelectorAll<HTMLElement>(".k2b-segmented-control__option")]
              .filter((option) => {
                const box = option.getBoundingClientRect();
                const visible = box.left >= edge.left && box.right <= edge.right;
                return visible && (option.scrollWidth > option.clientWidth || box.left - edge.left < 2 || edge.right - box.right < 2);
              })
              .map((option) => option.textContent?.trim());
          }),
        );
        expect(cramped).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 30_000);
});

// A demo screen renders on the server, as a Cloud page does, and its frame brings what needs the browser: here the watch
// of a record's head that scrolls away. On the phone the record scrolls as one and its head goes whole; no line comes
// (`Pane headScrolls`), and with no way back to carry them, its deeds go with the head.
describe("demo screens", () => {
  for (const name of ["account-record", "group-record"])
    test(`${name}: the server's workspace comes alive, and on the phone its head scrolls away`, async () => {
      const { page, errors } = await open(`/en/ui/v2/screen/${name}`, 390);
      try {
        const pane = page.locator(".k2-pane[data-head-scrolls]");
        await settled(page);
        if (shots) await page.screenshot({ path: join(shots, `${name}-top-390.png`) });
        // the page came alive: its pane watches its head
        await page.locator(".k2-pane[data-head-scrolls][data-head-watched]").waitFor({ state: "attached", timeout: 10_000 });
        const look = () =>
          pane.evaluate((element) => {
            const column = element.querySelector(":scope > .k2-scroll")!.getBoundingClientRect();
            // a deed of the record (in its head or its line) that stands in sight below the column's edge
            const inSight = [...element.querySelectorAll<HTMLElement>(":is(.k2-ohead, .k2-ohead-line) .k2-btn")].filter((deed) => {
              const box = deed.getBoundingClientRect();
              return deed.checkVisibility({ visibilityProperty: true }) && box.bottom > column.top && box.top < innerHeight;
            }).length;
            return {
              gone: element.querySelector(".k2-ohead")!.getBoundingClientRect().bottom <= column.top + 1,
              // on the phone the pane never turns to a line
              rolled: element.hasAttribute("data-head-rolled"),
              inSight,
            };
          });
        // at the top the head stands with its deeds
        const top = await look();
        expect({ gone: top.gone, rolled: top.rolled, deeds: top.inSight > 0 }).toEqual({ gone: false, rolled: false, deeds: true });
        await pane.locator(":scope > .k2-scroll").evaluate((column) => column.scrollTo(0, column.scrollHeight));
        await settled(page);
        if (shots) await page.screenshot({ path: join(shots, `${name}-scrolled-390.png`) });
        expect(await look()).toEqual({ gone: true, rolled: false, inSight: 0 });
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 30_000);
});

describe("navigation", () => {
  test("v1 is folded on a v2 page and open on a v1 page", async () => {
    const v2 = await (await fetch(`${origin}/en/ui/v2/lists-and-tables`)).text();
    const v1 = await (await fetch(`${origin}/en/ui/layout/workspace`)).text();
    const opened = (html: string) => /<details class="group" open>\s*<summary[^>]*>\s*v1 \(existing\)/.test(html);
    expect(opened(v2)).toBe(false);
    expect(v2).toContain("v1 (existing)");
    expect(opened(v1)).toBe(true);
    expect(v1).toContain("New screens use <code>@k2b/ui/v2</code>");
  });
});
