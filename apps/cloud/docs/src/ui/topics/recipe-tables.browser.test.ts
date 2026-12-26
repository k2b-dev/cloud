import { afterAll, beforeAll, expect, test } from "bun:test";
import { LIST_QUERY_MAX_LENGTH } from "@k2b/ui/v2/list-query";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../../../../../packages/ui/test/browser";
import { registerSsrTestPlugin } from "../../../../../../packages/ui/test/ssr-test-plugin";

// All tests importing this server share its module cache. Compile and serve its islands with the same site config.
registerSsrTestPlugin(await import("../../ssr"));
await (await import("../../build-assets")).buildAssets();
const { default: app } = await import("../../server");

const base = "/en/ui/v2/recipe/";
const tables = [
  { name: "article-table", column: "person", label: "Consignor", sort: "Price", search: "A-8245" },
  { name: "receipt-table", column: "person", label: "Counterparty", sort: "Gross", search: "IN-2026-1840" },
  { name: "filtered-table", column: "customer", label: "Customer", sort: "Amount", search: "A-1047" },
] as const;

for (const { name, column, search } of tables) {
  test(`${name} renders only the requested layout and supported query in private HTML`, async () => {
    const cookie = (layout: unknown) => encodeURIComponent(JSON.stringify({ [name]: layout, other: { hidden: ["privateNeighbor"] } }));
    const request = async (value: string) => {
      const url = `https://example.test${base}${name}?q=${search}&other=privateParam&view=privateView&tab=privateTab&display=privateDisplay&customer=privateCustomer`;
      const response = await app.fetch(
        new Request(url, {
          headers: { Cookie: `session=privateCookie; k2_table_layouts=${value}`, Authorization: "Bearer privateHeader" },
        }),
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("private, no-cache");
      expect(response.headers.get("vary")).toContain("Cookie");
      const html = await response.text();
      expect(html).toMatch(/<main\b[^>]*data-recipe="hydrating"/);
      expect(html).toContain(`data-layout="${name}"`);
      expect(html).toContain(`value="${search}"`);
      expect(html).not.toMatch(/private(?:Neighbor|Cookie|Param|View|Tab|Display|Header|Customer)|k2_table_layouts/);
      return html;
    };
    const hidden = await request(cookie({ hidden: [column] }));
    expect(hidden).not.toContain(`data-column="${column}"`);
    const changed = await request(cookie({ widths: { [column]: 237 } }));
    expect(changed).toContain(`data-column="${column}"`);
    expect(changed).toContain(`data-preferences="{&quot;widths&quot;:{&quot;${column}&quot;:237}}"`);
    const broken = await request("%broken");
    expect(broken).toContain(`data-column="${column}"`);
    expect(broken).toContain('data-preferences="{}"');
  });
}

test("named scenes and other recipes keep their own initial state", async () => {
  const cookie = encodeURIComponent(JSON.stringify({ "filtered-table": { hidden: ["amount"] } }));
  const request = (path: string) =>
    app.fetch(new Request(`https://example.test${base}${path}`, { headers: { cookie: `k2_table_layouts=${cookie}` } }));
  const scene = await (await request("filtered-table?state=threeColumns&q=foreignSearch")).text();
  expect(scene).toContain('data-column="amount"');
  expect(scene).not.toContain('data-column="customer"');
  expect(scene).not.toContain("foreignSearch");
  expect(await (await request("table?q=foreignSearch")).text()).not.toContain("foreignSearch");
  expect((await request("filtered-table?state=constructor")).status).toBe(404);
});

type Browser = Awaited<ReturnType<typeof launchBrowser>>;
type Page = Awaited<ReturnType<Browser["newPage"]>>;
let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
beforeAll(async () => {
  browser = await launchBrowser();
  server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => app.fetch(request) });
}, launchHookMs);
afterAll(async () => {
  try {
    await browser?.close();
  } finally {
    server?.stop(true);
  }
});

const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: true });
const ready = async (page: Page) => {
  await page.locator('[data-recipe="ready"]').waitFor();
  await settled(page);
};

// Compare the original response with the interactive island, including the result, sort and view.
const snapshot = (page: Page, html?: string) =>
  page.evaluate((html) => {
    const doc = html ? new DOMParser().parseFromString(html, "text/html") : document;
    // The server also supplies a separate phone list next to the table.
    const table = doc.querySelector("table");
    return {
      search: doc.querySelector<HTMLInputElement>('input[type="search"]')?.value,
      preferences: table?.dataset.preferences,
      columns: [...doc.querySelectorAll("col[data-column]")].map((item) => item.getAttribute("data-column")),
      sort: doc.querySelector('th[aria-sort="descending"]')?.textContent,
      tab: doc.querySelector('nav [aria-current="page"]')?.textContent,
      groups: [...doc.querySelectorAll("tr[data-group]")].map((item) => item.textContent),
      rows: [...(table ?? doc).querySelectorAll('a[href^="#/"]')].map((item) => item.getAttribute("href")),
    };
  }, html);

