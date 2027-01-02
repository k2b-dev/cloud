import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { launchBrowser, pageErrors, settled } from "../../../../../../packages/ui/test/browser";
import { registerSsrTestPlugin } from "../../../../../../packages/ui/test/ssr-test-plugin";
import pwa from "../../../assets/pwa/catalog.json" with { type: "json" };
import { showcaseMounted } from "./preview.browser-fixture";

// The UI showcase from the real server, as in the approved mockup: the overview with its search, the Chart page with its
// stage and code, the frame of every UI page ("On this page", breadcrumb), its navigation, the phone and dark.
type Browser = Awaited<ReturnType<typeof launchBrowser>>;
type Page = Awaited<ReturnType<Browser["newPage"]>>;

registerSsrTestPlugin(await import("../../ssr"));
// `CLOUD_DOCS_SHOWCASE_SHOTS=<dir>` (relative to the repository root) saves the pictures for the comparison with the mockup.
const shots = process.env.CLOUD_DOCS_SHOWCASE_SHOTS;
await (await import("../../build-assets")).buildAssets();
const { topics } = await import("../topics/topics");
const { chartLinks, collections } = await import("./collections");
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

const open = async (path: string, width = 1440, theme: "light" | "dark" = "light") => {
  const page: Page = await browser!.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
  if (theme === "dark") await page.context().addCookies([{ name: "cloud_docs_theme", value: theme, url: origin }]);
  const errors = pageErrors(page);
  // The development reload stream is not under test, and WebKit reports it as an error when a link leaves the page early.
  await page.addInitScript(() => Object.defineProperty(window, "__ssr_reload", { value: true }));
  // A topic draws its dialogs in small windows that load when they come into view. Until then the network never counts as idle.
  const topic = topics.some(({ href }) => href === path);
  await page.goto(`${origin}${path}`, { waitUntil: topic ? "load" : "networkidle" });
  await page.waitForFunction(showcaseMounted);
  await settled(page);
  return { page, errors };
};
const html = async (path: string) => (await fetch(`${origin}${path}`)).text();
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

