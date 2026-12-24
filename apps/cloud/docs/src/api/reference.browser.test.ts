import { afterAll, beforeAll, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { hoverInPlace, launchBrowser, pageErrors, settled } from "../../../../../packages/ui/test/browser";
import { registerSsrTestPlugin } from "../../../../../packages/ui/test/ssr-test-plugin";
import { type ApiOperation, extractOperations } from "../../../services/api-docs/src/openapi";
import { readCatalog } from "./catalog";

registerSsrTestPlugin(await import("../ssr"));
await (await import("../build-assets")).buildAssets();
// Compare the Fibel renderer with the operations in the independent, signed-in API Docs app.
const catalog = readCatalog().map((source) => ({
  ...source,
  href: `/en/apps${source.path}`,
  operations: extractOperations(source, source.document),
}));
const keyFor = (op: ApiOperation) => `${op.method} ${op.path}`;
const operationLink = (op: ApiOperation) => `/en/apps/${op.app.id}/api?${new URLSearchParams({ op: keyFor(op) })}`;
const { default: app } = await import("../server");
const shots = process.env.CLOUD_DOCS_DEMO_SHOTS;

let server: ReturnType<typeof Bun.serve>;
let browser: Awaited<ReturnType<typeof launchBrowser>>;
beforeAll(async () => {
  browser = await launchBrowser();
  server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => app.fetch(request) });
}, 120_000);
afterAll(async () => {
  server?.stop(true);
  await browser?.close();
});

test("each downloaded contract has a matching page, searchable Markdown and distinct operation links", async () => {
  expect(catalog.map((api) => api.id)).toEqual(expect.arrayContaining(["core", "spaces", "mail", "tools"]));
  for (const api of catalog) {
    const get = (path: string) => app.fetch(new Request(new URL(path, server.url)));
    const document = await get(api.download);
    expect(document.headers.get("content-type")).toContain("application/json");
    expect(await document.json()).toEqual(api.document);
    const markdown = await (await get(`${api.href}.md`)).text();
    const response = await get(api.href);
    const page = await response.text();
    const length = response.headers.get("content-length");
    if (length !== null) expect(Number(length)).toBe(new TextEncoder().encode(page).length);
    expect(page.match(/class="api-row"/g)?.length).toBe(api.operations.length);
    expect(new Set(api.operations.map(keyFor)).size).toBe(api.operations.length);
    for (const op of api.operations) expect(markdown).toContain(operationLink(op));
  }
}, 30_000);

test("OAuth client operations include the admin prefix below the OpenAPI server", () => {
  const oauth = catalog.find((api) => api.id === "oauth");
  const paths = oauth?.operations.filter((op) => op.method === "GET").map((op) => op.effectivePath);
  expect(paths).toEqual(expect.arrayContaining(["/api/oauth/admin/clients", "/api/oauth/admin/clients/{id}"]));
});

const appPages = (id: string) => {
  const pages = [""];
  if (id !== "quotes") pages.push("/guide");
  if (id !== "dashboard" && id !== "cloud-login") pages.push("/automation");
  if (catalog.some((api) => api.id === id)) pages.push("/api");
  return pages.map((suffix) => `/en/apps/${id}${suffix}`);
};
const spacesPages = appPages("spaces");

