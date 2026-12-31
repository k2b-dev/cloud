import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type axeCore from "axe-core";
import type { Browser, Page } from "playwright";
import type { states } from "../../skills/k2b-ui/recipes/editable-table";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { ownerlessGuard } from "../../test/ownerless-guard";
import { bundleV2Entry, splitV2Entry } from "../../test/v2-bundle";
import { describeV2Page, measureV2Layout } from "./testing";

const css = await Bun.file(join(import.meta.dir, "v2.css")).text();
declare global {
  interface Window {
    axe?: typeof axeCore;
    /** Leaves for another page of the shell, as a finished action does. */
    __swapPage?: (href: string) => Promise<void>;
  }
}
const root = mkdtempSync(join(tmpdir(), "editable-table-"));
let browser: Browser;
let bundle: string;
let render: typeof import("../../test/v2-editable-table.server").render;

beforeAll(async () => {
  const file = join(root, "render.js");
  await Bun.write(file, await bundleV2Entry("v2-editable-table.server.tsx", "ssr"));
  ({ render } = await import(file));
  [browser, bundle] = await Promise.all([launchBrowser(), bundleV2Entry("v2-editable-table.client.tsx", "dom")]);
}, launchHookMs);

afterAll(async () => {
  await browser?.close();
  rmSync(root, { recursive: true, force: true });
});

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const row = (page: Page, id: string) => page.getByRole("row").filter({ hasText: id });
const search = (page: Page) => page.getByRole("searchbox");
const headings = (page: Page) => page.getByRole("columnheader").allTextContents();

for (const width of [390, 820]) {
  test(
    `editable orders keep search, filter and grouping in one line at ${width} px`,
    () =>
      example(
        "",
        async (page) => {
          const group = button(page, "Group by");
          const filter = button(page, "Filter");
          await group.waitFor();
          const [box, funnel, choice] = await Promise.all([search(page), filter, group].map((target) => target.boundingBox()));
          if (!box || !funnel || !choice) throw new Error("Missing editable order control");
          expect(Math.abs(box.y + box.height / 2 - choice.y - choice.height / 2)).toBeLessThan(2);
          expect(Math.abs(box.y + box.height / 2 - funnel.y - funnel.height / 2)).toBeLessThan(2);
          if (width >= 660) await button(page, "Columns").waitFor();
          await group.tap();
          await page.getByRole("menuitemradio", { name: "Customer" }).tap();
          await button(page, "Group: Customer").waitFor();
          await button(page, "Oswald family").waitFor();
        },
        width,
      ),
    20000,
  );
}

function ordersDocument(scene: string, width: number) {
  const server = render(scene);
  return `<!doctype html><html lang="en-GB" class="${width < 1024 ? "dark" : "light"}"><head><meta charset="utf-8">${server.script}<style>${css}
      html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }
      .ti { display: inline-block; width: 1em; height: 1em; }
      </style></head><body class="k2-ui"><div id="root" data-scene="${scene}">${server.html}</div></body></html>`;
}

async function example(scene: keyof typeof states | "" | "virtual" | "exact", exercise: (page: Page) => Promise<void>, width = 1440) {
  const page = await browser.newPage({ viewport: { width, height: 800 }, hasTouch: width < 1024, reducedMotion: "reduce" });
  page.setDefaultTimeout(2500);
  const errors = pageErrors(page);
  try {
    // A sort heading is a link: it needs a page with an address.
    await page.route("https://orders.example.test/**", (route) =>
      route.fulfill({ contentType: "text/html; charset=utf-8", body: ordersDocument(scene, width) }),
    );
    await page.goto("https://orders.example.test/");
    const first = await page.locator("#root").innerText();
    expect(first).toContain(scene === "exact" ? "A-1042" : "Hallway cupboard");
    await page.addScriptTag({ content: bundle });
    expect(errors).toEqual([]);
    await page.locator("#root[data-hydrated]").waitFor();
    await settled(page);
    if (scene !== "virtual") expect(await page.locator("#root").innerText()).toBe(first);
    expect(await describeV2Page(page, "#root")).not.toContain("Problems");
    expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
    await exercise(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}

for (const width of [1440, 1024, 700, 390]) {
  test(`editable orders hydrate the server rows and adapt columns at ${width} px`, () =>
    example(
      "",
      async (page) => {
        const expected = ["Order", "Customer", "Status", "Gross", "Net", "Due"];
        expect(await headings(page)).toEqual(expected.slice(0, width === 390 ? 0 : width === 700 ? 4 : width === 1024 ? 5 : 6));
        await search(page).fill("Oswald");
        await page.getByText("Drawers", { exact: true }).locator("visible=true").waitFor();
        expect(await page.locator("#root").innerText()).not.toContain("Oak kitchen fronts");
        await search(page).fill("Stainless steel");
        await button(page, "clear the search").click();
        expect(await search(page).inputValue()).toBe("");
        expect(await page.locator("#root").innerText()).toContain("Oak kitchen fronts");
      },
      width,
    ));
}

test("the day stays visible beside the editable status at tablet width", () =>
  example(
    "date",
    async (page) => {
      expect(await headings(page)).toEqual(["Order", "Customer", "Status", "Due"]);
      expect(await row(page, "A-1042").textContent()).toContain("28 Nov 2026");
    },
    700,
  ));

test("the ungrouped orders keep the column head and its sort links in view when the pane scrolls", () =>
  example("", async (page) => {
    const table = page.getByRole("table", { name: "Orders" });
    const bounds = () =>
      table.evaluate((element) => {
        const view = element.closest(".k2-scroll")!;
        const top = view.getBoundingClientRect().top;
        const head = element.querySelector("thead")!;
        const sort = head.querySelector("a.k2-th-sort")!;
        const rect = sort.getBoundingClientRect();
        return {
          offset: view.scrollTop,
          head: head.getBoundingClientRect().top - top,
          first: element.querySelector("tbody tr")!.getBoundingClientRect().top - top,
          hit: sort.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)),
        };
      });
    const before = await bounds();
    await table.evaluate((element) => element.closest(".k2-scroll")!.scrollTo(0, 220));
    await settled(page);
    const scrolled = await bounds();
    expect(scrolled.offset).toBe(220);
    expect(scrolled.first).toBeCloseTo(before.first - 220, 0);
    expect(scrolled.head).toBeCloseTo(0, 0);
    expect(scrolled.hit).toBeTrue();
    const sort = table.getByRole("link", { name: "Gross", exact: true });
    await sort.click();
    await settled(page);
    expect(await table.locator("th[aria-sort]").textContent()).toContain("Gross");
    expect(await bounds()).toEqual(scrolled);
    await table.evaluate((element) => {
      const view = element.closest(".k2-scroll")!;
      view.scrollTop = view.scrollHeight;
    });
    await settled(page);
    const end = await bounds();
    expect(end.offset).toBeGreaterThan(scrolled.offset);
    await sort.press("Enter");
    await settled(page);
    expect(await table.locator('th[aria-sort="ascending"]').textContent()).toContain("Gross");
    expect(await bounds()).toEqual(end);
    await search(page).fill("Oswald");
    await settled(page);
    expect((await bounds()).offset).toBe(0);
  }));

