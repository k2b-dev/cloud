import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, Page } from "playwright";
import type { states } from "../../skills/k2b-ui/recipes/filtered-table";
import { launchBrowser, launchHookMs, pageErrors, settled, storedCookie } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import { LIST_QUERY_MAX_LENGTH } from "./list-query";
import { describeV2Page, measureV2Layout } from "./testing";

const css = await Bun.file(join(import.meta.dir, "v2.css")).text();
const root = mkdtempSync(join(tmpdir(), "filtered-table-"));
let browser: Browser;
let bundle: string;
let render: typeof import("../../test/v2-filtered-table.server").render;

beforeAll(async () => {
  const file = join(root, "render.js");
  await Bun.write(file, await bundleV2Entry("v2-filtered-table.server.tsx", "ssr"));
  ({ render } = await import(file));
  [browser, bundle] = await Promise.all([launchBrowser(), bundleV2Entry("v2-filtered-table.client.tsx", "dom")]);
}, launchHookMs);

afterAll(async () => {
  await browser?.close();
  rmSync(root, { recursive: true, force: true });
});

const links = (page: Page) => page.locator('a[href^="#/auftraege/"]:visible');
const ids = (page: Page) => links(page).evaluateAll((nodes) => nodes.map((node) => node.getAttribute("href")?.split("/").pop()));
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const select = (page: Page, name: string) => page.getByRole("checkbox", { name, exact: true });
const heads = (page: Page) => page.getByRole("columnheader").allTextContents();