test("app guides, automation and API pages are discoverable in search and the Markdown index", async () => {
  const read = async (path: string) => {
    const response = await app.fetch(new Request(new URL(path, server.url)));
    expect(response.status).toBe(200);
    return response.text();
  };
  const index = await read("/en/apps/llms.txt");
  const apps = readdirSync(join(import.meta.dir, "../../apps-content/en"))
    .filter((name) => name.endsWith(".md") && name !== "index.md")
    .map((name) => name.slice(0, -3));
  for (const path of apps.flatMap(appPages)) {
    const html = await read(path);
    const nav = html.match(/<nav class="fibel-subnav".*?<\/nav>/s)?.[0];
    expect(nav).toContain(`href="${path}" aria-current="page"`);
    expect(index).toContain(`${path}.md`);
    const source = await read(`${path}.md`);
    const title = source.match(/^# (.+)$/m)?.[1];
    if (!title) throw new Error(`Missing title at ${path}`);
    const query = new URLSearchParams({ locale: "en", collection: "apps", q: title });
    const results = JSON.parse(await read(`/_fibel/search?${query}`)).results;
    expect(results).toContainEqual(expect.objectContaining({ href: path }));
  }
}, 30_000);

test("unchanged assets revalidate without sending the UI stylesheet again", async () => {
  const url = new URL("/assets/generated/cloud-ui.css", server.url);
  const css = await app.fetch(new Request(url));
  expect(css.status).toBe(200);
  const tag = css.headers.get("etag");
  if (!tag) throw new Error("Missing UI stylesheet validator");
  await css.body?.cancel();
  const cached = await app.fetch(new Request(url, { headers: { "If-None-Match": tag } }));
  expect(cached.status).toBe(304);
  expect(cached.body).toBeNull();
  const stale = await app.fetch(new Request(url, { headers: { "If-None-Match": '"older"' } }));
  expect(stale.status).toBe(200);
  await stale.body?.cancel();
});

for (const width of [320, 390, 1440]) {
  test(`Spaces links work without JavaScript at ${width}px`, async () => {
    const page = await browser.newPage({ javaScriptEnabled: false, viewport: { width, height: 900 } });
    try {
      await page.goto(new URL(spacesPages[0], server.url).href);
      const links = page.locator("[data-sidebar] .fibel-subnav a");
      for (const [index, path] of spacesPages.entries()) {
        if (index) {
          await links.nth(index).click({ timeout: 5000 });
          await page.waitForURL(new URL(path, server.url).href, { waitUntil: "load", timeout: 5000 });
        }
        expect(new URL(page.url()).pathname).toBe(path);
        expect(await links.allTextContents()).toEqual(["Overview", "User guide", "Automation", "API"]);
        expect(await links.nth(index).getAttribute("aria-current")).toBe("page");
        expect(await page.locator('[data-sidebar] .fibel-subnav [aria-current="page"]').count()).toBe(1);
        expect(await page.locator('.fibel-sidebar .fibel-sidebar-link[href^="/en/apps/spaces"]').allTextContents()).toEqual(["Spaces"]);
        expect(await page.locator('.fibel-sidebar details[open] .is-active[href="/en/apps/spaces"]').count()).toBe(1);
        expect(await page.locator("main h1").count()).toBe(1);
        // JavaScript is disabled here, so there is no ResizeObserver callback for settled().
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        await links.nth(index).waitFor({ state: "visible" });
        const starts = await page.locator("[data-sidebar] :is([data-parent], .fibel-subnav a)").evaluateAll((items) =>
          items.map((item) => {
            const label = document.createRange();
            label.selectNodeContents(item.lastChild!);
            return label.getBoundingClientRect().left;
          }),
        );
        expect(starts).toHaveLength(5);
        const [parent, ...children] = starts;
        expect(Math.max(...children) - Math.min(...children), `${path} label starts ${starts.join(", ")}`).toBeLessThan(1);
        expect(children[0]! - parent!).toBeGreaterThan(4);
        expect(children[0]! - parent!).toBeLessThan(10);
        const alignment = await page.locator("[data-sidebar] [data-parent]").evaluate((link) => {
          const icon = link.querySelector("i")!.getBoundingClientRect();
          const nav = link.nextElementSibling!;
          const rule = parseFloat(getComputedStyle(nav).borderInlineStartWidth);
          return { rule, offset: nav.getBoundingClientRect().left + rule / 2 - (icon.left + icon.width / 2) };
        });
        expect(alignment.rule).toBe(1);
        expect(Math.abs(alignment.offset)).toBeLessThan(1);
        expect(
          await links.evaluateAll((items) =>
            items.every((item, i) => i === 0 || item.getBoundingClientRect().top >= items[i - 1]!.getBoundingClientRect().bottom),
          ),
        ).toBe(true);
        expect(await page.locator("[data-sidebar] details:not([open])").count()).toBe(0);
        expect(await page.locator("[data-sidebar] .fibel-subnav").count()).toBe(1);
        expect(await page.locator("main .fibel-subnav").count()).toBe(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        expect(await page.locator('link[href$="cloud-ui.css"], link[href$="ui-catalog.css"]').count()).toBe(0);
        if (path.endsWith("/automation")) {
          const cards = page.locator("article > div:has(> .fibel-pager-link)");
          const footer = await page.locator("[data-fibel-footer]").evaluate((el) => el.getBoundingClientRect().top);
          const bottom = await cards.evaluate((el) => el.getBoundingClientRect().bottom);
          expect(footer - bottom).toBeGreaterThan(0);
          expect(footer - bottom).toBeLessThanOrEqual(40);
          expect(await cards.evaluate((el) => getComputedStyle(el).borderTopWidth)).toBe("0px");
          if (width === 1440) {
            const right = await page.locator("main").evaluate((el) => el.getBoundingClientRect().right);
            expect(await page.locator(".fibel-outline").evaluate((el) => el.getBoundingClientRect().left)).toBeGreaterThanOrEqual(right);
          }
        }
        if (path.endsWith("/api")) {
          await page.locator(".api-search svg.api-icon").waitFor({ state: "visible" });
        }
        if (shots) await page.screenshot({ path: join(shots, `spaces-${index}-light-${width}.png`) });
      }
      await page.goBack();
      expect(new URL(page.url()).pathname).toBe(spacesPages[2]);
    } finally {
      await page.close();
    }
  }, 45_000);
}

test("Quotes links the widget instructions directly to Automation and API", async () => {
  const page = await browser.newPage({ javaScriptEnabled: false, viewport: { width: 320, height: 800 } });
  try {
    await page.goto(new URL("/en/apps/quotes", server.url).href);
    expect(await page.locator("main").textContent()).toContain("Quote of the hour");
    for (const [index, path] of appPages("quotes").entries()) {
      const links = page.locator(".fibel-subnav a");
      if (index) await links.nth(index).click();
      expect(await links.allTextContents()).toEqual(["Overview", "Automation", "API"]);
      expect(await page.locator('.fibel-subnav [aria-current="page"]').getAttribute("href")).toBe(path);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
  } finally {
    await page.close();
  }
}, 30_000);

test("shared API links keep the operation and filters when moving into Apps", async () => {
  for (const [from, to] of [
    ["/en/api", "/en/apps/api"],
    ["/en/api.md", "/en/apps/api.md"],
    ["/en/api/llms.txt", "/en/apps/llms.txt"],
    ["/en/api/spaces", "/en/apps/spaces/api"],
    ["/en/api/spaces.md", "/en/apps/spaces/api.md"],
  ]) {
    const query = "?q=POST+items&op=POST+%2F%7Bid%7D%2Fitems";
    const response = await app.fetch(new Request(new URL(from + query, server.url)));
    expect(response.status).toBe(308);
    expect(response.headers.get("location")).toBe(to + query);
    expect((await app.fetch(new Request(new URL(to + query, server.url)))).status).toBe(200);
  }
});

test("shared app links follow moved headings and leave overview headings in place", async () => {
  const page = await browser.newPage();
  try {
    for (const [id, heading, section] of [
      ["cloud-login", "install-on-android", "/guide"],
      ["pulse", "show-pulse-data-on-a-page", "/automation"],
      ["assistant", "work-with-a-local-folder-in-cld", "/automation"],
      ["contacts", "use-contacts", "/guide"],
      ["venue", "capability-action-targets", "/automation"],
      ["tools", "measure-your-connection", "/guide"],
      ["weather", "capability-action-targets", "/automation"],
      ["quotes", "inspect-quotes-from-the-terminal", "/automation"],
      ["mail", "choose-where-a-folder-s-mail-appears", "/guide"],
      ["notebooks", "automate-notebooks-from-the-terminal", "/automation"],
      ["filesv2", "refer-to-files-and-folders", "/automation"],
      ["grids", "start-a-base", "/guide"],
      ["spaces", "create-a-project-board", "/guide"],
      ["spaces", "implementation-tasks-and-agent-handoffs", "/automation"],
      ["spaces", "choose-a-view", ""],
    ]) {
      await page.goto(new URL(`/en/apps/${id}?src=docs#${heading}`, server.url).href);
      await page.waitForURL(`**/en/apps/${id}${section}?src=docs#${heading}`, { timeout: 5000 });
      expect(await page.locator(`main #${heading}`).count()).toBe(1);
    }
    await page.evaluate(() => {
      location.hash = "create-a-project-board";
    });
    await page.waitForURL("**/en/apps/spaces/guide?src=docs#create-a-project-board", { timeout: 5000 });
  } finally {
    await page.close();
  }
}, 30_000);

test("method prefixes filter routes while ordinary words still match their names", async () => {
  const results = async (q: string) => {
    const url = new URL("/en/apps/contacts/api", server.url);
    url.searchParams.set("q", q);
    return (await app.fetch(new Request(url))).text();
  };
  const path = "/api/contacts/books/{bookId}/contacts/bulk/delete";
  expect(await results("Delete contacts")).toContain(path);
  expect(await results("POST delete contacts")).toContain(path);
  expect(await results("DELETE contacts")).not.toContain(path);
});

for (const width of [390, 1440]) {
  test(`browse and filter the read-only API reference at ${width}px`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 920 }, reducedMotion: "reduce" });
    const errors = pageErrors(page);
    const capture = async (label: string, theme = "light") => {
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      if (shots) await page.screenshot({ path: join(shots, `${label}-${theme}-${width}.png`) });
    };
    try {
      // Skip the development toolbar and its EventSource, which WebKit cancels on navigation.
      await page.addInitScript(() => Object.defineProperty(window, "__ssr_reload", { value: true }));
      await page.goto(new URL("/en/apps/api", server.url).href);
      expect(await page.locator(".api-directory a").count()).toBe(catalog.length);
      await capture("01-reference");
      await page.locator('.api-directory a[href="/en/apps/spaces/api"]').click();
      await page.locator(".api-list[data-ready]").waitFor({ timeout: 5000 });
      await capture("02-spaces");
      const first = page.locator(".api-row").first();
      const documents: string[] = [];
      page.on("request", (r) => {
        if (r.isNavigationRequest()) documents.push(r.url());
      });
      await first.click();
      await page.locator(".api-content .api-route").waitFor({ state: "attached", timeout: 5000 });
      expect(await first.getAttribute("aria-expanded")).toBe("true");
      const row = await first.boundingBox();
      const panel = await page.locator(".api-detail").boundingBox();
      if (!row || !panel) throw new Error("Missing row or panel");
      if (width < 1000) expect(panel.y).toBeGreaterThanOrEqual(row.y + row.height - 1);
      else expect(panel.x).toBeGreaterThan(row.x + row.width);
      expect(
        await page
          .locator(".api-response > summary")
          .first()
          .evaluate((el) => getComputedStyle(el).listStyleType),
      ).toBe("none");
      await capture("03-selected");
      await page.locator(".api-response > summary").first().click({ timeout: 5000 });
      await capture("04-response");
      await first.click();
      await page.locator(".api-detail").waitFor({ state: "hidden" });
      expect(documents).toEqual([]);
      expect(new URL(page.url()).searchParams.has("op")).toBe(false);
      expect(await page.getByRole("searchbox", { name: "Search operations" }).inputValue()).toBe("");
      await page.getByRole("searchbox", { name: "Search operations" }).fill("POST Create item");
      await page.locator(".api-search button").click();
      const create = page
        .locator(".api-row")
        .filter({ hasText: "/api/spaces/{id}/items" })
        .filter({ hasText: /Create item$/ });
      await page.locator(".api-list[data-ready]").waitFor({ timeout: 5000 });
      await create.click({ timeout: 5000 });
      await page.locator(".api-content .api-route").waitFor({ state: "attached", timeout: 5000 });
      expect(await page.locator(".api-route").textContent()).toContain("/api/spaces/{id}/items");
      expect(await page.locator(".api-fields").first().textContent()).toContain("id");
      expect(await page.locator(".api-ref").textContent()).toContain("requestKey");
      expect(await page.locator(".api-ref h1").textContent()).toBe("Spaces API");
      expect(new URL(page.url()).searchParams.get("q")).toBe("POST Create item");
      await capture("05-create");
      await page.locator(".api-response > summary").first().click({ timeout: 5000 });
      await page.reload();
      expect(await page.locator(".api-detail h2").textContent()).toBe("Create item");
      await page.locator(".api-list[data-ready]").waitFor({ timeout: 5000 });
      await page.goBack();
      await page.locator(".api-detail").waitFor({ state: "hidden", timeout: 5000 });
      expect(await page.locator(".api-search input").inputValue()).toBe("POST Create item");
      await page.locator(".api-search input").fill("missing-endpoint-zzz");
      await page.locator(".api-search button").click();
      await page.getByText("No matching operations.", { exact: false }).waitFor({ timeout: 5000 });
      await page.getByText("Clear search").click();
      await page.locator(".api-row").first().waitFor();
      await page.goto(new URL("/en/apps/spaces/automation", server.url).href);
      await page.locator('a[href^="/en/apps/spaces/api?op=POST"]').first().click({ timeout: 5000 });
      await page.locator(".api-content .api-route").waitFor({ state: "attached", timeout: 5000 });
      expect(await page.locator(".api-detail h2").textContent()).toBe("Create item");
      await page.context().addCookies([{ name: "cloud_docs_theme", value: "dark", url: server.url.href }]);
      await page.goto(new URL("/en/apps/api?q=POST+spaces+items", server.url).href);
      expect(await page.locator("html").getAttribute("data-theme")).toBe("dark");
      await page.locator(".api-row").first().waitFor();
      expect(await page.locator('.api-row [data-method]:not([data-method="POST"])').count()).toBe(0);
      expect(await page.locator(".api-row").allTextContents()).toContainEqual(expect.stringContaining("/api/spaces/{id}/items"));
      await page.locator(".api-list[data-ready]").waitFor({ timeout: 5000 });
      await first.click();
      await page.locator(".api-content .api-route").waitFor({ state: "attached", timeout: 5000 });
      expect(new URL(page.url()).pathname).toBe("/en/apps/api");
      expect(new URL(page.url()).searchParams.get("app")).toBe("spaces");
      await capture("06-search", "dark");
      await page.keyboard.press("Escape");
      await page.locator(".api-detail").waitFor({ state: "hidden" });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 45_000);
}

test("the selected route follows the available space and stays usable after a failed load", async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });
  try {
    await page.addInitScript(() => Object.defineProperty(window, "__ssr_reload", { value: true }));
    await page.goto(new URL("/en/apps/spaces/api", server.url).href);
    await page.locator(".api-list[data-ready]").waitFor({ timeout: 5000 });
    const row = page.locator(".api-row").nth(52);
    await row.scrollIntoViewIfNeeded();
    const top = (await row.boundingBox())?.y;
    await page.route("**/en/apps/spaces/api?*detail=1*", (route) => route.fulfill({ status: 503 }), { times: 1 });
    await row.focus();
    await page.keyboard.press("Space");
    await page.getByRole("button", { name: "Try again" }).click({ timeout: 5000 });
    await page.locator(".api-content .api-route").waitFor({ state: "attached", timeout: 5000 });
    const pane = page.locator(".api-detail");
    const large = await pane.boundingBox();
    const selected = await row.boundingBox();
    if (!large || !selected || top === undefined) throw new Error("Missing geometry");
    expect(Math.abs(top - selected.y)).toBeLessThan(3);
    expect(large.x).toBeGreaterThan(selected.x + selected.width);
    const header = await page.locator(".fibel-topbar").boundingBox();
    if (!header) throw new Error("Missing sticky header");
    expect(header.height).toBe(36);
    expect(large.y).toBe(header.height);
    expect(large.y).toBeLessThan(180);
    await page.setViewportSize({ width: 320, height: 740 });
    await settled(page);
    expect(
      await page.locator(".api-search input").evaluate((input) => {
        const canvas = document.createElement("canvas").getContext("2d");
        if (!canvas || !(input instanceof HTMLInputElement)) return false;
        const style = getComputedStyle(input);
        canvas.font = style.fontSize + " " + style.fontFamily;
        return canvas.measureText(input.placeholder).width <= input.clientWidth;
      }),
    ).toBe(true);
    const small = await pane.boundingBox();
    const narrow = await row.boundingBox();
    if (!small || !narrow) throw new Error("Missing narrow geometry");
    expect(small.y).toBeGreaterThanOrEqual(narrow.y + narrow.height - 1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.setViewportSize({ width: 1440, height: 920 });
    await page.getByRole("link", { name: "Close details" }).click({ timeout: 5000 });
    await pane.waitFor({ state: "hidden" });
    expect(await row.evaluate((el) => document.activeElement === el)).toBe(true);
  } finally {
    await page.close();
  }
}, 30_000);

