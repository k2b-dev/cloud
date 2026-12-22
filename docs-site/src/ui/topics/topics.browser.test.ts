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
  // The live reload stream and frames below the fold may stay active. Each test waits for the UI it exercises.
  await page.goto(`${origin}${path}`, { waitUntil: "domcontentloaded" });
  return { page, errors };
};

describe("recipe route", () => {
  for (const name of recipeNames)
    for (const state of ["", ...Object.keys(recipeStates(name))])
      test(`${name}${state ? ` · ${state}` : ""} hydrates and stands ready`, async () => {
        const { page, errors } = await open(`/en/ui/v2/recipe/${name}${state ? `?state=${state}` : ""}`);
        try {
          await page.waitForSelector("main.ui-v2-recipe[data-recipe='ready']", { timeout: 10_000 });
          expect(await page.locator("main, [role=main]").count()).toBe(1);
          expect(await page.locator("[data-k2-workspace]").count()).toBe(1);
          if (name === "dialogs" && (state === "undo" || state === "error")) {
            const action = state === "undo" ? "Rückgängig" : "Schließen";
            await page.locator(".k2-toast").getByRole("button", { name: action }).waitFor();
          }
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

describe("screen directory", () => {
  test("every screen has a live inline preview and no other screen loads with it", async () => {
    const { page, errors } = await open("/en/ui/v2/screens");
    try {
      const links = await page
        .locator(".ui-screen-links a[id]")
        .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("href") ?? ""));
      expect(links.sort()).toEqual(recipeNames.map((name) => `/en/ui/v2/screens/${name}`).sort());
      expect(await page.locator("iframe, .ui-example").count()).toBe(0);
      for (const href of links) {
        await page.goto(`${origin}${href}`);
        await page.locator(".ui-example[data-measured] .ui-example__live [data-k2-workspace]").waitFor({ timeout: 10_000 });
        expect(await page.locator(".ui-example").count(), href).toBe(1);
        expect(await page.locator("iframe").count(), href).toBe(0);
        if (href.endsWith("/files")) {
          expect(await page.locator(".ui-example__live").innerText()).toContain("Person ist Felix Thal oder Mira Solberg");
        }
        expect(errors, href).toEqual([]);
      }
    } finally {
      await page.close();
    }
  }, 120_000);

  test("a shared fragment opens just its recipe, with live controls and a standalone link", async () => {
    const { page, errors } = await open("/en/ui/v2/screens#table");
    try {
      await page.waitForURL("**/en/ui/v2/screens/table");
      await page.locator("figure.ui-example#table[data-measured]").waitFor();
      expect(await page.locator("figure.ui-example").count()).toBe(1);
      expect(await page.locator("iframe").count()).toBe(0);
      expect(await page.locator(".ui-example__live [data-k2-workspace]").count()).toBe(1);
      expect(await page.locator(".ui-preview__open").getAttribute("href")).toBe("/en/ui/v2/recipe/table");
      const states = page.getByRole("button", { name: /^State / });
      await states.click();
      await page.getByRole("menuitemradio", { name: "Paying", exact: true }).click();
      await page.frameLocator(".ui-example iframe").getByRole("dialog").waitFor();
      expect(await page.locator(".ui-example iframe").count()).toBe(1);
      await states.click();
      await page.getByRole("menuitemradio", { name: "Rows", exact: true }).click();
      expect(await page.locator(".ui-example iframe").count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);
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
      const bar = await box(".ui-preview__bar");
      const below = await page.locator("figure.ui-example#list-detail").boundingBox();

      // Only Preview and Code switch views. State chooses one example and the device changes its width.
      const tabs = example.getByRole("navigation", { name: /preview or code/ });
      expect(await tabs.getByRole("button", { name: "Preview" }).getAttribute("aria-current")).toBe("page");
      expect(await example.getByRole("button", { name: /^State / }).count()).toBe(1);
      expect(await example.getByRole("radiogroup", { name: "Preview device" }).count()).toBe(1);

      // The page and all its examples share one document until a specific viewport is requested.
      expect(await page.locator("iframe").count()).toBe(0);
      expect(await example.getByRole("radio", { name: "Browser" }).getAttribute("aria-checked")).toBe("true");
      await example.getByRole("button", { name: /^State / }).click();
      await page.getByRole("menuitemradio", { name: "Empty" }).click();
      const inside = example.locator(".ui-example__live");
      expect(await example.locator(".ui-preview__open").getAttribute("href")).toBe("/en/ui/v2/recipe/table?state=empty");
      await settled(page);
      expect(await inside.locator("[data-k2-part='Empty']").count()).toBe(1);
      expect(await box(".ui-example__stage")).toEqual(view);
      expect(await page.locator("figure.ui-example#list-detail").boundingBox()).toEqual(below);

      // the width and scale stand in the meta line under the frame, never over the screen
      const scale = await box(".ui-example__scale");
      expect((scale?.y ?? 0) >= (view?.y ?? 0) + (view?.height ?? 0)).toBe(true);

      // the code: the whole recipe in the same place and size as the screen; the toolbar keeps its height
      await tabs.getByRole("button", { name: "Code" }).click();
      await example.locator(".ui-preview__code").waitFor();
      await settled(page);
      expect(await tabs.getByRole("button", { name: "Code" }).getAttribute("aria-current")).toBe("page");
      expect(await example.locator(".ui-example__stage").isHidden()).toBe(true);
      expect(await example.locator(".ui-preview__code").innerText()).toContain("export const states");
      expect(await box(".ui-preview__code")).toEqual(view);
      expect(await box(".ui-preview__bar")).toEqual(bar);
      expect(await page.locator("figure.ui-example#list-detail").boundingBox()).toEqual(below);

      // back to the screen, then the width: 390 stands 1:1 as a phone
      await tabs.getByRole("button", { name: "Preview" }).click();
      await example.getByRole("radio", { name: "Smartphone" }).click();
      await page.locator("figure.ui-example#table[data-phone]").waitFor();
      await settled(page);
      const frame = example.locator("iframe");
      expect(await frame.getAttribute("src")).toBe("/en/ui/v2/recipe/table?state=empty");
      expect(Math.round((await frame.boundingBox())?.width ?? 0)).toBe(390);
      // The stage has no width on the Code tab. A resize there must apply when Preview reopens.
      await tabs.getByRole("button", { name: "Code" }).click();
      await page.setViewportSize({ width: 360, height: 840 });
      await tabs.getByRole("button", { name: "Preview" }).click();
      await settled(page);
      const narrow = await box(".ui-example__stage");
      const scaled = await frame.boundingBox();
      expect(scaled?.width).toBeLessThan(390);
      expect(Math.round(scaled!.width)).toBe(Math.round(narrow!.width));
      await example.getByRole("radio", { name: "Browser" }).click();
      expect(await frame.count()).toBe(0);
      expect(await inside.locator("[data-k2-part='Empty']").count()).toBe(1);
      expect(await example.locator(".ui-example__scale").textContent()).toContain(`${Math.round(narrow!.width)} px`);

      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("a phone page fits the live workspace in the column", async () => {
    const { page, errors } = await open("/en/ui/v2/lists-and-tables", 390);
    try {
      const example = page.locator("figure.ui-example#table");
      await page.locator("figure.ui-example#table[data-measured]").waitFor();
      await settled(page);
      expect(await example.getByRole("radio", { name: "Browser" }).getAttribute("aria-checked")).toBe("true");
      const frame = await example.locator(".ui-example__live").boundingBox();
      expect(frame?.width).toBeGreaterThan(240);
      const figure = await example.boundingBox();
      expect((frame?.width ?? 0) <= (figure?.width ?? 0) + 1).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);
});

describe("Example switches", () => {
  for (const width of [1440, 390, 320])
    test(`one frame and a single state menu keep the article example clear at ${width} px`, async () => {
      const { page, errors } = await open("/en/ui/v2/screens/article-table", width);
      try {
        const panel = page.locator("figure.ui-example[data-measured] .ui-preview");
        await panel.waitFor();
        await settled(page);
        const bar = panel.locator(".ui-preview__bar");
        expect(await bar.getByRole("navigation").count()).toBe(1);
        expect(await bar.getByRole("radiogroup").count()).toBe(1);
        expect(await bar.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
        const device = bar.getByRole("radio", { checked: true });
        expect(await device.evaluate((el) => getComputedStyle(el).borderBottomWidth)).toBe("0px");
        const state = bar.getByRole("button", { name: /^State / });
        expect(await bar.getByText("State", { exact: true }).count()).toBe(0);
        const choice = (await state.boundingBox())!;
        const controls = (await bar.boundingBox())!;
        expect(choice.x + choice.width / 2).toBeGreaterThan(controls.x + controls.width / 2);
        if (width === 1440) {
          const actions = (await bar.locator(".ui-preview__actions").boundingBox())!;
          expect(actions.x - choice.x - choice.width).toBeGreaterThanOrEqual(16);
        }
        await state.press("Enter");
        const menu = page.getByRole("menu");
        await menu.getByRole("menuitemradio", { name: "Page error" }).waitFor();
        await menu.getByRole("menuitemradio", { name: "Selected", exact: true }).click();
        expect(await state.innerText()).toBe("Selected");
        expect(await panel.locator(".ui-preview__open").getAttribute("href")).toBe("/en/ui/v2/recipe/article-table?state=selected");
        await state.press("Enter");
        await menu.getByRole("menuitemradio", { name: "Selected", checked: true }).waitFor();
        await page.keyboard.press("Escape");
        expect(await state.evaluate((el) => el === document.activeElement)).toBe(true);
        expect(await state.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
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
    const opened = (html: string) => /<details class="group" open>\s*<summary[^>]*>\s*Existing/.test(html);
    expect(opened(v2)).toBe(false);
    expect(v2).toContain("Existing");
    expect(opened(v1)).toBe(true);
    expect(v1).toContain("New screens use <code>@k2b/ui/v2</code>");
  });
});