const reload = async (page: Page) => {
  const before = await snapshot(page);
  const response = await page.reload();
  expect(await snapshot(page, await response!.text())).toEqual(before);
  await ready(page);
  expect(await snapshot(page)).toEqual(before);
};

for (const { name, column, label, sort, search } of tables) {
  test(`${name} keeps personal columns and confirmed list changes through history and reload`, async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 720 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    const errors = pageErrors(page);
    try {
      await page.addInitScript("window.__ssr_reload = true");
      await page.goto(`http://127.0.0.1:${server.port}${base}${name}?view=unused`);
      await ready(page);
      await button(page, "Columns").click();
      await page.getByRole("checkbox", { name: label, exact: true }).uncheck();
      await button(page, "Done").click();
      expect((await snapshot(page)).columns).not.toContain(column);
      await page.getByRole("separator").first().press("ArrowLeft");
      const start = await snapshot(page);
      expect(start.preferences).toContain("widths");
      const input = page.getByRole("searchbox");
      if (name === "article-table") {
        await page.clock.install({ time: new Date("2026-12-20T12:00:00Z") });
        await page.clock.pauseAt(new Date("2026-12-20T12:00:01Z"));
        await input.fill("Camera");
        await input.fill(search);
        expect(new URL(page.url()).searchParams.has("q")).toBe(false);
        await page.clock.runFor(200);
        await page.clock.resume();
      } else await input.fill(search);
      await page.waitForURL((url) => url.searchParams.get("q") === search);
      await input.fill("x".repeat(LIST_QUERY_MAX_LENGTH + 1));
      expect(await input.inputValue()).toBe(search);
      await page.goBack();
      await page.locator("table").waitFor();
      expect(await input.inputValue()).toBe("");
      // The open tab names its count again once the whole list has loaded.
      await page.waitForFunction((tab) => document.querySelector('nav [aria-current="page"]')?.textContent === tab, start.tab);
      await page.goForward();
      await page.locator(`table a[href$="/${search}"]`).waitFor();
      expect(await input.inputValue()).toBe(search);
      await page
        .getByRole("columnheader", { name: new RegExp(sort) })
        .getByRole("link")
        .click();
      await page.waitForURL((url) => url.searchParams.get("sort") === "amount.desc");
      await page.goBack();
      await page.locator('th[aria-sort="ascending"]').waitFor();
      expect(await page.getByRole("searchbox").inputValue()).toBe(search);
      await page.goForward();
      await page.locator('th[aria-sort="descending"]').waitFor();
      expect((await snapshot(page)).sort).toBe(sort);
      await reload(page);
      if (name === "article-table") {
        await button(page, /Sold/).click();
        await page.waitForURL((url) => url.searchParams.get("tab") === "sold");
        await button(page, "Tiles").click();
        await page.waitForURL((url) => url.searchParams.get("display") === "tiles");
        await reload(page);
        await page.goBack();
        await page.getByRole("table").waitFor();
        await page.goForward();
        await page.getByRole("list", { name: "Items" }).waitFor();
      } else if (name === "filtered-table") {
        await button(page, /This week/).click();
        await page.waitForURL((url) => url.searchParams.get("tab") === "week");
        await reload(page);
        await button(page, "Clear search").click();
        await button(page, "Reset").click();
        await button(page, /^All orders/).click();
        await reload(page);
        await button(page, /All orders 34/).waitFor();
      } else {
        await button(page, "Group: Due date").click();
        await page.getByRole("menuitemradio", { name: "Receipt type" }).click();
        await page.waitForURL((url) => url.searchParams.get("group") === "kind");
        await button(page, "Filter").click();
        await page.getByRole("menuitem", { name: "Status" }).click();
        await page.getByRole("option", { name: "Open" }).click();
        await page.keyboard.press("Escape");
        await page.waitForURL((url) => url.searchParams.get("status") === "open");
        await reload(page);
        await page.goBack();
        await button(page, "Remove filter Status").waitFor({ state: "hidden" });
        await page.goForward();
        await button(page, "Remove filter Status").waitFor();
      }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);
}

test("the order headers stay pinned in the inline and tablet previews", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  const errors = pageErrors(page);
  const origin = `http://127.0.0.1:${server.port}`;
  try {
    await page.goto(`${origin}/en/ui/v2/lists-and-tables?display=list&sort=person.desc`, { waitUntil: "domcontentloaded" });
    const example = page.locator("figure#editable-table[data-measured]");
    await example.evaluate((node) => node.scrollIntoView({ block: "center", behavior: "instant" }));
    await settled(page);
    for (const device of ["Browser", "Tablet"]) {
      if (device === "Tablet") {
        await example.getByRole("radio", { name: device }).click();
        await example.frameLocator("iframe").locator('[data-recipe="ready"]').waitFor();
      }
      const root = device === "Browser" ? example : example.frameLocator("iframe");
      const orders = root.getByRole("table", { name: "Orders" });
      await orders.evaluate((table) => table.closest(".k2-scroll")!.scrollTo(0, 220));
      await settled(page);
      const position = () =>
        orders.evaluate((table) => {
          const pane = table.closest(".k2-scroll")!;
          return [pane.scrollTop, table.querySelector("thead")!.getBoundingClientRect().top - pane.getBoundingClientRect().top];
        });
      expect(await position()).toEqual([220, 0]);
      await orders.getByRole("link", { name: "Gross", exact: true }).press("Enter");
      await settled(page);
      expect(await orders.locator("th[aria-sort]").textContent()).toBe("Gross");
      expect(await position()).toEqual([220, 0]);
    }
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 60_000);

test("a standalone article sort keeps its focused heading", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  const errors = pageErrors(page);
  const origin = `http://127.0.0.1:${server.port}`;
  try {
    await page.goto(`${origin}${base}article-table?display=list&sort=consignment.desc`, { waitUntil: "domcontentloaded" });
    await ready(page);
    // The rows of the first page, 18, do not fill the view, so the next page loads by itself, also after the page is
    // ready. Read the rows only once the table draws one of that page.
    await page.locator("table").first().locator('a[href^="#/"]').nth(18).waitFor();
    const sort = page.getByRole("link", { name: "Consignment", exact: true });
    expect(await page.locator('th[aria-sort="descending"]').textContent()).toBe("Consignment");
    const current = await snapshot(page);
    await page.clock.install({ time: new Date("2026-03-02T09:00:00Z") });
    await page.clock.pauseAt(new Date("2026-03-02T09:01:00Z"));
    await sort.press("Enter");
    expect(await snapshot(page)).toEqual(current);
    expect(await sort.getAttribute("aria-busy")).toBe("true");
    expect(await sort.evaluate((node) => node === document.activeElement)).toBe(true);
    await page.clock.runFor(150);
    await page.clock.resume();
    await page.waitForURL((url) => url.searchParams.get("sort") === "consignment.asc");
    expect(await page.locator('th[aria-sort="ascending"]').textContent()).toBe("Consignment");
    expect(await sort.evaluate((node) => node === document.activeElement)).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

test("Escape cancels an early edit while the browser is still loading its controls", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 800 }, reducedMotion: "reduce" });
  const errors = pageErrors(page);
  const blocked = Promise.withResolvers<void>();
  const loaded = Promise.withResolvers<void>();
  page.setDefaultTimeout(7500);
  try {
    await page.route("**/_ssr/*.js", async (route) => {
      const response = await route.fetch();
      const editor = (await response.text()).includes("k2-cell-actions");
      if (editor) await blocked.promise;
      await route.fulfill({ response });
      if (editor) loaded.resolve();
    });
    await page.goto(`http://127.0.0.1:${server.port}${base}editable-table`, { waitUntil: "domcontentloaded" });
    await ready(page);
    const gross = button(page, "Edit Gross, 1,280.00").first();
    await gross.press("Enter");
    const status = page.getByText("Loading editor…");
    await status.waitFor();
    await page.keyboard.press("Escape");
    await status.waitFor({ state: "hidden" });
    blocked.resolve();
    await loaded.promise;
    await settled(page);
    const field = page.getByRole("textbox", { name: "Edit Gross" });
    expect(await field.count()).toBe(0);
    await gross.press("Enter");
    expect(await field.inputValue()).toBe("1280.00");
    expect(errors).toEqual([]);
  } finally {
    blocked.resolve();
    await page.close();
  }
}, 30_000);

for (const width of [1440, 390]) {
  test(`editable order scenes open a real draft with the appropriate controls at ${width} px`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 800 }, reducedMotion: "reduce", hasTouch: width < 600 });
    const errors = pageErrors(page);
    page.setDefaultTimeout(7500);
    const scene = async (name: string) => {
      await page.goto(`http://127.0.0.1:${server.port}${base}editable-table?state=${name}`);
      await ready(page);
    };
    try {
      await scene("amount");
      const layer = page.getByRole("group", { name: "Edit Gross", exact: true });
      const field = layer.getByRole("textbox");
      expect(await field.inputValue()).toBe("1450");
      await layer.getByRole("button", { name: "Save", exact: true }).click();
      await layer.waitFor({ state: "detached" });
      expect(await page.locator("body").innerText()).toContain("€1,450");
      await scene("retry");
      expect(await field.inputValue()).toBe("1450");
      await button(page, "Try again").click();
      await layer.waitFor({ state: "detached" });
      await scene("conflict");
      expect(await field.isEditable()).toBe(false);
      expect(await layer.getByRole("alert").innerText()).toContain("1,530");
      await scene("choice");
      await page.getByRole("listbox").waitFor();
      await scene("date");
      await page.getByRole("grid").waitFor();
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60000);
}