test("Back reopens a shared route even with reordered filters and additional parameters", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.goto(new URL("/en/apps/spaces/api?op=POST+%2F%7Bid%7D%2Fitems&method=POST&source=docs", server.url).href);
    await page.locator(".api-list[data-ready]").waitFor({ timeout: 5000 });
    const create = page.locator(".api-detail h2");
    expect(await create.textContent()).toBe("Create item");
    await page.locator('.api-row[aria-expanded="false"]').first().click({ timeout: 5000 });
    await page.goBack();
    await page
      .locator(".api-detail h2")
      .filter({ hasText: /^Create item$/ })
      .waitFor({ state: "attached", timeout: 5000 });
    await page.locator(".api-search input").press("Escape");
    await page.locator(".api-detail").waitFor({ state: "visible" });
  } finally {
    await page.close();
  }
}, 30_000);

test("a link without search filters opens and closes in the list without JavaScript", async () => {
  const page = await browser.newPage({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
  try {
    await page.goto(new URL("/en/apps/api?app=spaces&op=GET+%2F", server.url).href);
    expect(await page.locator(".api-detail h2").textContent()).toBe("List spaces");
    await page.getByRole("link", { name: "Close details" }).click({ timeout: 5000 });
    await page.locator(".api-detail").waitFor({ state: "hidden" });
    expect(await page.locator(".api-row").count()).toBeGreaterThan(1);
  } finally {
    await page.close();
  }
}, 30_000);

test("the path can be copied, or selected manually when clipboard access fails", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.goto(new URL("/en/apps/spaces/api?op=GET+%2F", server.url).href);
    await page.locator(".api-list[data-ready]").waitFor({ timeout: 5000 });
    await page.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", {
        value: {
          writeText: async (text: string) => {
            if (document.body.dataset.clip) throw new Error("Permission denied");
            document.body.dataset.clip = text;
          },
        },
      });
    });
    const copy = page.getByRole("button", { name: "Copy path" });
    await copy.click();
    expect(await page.locator("body").getAttribute("data-clip")).toBe("/api/spaces/");
    expect(await copy.getAttribute("data-copied")).toBe("true");
    await copy.click();
    expect(await page.evaluate(() => window.getSelection()?.toString())).toBe("/api/spaces/");
    expect(await copy.getAttribute("data-copied")).toBeNull();
    expect(await page.locator(".api-status").textContent()).toContain("Path selected");
  } finally {
    await page.close();
  }
}, 30_000);