test("group counts and gross totals follow the filtered orders, including closed ones", () =>
  example("", async (page) => {
    expect(await row(page, "A-1042").textContent()).toContain("€1,075.63");
    await search(page).fill("Oswald");
    await button(page, "Group by").click();
    await page.getByRole("menuitemradio", { name: "Customer" }).click();
    const group = button(page, "Oswald family");
    const header = page.getByRole("row").filter({ has: group });
    expect(await header.textContent()).toContain("Oswald family2");
    expect(await header.textContent()).toContain("€1,510 gross");
    await page.getByRole("columnheader", { name: /Gross/ }).getByRole("link").click();
    expect(await page.locator('th[aria-sort="descending"]').textContent()).toContain("Gross");
    expect(await page.getByRole("row").filter({ hasText: "A-" }).first().textContent()).toContain("A-1042");
    await page.getByRole("columnheader", { name: /Gross/ }).getByRole("link").click();
    expect(await page.getByRole("row").filter({ hasText: "A-" }).first().textContent()).toContain("A-1075");
    await group.press("Enter");
    expect(await row(page, "A-1042").count()).toBe(0);
    await group.press("Enter");
    await search(page).fill("A-1075");
    expect(await header.textContent()).toContain("€230 gross");
    expect(await row(page, "A-1075").textContent()).toContain("Closed");
  }));

const edit = (page: Page, column: string, id = "A-1042") => row(page, id).locator(`td[data-edit-column="${column}"] .k2-cell-edit`);
const overlay = (page: Page) => page.locator(".k2-table-edit");
const textbox = (page: Page) => overlay(page).getByRole("textbox");
const confirm = (page: Page) => overlay(page).locator(".k2-cell-actions").getByRole("button", { name: "Save", exact: true });
const focused = (page: Page) =>
  page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.className);

async function checkAccess(page: Page, include: string[], runOnly: string[]) {
  await page.addScriptTag({ path: Bun.resolveSync("axe-core/axe.min.js", import.meta.dir) });
  await settled(page);
  const problems = await page.evaluate(
    async ({ include, runOnly }) => {
      const { violations } = await window.axe!.run({ include: include.map((selector) => [selector]) }, { runOnly });
      return violations.map(({ id, nodes }) => [id, nodes.map((node) => node.target)]);
    },
    { include, runOnly },
  );
  expect(problems).toEqual([]);
}

for (const width of [1440, 390])
  test(
    `exact fields at ${width}: every cent survives and blank, zero and an empty date stay distinct`,
    () =>
      example(
        "exact",
        async (page) => {
          const phone = width === 390;
          const price = edit(page, "price");
          const launch = async (field: "price" | "due") => {
            if (phone) {
              await button(page, "Edit row").tap();
              if (field === "due") await overlay(page).getByRole("button", { name: "Due", exact: true }).tap();
            } else await edit(page, field).press("Enter");
          };
          const apply = async () => {
            if (!phone) {
              // the editor's frame is the box already: its check answers the pointer with the symbol alone
              await confirm(page).hover();
              await settled(page);
              expect(await confirm(page).evaluate((button) => getComputedStyle(button).backgroundColor)).toBe("rgba(0, 0, 0, 0)");
            }
            await confirm(page).click();
            await overlay(page).waitFor({ state: "detached" });
          };
          if (!phone) expect(await price.getAttribute("aria-label")).toContain("90,071,992,547,409.91");
          await launch("price");
          expect(await textbox(page).inputValue()).toBe("90071992547409.91");
          await textbox(page).fill("90071992547409.92");
          await page.keyboard.press("Enter");
          expect(await overlay(page).getByRole("alert").innerText()).toContain("too large");
          await textbox(page).fill("1.234");
          await page.keyboard.press("Enter");
          expect(await overlay(page).getByRole("alert").innerText()).toContain("2 decimal places");
          await textbox(page).fill("-90071992547409.91");
          await apply();
          expect(await page.locator("#root").innerText()).toContain("-9007199254740991");
          await launch("price");
          expect(await textbox(page).inputValue()).toBe("-90071992547409.91");
          await textbox(page).fill("");
          await apply();
          if (!phone) expect(await price.getAttribute("aria-label")).toContain("Empty");
          await launch("price");
          expect(await textbox(page).inputValue()).toBe("");
          await textbox(page).fill("0");
          await apply();
          await launch("price");
          expect(await textbox(page).inputValue()).toBe("0.00");
          await page.keyboard.press("Escape");
          await overlay(page).waitFor({ state: "detached" });
          await launch("due");
          await button(page, "Clear").click();
          expect(await overlay(page).locator(".k2-cell-date").innerText()).toBe("Empty");
          expect(await overlay(page).locator(".k2-cell-date").getAttribute("aria-label")).toContain("Empty");
          expect(await page.locator("#root").innerText()).toContain("2026-11-28");
          await apply();
          expect(await page.locator("#root").innerText()).not.toContain("2026-11-28");
          await launch("due");
          await page.getByRole("grid").waitFor();
          expect(await button(page, "Clear").count()).toBe(0);
        },
        width,
      ),
    30_000,
  );