describe("overview", () => {
  test("shows the search, the featured chart, a tile per topic and the whole screens, each in On this page", async () => {
    const { page, errors } = await open("/en/ui");
    try {
      expect(await page.locator(".fibel-topbar nav a").evaluateAll((links) => links.map((link) => link.getAttribute("href")))).toEqual([
        "/en/apps",
        "/en/code",
        "/en/docs",
        "/en/ui",
      ]);
      expect(await page.locator(".ui-show h1").innerText()).toBe("UI showcase");
      expect(await page.locator(".ui-show__crumbs").innerText()).toMatch(/UI\s*\/\s*Overview/);
      expect(await page.locator(".ui-show__hero").getAttribute("href")).toBe("/en/ui/charts");
      expect(await page.locator(".ui-show__hero svg").count()).toBeGreaterThan(0);
      const tiles = page.locator(".ui-show__tile");
      expect(await tiles.evaluateAll((links) => links.map((link) => link.getAttribute("href")))).toEqual(topics.map((topic) => topic.href));
      const outline = page.locator(".ui-show__aside .fibel-outline a");
      expect(await outline.allInnerTexts()).toEqual(["Charts", "Browse by topic", "PWA", "Examples"]);
      await page.locator(".ui-show__aside").waitFor({ state: "visible" });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("the outline ends at the window edge and the page shares the reader's face", async () => {
    for (const path of ["/en/ui", "/en/ui/v2/lists-and-tables", "/en/docs/build/define-app"]) {
      const { page, errors } = await open(path);
      try {
        for (const width of [1440, 2560]) {
          await page.setViewportSize({ width, height: 900 });
          await settled(page);
          const outline = page.locator(".fibel-outline:visible");
          const gap = await outline.evaluate((el) => document.documentElement.clientWidth - el.getBoundingClientRect().right);
          expect(gap).toBeLessThanOrEqual(64);
          expect(gap).toBeGreaterThanOrEqual(0);
          const face = (selector: string) =>
            page
              .locator(selector)
              .first()
              .evaluate((el) => getComputedStyle(el).fontFamily);
          expect(await face("main h1")).toBe(await face("[data-sidebar] a"));
        }
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }
  }, 60_000);

  test("every page preloads the first part of the icon font, and its styles name each part as a file", async () => {
    for (const path of ["/", "/en/apps", "/en/docs/build/define-app", "/en/ui", "/en/ui/v2/forms-and-input/code-input"]) {
      const html = await (await fetch(origin + path)).text();
      const [href, ...more] = [...html.matchAll(/<link rel="preload" href="([^"]*\/tabler-icons-[^"]*)"/g)].map((match) => match[1]!);
      expect(href, path).toBeDefined();
      expect(more, path).toEqual([]);
      expect((await fetch(origin + href)).status).toBe(200);
      const sheet = html.match(/href="([^"]*\/generated\/(?:tabler|cloud-ui)\.css)"/)?.[1];
      const styles = await (await fetch(origin + sheet)).text();
      const parts = [...styles.matchAll(/url\("?\.\/(tabler-icons-[^)"]+)"?\)/g)].map((match) => match[1]!);
      expect(parts[0]).toBe(href!.split("/").pop()!);
      expect(parts.length).toBeGreaterThan(40);
      expect((await fetch(new URL(parts.at(-1)!, new URL(sheet!, origin)))).status).toBe(200);
    }
  });

  test("the search filters the topics, keeps the address and offers a way back from no result", async () => {
    const { page, errors } = await open("/en/ui");
    try {
      const field = page.getByRole("searchbox", { name: "Find a component or topic" });
      await page.locator('.ui-show__aside a[href="#topics"]').click();
      await field.fill("VirtualList");
      // Playwright learns a new address after the page has it, so page.url() read once can still be the old one.
      await page.waitForURL((url) => url.searchParams.get("q") === "VirtualList");
      const visible = await page.locator(".ui-show__tile:visible").evaluateAll((links) => links.map((link) => link.getAttribute("href")));
      expect(visible).toContain("/en/ui/v2/lists-and-tables");
      expect(await page.locator(".ui-search-results a").first().getAttribute("href")).toBe("/en/ui/v2/lists-and-tables/virtual-list");
      expect(visible.length).toBeLessThan(topics.length);
      await page.locator("#featured").waitFor({ state: "hidden" });
      await page.locator("#screens").waitFor({ state: "hidden" });
      await page.locator('.ui-show__aside a[href="#featured"]').waitFor({ state: "hidden" });

      await page.goBack();
      expect(await field.inputValue()).toBe("");
      await page.locator("#featured").waitFor({ state: "visible" });
      await page.goForward();
      expect(await field.inputValue()).toBe("VirtualList");
      await page.locator("#featured").waitFor({ state: "hidden" });

      await field.fill("chart");
      await page.locator("#featured").waitFor({ state: "visible" });

      await field.fill("SignatureInput");
      expect(await page.locator(".ui-search-results a").first().getAttribute("href")).toBe("/en/ui/pwa?component=signatureinput");
      await page.locator("#pwa").waitFor({ state: "visible" });

      await field.fill("zzzz");
      await page.getByText("No matches.").waitFor();
      await page.locator(".ui-show__aside").waitFor({ state: "hidden" });
      await page.getByRole("button", { name: "Clear search" }).click();
      expect(await field.inputValue()).toBe("");
      await page.locator(".ui-show__aside").waitFor({ state: "visible" });
      expect(await field.evaluate((element) => element === document.activeElement)).toBe(true);
      await page.waitForURL((url) => url.search === "");
      expect(await page.locator(".ui-show__tile:visible").count()).toBe(topics.length);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("the phone outline and search work before hydration", async () => {
    const page = await browser!.newPage({ viewport: { width: 390, height: 844 }, javaScriptEnabled: false });
    try {
      await page.goto(origin + "/en/ui?q=VirtualList");
      const jump = page.locator(".ui-show__jump");
      await jump.locator("summary").click();
      expect(await jump.locator("a:visible").allInnerTexts()).toEqual(["Browse by topic"]);
      const input = page.locator(".ui-show__search input");
      await input.fill("zzzz");
      await input.press("Enter");
      await page.getByText("No matches.").waitFor({ timeout: 5000 });
      await jump.waitFor({ state: "hidden" });
      await page.getByRole("button", { name: "Clear search" }).click();
      await jump.waitFor({ timeout: 5000 });
      expect(await page.locator(".ui-show__tile:visible").count()).toBe(topics.length);
    } finally {
      await page.close();
    }
  }, 30_000);

  test("a reload with a search shows the same result from the server on", async () => {
    const body = await html("/en/ui?q=VirtualList");
    expect(body).toContain('value="VirtualList"');
    const tiles = [...body.matchAll(/<a class="ui-show__tile" href="([^"]+)"([^>]*)>/g)].map((match) => ({
      href: match[1],
      hidden: /\shidden/.test(match[2] ?? ""),
    }));
    expect(tiles).toHaveLength(topics.length);
    expect(tiles.find((tile) => tile.href === "/en/ui/v2/lists-and-tables")?.hidden).toBe(false);
    expect(tiles.some((tile) => tile.hidden)).toBe(true);
  });
});

describe("Charts", () => {
  test("shared links to the former chart pages reach the topic and the line chart", async () => {
    for (const [from, to] of [
      ["/en/ui/chart", "/en/ui/charts"],
      ["/en/ui/chart?state=error", "/en/ui/charts"],
      ["/en/ui/chart/examples?points=1", "/en/ui/charts/line"],
    ] as const) {
      const response = await fetch(origin + from);
      expect([new URL(response.url).pathname, response.status]).toEqual([to, 200]);
    }
  });

  test("the index draws every kind on the server, without an island or a second focus stop", async () => {
    const { page, errors } = await open("/en/ui/charts");
    try {
      const thumbs = page.locator(".ui-chart-thumb");
      expect(await thumbs.count()).toBe(chartLinks.length);
      const drawn = await thumbs.evaluateAll((items) =>
        items.map((item) => {
          const content = item.firstElementChild!;
          const box = content.getBoundingClientRect();
          return {
            kind: item.getAttribute("data-kind"),
            drawn: box.height > 10 && content.querySelector("svg, table, i, p, span") !== null,
          };
        }),
      );
      expect(drawn.filter((item) => !item.drawn)).toEqual([]);
      expect(await page.locator("main solid-island").count()).toBe(0);
      expect(await thumbs.evaluateAll((items) => items.every((item) => (item as HTMLElement).inert))).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);
});

describe("topic pages", () => {
  test("each topic anchor belongs to one element, including headings named after a recipe", async () => {
    for (const topic of topics) {
      const ids: string[] = [];
      new HTMLRewriter()
        .on("main [id]", {
          element(node) {
            const id = node.getAttribute("id");
            if (id) ids.push(id);
          },
        })
        .transform(await html(topic.href));
      expect(ids.length).toBeGreaterThan(0);
      expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toEqual([]);
      if (topic.slug === "actions-and-menus") expect(ids).toContain("tile-buttons");
    }
  }, 30_000);

  for (const topic of topics.slice(0, 2))
    test(`${topic.slug} stands in the showcase frame with a working outline`, async () => {
      const { page, errors } = await open(topic.href);
      try {
        expect(await page.locator(".ui-show__crumbs").innerText()).toContain("Components");
        expect(await page.locator(".ui-show h1").first().innerText()).toContain(topic.parsed.title);
        const missing = await page
          .locator(".ui-show__aside .fibel-outline a")
          .evaluateAll((links) => links.filter((link) => !document.getElementById((link as HTMLAnchorElement).hash.slice(1))).length);
        expect(await page.locator(".ui-show__aside .fibel-outline a").count()).toBeGreaterThan(0);
        expect(missing).toBe(0);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);
});

describe("navigation", () => {
  test("Charts is a topic of Components and only the active page exposes its children", async () => {
    const { page, errors } = await open("/en/ui/charts");
    // WebKit reports a script that a page still loads when the next link leaves it, so each page mounts first.
    const arrive = async (path: string) => {
      await page.waitForURL(`**${path}`);
      await page.waitForFunction(showcaseMounted);
    };
    try {
      const links = page.locator(".ui-component-card a");
      expect(await links.evaluateAll((cards) => cards.map((card) => card.getAttribute("href")))).toEqual(
        chartLinks.map((link) => link.href),
      );
      const side = page.locator("[data-sidebar]");
      expect(await side.locator("details.group[open] > summary").allInnerTexts()).toEqual(["Start", "Components"]);
      const children = side.locator(".fibel-subnav a");
      expect(await children.allTextContents()).toEqual([
        ...chartLinks.map((link) => link.label),
        "Newsletter dashboard",
        "Liquidity dashboard",
      ]);
      const charts = side.locator('details a.fibel-sidebar-link[href="/en/ui/charts"]');
      expect((await charts.innerText()).trim()).toBe("Charts");
      expect(await side.locator("details details, [aria-label^='Toggle ']").count()).toBe(0);
      expect(await page.locator(".ui-show__crumbs").innerText()).toContain("Components");
      await links.filter({ hasText: "Line chart" }).click();
      await arrive("/en/ui/charts/line");
      expect(await side.locator('.fibel-subnav [aria-current="page"]').innerText()).toBe("Line chart");
      await side.locator(".fibel-subnav a").last().click();
      await arrive("/en/ui/charts/dashboards/liquidity");
      await side.locator('a[href="/en/ui/v2/forms-and-input"]').click();
      await arrive("/en/ui/v2/forms-and-input");
      expect(await side.locator(".fibel-subnav").count()).toBe(1);
      expect(await side.locator('.fibel-subnav a[href^="/en/ui/charts/"]').count()).toBe(0);
      expect(await side.locator('.fibel-subnav a[href$="/input"]').count()).toBe(1);
      await page.goBack();
      await arrive("/en/ui/charts/dashboards/liquidity");
      expect(await side.locator('.fibel-subnav [aria-current="page"]').innerText()).toBe("Liquidity dashboard");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("a topic shows its components as pictures and leads to each and to the examples", async () => {
    const { page, errors } = await open("/en/ui/v2/forms-and-input");
    try {
      const branch = collections.find((group) => group.topic.slug === "forms-and-input")!;
      const cards = page.locator(".ui-component-card a");
      expect(await cards.allTextContents()).toEqual(branch.groups.flatMap((group) => group.names));
      expect(await page.locator(".ui-component-sample input").count()).toBeGreaterThan(8);
      await cards.first().click();
      await page.waitForURL("**/en/ui/v2/forms-and-input/input");
      await page.waitForFunction(showcaseMounted);
      await page.locator(".ui-demo").waitFor();
      expect(await page.locator(".fibel-subnav a").last().innerText()).toBe("Examples");
      await page.locator(".fibel-subnav a").last().click();
      await page.waitForURL("**/forms-and-input/examples");
      await page.locator('main a[href="/en/ui/v2/screens/form-detail"]').click();
      await page.waitForURL("**/en/ui/v2/screens/form-detail");
      await page.locator("figure.ui-example").waitFor();
      expect(await page.locator(".fibel-subnav [aria-current=location]").innerText()).toBe("Examples");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  for (const [pageName, url] of [
    ["chart dashboard", "/en/ui/charts/dashboards/newsletter"],
    ["screen", "/en/ui/v2/screens/form-detail"],
    ["catalog", "/en/ui/content/charts"],
  ] as const) {
    test(`${pageName} uses the shared flat preview and changes width by keyboard`, async () => {
      const { page, errors } = await open(url);
      try {
        const panel = page.locator(".ui-preview").first();
        const stages = panel.locator(".ui-preview__stage");
        const devices = panel.getByRole("radiogroup", { name: "Preview device" });
        const actual = await panel.evaluate((element) => {
          const bar = getComputedStyle(element.querySelector(".ui-preview__bar")!);
          const style = getComputedStyle(element);
          return [style.boxShadow, style.backgroundColor, bar.boxShadow, bar.backgroundColor, style.borderWidth, style.borderStyle];
        });
        expect(actual).toEqual(["none", "rgba(0, 0, 0, 0)", "none", "rgba(0, 0, 0, 0)", "1px", "solid"]);
        expect(await devices.getByRole("radio").allTextContents()).toEqual(["Browser", "Tablet", "Smartphone"]);
        expect(await devices.getByRole("radio", { name: "Browser" }).getAttribute("aria-checked")).toBe("true");
        await devices.getByRole("radio", { name: "Tablet" }).press("End");
        await settled(page);
        expect((await stages.boundingBox())!.width).toBeLessThanOrEqual(390);
        expect(await devices.getByRole("radio", { name: "Smartphone" }).getAttribute("aria-checked")).toBe("true");
        await panel
          .getByRole("button", { name: pageName === "chart dashboard" ? "JSON" : "Code", exact: true })
          .first()
          .click();
        await panel.locator(".ui-preview__code").waitFor();
        await stages.waitFor({ state: "hidden" });
        await panel.getByRole("button", { name: "Preview", exact: true }).first().click();
        expect(await devices.getByRole("radio", { name: "Smartphone" }).getAttribute("aria-checked")).toBe("true");
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);
  }

  for (const width of [320, 768]) {
    test(`at ${width} px the tabs and devices share one row and long state lists stay inside the article`, async () => {
      const page = await browser!.newPage({ viewport: { width, height: 844 }, isMobile: true, hasTouch: true });
      const errors = pageErrors(page);
      try {
        for (const path of ["v2/lists-and-tables", "charts/dashboards/newsletter"]) {
          await page.goto(`${origin}/en/ui/${path}`, { waitUntil: "networkidle" });
          await page.waitForFunction(showcaseMounted);
          if (path === "v2/lists-and-tables") {
            // The page can finish downloading before the examples replace their server markup.
            await page.waitForFunction(() => !document.querySelector(".ui-example:not([data-measured])"));
          }
          await settled(page);
          expect(await page.evaluate(() => document.documentElement.scrollWidth), path).toBeLessThanOrEqual(width);
          const lines = await page.locator(".ui-show__crumbs [aria-current=page]").evaluate((label) => {
            const range = document.createRange();
            range.selectNodeContents(label);
            return range.getClientRects().length;
          });
          expect(lines, path).toBe(1);
          const linkHeights = await page
            .locator(".ui-show__crumbs a")
            .evaluateAll((links) => links.map((link) => link.getBoundingClientRect().height));
          expect(Math.min(...linkHeights), path).toBeGreaterThanOrEqual(24);
          const bars = await page.locator(".ui-preview__bar").evaluateAll((bars) =>
            bars.map((bar) => {
              const tabs = bar.querySelector(".ui-preview__tabs")!.getBoundingClientRect();
              const devices = bar.querySelector(".ui-preview__devices")!.getBoundingClientRect();
              return {
                example: bar.closest("figure")?.id,
                aligned: tabs.top < devices.bottom && tabs.bottom > devices.top,
                separate: tabs.right <= devices.left,
              };
            }),
          );
          expect(bars.length).toBeGreaterThan(0);
          expect(
            bars.filter(({ aligned, separate }) => !aligned || !separate),
            path,
          ).toEqual([]);
        }
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);
  }

  test("a narrow touch preview keeps all six digits inside the input and shows the props whole", async () => {
    const page = await browser!.newPage({ viewport: { width: 360, height: 844 }, hasTouch: true, isMobile: true });
    try {
      await page.goto(origin + "/en/ui/stage/code-input", { waitUntil: "networkidle" });
      await page.waitForFunction(showcaseMounted);
      await settled(page);
      const input = page.getByRole("textbox", { name: "Verification code" });
      const last = await page.locator(".k2-code-box").last().boundingBox();
      await page.touchscreen.tap(last!.x + last!.width / 2, last!.y + last!.height / 2);
      expect(await input.evaluate((el) => document.activeElement === el)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
      await page.goto(origin + "/en/ui/v2/forms-and-input/code-input", { waitUntil: "networkidle" });
      await page.waitForFunction(showcaseMounted);
      const table = page.locator(".ui-props__scroll").first();
      // On a phone each prop is a block of its own: nothing is left to scroll to.
      expect(await table.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("the SQL example has just the field's focus ring", async () => {
    const { page, errors } = await open("/en/ui/stage/code-field");
    try {
      const field = page.getByRole("textbox", { name: "Query" });
      const keywords = page.locator('.ui-stage [data-kind="keyword"]');
      expect(await keywords.allTextContents()).toEqual(["SELECT", "FROM", "LIMIT"]);
      await field.click();
      await settled(page);
      expect(await field.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe("none");
      expect(await page.locator(".k2-codefield").evaluate((el) => getComputedStyle(el).boxShadow)).not.toBe("none");
      await field.fill("SELECT id");
      expect(await field.inputValue()).toBe("SELECT id");
      expect(await keywords.allTextContents()).toEqual(["SELECT"]);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  test("the code input takes a click on a digit and keeps only the characters it allows", async () => {
    const { page, errors } = await open("/en/ui/stage/code-input", 390);
    try {
      const control = page.getByRole("textbox", { name: "Verification code" });
      await page.getByText("Type or paste the whole code.", { exact: true }).waitFor();
      await control.click({ position: { x: 16, y: 16 } });
      await page.keyboard.type("12a3456");
      expect(await control.inputValue()).toBe("123456");
      await page.getByText("Checking 123456…", { exact: true }).waitFor();
      await control.press("Backspace");
      await page.getByText("Type or paste the whole code.", { exact: true }).waitFor();
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  test("an edited draft reveals the save bar inside its pane, and Discard restores the text", async () => {
    const { page, errors } = await open("/en/ui/stage/unsaved-bar?variant=nothing-changed", 390);
    try {
      const field = page.getByRole("textbox", { name: "Name" });
      expect(await field.inputValue()).toBe("Northwind");
      await field.fill("Northwind Studio");
      const bar = page.locator('[data-k2-part="UnsavedBar"]');
      await bar.waitFor();
      await settled(page);
      const box = await bar.boundingBox();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(390);
      await bar.getByRole("button", { name: "Discard" }).click();
      expect(await field.inputValue()).toBe("Northwind");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
  test("groups components by topic with examples at the end of each branch", async () => {
    const page = await browser!.newPage({ javaScriptEnabled: false, viewport: { width: 1440, height: 900 } });
    try {
      await page.goto(origin + "/en/ui/charts");
      const groups = page.locator("[data-sidebar] details.group");
      expect(await groups.locator(":scope > summary").allInnerTexts()).toEqual(["Start", "Components", "PWA", "Existing"]);
      const components = groups.filter({ has: page.locator("summary", { hasText: "Components" }) });
      expect(await components.locator("a.fibel-sidebar-link").allInnerTexts()).toEqual([
        ...topics.map((topic) => topic.parsed.title),
        "Charts",
        "All examples",
      ]);
    } finally {
      await page.close();
    }
  }, 30_000);
});

describe("iPad showcase", () => {
  test("saved iPad links open the same workflow in the article and in a standalone window", async () => {
    const page = await browser!.newPage({ viewport: { width: 1180, height: 820 }, reducedMotion: "reduce" });
    const errors = pageErrors(page);
    try {
      for (const [old, current] of [
        ["retouren", "returns"],
        ["empfang", "reception"],
        ["einlass", "admission"],
        ["rundgang", "inspection"],
        ["bon", "order"],
      ]) {
        const response = await app.fetch(new Request(`${origin}/en/ui/pwa/examples?flow=${old}`));
        expect(await response.text()).toContain(`/assets/pwa/flows.html#${current}`);
      }
      await page.goto(origin + "/en/ui/pwa/examples?flow=empfang", { waitUntil: "networkidle" });
      const frame = page.frameLocator(".ui-pwa iframe");
      await frame.locator("#pageTitle").waitFor();
      expect(await page.locator(".ui-pwa iframe").getAttribute("data-scene")).toBe("reception");
      await page.waitForURL((url) => url.search === "?flow=reception");
      await page.goto(origin + "/assets/pwa/flows.html#einlass", { waitUntil: "networkidle" });
      await page.getByRole("heading", { name: "Admission", level: 1 }).waitFor();
      await page.goto(origin + "/assets/pwa/showcase.html#bauplan");
      await page.getByRole("heading", { name: "Implementation notes", level: 1 }).waitFor();
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("Back and Forward restore a person and the selection in the standalone list", async () => {
    const page = await browser!.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, reducedMotion: "reduce" });
    const errors = pageErrors(page);
    try {
      await page.goto(origin + "/assets/pwa/showcase.html#list");
      const selected = page.getByRole("checkbox", { name: "Lina Vogt", exact: true });
      await selected.tap();
      await page.getByRole("button", { name: "Details for Lina Vogt" }).tap();
      const detail = page.getByRole("heading", { level: 1, name: "Detail" });
      await detail.waitFor();
      await page.waitForURL((url) => /^#detail-person-\d+$/.test(url.hash));
      const address = page.url();
      await page.goBack();
      await selected.waitFor();
      expect(await selected.isChecked()).toBe(true);
      await page.waitForURL((url) => url.hash === "#list");
      await page.goForward();
      await detail.waitFor();
      await page.waitForURL(address);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);

  test("signature strokes added after a device switch stay visible on return", async () => {
    const wide = { width: 1180, height: 820 };
    const narrow = { width: 390, height: 844 };
    const page = await browser!.newPage({ viewport: wide, hasTouch: true });
    const errors = pageErrors(page);
    const pad = page.locator(".k2-signature-pad > svg");
    const resize = async (size: typeof wide) => {
      await page.setViewportSize(size);
      await settled(page);
    };
    const draw = async (x: number, y: number) => {
      const box = await pad.boundingBox();
      if (!box) throw new Error("Missing signature pad");
      const left = box.x + box.width * x;
      const top = box.y + box.height * y;
      await page.mouse.move(left, top);
      await page.mouse.down();
      await page.mouse.move(left + 48, top + 12, { steps: 5 });
      await page.mouse.up();
      await settled(page);
    };
    const strokes = async () =>
      pad.evaluate((svg) => {
        const area = svg.getBoundingClientRect();
        return Array.from(svg.querySelectorAll("path"), (stroke) => {
          const box = stroke.getBoundingClientRect();
          return box.width > 0 && box.left >= area.left && box.top >= area.top && box.right <= area.right && box.bottom <= area.bottom;
        });
      });
    try {
      await page.goto(origin + "/assets/pwa/showcase.html#signatureinput");
      await page.getByRole("button", { name: "Sign", exact: true }).tap();
      await pad.waitFor();
      await settled(page);
      await draw(0.22, 0.55);
      const original = await pad.getAttribute("viewBox");
      await resize(narrow);
      await draw(0.25, 0.09);
      expect(await strokes()).toEqual([true, true]);
      await resize(wide);
      expect(await strokes()).toEqual([true, true]);
      await draw(0.8, 0.65);
      await resize(narrow);
      expect(await strokes()).toEqual([true, true, true]);
      const undo = page.getByRole("button", { name: "Undo last stroke" });
      await undo.tap();
      await undo.tap();
      await settled(page);
      expect(await strokes()).toEqual([true]);
      expect(await pad.getAttribute("viewBox")).toBe(original);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);

  test("the standalone PWA offers a retry if a script fails and opens the menu without Fibel", async () => {
    const page = await browser!.newPage({ viewport: { width: 820, height: 1180 }, hasTouch: true });
    page.setDefaultTimeout(7500);
    try {
      await page.route("**/assets/generated/pwa/touch.js", (route) => route.abort(), { times: 1 });
      await page.goto(origin + "/assets/pwa/showcase.html#list");
      await page.getByRole("link", { name: "Reload" }).tap();
      await page.getByRole("heading", { name: "List", level: 1 }).waitFor();
      await page.getByRole("button", { name: "Open menu" }).tap();
      await page.getByRole("dialog", { name: "Menu" }).waitFor();
      expect(await page.locator("#startup").count()).toBe(0);
    } finally {
      await page.close();
    }
  }, 30_000);

  test("the iPad menu changes the Fibel page, direct link and source together", async () => {
    const { page, errors } = await open("/en/ui/pwa?component=table");
    const frame = page.frameLocator(".ui-pwa iframe");
    try {
      for (const [label, path, title, source, target] of [
        ["Examples", "/en/ui/pwa/examples", "Returns", "function Returns", "flows.html#returns"],
        ["Components", "/en/ui/pwa", "List", "function People", "showcase.html#list"],
      ]) {
        await frame.getByRole("button", { name: "Open menu" }).click();
        await frame.getByRole("link", { name: label, exact: true }).click();
        await frame.getByRole("heading", { name: title, level: 1, exact: true }).waitFor();
        await page.waitForURL(origin + path);
        expect(await page.locator(".ui-preview__open").getAttribute("href")).toEndWith("/assets/pwa/" + target);
        await page.locator(".ui-pwa .ui-preview__tabs").getByText("Code", { exact: true }).click();
        expect(await page.locator(".ui-pwa .ui-preview__code").innerText()).toContain(source);
        await page.reload();
        await frame.getByRole("heading", { name: title, level: 1, exact: true }).waitFor();
      }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("Code follows the iPad menu, preserves a normal draft and ends a hidden guest visit", async () => {
    const { page, errors } = await open("/en/ui/pwa");
    const frame = page.frameLocator(".ui-pwa iframe");
    const tab = (name: string) => page.locator(".ui-pwa .ui-preview__tabs").getByText(name, { exact: true }).click();
    const code = page.locator(".ui-pwa .ui-preview__code");
    const choose = async (label: string) => {
      await frame.getByRole("button", { name: "Open menu" }).click();
      await frame.locator("#query").fill(label);
      await frame.locator("#query").press("Enter");
    };
    try {
      const lina = frame.getByRole("checkbox", { name: "Lina Vogt", exact: true });
      await lina.check();
      await tab("Code");
      expect(await code.innerText()).toContain("createCollectionSelection");
      expect(await code.innerText()).toContain("@k2b/ui/v2");
      await code.getByRole("button").waitFor();
      await tab("Preview");
      expect(await lina.isChecked()).toBe(true);
      for (const [title, snippet] of [
        ["Bar", "<Bar"],
        ["Stepper", "function Stepper"],
        ["Summary", "function Summary"],
      ]) {
        await choose(title);
        await frame.getByRole("heading", { name: title, exact: true }).waitFor();
        await tab("Code");
        expect(await code.innerText()).toContain(snippet);
        await tab("Preview");
      }
      await choose("SignatureInput");
      await frame.getByRole("button", { name: "Sign", exact: true }).waitFor();
      await tab("Code");
      expect(await code.innerText()).toContain("<SignatureInput");
      expect(await code.innerText()).not.toContain("createCollectionSelection");
      await tab("Preview");
      // Start the guest visit online, including in an isolated WebKit container.
      // The visit tests exercise the separate path where the network drops.
      await page.addInitScript(() => {
        Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
      });
      await page.goto(origin + "/en/ui/pwa/examples?flow=reception");
      await frame.getByRole("button", { name: "Save rejected" }).click();
      await frame.getByRole("button", { name: "Sign", exact: true }).click();
      await frame.locator(".k2-signature-pad").waitFor();
      await tab("Code");
      expect(await code.innerText()).toContain("function Reception");
      await tab("Preview");
      await frame.getByText("Session ended.", { exact: true }).waitFor();
      expect(await frame.locator(".k2-signature, .k2-signature-pad").count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  for (const [width, height] of [
    [1180, 820],
    [768, 1024],
    [390, 844],
    [320, 844],
  ] as const) {
    test(`PWA at ${width} px keeps the menu visible, selection separate from detail and a reloadable link`, async () => {
      const page = await browser!.newPage({ viewport: { width, height }, hasTouch: true, reducedMotion: "reduce" });
      page.setDefaultTimeout(7500);
      if (width === 768) await page.context().addCookies([{ name: "cloud_docs_theme", value: "dark", url: origin }]);
      const errors = pageErrors(page);
      const remote: string[] = [];
      let documents = 0;
      page.on("request", (request) => {
        if (request.url().startsWith("http") && !request.url().startsWith(origin + "/")) remote.push(request.url());
        if (request.url().startsWith(origin + "/assets/pwa/showcase.html")) documents++;
      });
      const frame = page.frameLocator(".ui-pwa iframe");
      try {
        await page.goto(origin + "/en/ui/pwa");
        await frame.getByRole("heading", { level: 1, name: "List" }).waitFor();
        await settled(page);
        expect(await overflow(page)).toBeLessThanOrEqual(0);
        expect(await frame.locator("body").getAttribute("data-theme")).toBe(width === 768 ? "dark" : "light");
        const drawer = frame.getByRole("button", { name: "Open menu" });
        const area = await drawer.boundingBox();
        const host = await page.locator(".ui-pwa iframe").boundingBox();
        expect(area!.width).toBeGreaterThanOrEqual(44);
        expect(area!.y + area!.height).toBeLessThanOrEqual(height);
        expect(await page.locator("main .ui-show__crumbs").innerText()).toContain("PWA");
        expect(await page.locator(".ui-preview").getAttribute("data-device")).toBe("tablet");
        expect(documents).toBe(1);
        expect(host!.y).toBeGreaterThan(100);
        expect(host!.height).toBeLessThan(height - 120);
        expect(area!.y).toBeGreaterThan(host!.y + host!.height - 125);
        expect(area!.x - host!.x).toBeLessThan(45);
        const row = frame.getByRole("checkbox", { name: "Lina Vogt", exact: true });
        await row.tap();
        expect(await row.isChecked()).toBe(true);
        expect(await frame.locator("#pageTitle").innerText()).toBe("List");
        const devices = page.getByRole("radiogroup", { name: "Preview device" });
        await devices.getByRole("radio", { name: "Smartphone" }).tap();
        await settled(page);
        expect((await page.locator(".ui-pwa iframe").boundingBox())!.width).toBeLessThanOrEqual(390);
        expect(await row.isChecked()).toBe(true);
        await devices.getByRole("radio", { name: "Browser" }).tap();
        expect(await row.isChecked()).toBe(true);
        await devices.getByRole("radio", { name: "Tablet" }).tap();
        expect(await row.isChecked()).toBe(true);
        await frame.getByRole("button", { name: "Details for Lina Vogt" }).tap();
        await frame.getByRole("heading", { level: 1, name: "Detail" }).waitFor();
        await frame.getByRole("button", { name: "Back", exact: true }).tap();
        await frame.getByRole("heading", { level: 1, name: "List" }).waitFor();
        await drawer.tap();
        await frame.locator("#query").fill("SignatureInput");
        await frame.locator("#query").press("Enter");
        const sign = frame.getByRole("button", { name: "Sign", exact: true });
        await sign.waitFor();
        await page.waitForURL("**/en/ui/pwa?component=signatureinput");
        expect(await page.locator(".ui-preview__open").getAttribute("href")).toEndWith("/assets/pwa/showcase.html#signatureinput");
        await page.reload();
        await sign.tap();
        await frame.locator(".k2-signature-pad > svg").waitFor();
        const ink = await frame.locator(".k2-signature-pad > svg").boundingBox();
        await page.mouse.move(ink!.x + 20, ink!.y + 30);
        await page.mouse.down();
        await page.mouse.move(ink!.x + 70, ink!.y + 60, { steps: 5 });
        await page.mouse.up();
        await frame.locator(".k2-signature-pad > svg path").waitFor();
        await devices.getByRole("radio", { name: "Smartphone" }).tap();
        await settled(page);
        expect(await frame.locator(".k2-signature-pad > svg path").count()).toBeGreaterThan(0);
        expect(remote).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);
  }
  test("the PWA index opens all samples locally, and every workflow has a direct link", async () => {
    const { page, errors } = await open("/en/ui/pwa/components");
    page.setDefaultTimeout(8000);
    try {
      expect(await page.locator("[data-sidebar] details.group[open] > summary").allInnerTexts()).toEqual(["Start", "Components", "PWA"]);
      expect(await page.locator("[data-sidebar] .fibel-subnav a").allInnerTexts()).toEqual(["Component index", "Examples"]);
      const links = page.locator(".ui-pwa-links a");
      expect(await links.allTextContents()).toHaveLength(pwa.catalog.length);
      await links.filter({ has: page.locator("strong", { hasText: /^Lookup$/ }) }).click();
      const frame = page.frameLocator(".ui-pwa iframe");
      await frame.locator("#demo-ort").waitFor();
      expect(await frame.locator("#catalog .sample").count()).toBe(pwa.catalog.length);
      for (const entry of pwa.catalog) {
        await frame.locator("body").evaluate((body, slug) => {
          body.ownerDocument.defaultView!.location.hash = slug;
        }, entry.slug);
        await frame.locator("#demo-" + entry.id + " #pageTitle").waitFor();
        expect(await frame.locator("#pageTitle").innerText()).toBe(entry.title);
      }
      // A sample shows its title before the parts it loads on demand arrive. Leaving then cancels their import, which WebKit
      // reports as an unhandled rejection.
      await page.goto(origin + "/en/ui/pwa?component=detail-person-1", { waitUntil: "networkidle" });
      await frame.getByRole("heading", { level: 1, name: "Detail" }).waitFor();
      expect(await page.locator(".ui-pwa iframe").getAttribute("data-scene")).toBe("detail-person-1");
      for (const [name] of pwa.flows) {
        await page.goto(`${origin}/en/ui/pwa/examples?flow=${name}`, { waitUntil: "networkidle" });
        await frame.locator("#pageTitle").waitFor();
        expect(await page.locator('.ui-pwa-flows [aria-current="page"]').getAttribute("data-flow")).toBe(name);
        expect(await page.locator(".ui-pwa iframe").getAttribute("data-scene")).toBe(name === "order" ? "cafe" : name);
      }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 100_000);
});

describe("phone and dark", () => {
  for (const path of ["/en/ui", "/en/ui/charts", "/en/ui/v2/lists-and-tables", "/en/ui/v2/screens", "/en/ui/v2/rules"])
    test(`${path} fits 390 px, folds On this page under the lead`, async () => {
      const { page, errors } = await open(path, 390);
      try {
        expect(await overflow(page)).toBeLessThanOrEqual(0);
        await page.locator(".ui-show__aside").waitFor({ state: "hidden" });
        await page.locator(".ui-show__jump").waitFor({ state: "visible" });
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);

  test("a dashboard's stage follows the dark theme", async () => {
    const { page, errors } = await open("/en/ui/charts/dashboards/newsletter", 1440, "dark");
    try {
      expect(await page.evaluate(() => document.documentElement.classList.contains("dark"))).toBe(true);
      const bar = page.locator(".ui-preview__bar");
      const state = bar.getByRole("button", { name: /^State / });
      for (const element of [bar, state]) {
        expect(await element.evaluate((node) => getComputedStyle(node).backgroundColor)).toBe("rgba(0, 0, 0, 0)");
      }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);
});

describe.if(Boolean(shots))("pictures for the mockup comparison", () => {
  const sizes = [
    [1440, 900],
    [390, 844],
  ] as const;
  for (const [name, path] of [
    ["overview", "/en/ui"],
    ["pwa", "/en/ui/pwa"],
    ["pwa-flows", "/en/ui/pwa/examples"],
    ["chart", "/en/ui/charts"],
    ["topic", "/en/ui/v2/lists-and-tables"],
    ["forms", "/en/ui/v2/forms-and-input"],
    ["input", "/en/ui/v2/forms-and-input/input"],
    ["check", "/en/ui/v2/forms-and-input/check"],
    ["setting", "/en/ui/v2/forms-and-input/setting"],
    ["rules", "/en/ui/v2/rules"],
  ] as const)
    for (const theme of ["light", "dark"] as const)
      for (const [width, height] of sizes)
        test(`${name} ${theme} ${width}`, async () => {
          const folder = join(import.meta.dir, "../../../../../..", shots!);
          mkdirSync(folder, { recursive: true });
          const page: Page = await browser!.newPage({ viewport: { width, height }, reducedMotion: "reduce" });
          try {
            if (theme === "dark") await page.context().addCookies([{ name: "cloud_docs_theme", value: theme, url: origin }]);
            // Keep the development reload badge out of the comparison.
            await page.addInitScript(() => Object.defineProperty(window, "__ssr_reload", { value: true }));
            await page.goto(`${origin}${path}`, { waitUntil: "networkidle" });
            await page.waitForFunction(showcaseMounted);
            await settled(page);
            await page.screenshot({ path: join(folder, `${name}-${theme}-${width}.png`) });
            await page.screenshot({ path: join(folder, `${name}-${theme}-${width}-full.png`), fullPage: true });
          } finally {
            await page.close();
          }
        }, 60_000);
});