for (const width of [320, 1440]) {
  test(`the API reference only copies examples and keeps the method searched for at ${width}px`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: width < 600, reducedMotion: "reduce" });
    try {
      await page.goto(new URL("/en/apps/spaces/api?op=GET+%2F", server.url).href);
      await page.locator(".api-list[data-ready]").waitFor();
      const requests: string[] = [];
      page.on("request", (req) => {
        if (req.resourceType() === "fetch" || req.resourceType() === "xhr") requests.push(req.url());
      });
      await page.evaluate(() => {
        Object.defineProperty(navigator, "clipboard", {
          value: {
            writeText: async (value: string) => {
              document.body.dataset.clip = value;
            },
          },
        });
      });
      const tabs = page.locator(".api-tabs label");
      expect(await tabs.allTextContents()).toEqual(["Reference", "TypeScript", "cURL"]);
      await settled(page);
      const positions = await tabs.evaluateAll((items) => items.map((item) => item.getBoundingClientRect()));
      expect(new Set(positions.map((rect) => rect.y)).size).toBe(1);
      expect(positions[0]!.height).toBeLessThanOrEqual(width < 600 ? 44 : 34);
      expect(
        await page
          .locator(".api-reference :is(#responses,.api-response)")
          .evaluateAll((nodes) => nodes.map((node) => [getComputedStyle(node).borderTopWidth, getComputedStyle(node).borderBottomWidth])),
      ).toEqual([
        ["0px", "0px"],
        ["0px", "0px"],
        ["0px", "0px"],
      ]);
      await tabs.filter({ hasText: "TypeScript" }).click();
      const sample = page.locator(".api-sample:visible code");
      expect(await sample.textContent()).toContain('fetch("https://cloud.example/api/spaces/"');
      await page.getByRole("button", { name: "Copy TypeScript" }).click();
      expect(await page.locator("body").getAttribute("data-clip")).toBe(await sample.textContent());
      await tabs.filter({ hasText: "cURL" }).click();
      expect(await sample.textContent()).toContain("curl --request GET");
      await page.getByRole("button", { name: "Copy cURL" }).click();
      expect(await page.locator("body").getAttribute("data-clip")).toBe(await sample.textContent());
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await tabs.filter({ hasText: "Reference" }).click();
      await page.locator("#responses").waitFor();
      expect(await sample.count()).toBe(0);
      expect(await page.locator(".api-content input:not([type=radio]),.api-content form").count()).toBe(0);
      expect(requests).toEqual([]);
      await page.locator(".api-row").nth(1).click();
      await page.getByRole("heading", { name: "Create space" }).waitFor();
      await tabs.filter({ hasText: "TypeScript" }).click();
      expect(await sample.textContent()).toContain('method: "POST"');
      const search = page.getByRole("searchbox", { name: "Search operations" });
      await search.fill("PATCH");
      await search.press("Enter");
      await page.waitForURL(/q=PATCH/);
      expect(await page.locator(".api-row").first().getAttribute("aria-expanded")).toBe("false");
      expect(await page.locator('.api-row [data-method]:not([data-method="PATCH"])').count()).toBe(0);
      await page.reload();
      expect(await search.inputValue()).toBe("PATCH");
    } finally {
      await page.close();
    }
  }, 45_000);
}