test("only the pencil, double-click and keys open a cell, aligned exactly with its edges", () =>
  example("", async (page) => {
    const action = edit(page, "gross");
    const cell = action.locator("..");
    const before = await cell.boundingBox();
    await action.click();
    expect(await overlay(page).count()).toBe(0);
    await action.dblclick();
    await textbox(page).waitFor();
    await settled(page);
    expect(await focused(page)).toBe("Edit Gross");
    expect(await textbox(page).inputValue()).toBe("1280.00");
    expect(await overlay(page).innerText()).toContain("€");
    const after = await overlay(page).locator(".k2-cell-editor").boundingBox();
    for (const dimension of ["width", "height", "x", "y"] as const)
      expect(Math.abs(after![dimension] - before![dimension])).toBeLessThan(1);
    expect(await overlay(page).evaluate((node) => getComputedStyle(node).borderRadius)).toBe("0px");
    await textbox(page).fill("1330.15");
    await page.keyboard.press("Escape");
    expect(await overlay(page).count()).toBe(0);
    expect(await focused(page)).toContain("Edit Gross,");
    expect(await cell.innerText()).toContain("€1,280");
    const pencil = action.locator(".k2-icon");
    expect(await pencil.getAttribute("class")).toContain("ti-pencil");
    await pencil.click();
    await textbox(page).fill("1450");
    await page.keyboard.press("Enter");
    await overlay(page).waitFor({ state: "detached" });
    expect(await row(page, "A-1042").innerText()).toContain("€1,218.49");
    expect(await focused(page)).toContain("Edit Gross,");
    expect(await cell.boundingBox()).toEqual(before);
  }));

test("invalid numbers, failed validation and a click outside preserve the same draft", () =>
  example("", async (page) => {
    await edit(page, "gross").press("F2");
    await textbox(page).fill("12..35");
    await page.keyboard.press("Tab");
    await overlay(page).getByRole("alert").waitFor();
    expect(await textbox(page).getAttribute("aria-invalid")).toBe("true");
    expect(await textbox(page).inputValue()).toBe("12..35");
    await textbox(page).fill("-3");
    await page.keyboard.press("Enter");
    expect(await overlay(page).innerText()).toContain("positive amount");
    await textbox(page).fill("28.5");
    await search(page).click();
    expect(await overlay(page).innerText()).toContain("Save or discard this draft");
    expect(await textbox(page).inputValue()).toBe("28.5");
    await overlay(page).locator(".k2-cell-note").getByRole("button", { name: "Save" }).click();
    await overlay(page).waitFor({ state: "detached" });
    expect(await row(page, "A-1042").innerText()).toContain("€28.50");
  }));