async function example(scene: keyof typeof states | "", exercise: (page: Page) => Promise<void>, width = 1440) {
  const page = await browser.newPage({ viewport: { width, height: 720 }, hasTouch: width < 1024, reducedMotion: "reduce" });
  page.setDefaultTimeout(2500);
  const errors = pageErrors(page);
  try {
    const server = render(scene);
    await page.route("https://example.test/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="de" data-theme="${width < 1024 ? "dark" : "light"}"><head><meta charset="utf-8">${server.script}<style>${css}
        html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }
        .ti { display: inline-block; width: 1em; height: 1em; }
        </style></head><body class="k2-ui"><div id="root" data-scene="${scene}">${server.html}</div></body></html>`,
      }),
    );
    await page.goto("https://example.test/orders");
    const visible = async () => ({
      ids: await ids(page),
      heads: await heads(page),
      search: await page.getByRole("searchbox").inputValue(),
    });
    const first = await visible();
    await page.addScriptTag({ content: bundle });
    expect(errors).toEqual([]);
    await page.locator("#root[data-hydrated]").waitFor();
    await settled(page);
    expect(await visible()).toEqual(first);
    expect(await describeV2Page(page, "#root")).not.toContain("Problems");
    expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
    await exercise(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}

test(
  "tabs, status, amount, search and reset operate on the complete order set",
  () =>
    example("", async (page) => {
      expect(await ids(page)).toEqual(["A-1042", "A-1047", "A-1051"]);
      await button(page, "Diese Woche 2 von 5").click();
      expect(await ids(page)).toEqual(["A-1047", "A-1051"]);
      await button(page, "Alle Aufträge 3 von 34").click();
      await button(page, "Filter Status ist Offen oder In Arbeit bearbeiten").click();
      await page.getByRole("option", { name: "In Arbeit" }).click();
      await page.keyboard.press("Escape");
      expect(await ids(page)).toEqual(["A-1042", "A-1051"]);
      await button(page, "Filter Betrag ab 500 € bearbeiten").click();
      const upper = page.getByLabel(/^Bis/);
      await upper.fill("760");
      await upper.press("Enter");
      await page.keyboard.press("Escape");
      expect(await ids(page)).toEqual(["A-1051"]);
      await button(page, "Filter Betrag entfernen").click();
      expect(await links(page).count()).toBe(9);
      await button(page, "Zurücksetzen").click();
      expect(new Set(await ids(page)).size).toBe(34);
      const search = page.getByRole("searchbox");
      await search.fill("winter");
      expect(await links(page).count()).toBe(5);
      await search.fill("A-1175");
      expect(await ids(page)).toEqual(["A-1175"]);
      await search.fill("x".repeat(LIST_QUERY_MAX_LENGTH + 1));
      expect(await search.inputValue()).toBe("A-1175");
      await search.fill("Edelstahl");
      await page.getByText("Keine passenden Aufträge").waitFor();
      await button(page, "Suche leeren").click();
      expect(await links(page).count()).toBe(34);
      expect(await search.evaluate((node) => node === document.activeElement)).toBe(true);
    }),
  15000,
);

test(
  "grouping, sorting and both ways back from details preserve selection and folded groups",
  () =>
    example("", async (page) => {
      const picked = select(page, "Küchenfront Eiche A-1047 auswählen");
      await picked.press("Space");
      await button(page, "Gruppieren").click();
      await page.getByRole("menuitemradio", { name: "Status" }).click();
      const fold = button(page, "Offen");
      expect(await page.getByRole("row").filter({ has: fold }).textContent()).toContain("2");
      await fold.press("Enter");
      await page
        .getByRole("columnheader", { name: /Betrag/ })
        .getByRole("button")
        .click();
      expect(await page.locator('th[aria-sort="descending"]').textContent()).toBe("Betrag");
      expect(await ids(page)).toEqual(["A-1047"]);
      await links(page).first().click();
      const dialog = page.getByRole("dialog");
      await dialog.getByText("Architekturbüro Winter").waitFor();
      await button(page, "Zurück zu Aufträgen").click();
      await dialog.waitFor({ state: "hidden" });
      await links(page).first().press("Enter");
      await dialog.waitFor();
      await page.goBack();
      await dialog.waitFor({ state: "hidden" });
      expect(await fold.getAttribute("aria-expanded")).toBe("false");
      expect(await picked.isChecked()).toBe(true);
      await button(page, "Gruppierung: Status").click();
      await page.getByRole("menuitemradio", { name: "Keine Gruppen" }).click();
      expect(await ids(page)).toEqual(["A-1047", "A-1042", "A-1051"]);
      await select(page, "Alle Aufträge auswählen").check();
      await button(page, "Summe anzeigen").click();
      await dialog.getByText("5.460 €").waitFor();
      await button(page, "Fertig").click();
      await page.getByRole("searchbox").fill("Regal");
      expect(await select(page, "Regal Archiv A-1051 auswählen").isChecked()).toBe(false);
    }),
  15000,
);

test("sorting the loaded orders in place keeps focus and skips the loading state", () =>
  example("", async (page) => {
    const sort = page.getByRole("columnheader", { name: /Betrag/ }).getByRole("button");
    const first = await links(page).first().elementHandle();
    await sort.press("Enter");
    expect(await ids(page)).toEqual(["A-1047", "A-1042", "A-1051"]);
    expect(await first!.evaluate((node) => node.isConnected)).toBe(true);
    expect(await sort.evaluate((node) => node === document.activeElement)).toBe(true);
    expect(await page.locator('th[aria-sort="descending"]').textContent()).toBe("Betrag");
    expect(await page.locator('table [aria-busy="true"], tr[data-loading]').count()).toBe(0);
  }));

test("hiding a sorted column exposes a way back, reset restores all columns", () =>
  example(
    "threeColumns",
    async (page) => {
      expect(await heads(page)).toEqual(["", "Auftrag", "Fällig", "Betrag"]);
      expect(await ids(page)).toEqual(["A-1051", "A-1047", "A-1042"]);
      await button(page, "Spalten").click();
      await select(page, "Fällig").uncheck();
      await button(page, "Fertig").click();
      expect(await heads(page)).toEqual(["", "Auftrag", "Betrag"]);
      await button(page, "Sortierte Spalte Fällig einblenden").click();
      expect(await page.locator('th[aria-sort="descending"]').textContent()).toBe("Fällig");
      await button(page, "Spalten").click();
      await button(page, "Standard wiederherstellen").click();
      expect(await heads(page)).toEqual(["", "Auftrag", "Kunde", "Status", "Fällig", "Betrag"]);
      expect(await storedCookie(page, "k2_table_layouts")).toBeUndefined();
    },
    820,
  ));

test(
  "phone order menu and tablet headers share the sort and selection",
  () =>
    example(
      "",
      async (page) => {
        expect(await heads(page)).toEqual([]);
        await page.getByRole("checkbox").first().tap();
        await page.getByRole("button", { name: /Sortierung/ }).tap();
        await page.getByRole("menuitemradio", { name: "Betrag ↓" }).tap();
        expect(await ids(page)).toEqual(["A-1047", "A-1042", "A-1051"]);
        await page.setViewportSize({ width: 700, height: 720 });
        await settled(page);
        expect(await heads(page)).toEqual(["", "Auftrag", "Kunde", "Status", "Betrag"]);
        expect(await page.locator('th[aria-sort="descending"]').textContent()).toBe("Betrag");
        expect(await select(page, "Einbauschrank Flur A-1042 auswählen").isChecked()).toBe(true);
        await button(page, "Spalten").tap();
        await select(page, "Fällig").check();
        await button(page, "Fertig").tap();
        expect(await heads(page)).toContain("Fällig");
      },
      390,
    ),
  15000,
);

test("a real empty search can recover", () =>
  example(
    "empty",
    async (page) => {
      expect(await page.getByRole("searchbox").inputValue()).toBe("Edelstahl");
      await button(page, "setz Suche und Filter zurück").click();
      expect(await links(page).count()).toBe(34);
    },
    390,
  ));

test("loading exposes neither stale counts nor actionable rows", () =>
  example("loading", async (page) => {
    expect(await links(page).count()).toBe(0);
    expect(await page.getByRole("navigation", { name: "Ansichten" }).getByRole("button").allTextContents()).toEqual([
      "Alle Aufträge",
      "Diese Woche",
    ]);
    expect(await page.locator('[aria-busy="true"]').count()).toBeGreaterThan(0);
  }));

test(
  "the grouped fixture starts with all orders and groups the lookup result by customer",
  () =>
    example("grouped", async (page) => {
      expect(await links(page).count()).toBe(34);
      const group = (name: string) => page.getByRole("row").filter({ has: button(page, name) });
      expect(await group("Erledigt").textContent()).toContain("20");
      await button(page, "Gruppierung: Status").click();
      await page.getByRole("menuitemradio", { name: "Kunde" }).click();
      expect(await group("Familie Oswald").textContent()).toContain("4");
      await button(page, "Filter").click();
      await page.getByRole("menuitem", { name: "Kunde" }).click();
      await page.getByRole("searchbox", { name: "Kunde suchen" }).fill("Oswald");
      await page.getByRole("option", { name: "Familie Oswald" }).click();
      await page.keyboard.press("Escape");
      expect(await ids(page)).toEqual(["A-1042", "A-1075", "A-1163", "A-1103"]);
      await button(page, "Filter Kunde entfernen").click();
      expect(await links(page).count()).toBe(34);
    }),
  15000,
);

test("pending counts lead to the same status filter as the editor", () =>
  example("pending", async (page) => {
    await page.getByRole("button", { name: /Liefertermine bestätigen/ }).click();
    expect(await ids(page)).toEqual(["A-1042", "A-1051"]);
    await button(page, "Filter Status ist Offen bearbeiten").waitFor({ state: "visible" });
    expect(await page.getByText("Fertigung prüfen").count()).toBe(0);
  }));