test("API group headings leave the hover background to routes", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  try {
    await page.goto(new URL("/en/apps/spaces/api", server.url).href);
    const group = page.locator(".api-group").filter({ has: page.getByRole("heading", { name: /Spaces \/ Invitations/ }) });
    const heading = group.locator(":scope > summary");
    const route = group.locator(".api-row").first();
    await hoverInPlace(heading);
    await settled(page);
    expect(await heading.evaluate((el) => el.matches(":hover"))).toBe(true);
    expect(await heading.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgba(0, 0, 0, 0)");
    await hoverInPlace(route);
    await settled(page);
    expect(await route.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe("rgba(0, 0, 0, 0)");
  } finally {
    await page.close();
  }
}, 30_000);

test("the three flat choices work with arrow keys without JavaScript", async () => {
  const page = await browser.newPage({ javaScriptEnabled: false, viewport: { width: 390, height: 800 } });
  try {
    await page.goto(new URL("/en/apps/spaces/api?op=GET+%2F", server.url).href);
    const views = page.getByRole("radiogroup", { name: "Operation view" });
    await views.getByRole("radio", { name: "Reference" }).focus();
    for (const [direction, name] of [
      ["ArrowRight", "TypeScript"],
      ["ArrowRight", "cURL"],
      ["ArrowLeft", "TypeScript"],
      ["ArrowLeft", "Reference"],
    ] as const) {
      await page.keyboard.press(direction);
      expect(await views.getByRole("radio", { name, checked: true }).count()).toBe(1);
      if (name === "Reference") await page.locator("#responses").waitFor();
      else await page.getByRole("region", { name: name + " example" }).waitFor();
    }
  } finally {
    await page.close();
  }
}, 30_000);

test("the Apps footer keeps its links in a compact row, and wraps on a phone", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.goto(new URL("/en/apps", server.url).href);
    const footer = page.locator("[data-fibel-footer]");
    await footer.scrollIntoViewIfNeeded();
    for (const width of [1440, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await settled(page);
      const box = await footer.boundingBox();
      expect(box!.height).toBeLessThanOrEqual(width === 1440 ? 40 : 88);
      expect(await footer.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await footer.getByRole("link", { name: "Source" }).waitFor();
      await footer.getByRole("link", { name: "Imprint" }).waitFor();
    }
  } finally {
    await page.close();
  }
}, 30_000);

test("Escape closes search before the mobile navigation and returns focus to the menu button", async () => {
  const page = await browser.newPage({ viewport: { width: 320, height: 800 }, reducedMotion: "reduce" });
  try {
    await page.goto(new URL("/en/apps/spaces/api?op=GET+%2F", server.url).href);
    const menu = page.locator("[data-nav-toggle]");
    const sidebar = page.locator("[data-sidebar]");
    await menu.click();
    await sidebar.locator(".fibel-subnav [aria-current]").focus();
    await page.keyboard.press("Control+k");
    const search = page.locator("[data-search-input]");
    await search.waitFor();
    await page.keyboard.press("Escape");
    await search.waitFor({ state: "hidden" });
    expect(await menu.getAttribute("aria-expanded")).toBe("true");
    await sidebar.locator(".fibel-subnav [aria-current]").focus();
    await page.keyboard.press("Shift+Escape");
    expect(await menu.getAttribute("aria-expanded")).toBe("true");
    await page.keyboard.press("Escape");
    expect(await menu.getAttribute("aria-expanded")).toBe("false");
    expect(await sidebar.getAttribute("data-open")).toBe("false");
    expect(await menu.evaluate((el) => el === document.activeElement)).toBe(true);
  } finally {
    await page.close();
  }
}, 45_000);

test("app icons and visible section links share the theme accent without numbering titles", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  try {
    for (const theme of ["light", "dark"]) {
      await page.context().addCookies([{ name: "cloud_docs_theme", value: theme, url: server.url.href }]);
      await page.goto(new URL("/en/apps", server.url).href);
      await settled(page);
      const state = await page.evaluate(() => {
        const sample = document.createElement("span");
        sample.style.color = "var(--fibel-accent)";
        document.body.append(sample);
        const accent = getComputedStyle(sample).color;
        sample.remove();
        const icons = Array.from(document.querySelectorAll(".fibel-sidebar-link .ti"));
        const links = Array.from(document.querySelectorAll("main .heading-copy"));
        const meta = Array.from(document.querySelectorAll("main .page-chip > svg, main .page-chip-action"));
        const colors = [...icons, ...links, ...meta].map((el) => getComputedStyle(el).color);
        return {
          accent,
          icons: icons.length,
          links: links.length,
          meta: meta.length,
          colors: [...new Set(colors)],
          alwaysVisible: links.every((el) => getComputedStyle(el).opacity === "1"),
          aligned: Array.from(document.querySelectorAll(".fibel-prose h2")).every(
            (el) => getComputedStyle(el, "::before").content === "none" && !/^\d/.test(el.textContent?.trim() ?? ""),
          ),
        };
      });
      expect(state.icons).toBeGreaterThan(10);
      expect(state.links).toBeGreaterThan(1);
      expect(state.meta).toBe(4);
      expect(state.alwaysVisible).toBe(true);
      expect(state.colors).toEqual([state.accent]);
      expect(state.aligned).toBe(true);
    }
  } finally {
    await page.close();
  }
}, 30_000);