test("a page swap waits for a changed cell like a click outside, and goes once it is decided", async () => {
  const origin = "https://orders.example.test";
  const shell = (html: string) =>
    html
      .replace("<body", '<body data-nav-shell="orders" data-nav-scope="/" data-nav-transition="none"')
      .replace('<div id="root"', '<div id="root" data-nav-root');
  const page = await browser.newPage({ viewport: { width: 1440, height: 800 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(2500);
  const errors = pageErrors(page);
  const orders = shell(ordersDocument("", 1440));
  // The same <html> and head as the orders page: a page that differs there is loaded as a document, not swapped in.
  const start = orders.replace(/<body[\s\S]*<\/body>/, shell('<body><div id="root"><h1>Start</h1></div></body>'));
  await page.route(`${origin}/**`, (route) =>
    route.fulfill({ contentType: "text/html; charset=utf-8", body: route.request().url().endsWith("/orders") ? orders : start }),
  );
  // In the session storage, so that a document load does not take the record with it.
  await page.addInitScript(() =>
    window.addEventListener("ssr:nav-fallback", (event) => {
      if (event instanceof CustomEvent) sessionStorage.setItem("fallback", event.detail.reason);
    }),
  );
  try {
    await page.goto(`${origin}/orders`);
    await page.addScriptTag({ content: bundle });
    await page.locator("#root[data-hydrated]").waitFor();
    await settled(page);
    await edit(page, "gross").press("F2");
    await textbox(page).fill("28,5");
    await page.evaluate(() => window.__swapPage?.("/start"));
    await overlay(page).getByText("Save or discard this draft").waitFor();
    expect(new URL(page.url()).pathname).toBe("/orders");
    expect(await textbox(page).inputValue()).toBe("28,5");
    await page.keyboard.press("Escape");
    await overlay(page).waitFor({ state: "detached" });
    // Not awaited: a swap that falls back loads a document, which would end this call before it can say why.
    await page.evaluate(() => void window.__swapPage?.("/start"));
    await page.getByRole("heading", { name: "Start" }).waitFor();
    expect(await page.evaluate(() => sessionStorage.getItem("fallback"))).toBeNull();
    expect(new URL(page.url()).pathname).toBe("/start");
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 20_000);

test("a clean draft permits a direct switch, a change requires a decision before another edit", () =>
  example("", async (page) => {
    const gross = edit(page, "gross");
    const customer = edit(page, "customer", "A-1051");
    await gross.press("Enter");
    await textbox(page).waitFor();
    await customer.locator(".k2-icon").click();
    await overlay(page).getByRole("textbox", { name: "Edit Customer" }).waitFor();
    const initial = await textbox(page).inputValue();
    await textbox(page).fill("Nora");
    expect(await gross.isDisabled()).toBe(true);
    await textbox(page).fill(initial);
    expect(await gross.isEnabled()).toBe(true);
    await textbox(page).fill("Nora");
    await settled(page);
    const box = await gross.boundingBox();
    await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await overlay(page).getByRole("status").waitFor();
    await settled(page);
    expect(await gross.locator(".k2-icon").evaluate((icon) => getComputedStyle(icon).opacity)).toBe("0");
    expect(await textbox(page).inputValue()).toBe("Nora");
    await page.keyboard.press("Escape");
    expect(await gross.isEnabled()).toBe(true);
    expect(await focused(page)).toContain("Edit Customer");
  }));

test("Tab and Shift+Tab skip read-only columns and locked rows after a successful save", () =>
  example("", async (page) => {
    await edit(page, "title").press("Enter");
    await textbox(page).fill("Hallway cupboard");
    await page.keyboard.press("Tab");
    await overlay(page).getByRole("textbox", { name: "Edit Customer" }).waitFor();
    expect(await row(page, "A-1042").innerText()).toContain("Hallway cupboard");
    await page.keyboard.press("Shift+Tab");
    await overlay(page).getByRole("textbox", { name: "Edit Order" }).waitFor();
    await page.keyboard.press("Escape");
    await edit(page, "title", "A-1051").press("Space");
    await page.keyboard.press("Shift+Tab");
    await overlay(page).getByRole("grid").waitFor();
    expect(await overlay(page).locator(".k2-cell-date").innerText()).toContain("28/11/2026");
  }));

for (const scene of ["longText", "scrollText"] as const) {
  test(`${scene} makes an existing long value readable on opening, before any input`, () =>
    example(scene, async (page) => {
      const action = edit(page, "customer");
      const before = await action.boundingBox();
      await action.press("Enter");
      await textbox(page).waitFor();
      await settled(page);
      const heights = await textbox(page).evaluate(async (field) => {
        const sizes: number[] = [];
        for (let frame = 0; frame < 8; frame++) {
          await new Promise(requestAnimationFrame);
          sizes.push(field.clientHeight);
        }
        return sizes;
      });
      expect(new Set(heights).size).toBe(1);
      const size = await textbox(page).evaluate((field) => ({
        width: field.clientWidth,
        height: field.clientHeight,
        overflow: field.scrollHeight - field.clientHeight,
      }));
      expect(size.width).toBeGreaterThan(before!.width);
      expect(size.width).toBeLessThanOrEqual(488);
      expect(size.height).toBeLessThanOrEqual(139);
      if (scene === "scrollText") expect(size.overflow).toBeGreaterThan(50);
      else expect(size.overflow).toBeLessThanOrEqual(1);
      await search(page).click();
      expect(await overlay(page).count()).toBe(0);
      await settled(page);
      expect(await action.boundingBox()).toEqual(before);
    }));
}

test("long text grows over the next cells, keeps its own scrollbar at the edge and leaves row heights alone", () =>
  example("", async (page) => {
    const action = edit(page, "customer"),
      before = await row(page, "A-1042").boundingBox();
    await action.press("Enter");
    await textbox(page).waitFor();
    const original = await overlay(page).boundingBox();
    await textbox(page).fill(
      "Winter and Partners Architects, planning for the conversion of the historic workshop in the old town. ".repeat(18),
    );
    await settled(page);
    const expanded = await overlay(page).boundingBox();
    expect(expanded!.width).toBeGreaterThan(original!.width);
    expect(expanded!.width).toBeLessThanOrEqual(488);
    expect(expanded!.height).toBeGreaterThan(original!.height);
    expect(expanded!.height).toBeLessThanOrEqual(139);
    const size = await textbox(page).evaluate((node) => {
      const b = node.getBoundingClientRect();
      return {
        extra: node.scrollHeight - node.clientHeight,
        end: node.closest(".k2-cell-editor")!.getBoundingClientRect().right - b.right,
      };
    });
    expect(size.extra).toBeGreaterThan(50);
    expect(size.end).toBeLessThanOrEqual(3);
    expect(await row(page, "A-1042").boundingBox()).toEqual(before);
    await page.keyboard.press("Escape");
    expect(await row(page, "A-1042").innerText()).toContain("Oswald family");
  }));

test("Tab and Shift+Tab traverse cells while the select and calendar are open", () =>
  example("", async (page) => {
    await edit(page, "customer").press("Enter");
    await page.keyboard.press("Tab");
    await page.getByRole("listbox").waitFor();
    await page.keyboard.press("Shift+Tab");
    await overlay(page).getByRole("textbox", { name: "Edit Customer" }).waitFor();
    await page.keyboard.press("Tab");
    await page.getByRole("listbox").waitFor();
    await page.keyboard.press("Tab");
    await overlay(page).getByRole("textbox", { name: "Edit Gross" }).waitFor();
    await page.keyboard.press("Tab");
    await page.getByRole("grid").waitFor();
    await page.keyboard.press("Shift+Tab");
    await overlay(page).getByRole("textbox", { name: "Edit Gross" }).waitFor();
  }));

for (const [field, scene] of [
  ["status", "revoked"],
  ["due", "conflict"],
] as const) {
  test(`Escape discards the ${field} draft even if ${scene} disables the picker`, () =>
    example(scene, async (page) => {
      await edit(page, field).press("Enter");
      await page.getByRole(field === "status" ? "listbox" : "grid").waitFor();
      await page.keyboard.press(field === "status" ? "ArrowDown" : "ArrowRight");
      await page.keyboard.press("Enter");
      await page.keyboard.press("Enter");
      await overlay(page).getByRole("alert").waitFor();
      expect(await overlay(page).evaluate((layer) => layer.contains(document.activeElement))).toBe(true);
      await page.keyboard.press("Escape");
      await overlay(page).waitFor({ state: "detached" });
    }));
}

test("the list opens at its current value, arrows change its highlight and Enter confirms only the draft", () =>
  example("choice", async (page) => {
    await edit(page, "status").press("Enter");
    const list = page.getByRole("listbox");
    await list.waitFor();
    expect(await list.getByRole("option", { selected: true }).innerText()).toContain("Draft");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await list.waitFor({ state: "hidden" });
    expect(await overlay(page).innerText()).toContain("In review");
    expect(await row(page, "A-1042").innerText()).toContain("Draft");
    await confirm(page).click();
    await overlay(page).waitFor({ state: "detached" });
    expect(await row(page, "A-1042").innerText()).toContain("In review");
  }));

test("the date trigger names its value and selectable days in adjacent months are legible", () =>
  example("date", async (page) => {
    await edit(page, "due").press("Enter");
    await page.locator(".k2-cal-day[data-outside]:not([data-disabled])").first().waitFor();
    await checkAccess(page, [".k2-table-edit", ".k2-dpop"], ["color-contrast", "label-content-name-mismatch"]);
    await overlay(page).getByRole("button", { name: "Edit Due, 28/11/2026" }).waitFor();
  }));

test("the day picker retains calendar dates, and Escape closes the picker before the draft", () =>
  example("date", async (page) => {
    // The first focus in the popup must already be on the chosen day. A late move lets
    // ArrowRight and Enter reach the previous-month button while the grid is visible.
    await page.evaluate(() => {
      document.addEventListener("focusin", (event) => {
        const target = event.target;
        if (target instanceof HTMLElement && target.closest(".k2-dpop")) {
          document.body.dataset.firstFocus ??= target.dataset.value ?? target.className;
        }
      });
    });
    await edit(page, "due").press("Enter");
    const days = page.getByRole("grid");
    const chosen = days.locator('.k2-cal-day[data-value="2026-11-28"]:focus');
    await chosen.waitFor();
    expect(await page.locator("body").getAttribute("data-first-focus")).toBe("2026-11-28");
    await page.keyboard.press("Escape");
    await days.waitFor({ state: "hidden" });
    const trigger = overlay(page).locator(".k2-cell-date");
    await overlay(page).locator(".k2-cell-date:focus").waitFor();
    await page.evaluate(() => delete document.body.dataset.firstFocus);
    await trigger.click();
    await chosen.waitFor();
    expect(await page.locator("body").getAttribute("data-first-focus")).toBe("2026-11-28");
    await page.keyboard.press("ArrowRight");
    await days.locator('.k2-cal-day[data-value="2026-11-29"]:focus').waitFor();
    await page.keyboard.press("Enter");
    await days.waitFor({ state: "hidden" });
    expect(await overlay(page).innerText()).toContain("29/11/2026");
    expect(await row(page, "A-1042").innerText()).toContain("28 Nov 2026");
    await confirm(page).click();
    await overlay(page).waitFor({ state: "detached" });
    expect(await row(page, "A-1042").innerText()).toContain("29 Nov 2026");
  }));

test("one lock names a computed column or a complete row, while an import locks just one field", () =>
  example("locked", async (page) => {
    const closed = row(page, "A-1047"),
      mixed = row(page, "A-1051");
    expect(await page.locator("thead .k2-cell-lock button").getAttribute("aria-description")).toContain("calculated");
    expect(await closed.locator(".k2-cell-edit").count()).toBe(0);
    expect(await closed.locator(".k2-cell-lock button").getAttribute("aria-description")).toContain("closed");
    expect(await mixed.locator(".k2-cell-lock button").getAttribute("aria-description")).toContain("import");
    expect(await edit(page, "gross", "A-1051").count()).toBe(0);
    await settled(page);
    const amount = mixed.locator('td[data-edit-column="gross"]');
    const lock = await amount.locator(".k2-cell-lock").boundingBox();
    const figures = await amount.locator(".k2-cell-line").boundingBox();
    expect(figures!.x - (lock!.x + lock!.width)).toBeGreaterThanOrEqual(4);
    await edit(page, "customer", "A-1051").press("Enter");
    expect(await textbox(page).inputValue()).toBe("Meadowvale Utilities");
  }));

for (const problem of ["retry", "conflict", "revoked"] as const) {
  test(`save result ${problem} keeps the draft and offers only safe actions`, () =>
    example(problem, async (page) => {
      await edit(page, "gross").press("Enter");
      await textbox(page).fill("1450");
      await page.keyboard.press("Enter");
      await overlay(page).getByRole("alert").waitFor();
      expect(await textbox(page).inputValue()).toBe("1450");
      if (problem === "conflict") await checkAccess(page, ["#root"], ["target-size"]);
      const other = edit(page, "gross", "A-1051");
      expect(await other.isDisabled()).toBe(true);
      if (problem === "retry") {
        expect(await textbox(page).isEditable()).toBe(true);
        await button(page, "Try again").click();
        await overlay(page).waitFor({ state: "detached" });
        expect(await row(page, "A-1042").innerText()).toContain("€1,450");
        expect(await other.isEnabled()).toBe(true);
      } else {
        expect(await textbox(page).isEditable()).toBe(false);
        expect(await confirm(page).isDisabled()).toBe(true);
        expect(await overlay(page).innerText()).toContain(problem === "conflict" ? "1,530" : "no longer edit");
        if (problem === "conflict") expect((await overlay(page).innerText()).match(/1,530/g)).toHaveLength(1);
        await button(page, "Copy draft").waitFor({ state: "visible" });
        await page.keyboard.press("Escape");
        expect(await overlay(page).count()).toBe(0);
        expect(await other.isEnabled()).toBe(true);
        if (problem === "revoked") expect(await row(page, "A-1042").locator(".k2-cell-edit").count()).toBe(0);
        else {
          await edit(page, "gross").press("Enter");
          expect(await textbox(page).inputValue()).toBe("1530.00");
        }
      }
    }));
}

for (const width of [320, 390]) {
  test(`the phone pencil opens fields over its row with finger-size controls at ${width} px`, () =>
    example(
      "",
      async (page) => {
        const pencil = page.getByRole("button", { name: "Edit row" }).first();
        await pencil.tap();
        await overlay(page).getByRole("button", { name: "Gross" }).tap();
        await textbox(page).waitFor();
        expect(await textbox(page).inputValue()).toBe("1280.00");
        expect(await textbox(page).evaluate((e) => getComputedStyle(e).fontSize)).toBe("16px");
        const box = await overlay(page).boundingBox();
        expect(box!.x).toBeGreaterThanOrEqual(-1);
        expect(box!.width + box!.x).toBeLessThanOrEqual(width + 1);
        await textbox(page).fill("1430");
        expect(await page.getByRole("button", { name: "Edit row" }).nth(1).isDisabled()).toBe(true);
        await confirm(page).tap();
        await overlay(page).waitFor({ state: "detached" });
        expect(await page.locator(".k2-table-phone .k2-row").first().innerText()).toContain("€1,430");
        await settled(page);
        expect(await pencil.isEnabled()).toBe(true);
        expect(await pencil.evaluate((button) => document.activeElement === button)).toBe(true);
      },
      width,
    ));
}

const push = (page: Page, change: string) =>
  page.evaluate((name) => {
    window.dispatchEvent(new CustomEvent("orders", { detail: name }));
  }, change);

for (const width of [1440, 390])
  test(`table group handoff: editing keeps the group visible and Escape reveals the focused cell at ${width}`, () =>
    example(
      "virtual",
      async (page) => {
        const phone = width === 390;
        const title = phone ? button(page, "Edit row").first() : edit(page, "title", "R-1000");
        if (phone) await title.tap();
        else await title.press("Enter");
        await textbox(page).fill("Draft");
        const visible = (el: Element) => {
          const box = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
        };
        await settled(page);
        expect(await button(page, "R-10").evaluate(visible)).toBe(true);
        await page
          .locator(phone ? ".k2-scroll:visible" : ".k2-table-scroll")
          .first()
          .evaluate((el) => el.scrollTo(0, 5900));
        await settled(page);
        expect(await button(page, "R-11").evaluate(visible)).toBe(true);
        expect(await textbox(page).inputValue()).toBe("Draft");
        await page.keyboard.press("Escape");
        await overlay(page).waitFor({ state: "detached" });
        await settled(page);
        expect(await title.evaluate((el) => el === document.activeElement)).toBe(true);
        expect(await title.evaluate(visible)).toBe(true);
      },
      width,
    ));

test("virtual scrolling, appending, a new order and a resize preserve the row, the same control and its draft", () =>
  example("virtual", async (page) => {
    await edit(page, "quantity", "R-1000").press("Enter");
    await textbox(page).fill("210");
    const input = await textbox(page).elementHandle();
    const original = await row(page, "R-1000").elementHandle();
    await page.locator(".k2-table-scroll").evaluate((el) => {
      el.scrollTop = 20_000;
    });
    await settled(page);
    expect(await page.locator("tr[data-virtual-index]").count()).toBeLessThan(80);
    expect(await page.locator("tr[data-virtual-index]").last().getAttribute("data-virtual-index").then(Number)).toBeGreaterThan(200);
    expect(await original!.evaluate((el) => el.isConnected)).toBe(true);
    await push(page, "more");
    await push(page, "sort");
    await settled(page);
    expect(await original!.evaluate((el) => el.isConnected)).toBe(true);
    await page.setViewportSize({ width: 390, height: 700 });
    await overlay(page).getByRole("button", { name: "Quantity" }).waitFor();
    expect(await textbox(page).inputValue()).toBe("210");
    await page.setViewportSize({ width: 1110, height: 700 });
    await settled(page);
    expect(await input!.evaluate((el) => el === document.activeElement)).toBe(true);
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    expect(await page.locator("body").getAttribute("data-write")).toBe("R-1000:1:210");
    expect(await page.locator("body").getAttribute("data-writes")).toBe("1");
    await push(page, "saved");
    await overlay(page).waitFor({ state: "detached" });
    await settled(page);
    expect(await focused(page)).toContain("Edit Quantity, 210");
    const visible = await row(page, "R-1000").boundingBox();
    expect(visible!.y).toBeGreaterThanOrEqual(0);
    expect(visible!.y + visible!.height).toBeLessThanOrEqual(701);
  }));

test("the row link is separate from edit, and restoring focus follows the new sort order", () =>
  example("virtual", async (page) => {
    const action = edit(page, "title", "R-1000");
    await action.click({ position: { x: 340, y: 20 } });
    expect(await page.locator("body").getAttribute("data-opened")).toBeNull();
    await action.press("Enter");
    await textbox(page).fill("Conversion");
    await page.keyboard.press("Enter");
    await overlay(page).waitFor({ state: "detached" });
    await settled(page);
    expect(await focused(page)).toContain("Edit Order, Conversion");
    await row(page, "R-1000").locator(".k2-row-open").click();
    expect(await page.locator("body").getAttribute("data-opened")).toBe("R-1000");
  }));

test("a hidden column or folded group keeps the draft, a new revision blocks it and shows the latest value", () =>
  example("virtual", async (page) => {
    await edit(page, "quantity", "R-1000").press("Enter");
    await textbox(page).fill("29");
    await push(page, "hide");
    await push(page, "fold");
    await settled(page);
    expect(await textbox(page).inputValue()).toBe("29");
    await push(page, "fold");
    await page.keyboard.press("Escape");
    await edit(page, "title", "R-1000").press("Enter");
    await textbox(page).fill("My own draft");
    await push(page, "revision");
    expect(await overlay(page).getByRole("alert").innerText()).toContain("Current value: Changed");
    expect(await textbox(page).inputValue()).toBe("My own draft");
    expect(await textbox(page).isEditable()).toBe(false);
    expect(await confirm(page).isDisabled()).toBe(true);
  }));

test("Tab does not activate a row folded out of the list during a save", () =>
  example("virtual", async (page) => {
    await edit(page, "quantity", "R-1000").press("Enter");
    await textbox(page).fill("33");
    await page.keyboard.press("Tab");
    await page.locator("body[data-write]").waitFor();
    await push(page, "fold");
    await push(page, "saved");
    await settled(page);
    expect(await overlay(page).count()).toBe(0);
    expect(await row(page, "R-1001").count()).toBe(0);
  }));

test("Tab skips date when the column disappears during a save", () =>
  example("", async (page) => {
    await edit(page, "gross").press("Enter");
    await textbox(page).fill("1300");
    await page.keyboard.press("Tab");
    await page.setViewportSize({ width: 850, height: 800 });
    await overlay(page).getByRole("textbox", { name: "Edit Order" }).waitFor();
    expect(await textbox(page).inputValue()).toBe("Archive shelving");
  }));

test("clearing a local filter after an interrupted save still requires a fresh row", () =>
  example("virtual", async (page) => {
    const quantity = edit(page, "quantity", "R-1000");
    await quantity.press("Enter");
    await textbox(page).fill("33");
    await page.keyboard.press("Enter");
    await page.locator("body[data-write]").waitFor();
    await push(page, "filter");
    await page.locator("body[data-aborted]").waitFor();
    await overlay(page).waitFor({ state: "detached" });
    await push(page, "filter");
    await quantity.press("Enter");
    expect(await overlay(page).getByRole("alert").innerText()).toContain("The result is unknown");
    expect(await textbox(page).isEditable()).toBe(false);
    expect(await confirm(page).isDisabled()).toBe(true);
    await page.keyboard.press("Escape");
    await overlay(page).waitFor({ state: "detached" });
    await push(page, "revision");
    await quantity.press("Enter");
    await textbox(page).fill("36");
    await page.keyboard.press("Enter");
    await page.locator('body[data-writes="2"]').waitFor();
    expect(await page.locator("body").getAttribute("data-write")).toBe("R-1000:2:36");
    await push(page, "saved");
    await overlay(page).waitFor({ state: "detached" });
  }));

for (const width of [1440, 390])
  test(`a blank error or lock reason leaves the draft visible and recoverable at ${width} px`, () =>
    example(
      "virtual",
      async (page) => {
        const phone = width === 390;
        if (phone) await button(page, "Edit row").first().tap();
        else await edit(page, "title", "R-1000").press("Enter");
        await textbox(page).fill("");
        await page.keyboard.press("Enter");
        const alert = overlay(page).getByRole("alert");
        expect(await alert.innerText()).toContain("The change was not saved.");
        expect(await textbox(page).isEditable()).toBe(true);
        await textbox(page).fill("My draft");
        await alert.waitFor({ state: "detached" });
        await push(page, "blank-lock");
        expect(await alert.innerText()).toContain("Read only");
        await button(page, "Copy draft").waitFor();
        expect(await textbox(page).inputValue()).toBe("My draft");
        expect(await textbox(page).isEditable()).toBe(false);
        await page.keyboard.press("Escape");
        await overlay(page).waitFor({ state: "detached" });
        await settled(page);
        expect(await focused(page)).toBe("Read only");
      },
      width,
    ));

for (const width of [1440, 390])
  test(`removing all editors keeps the lock and the separate open action at ${width} px`, () =>
    example(
      "virtual",
      async (page) => {
        const phone = width === 390;
        if (phone) await button(page, "Edit row").first().tap();
        else await edit(page, "title", "R-1000").press("Enter");
        await textbox(page).fill("Adopted order");
        await push(page, "read-only");
        await button(page, "Copy draft").waitFor();
        expect(await textbox(page).inputValue()).toBe("Adopted order");
        expect(await textbox(page).isEditable()).toBe(false);
        await page.keyboard.press("Escape");
        await overlay(page).waitFor({ state: "detached" });
        await settled(page);
        expect(await focused(page)).toBe("Read only");
        const lock = button(page, "Read only").first();
        expect(await lock.getAttribute("aria-description")).toBe("Nur Leserecht");
        expect(await page.locator(".k2-cell-edit, .k2-row-edit").count()).toBe(0);
        const open = page.locator(".k2-row-open:visible").first();
        if (phone) await open.tap();
        else {
          const line = open.locator("..");
          const gap = async () => {
            await settled(page);
            const text = await line.boundingBox();
            return (await lock.boundingBox())!.x - (text!.x + text!.width);
          };
          expect(await gap()).toBeGreaterThanOrEqual(4);
          await open.focus();
          expect(await gap()).toBeGreaterThanOrEqual(0);
          await open.press("Enter");
        }
        expect(await page.locator("body").getAttribute("data-opened")).toBe("R-1000");
      },
      width,
    ));

for (const change of ["revoke", "remove", "lock", "computed"]) {
  test(`an in-flight save is aborted on ${change}, only a readable draft survives`, () =>
    example("virtual", async (page) => {
      await edit(page, "quantity", "R-1000").press("Enter");
      await textbox(page).fill("834761");
      await page.keyboard.press("Enter");
      await page.locator("body[data-write]").waitFor();
      await push(page, change);
      await page.locator("body[data-aborted]").waitFor();
      await push(page, "saved");
      if (change === "lock" || change === "computed") {
        expect(await textbox(page).inputValue()).toBe("834761");
        expect(await textbox(page).isEditable()).toBe(false);
        expect(await overlay(page).getByRole("alert").innerText()).toContain(change === "lock" ? "Locked" : "Nur lesbar");
        await push(page, "revoke");
        expect(await overlay(page).count()).toBe(0);
      } else {
        expect(await overlay(page).count()).toBe(0);
        expect(await page.evaluate(() => Array.from(document.querySelectorAll("input"), (field) => field.value))).not.toContain("834761");
        expect(await page.locator("body").innerText()).not.toContain("834761");
      }
    }));
}

let modules: ReturnType<typeof splitV2Entry> | undefined;
for (const width of [1440, 390]) {
  for (const action of ["retry", "cancel"]) {
    test(`editor module at ${width} px: ${action} from the keyboard while the editor loads`, async () => {
      modules ??= splitV2Entry("v2-editable-table.client.tsx");
      const { outputs, scripts } = await modules;
      const live = [...outputs].find(([, output]) => Object.keys(output.inputs).some((path) => path.endsWith("v2/table-edit-live.tsx")));
      if (!live) throw new Error("Missing editor module");
      const page = await browser.newPage({ viewport: { width, height: 800 }, reducedMotion: "reduce" });
      const errors = pageErrors(page);
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let requests = 0;
      try {
        await page.route("https://orders.test/**", async (route) => {
          const name = new URL(route.request().url()).pathname.slice(1);
          if (!name) return route.fulfill({ contentType: "text/html", body: ordersDocument("exact", width) });
          if (name === live[0] && ++requests === 1) {
            await held;
            if (action === "retry") return route.abort();
          }
          const body = scripts.get(name);
          return route.fulfill({ status: body ? 200 : 404, contentType: "text/javascript", body });
        });
        await page.addInitScript({ content: ownerlessGuard });
        await page.goto("https://orders.test/");
        await page.addScriptTag({ type: "module", url: "https://orders.test/v2-editable-table.client.js" });
        await page.locator("#root[data-hydrated]").waitFor();
        const pencil = width === 390 ? button(page, "Edit row") : edit(page, "price");
        await pencil.press("Enter");
        const wait = page.locator(".k2-edit-wait");
        await wait.getByText("Loading editor…").waitFor();
        if (action === "cancel") {
          await page.keyboard.press("Escape");
          await wait.waitFor({ state: "detached" });
          const loaded = page.waitForResponse((response) => response.url().endsWith(live[0]));
          release();
          await loaded;
          await settled(page);
          expect(await overlay(page).count()).toBe(0);
          expect(await pencil.evaluate((element) => element === document.activeElement)).toBe(true);
          expect(requests).toBe(1);
        } else {
          release();
          const retry = button(page, "Try again");
          await retry.waitFor();
          await settled(page);
          expect(await retry.evaluate((element) => element === document.activeElement)).toBe(true);
          await page.keyboard.press("Tab");
          expect(await focused(page)).toBe("Discard");
          await page.keyboard.press("Escape");
          await wait.waitFor({ state: "detached" });
          expect(await pencil.evaluate((element) => element === document.activeElement)).toBe(true);
          await page.keyboard.press("Enter");
          await retry.waitFor();
          await page.keyboard.press("Enter");
          const input = overlay(page).locator("input").first();
          await input.waitFor();
          await settled(page);
          expect(await input.inputValue()).toBe("90071992547409.91");
          expect(await input.evaluate((element) => element === document.activeElement)).toBe(true);
          expect(requests).toBe(2);
        }
        expect(errors).toEqual([]);
      } finally {
        release();
        await page.close();
      }
    }, 30000);
  }
}