test("the reader keeps its navigation in place and links to the current operation's heading", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  try {
    await page.addInitScript(() => {
      Object.defineProperty(window, "__ssr_reload", { value: true });
      Object.defineProperty(navigator, "clipboard", {
        value: {
          writeText: async (value: string) => {
            document.body.dataset.clip = value;
          },
        },
      });
    });
    let x: number[] | undefined;
    let sidebarWidth: number | undefined;
    for (const path of [
      "/en/apps",
      "/en/apps/spaces",
      "/en/apps/spaces/api?op=POST+%2F",
      "/en/code/shared-inbox",
      "/en/docs/build/define-app",
      "/en/ui/v2/lists-and-tables",
    ]) {
      // The reader is ready before the embedded UI examples finish loading.
      await page.goto(new URL(path, server.url).href, { waitUntil: "domcontentloaded" });
      await settled(page);
      const positions = await page
        .locator(".fibel-topbar .fibel-header-link")
        .evaluateAll((links) => links.map((link) => link.getBoundingClientRect().x));
      expect(positions).toHaveLength(4);
      x ??= positions;
      expect(positions).toEqual(x);
      const bounds = await page.locator("[data-sidebar]").boundingBox();
      expect(bounds?.x).toBe(0);
      sidebarWidth ??= bounds?.width;
      expect(bounds?.width).toBe(sidebarWidth);
      expect(bounds?.width).toBeGreaterThan(200);
      expect(await page.locator("[data-sidebar] .fibel-navigation").count()).toBe(1);
      expect(await page.locator(".fibel-brand > img.fibel-logo").getAttribute("src")).toBe("/assets/logo.svg");
      expect(await page.locator("[data-sidebar] details details").count()).toBe(0);
      const hierarchy = await page.locator("[data-sidebar] details.group[open]").evaluateAll((groups) =>
        groups.every((group) => {
          const heading = getComputedStyle(group.querySelector("summary")!);
          const links = Array.from(group.querySelectorAll("a"));
          return links.every((link) => {
            const css = getComputedStyle(link);
            return parseFloat(css.fontSize) < parseFloat(heading.fontSize) && Number(css.fontWeight) <= Number(heading.fontWeight);
          });
        }),
      );
      expect(hierarchy).toBe(true);
      if (path === "/en/docs/build/define-app") {
        expect(await page.locator("[data-sidebar] [data-parent]").innerText()).toBe("Build an app");
        expect(await page.locator("[data-sidebar] .fibel-subnav a").first().innerText()).toBe("Overview");
        expect(await page.locator(".fibel-subnav [aria-current=page]").getAttribute("href")).toBe(path);
      }
      if (path === "/en/ui/v2/lists-and-tables") {
        const groups = page.locator("[data-sidebar] details.group");
        expect(await groups.locator(":scope > summary").allInnerTexts()).toEqual(["Start", "Components", "PWA", "Existing"]);
        expect(await page.locator("[data-sidebar] details.group[open] > summary").allInnerTexts()).toEqual(["Start", "Components"]);
      } else {
        expect(await page.locator("[data-sidebar] details:not([open])").count()).toBe(0);
      }
      expect((await page.locator(".fibel-topbar").boundingBox())?.height).toBe(64);
      if (path === "/en/apps") {
        expect(await page.locator(".fibel-prose pre").first().getAttribute("tabindex")).toBe("0");
        expect(await page.locator(".fibel-table-scroll").first().getAttribute("tabindex")).toBe("0");
        const heading = page.locator(".fibel-prose h2").first();
        const copy = heading.getByRole("button");
        expect(await copy.evaluate((el) => getComputedStyle(el).opacity)).toBe("1");
        await copy.click();
        await settled(page);
        expect(await page.locator("body").getAttribute("data-clip")).toBe(page.url() + "#start-with-a-task");
        expect(
          await page
            .locator(".fibel-table-scroll")
            .first()
            .evaluate((el) => getComputedStyle(el).borderRadius),
        ).toBe("0px");
        expect(
          await page
            .locator("th + th")
            .first()
            .evaluate((el) => getComputedStyle(el).borderLeftWidth),
        ).toBe("1px");
      }
      if (path.includes("?op")) {
        const group = page.locator(".api-section").first();
        const summary = group.locator(".api-group > summary");
        expect(await summary.locator("button").count()).toBe(0);
        const link = group.locator(":scope > .heading-anchor > button");
        await summary.click();
        expect(await group.locator(".api-group").getAttribute("open")).toBeNull();
        await link.focus();
        await page.keyboard.press("Enter");
        expect(await page.locator("body").getAttribute("data-clip")).toBe(
          page.url() + "#" + (await summary.locator("h2").getAttribute("id")),
        );
        expect(await group.locator(".api-group").getAttribute("open")).toBeNull();
        await summary.click();
        const copy = page.getByRole("button", { name: "Copy link to Request body" });
        await copy.focus();
        await page.keyboard.press("Enter");
        expect(await page.locator("body").getAttribute("data-clip")).toBe(page.url() + "#request-body");
      }
      await page.evaluate(() => window.scrollTo(0, 200));
      // Scrolling can move a link out from under the pointer. The header only depends on the compact state.
      await page.locator("html[data-compact-nav]").waitFor({ state: "attached" });
      expect((await page.locator(".fibel-topbar").boundingBox())?.height).toBe(36);
      expect(
        await page.locator(".fibel-topbar .fibel-header-link").evaluateAll((links) => links.map((link) => link.getBoundingClientRect().x)),
      ).toEqual(x);
    }
  } finally {
    await page.close();
  }
}, 45_000);
