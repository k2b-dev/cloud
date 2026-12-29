import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Locator, Page } from "playwright";
import { hoverInPlace, launchHookMs, settled } from "../../../../../../../../packages/ui/test/browser";
import type { GridsBase, Row } from "../../../engine/base";
import { tablePage } from "../../../engine/page";
import { applySchema } from "../../../engine/schema-change";
import { serveWerkstatt, werkstattEngine, werkstattSchema } from "../_fixtures/werkstatt-engine";
import { BASE_COLORS, optionColor } from "../bases/identity";
import {
  axeViolations,
  buildV2Browser,
  expectClean,
  openV2,
  phone,
  shoot,
  startV2Browser,
  stopV2Browser,
  v2BuildMs,
  wide,
} from "../v2.browser-fixture";
import { defaultDisplay } from "../views/view-model";

// A table's view on Grids v2 (mockup cloud-dev/grids-v2-neu v19, part 1) on a real engine, in a real browser inside the
// Cloud shell: the records in their groups with the groups' sums, the order and the filters in the address, other
// filters and the next page from the records API, a box to select, deleting a draft, the phone's two-line rows, and the
// v2 rules and axe at 1440 and 390 px.

beforeAll(buildV2Browser, v2BuildMs);
beforeAll(() => startV2Browser(process.env.GRIDS_V2_SHOTS), launchHookMs);
afterAll(stopV2Browser);

declare global {
  interface Window {
    __gridsResizeWrites: string[];
    __gridsReleaseEndScroll?: () => void;
  }
}

let werkstatt: { engine: GridsBase; ids: Map<string, number> };
beforeAll(async () => {
  werkstatt = await werkstattEngine();
});

const TABLE = "/app/grids/werkstatt/rechnungen";
/**
 * The rows a table keeps in the page (Table): those in view (900 px over rows of 40, 844 over 56 on the
 * phone), four on either side and a focused one, never the hundreds it holds.
 */
const WINDOW = 40;
const ALLE = `${TABLE}?group=state`;
/** A choice's tint as the chip gets it: the palette colour in light, its light step in dark (`bases/identity.ts`). */
const BLUE = "light-dark(#2563eb, #60a5fa)";
const EMERALD = "light-dark(#047857, #34d399)";
/** Text as a person reads it: the narrow spaces of numbers and units as plain spaces. */
const words = async (locator: { innerText: () => Promise<string> }) => (await locator.innerText()).replace(/[\u00A0\u202F]/g, " ");
const table = (tab: Page) => tab.locator("table.k2-table");
const rows = (tab: Page) =>
  tab.locator(
    "table.k2-table:visible tbody tr[data-virtual-index]:not([data-group],[aria-hidden=true],[data-more]), .k2-table-phone:visible .k2-row",
  );
const loaded = (tab: Page, count: number) =>
  tab.waitForFunction((next) => (history.state as { gridsTable?: { rows: number } } | null)?.gridsTable?.rows === next, count);
async function scrollPage(tab: Page, expected: number) {
  // The page count is published before the virtualizer measures its new scroll range.
  await settled(tab);
  const offset = await tab.locator(".k2-table-scroll:visible, .k2-table-phone:visible").evaluate((element) => {
    const scroll = element.closest<HTMLElement>(".k2-table-scroll, .k2-scroll")!;
    scroll.scrollTop = scroll.scrollHeight;
    return scroll.scrollTop;
  });
  await loaded(tab, expected);
  await settled(tab);
  return offset;
}
/** Follow a delayed scroll until the last real row stands. Include group heads, excluding the placeholder tail. */
const held = async (tab: Page) => {
  await settled(tab);
  const end = await tab.waitForFunction(() => {
    const element = document.querySelector<HTMLTableElement>("table.k2-table");
    if (!element) return 0;
    const scroller = element.closest<HTMLElement>(".k2-table-scroll, .k2-scroll")!;
    scroller.scrollTop = scroller.scrollHeight;
    const last = element.tBodies[0]?.lastElementChild;
    const index = last instanceof HTMLElement && last.matches("tr[data-virtual-index]") ? Number(last.dataset.virtualIndex) + 1 : 0;
    return index === Number(element.getAttribute("aria-rowcount")) - 1 ? index : 0;
  });
  try {
    return await end.jsonValue();
  } finally {
    await end.dispose();
  }
};
/**
 * Whether the column heads stand at the top of the pane's scroll (sticky), and the values that end in "…" in the rows
 * drawn, a customer's name or any cell: every value of the fixture fits its column at 1440 px and wider, as in the mockup.
 */
const heads = (tab: Page) =>
  table(tab).evaluate((element) => {
    const scroller = element.closest(".k2-table-scroll, .k2-scroll")!;
    const head = element.querySelector("thead th")!;
    return {
      stuck: Math.round(head.getBoundingClientRect().top) === Math.round(scroller.getBoundingClientRect().top),
      cut: [...element.querySelectorAll<HTMLElement>("tbody .k2-cell-lines, tbody td:not([data-row-action])")]
        .filter((value) => value.scrollWidth > value.clientWidth)
        .map((value) => value.innerText),
    };
  });
/** The pane's scroller: its offset, and the place of the first row whose top is in view. */
const place = (tab: Page) =>
  table(tab).evaluate((element) => {
    const scroller = element.closest<HTMLElement>(".k2-table-scroll, .k2-scroll")!;
    const top = scroller.getBoundingClientRect().top + (scroller.querySelector("thead")?.getBoundingClientRect().height ?? 0);
    const first = [...element.querySelectorAll<HTMLElement>("[data-virtual-index]")].find(
      (row) => row.getBoundingClientRect().top >= top - 1,
    );
    return { offset: scroller.scrollTop, index: Number(first?.dataset.virtualIndex) };
  });
/** Waits until the pane's offset stays the same across two reads 200 ms apart. */
const still = (tab: Page) =>
  tab.waitForFunction(
    () => {
      const scroller = document.querySelector<HTMLElement>(".k2-table")?.closest<HTMLElement>(".k2-table-scroll, .k2-scroll");
      if (!scroller) return false;
      const now = String(scroller.scrollTop);
      const same = scroller.dataset.testTop === now;
      scroller.dataset.testTop = now;
      return same;
    },
    undefined,
    { polling: 200 },
  );
/** Waits until a drawn row stands at the top of the pane's view, under the sticky column head. */
const covered = (tab: Page) =>
  tab.waitForFunction(() => {
    const scroller = document.querySelector<HTMLElement>(".k2-table")?.closest<HTMLElement>(".k2-table-scroll, .k2-scroll");
    if (!scroller) return false;
    const top = scroller.getBoundingClientRect().top + (scroller.querySelector("thead")?.getBoundingClientRect().height ?? 0);
    return [...scroller.querySelectorAll<HTMLElement>("[data-virtual-index]")].some((row) => {
      const box = row.getBoundingClientRect();
      return box.top <= top + 1 && box.bottom > top;
    });
  });
/** The WCAG contrast of each coloured chip's words to its ground in the table, as the browser paints both. */
const chipContrasts = (tab: Page) =>
  table(tab)
    .locator("td [data-k2-part=Chip]")
    .evaluateAll((chips) => {
      const canvas = document.createElement("canvas");
      canvas.width = 1;
      canvas.height = 1;
      const pen = canvas.getContext("2d", { willReadFrequently: true });
      if (!pen) return [];
      const light = (color: string) => {
        pen.clearRect(0, 0, 1, 1);
        pen.fillStyle = color;
        pen.fillRect(0, 0, 1, 1);
        const [r = 0, g = 0, b = 0] = [...pen.getImageData(0, 0, 1, 1).data].map((value) => {
          const s = value / 255;
          return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      return chips.map((chip) => {
        const style = getComputedStyle(chip);
        const [a, b] = [light(style.color), light(style.backgroundColor)];
        return Math.round(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) * 10) / 10;
      });
    });
/** The shell names the table on the phone, as `table/page.tsx` gives it (`headTitle="page"`). */
const shellOf = (address: string) => {
  const label = werkstattSchema.tables.find((t) => t.name === address.split(/[/?]/)[5])?.label;
  return label ? { title: label, headTitle: "page" as const } : undefined;
};
const open = (address: string, view = wide, engine = werkstatt.engine, calls?: { method: string; path: string; body: unknown }[]) =>
  openV2(view, address, (tab) => serveWerkstatt(tab, engine, calls), shellOf(address));

const CUSTOMERS = "/app/grids/werkstatt/kunden";
const editing = (tab: Page) => tab.locator(".k2-table-edit");
const pencil = (row: Locator, field: string) => row.locator(`td[data-edit-column="${field}"] .k2-cell-edit`);
const editor = (tab: Page) => editing(tab).getByRole("textbox");

async function changeName() {
  const { engine } = await werkstattEngine();
  const id = await engine.insert({ id: "account:anna" }, "kunden", { name: "Kranich", stammkunde: false });
  const calls: { method: string; path: string; body: unknown }[] = [];
  const screen = await open(CUSTOMERS, wide, engine, calls);
  return { ...screen, id, engine, calls, path: `/api/grids/bases/werkstatt/tables/kunden/records/${id}` };
}

describe("Editing a Grids cell", () => {
  test("validation and an explicit refusal preserve a name until a confirmed retry", async () => {
    const { context, tab, id, engine, calls, path, errors } = await changeName();
    try {
      const row = tab.getByRole("row", { name: /Kranich/ });
      await pencil(row, "name").dblclick();
      await editor(tab).fill("");
      await tab.keyboard.press("Enter");
      await editing(tab).getByRole("alert").waitFor();
      expect(calls).toEqual([]);
      await editor(tab).fill("?");
      await tab.keyboard.press("Enter");
      await editing(tab)
        .getByText(/mehr als ein Fragezeichen/)
        .waitFor();
      expect(await editor(tab).isEditable()).toBe(true);
      await tab.route("**" + path, (route) => route.fulfill({ status: 409, json: { code: "BASE_RESTORING" } }), { times: 1 });
      await editor(tab).fill("Kranich Neu");
      await tab.keyboard.press("Enter");
      await editing(tab).getByRole("button", { name: "Erneut versuchen" }).click();
      await editing(tab).waitFor({ state: "detached" });
      expect(calls.map((entry) => entry.body)).toEqual([
        { revision: 0, values: { name: "?" } },
        { revision: 0, values: { name: "Kranich Neu" } },
      ]);
      expect(await engine.get("kunden", id)).toMatchObject({ name: "Kranich Neu", revision: 1 });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a successful edit followed by a failed refresh retries only the read", async () => {
    const { context, tab, id, engine, calls, errors } = await changeName();
    try {
      await tab.route("**/kunden/records/query", (route) => route.fulfill({ status: 503, json: { code: "UNAVAILABLE" } }), { times: 1 });
      await pencil(tab.getByRole("row", { name: /Kranich/ }), "name").press("F2");
      await editor(tab).fill("Kranich Nord");
      await tab.keyboard.press("Enter");
      await editing(tab).waitFor({ state: "detached" });
      const failure = tab.getByRole("alert");
      const retry = failure.getByRole("button", { name: "Erneut versuchen" });
      await retry.waitFor();
      expect(await failure.innerText()).toContain("Gespeichert, aber die Liste konnte nicht aktualisiert werden.");
      expect(
        await tab
          .getByRole("row", { name: /Kranich/ })
          .filter({ visible: true })
          .count(),
      ).toBe(0);
      await retry.click();
      const row = tab.getByRole("row", { name: /Kranich Nord/ });
      await pencil(row, "name").waitFor({ state: "attached" });
      expect(calls.map((entry) => entry.method)).toEqual(["PATCH"]);
      expect(await engine.get("kunden", id)).toMatchObject({ name: "Kranich Nord", revision: 1 });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("an ambiguous response blocks a second write and a fresh read recovers the committed record", async () => {
    const { context, tab, id, engine, path, errors } = await changeName();
    try {
      let attempts = 0;
      await tab.route("**" + path, async (route) => {
        attempts++;
        await engine.update({ id: "account:anna" }, "kunden", id, { name: "Kranich bestätigt" }, { expectRevision: 0 });
        return route.fulfill({ status: 503, json: { code: "UNAVAILABLE" } });
      });
      await pencil(tab.getByRole("row", { name: /Kranich/ }), "name").press("F2");
      await editor(tab).fill("Kranich bestätigt");
      await tab.keyboard.press("Enter");
      await editing(tab).getByRole("button", { name: "Entwurf kopieren" }).waitFor();
      expect(await editor(tab).isEditable()).toBe(false);
      expect(await editing(tab).getByRole("button", { name: "Erneut versuchen" }).count()).toBe(0);
      await tab.keyboard.press("Enter");
      await tab.keyboard.press("Escape");
      const updated = tab.getByRole("row", { name: /Kranich bestätigt/ });
      await pencil(updated, "name").press("Enter");
      expect(await editor(tab).inputValue()).toBe("Kranich bestätigt");
      expect(await editor(tab).isEditable()).toBe(true);
      await tab.keyboard.press("Escape");
      expect(attempts).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("money is written in exact cents and empty optional numbers stay distinct from zero", async () => {
    const { engine } = await werkstattEngine();
    const anna = { id: "account:anna" };
    const schema = engine.schema;
    await applySchema(
      engine,
      anna,
      {
        ...schema,
        tables: [
          ...schema.tables,
          {
            name: "angebote",
            label: "Angebote",
            record: "Angebot",
            fields: [
              { name: "name", label: "Name", type: "text", required: true },
              { name: "betrag", label: "Betrag", type: "money", currency: "EUR", required: true },
              { name: "menge", label: "Menge", type: "decimal", scale: 3, unit: "kg" },
              { name: "anzahl", label: "Anzahl", type: "integer" },
            ],
            rules: {},
          },
        ],
      },
      { expectVersion: schema.version, backupName: "vor Angeboten" },
    );
    const id = await engine.insert(anna, "angebote", { name: "Kranich", betrag: 145066, menge: 125, anzahl: 3 });
    const calls: { method: string; path: string; body: unknown }[] = [];
    const { context, tab, errors } = await open("/app/grids/werkstatt/angebote", wide, engine, calls);
    try {
      const row = tab.getByRole("row", { name: /Kranich/ });
      const enter = async (value: string) => {
        await editor(tab).fill(value);
        await tab.keyboard.press("Enter");
      };
      await pencil(row, "betrag").press("F2");
      for (const invalid of ["", "12,345", "90071992547409,92"]) {
        await enter(invalid);
        await editing(tab).getByRole("alert").waitFor();
        expect(calls).toEqual([]);
      }
      await enter("90071992547409,91");
      await editing(tab).waitFor({ state: "detached" });
      expect(await engine.get("angebote", id)).toMatchObject({ betrag: Number.MAX_SAFE_INTEGER });
      await pencil(row, "betrag").press("F2");
      expect((await editor(tab).inputValue()).replace(/[.\s]/g, "")).toBe("90071992547409,91");
      await enter("1466,89");
      await editing(tab).waitFor({ state: "detached" });
      await pencil(row, "menge").press("F2");
      await enter("");
      await editing(tab).waitFor({ state: "detached" });
      await pencil(row, "anzahl").press("F2");
      await enter("1,2");
      await editing(tab).getByRole("alert").waitFor();
      await enter("0");
      await editing(tab).waitFor({ state: "detached" });
      expect(calls.map((entry) => entry.body)).toEqual([
        { revision: 0, values: { betrag: Number.MAX_SAFE_INTEGER } },
        { revision: 1, values: { betrag: 146689 } },
        { revision: 2, values: { menge: null } },
        { revision: 3, values: { anzahl: 0 } },
      ]);
      expect(await engine.get("angebote", id)).toMatchObject({ betrag: 146689, menge: null, anzahl: 0, revision: 4 });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a day is saved in calendar notation, with no change to other fields or totals", async () => {
    const own = await werkstattEngine();
    const calls: { method: string; path: string; body: unknown }[] = [];
    const { context, tab, errors } = await open(TABLE + "?state=draft", wide, own.engine, calls);
    try {
      const row = tab.getByRole("row", { name: /Mia Lindqvist/ });
      const before = await row.boundingBox();
      await pencil(row, "datum").press("Enter");
      const days = editing(tab).getByRole("grid");
      await days.waitFor();
      await tab.keyboard.press("ArrowRight");
      await tab.keyboard.press("Enter");
      await days.waitFor({ state: "hidden" });
      await editing(tab).locator(".k2-cell-actions").getByRole("button", { name: "Speichern" }).click();
      await editing(tab).waitFor({ state: "detached" });
      await settled(tab);
      expect(calls.map((call) => call.body)).toEqual([{ revision: 0, values: { datum: "2026-12-01" } }]);
      expect(await row.innerText()).toContain("01.12.");
      expect(await row.boundingBox()).toEqual(before);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a choice moves the row between server groups and updates the counts", async () => {
    const own = await werkstattEngine();
    const id = await own.engine.insert({ id: "account:anna" }, "kunden", { name: "Kranich", stammkunde: false });
    const { context, tab, errors } = await open(CUSTOMERS + "?group=stammkunde", wide, own.engine);
    try {
      const row = tab.getByRole("row", { name: /Kranich/ });
      const counts = table(tab).locator(".k2-group-row-count");
      expect(await counts.allInnerTexts()).toEqual(["7", "4"]);
      await pencil(row, "stammkunde").press("Enter");
      await editing(tab).getByRole("option", { name: "Ja", exact: true }).click();
      await editing(tab).locator(".k2-cell-actions").getByRole("button", { name: "Speichern" }).click();
      await editing(tab).waitFor({ state: "detached" });
      await settled(tab);
      expect(await counts.allInnerTexts()).toEqual(["6", "5"]);
      expect(await own.engine.get("kunden", id)).toMatchObject({ stammkunde: true, revision: 1 });
      expect(await pencil(row, "stammkunde").evaluate((el) => el === document.activeElement)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a phone edits a field on the visible row and respects the initial filter when a record leaves it", async () => {
    const { engine } = await werkstattEngine();
    const id = await engine.insert({ id: "account:anna" }, "kunden", { name: "Kranich", stammkunde: false });
    const { context, tab, errors } = await open(CUSTOMERS + "?name=Kranich", phone, engine);
    try {
      await tab.getByRole("button", { name: "Zeile bearbeiten" }).tap();
      await editor(tab).fill("Lerche");
      await shoot(tab, "inline-name-390");
      await editing(tab).locator(".k2-cell-actions").getByRole("button", { name: "Speichern" }).tap();
      await editing(tab).waitFor({ state: "detached" });
      await tab.getByText("Keine Kunden für diese Filter").waitFor();
      await tab
        .locator('[data-k2-part="Toast"]')
        .getByText(/nicht mehr in dieser Liste/)
        .waitFor();
      expect(await engine.get("kunden", id)).toMatchObject({ name: "Lerche", revision: 1 });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a reader and a finalised record never expose an editor, including by keyboard", async () => {
    for (const [address, reason] of [
      [CUSTOMERS + "?as=read", "Bearbeiten-Rechte"],
      [TABLE + "?state=final", "finalisiert"],
    ] as const) {
      const { context, tab, errors } = await open(address);
      try {
        const first = tab.getByRole("row").nth(1);
        await first.waitFor();
        expect(await first.locator(".k2-cell-edit").count()).toBe(0);
        const lock = first.getByRole("button", { name: "Schreibgeschützt", exact: true }).first();
        await lock.waitFor({ state: "visible" });
        expect(await lock.getAttribute("aria-description")).toContain(reason);
        await first.hover();
        expect(await first.getByRole("button", { name: /Löschen/ }).count()).toBe(0);
        expect(await first.getByRole("link").first().getAttribute("href")).toContain("/app/grids/werkstatt/");
        await first.getByRole("link").first().press("F2");
        await settled(tab);
        expect(await editing(tab).count()).toBe(0);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("a stale write shows the new value once, preserves the draft and reads a new revision before editing again", async () => {
    const { context, tab, id, engine, calls, path, errors } = await changeName();
    try {
      await pencil(tab.getByRole("row", { name: /Kranich/ }), "name").press("F2");
      await editor(tab).fill("Kranich Nord");
      await engine.update({ id: "account:ben" }, "kunden", id, { name: "Kranich West" }, { expectRevision: 0 });
      await tab.keyboard.press("Enter");
      await editing(tab)
        .getByText(/Kranich West/)
        .first()
        .waitFor();
      expect((await editing(tab).innerText()).match(/Kranich West/g)).toHaveLength(1);
      expect(await editor(tab).inputValue()).toBe("Kranich Nord");
      expect(await editor(tab).isEditable()).toBe(false);
      await editing(tab).getByRole("button", { name: "Entwurf kopieren" }).waitFor({ state: "visible" });
      await tab.keyboard.press("Enter");
      await tab.keyboard.press("Escape");
      expect(calls).toEqual([{ method: "PATCH", path, body: { revision: 0, values: { name: "Kranich Nord" } } }]);
      await pencil(tab.getByRole("row", { name: /Kranich West/ }), "name").press("Enter");
      expect(await editor(tab).inputValue()).toBe("Kranich West");
      await editor(tab).fill("Kranich Süd");
      await tab.keyboard.press("Enter");
      await editing(tab).waitFor({ state: "detached" });
      expect(calls[1]).toEqual({ method: "PATCH", path, body: { revision: 1, values: { name: "Kranich Süd" } } });
      expect(await engine.get("kunden", id)).toMatchObject({ name: "Kranich Süd", stammkunde: false, revision: 2 });
      await tab.getByRole("row", { name: /Kranich Süd/ }).waitFor({ state: "visible" });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  for (const status of [403, 404]) {
    test(`losing ${status === 403 ? "write" : "read"} access during an edit prevents any second write`, async () => {
      const { context, tab, path, errors } = await changeName();
      try {
        let attempts = 0;
        await tab.route("**" + path, (route) => {
          attempts++;
          return route.fulfill({ status, json: { code: status === 403 ? "FORBIDDEN" : "NOT_FOUND" } });
        });
        if (status === 404)
          await tab.route("**/kunden/records/query", (route) => route.fulfill({ status: 404, json: { code: "NOT_FOUND" } }));
        await pencil(tab.getByRole("row", { name: /Kranich/ }), "name").press("Enter");
        await editor(tab).fill("privater Entwurf");
        await tab.keyboard.press("Enter");
        if (status === 403) {
          await editing(tab)
            .getByText(/Bearbeiten-Rechte/)
            .waitFor();
          expect(await editor(tab).isEditable()).toBe(false);
          expect(await editor(tab).inputValue()).toBe("privater Entwurf");
          await editing(tab).getByRole("button", { name: "Entwurf kopieren" }).waitFor({ state: "visible" });
          await tab.keyboard.press("Enter");
          await tab.keyboard.press("Escape");
          await editing(tab).waitFor({ state: "detached" });
          const row = tab.getByRole("row", { name: /Kranich/ });
          const lock = row.getByRole("button", { name: "Schreibgeschützt", exact: true }).first();
          await lock.waitFor({ state: "visible" });
          await settled(tab);
          expect(await lock.getAttribute("aria-description")).toContain("Bearbeiten-Rechte");
          expect(await lock.evaluate((el) => el === document.activeElement)).toBe(true);
          expect(await row.getByRole("link").first().getAttribute("href")).toContain("/app/grids/werkstatt/");
          expect(await tab.getByRole("button", { name: /Löschen:/ }).count()).toBe(0);
        } else {
          await tab.getByRole("row", { name: /Kranich/ }).waitFor({ state: "detached" });
          expect(await editing(tab).count()).toBe(0);
          expect(await tab.getByText("Kranich", { exact: true }).count()).toBe(0);
          await tab.getByRole("button", { name: "Erneut versuchen" }).first().waitFor();
        }
        expect(await tab.locator(".k2-cell-edit").count()).toBe(0);
        expect(attempts).toBe(1);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  }
});

describe("Tabelle", () => {
  test("counting the held rows waits for the end window after a delayed scroll event", async () => {
    const { context, tab, errors } = await open(ALLE);
    let reading: Promise<number> | undefined;
    try {
      // Deliver the final page first. A held scroll now delays the switch of virtual rows alone,
      // and the placeholder for loading more can never masquerade as the last record.
      await scrollPage(tab, 200);
      await scrollPage(tab, 214);
      await tab.locator(".k2-table-scroll").evaluate((element) => {
        element.scrollTop = 0;
      });
      await table(tab).locator('tbody tr[data-virtual-index="1"]').waitFor();
      await settled(tab);
      // Hold delivery of the scroll, as a busy browser can, while layout and its frames still settle.
      await table(tab).evaluate((element) => {
        const scroller = element.closest<HTMLElement>(".k2-table-scroll, .k2-scroll")!;
        const hold = (event: Event) => {
          if (event.target !== scroller) return;
          event.stopImmediatePropagation();
          scroller.dataset.testScrollHeld = "true";
        };
        document.addEventListener("scroll", hold, true);
        window.__gridsReleaseEndScroll = () => {
          document.removeEventListener("scroll", hold, true);
          scroller.dispatchEvent(new Event("scroll"));
          delete window.__gridsReleaseEndScroll;
        };
      });
      let finished = false;
      reading = held(tab).then((count) => {
        finished = true;
        return count;
      });
      await tab.waitForFunction(
        () =>
          document.querySelector<HTMLElement>(".k2-table")?.closest<HTMLElement>(".k2-table-scroll, .k2-scroll")?.dataset.testScrollHeld ===
          "true",
      );
      await settled(tab);
      expect(finished).toBe(false);
      await tab.evaluate(() => window.__gridsReleaseEndScroll?.());
      expect(await reading).toBe(216);
      expect(errors).toEqual([]);
    } finally {
      try {
        await tab.evaluate(() => window.__gridsReleaseEndScroll?.());
        await reading;
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("groups the records by state with the groups' counts and sums, and pages the rest from the records API", async () => {
    const { context, tab, errors } = await open(ALLE);
    try {
      const heads = table(tab).locator("tr[data-group]");
      const first = await words(heads.nth(0));
      expect(first).toContain("Nicht finalisiert");
      expect(await heads.nth(0).locator(".k2-group-row-count").innerText()).toBe("3");
      expect(first).toContain("Netto 1.139,17 €");
      expect(await heads.nth(1).locator(".k2-group-row-count").innerText()).toBe("211");
      expect(await words(heads.nth(1))).toContain("Netto 40.598,55 € · USt 7.713,85 € · Brutto 48.312,40 €");
      expect(await words(table(tab))).toContain("RE-2026-00211");
      await loaded(tab, 100);
      await scrollPage(tab, 200);
      await scrollPage(tab, 214);
      expect(await held(tab)).toBe(216);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a filter lives in the address and the active tab keeps the result count through selection and reset", async () => {
    const { context, tab, errors } = await open(`${TABLE}?state=draft`);
    try {
      expect(await rows(tab).count()).toBe(3);
      expect(await words(tab.locator(".k2-tabs-nav .k2-tab-count:visible"))).toBe("3 von 214");
      await tab.getByRole("checkbox", { name: "Mia Lindqvist auswählen" }).check();
      await settled(tab);
      expect(await words(tab.locator(".k2-tabs-nav .k2-tab-count:visible"))).toBe("3 von 214");
      await tab.mouse.move(0, 0);
      await shoot(tab, "table-filtered-light-1440");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
    const empty = await open(`${TABLE}?state=draft&bestellnummer=gibt-es-nicht`);
    try {
      await empty.tab.getByText("Keine Rechnungen für diese Filter").waitFor();
      await empty.tab.getByRole("link", { name: "Filter zurücksetzen" }).click();
      await loaded(empty.tab, 100);
      expect(new URL(empty.tab.url()).search).toBe("");
      expect(empty.errors).toEqual([]);
    } finally {
      await empty.context.close();
    }
  }, 60_000);

  test("a table without searchable fields ignores q so it never filters out of sight", async () => {
    const { context, tab, errors } = await open("/app/grids/werkstatt/notizen?q=gibt-es-nicht");
    try {
      await loaded(tab, 3);
      expect(await tab.locator('input[name="q"]').count()).toBe(0);
      expect(await rows(tab).count()).toBe(3);
      expect(await tab.locator(".k2-fbar-results").count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  // a table without a search has its filters in the tabs' own line, one with a search under it
  for (const address of [TABLE, "/app/grids/werkstatt/notizen"])
    test(`the column menu opens as a whole on ${address}, and a check there hides a column`, async () => {
      const { context, tab, errors } = await open(address);
      try {
        await tab.getByRole("button", { name: "Spalten", exact: true }).click();
        const menu = tab.locator(".k2-column-menu");
        await menu.waitFor();
        await settled(tab);
        const cut = await menu.evaluate(
          (element) => element.getBoundingClientRect().bottom - element.closest("[popover]")!.getBoundingClientRect().bottom,
        );
        expect(cut).toBeLessThanOrEqual(0);
        await menu.getByRole("checkbox").first().waitFor({ state: "visible" });
        if (address === TABLE) {
          const check = menu
            .locator(".k2-choice")
            .filter({ has: tab.locator("input:checked:enabled") })
            .last();
          const heads = tab.getByRole("columnheader", { name: (await check.innerText()).trim(), exact: true });
          expect(await heads.count()).toBe(1);
          await check.click();
          await settled(tab);
          expect(await heads.count()).toBe(0);
        }
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  test("a record opens from its row; a new record has its own address", async () => {
    const { context, tab, errors } = await open(ALLE);
    try {
      expect(
        await tab
          .getByRole("link", { name: /Paula Brandt/ })
          .first()
          .getAttribute("href"),
      ).toBe(`${TABLE}/${werkstatt.ids.get("re-00214")}`);
      expect(await tab.getByRole("link", { name: "Rechnung", exact: true }).first().getAttribute("href")).toBe(`${TABLE}/neu`);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("deleting a draft asks first, sends its revision and reads the table again", async () => {
    const own = await werkstattEngine();
    const calls: { method: string; path: string; body: unknown }[] = [];
    const { context, tab, errors } = await open(`${TABLE}?state=draft`, wide, own.engine, calls);
    try {
      await tab.getByRole("row", { name: /Mia Lindqvist/ }).hover();
      const actions = tab.getByRole("row", { name: /Mia Lindqvist/ });
      // open and delete stand in the one cell at the row's end
      expect(await actions.locator("td:last-child :is(a,button)").count()).toBe(2);
      expect(await actions.locator("td:last-child").getByRole("link", { name: "Öffnen: Mia Lindqvist" }).count()).toBe(1);
      await actions.getByRole("button", { name: "Löschen: Mia Lindqvist" }).click();
      await tab.getByRole("button", { name: "Löschen", exact: true }).last().click();
      await tab.getByText("Mia Lindqvist gelöscht").waitFor();
      await tab.waitForFunction(
        () =>
          document.querySelectorAll("table.k2-table tbody tr[data-virtual-index]:not([data-group],[aria-hidden=true],[data-more])")
            .length === 2,
      );
      expect(calls).toEqual([
        { method: "DELETE", path: `/api/grids/bases/werkstatt/tables/rechnungen/records/${own.ids.get("re-mia")}`, body: null },
      ]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  for (const status of [403, 404]) {
    test(`losing ${status === 403 ? "write" : "read"} access during deletion also removes the affected controls`, async () => {
      const { context, tab, path, errors } = await changeName();
      try {
        let attempts = 0;
        await tab.route("**" + path + "?*", (route) => {
          attempts++;
          return route.fulfill({ status, json: { code: status === 403 ? "FORBIDDEN" : "NOT_FOUND" } });
        });
        if (status === 404)
          await tab.route("**/kunden/records/query", (route) => route.fulfill({ status: 404, json: { code: "NOT_FOUND" } }));
        const row = tab.getByRole("row", { name: /Kranich/ });
        await row.hover();
        await row.getByRole("button", { name: /Löschen: Kranich/ }).click();
        await tab.getByRole("button", { name: "Löschen", exact: true }).last().click();
        await row.getByRole("button", { name: /Löschen:/ }).waitFor({ state: "detached" });
        expect(attempts).toBe(1);
        expect(await tab.locator(".k2-cell-edit").count()).toBe(0);
        if (status === 403) {
          await row.waitFor({ state: "visible" });
          expect(await row.getByRole("checkbox").count()).toBe(0);
        } else {
          const retry = tab.getByRole("button", { name: "Erneut versuchen" }).first();
          await retry.waitFor();
          expect(await tab.getByRole("tab").count()).toBe(0);
          expect(await tab.getByText("Kranich", { exact: true }).count()).toBe(0);
          await tab.unroute("**/kunden/records/query");
          await retry.click();
          await row.waitFor();
          expect(await row.getByRole("button", { name: /Löschen:/ }).count()).toBe(1);
        }
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  }

  test("selecting while the page resizes keeps hiding writes outside resize delivery", async () => {
    const { context, tab, errors } = await openV2(wide, `${TABLE}?state=draft`, async (tab) => {
      await serveWerkstatt(tab, werkstatt.engine);
      await tab.addInitScript(() => {
        const Native = ResizeObserver;
        let delivering = false;
        window.__gridsResizeWrites = [];
        // Observe write attempts without changing native delivery, resizing the page, or filtering its errors.
        const toggle = Element.prototype.toggleAttribute;
        Element.prototype.toggleAttribute = function (this: Element, name: string, force?: boolean) {
          if (delivering && name === "data-k2-wrapped" && this.closest(".k2-fbar-tail"))
            window.__gridsResizeWrites.push(`${this.tagName}: ${name}`);
          return arguments.length === 1 ? toggle.call(this, name) : toggle.call(this, name, force);
        };
        window.ResizeObserver = class extends Native {
          constructor(callback: ResizeObserverCallback) {
            super((entries, observer) => {
              delivering = true;
              try {
                callback.call(observer, entries, observer);
              } finally {
                delivering = false;
              }
            });
          }
        };
      });
    });
    try {
      for (const width of [1280, 1080, 1024]) {
        await Promise.all([
          tab.setViewportSize({ width, height: 900 }),
          tab.getByRole("checkbox", { name: "Mia Lindqvist auswählen" }).check(),
        ]);
        expect(await tab.getByRole("checkbox", { name: "Mia Lindqvist auswählen" }).isChecked()).toBe(true);
        await settled(tab);
        expect(await tab.evaluate(() => window.__gridsResizeWrites)).toEqual([]);
        await tab.getByRole("checkbox", { name: "Mia Lindqvist auswählen" }).uncheck();
        await tab.setViewportSize({ width: 1440, height: 900 });
        await settled(tab);
      }
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 120_000);

  test("long, unbreakable, non-Latin and one-letter names keep the table inside the screen", async () => {
    const worst = await werkstattEngine({
      names: ["Aleksandra Wiśniewska-Kowalczyk", "ZweiradwerkstattBodenseeErsatzteilversorgung", "李明 🚲", "J"],
    });
    for (const view of [wide, phone]) {
      const { context, tab, errors } = await open(ALLE, view, worst.engine);
      try {
        await expectClean(tab);
        expect(await axeViolations(tab)).toEqual([]);
        if (view === wide) {
          await tab.locator('[data-k2-part="ListOrder"] .ti-arrows-sort').waitFor({ state: "visible" });
          await tab.locator('[data-k2-part="ListOrder"] .ti-stack-2').waitFor({ state: "visible" });
        }
        expect(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        if (view === phone) {
          expect(
            await tab.locator(".k2-table-phone .k2-row-time").evaluateAll((amounts) =>
              amounts.every((amount) => {
                const box = amount.getBoundingClientRect();
                return box.right <= innerWidth - 16 && amount.scrollWidth <= amount.clientWidth;
              }),
            ),
          ).toBe(true);
          expect(await tab.locator(".k2-table-phone").evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
        }
        await shoot(tab, `table-worst-light-${view.name}`);
        await loaded(tab, 100);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 120_000);

  test("rows of records that name nothing still link to their records", async () => {
    for (const view of [wide, phone]) {
      const { context, tab, errors } = await open("/app/grids/werkstatt/notizen", view);
      try {
        const links = await tab
          .locator('.k2-table:visible tbody a[href*="/notizen/"]:not([aria-label]), .k2-table-phone:visible a[href*="/notizen/"]')
          .evaluateAll((all) => all.map((link) => link.getAttribute("href")));
        expect(links).toEqual([3, 2, 1].map((id) => `/app/grids/werkstatt/notizen/${id}`));
        await tab
          .getByRole("link", { name: /Notiz 3/ })
          .first()
          .waitFor({ state: "visible" });
        await shoot(tab, `table-empty-light-${view.name}`);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("the text the display names the records by leads each row and links it, not the first text", async () => {
    const own = await werkstattEngine();
    const customers = own.engine.schema.tables.find((t) => t.name === "kunden")!;
    const [row] = await own.engine.store.query("SELECT id, name FROM kunden ORDER BY id DESC LIMIT 1");
    await own.engine.update({ id: "account:anna" }, "kunden", Number(row!.id), { e_mail: "werkstatt@beispiel.example" });
    await own.engine.writeOwn({ id: "account:anna" }, [
      { kind: "display.set", table: "kunden", value: { ...defaultDisplay(customers), title: "e_mail" } },
    ]);
    for (const view of [wide, phone]) {
      const { context, tab, errors } = await open(CUSTOMERS, view, own.engine);
      try {
        await rows(tab).first().waitFor();
        const link = rows(tab)
          .first()
          .getByRole("link", { name: /werkstatt@beispiel\.example/ })
          .first();
        await link.waitFor({ state: "visible" });
        expect(await link.getAttribute("href")).toBe(`${CUSTOMERS}/${row!.id}`);
        // the first text keeps its own place beside it
        expect(await words(rows(tab).first())).toContain(String(row!.name));
        // a record without that text is still named, by the next field that holds something
        expect(await rows(tab).nth(1).getByRole("link").first().getAttribute("href")).toBe(`${CUSTOMERS}/${Number(row!.id) - 1}`);
        expect((await words(rows(tab).nth(1))).trim()).not.toBe("");
        await tab.mouse.move(0, 0);
        await shoot(tab, `table-title-light-${view.name}`);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("the phone's amount is the same field in every row, also at zero or without a value", async () => {
    const own = await werkstattEngine();
    // three finalised-looking amounts of the same table: a gross amount, none at all, and a gross amount of zero
    const customer = Number((await own.engine.store.query("SELECT id FROM kunden LIMIT 1"))[0]!.id);
    const lines = [{ bezeichnung: "Kulanz", menge: 1_000, einzelpreis: 250_000 }];
    const add = (values: Row) =>
      own.engine.insert({ id: "account:anna" }, "rechnungen", { kunde: customer, datum: "2026-12-01", ...values });
    const zero = await add({ positionen: lines, ust: 0, brutto: 0 });
    const none = await add({ positionen: lines });
    const some = await add({ positionen: lines, ust: 475, brutto: 2_975 });
    const { context, tab, errors } = await open(TABLE, phone, own.engine);
    try {
      const amountOf = (id: number) =>
        words(tab.locator(".k2-table-phone .k2-row", { has: tab.locator(`a[href$="/${id}"]`) }).locator(".k2-row-time"));
      await tab.locator(`.k2-table-phone a[href$="/${some}"]`).waitFor();
      expect([await amountOf(some), await amountOf(none), await amountOf(zero)]).toEqual(["29,75 €", "–", "0,00 €"]);
      await shoot(tab, "table-amounts-light-390");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a record leads with its face on the desktop and a selection box on the phone", async () => {
    for (const view of [wide, phone]) {
      const { context, tab, errors } = await open(ALLE, view);
      try {
        await rows(tab).first().waitFor();
        if (view === phone) {
          await rows(tab).first().getByRole("checkbox").waitFor({ state: "visible" });
          await rows(tab).first().locator(".k2-row-time").waitFor({ state: "visible" });
        } else {
          const sizes = await rows(tab)
            .locator(".k2-av")
            .evaluateAll((faces) => [...new Set(faces.map((face) => Math.round(face.getBoundingClientRect().width)))]);
          expect(sizes).toEqual([20]);
        }
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("on the phone the bar's “…” leads to the kinds the table can show, with its filters; a wide screen has the switch", async () => {
    // the shell is marked as the table's server render marks it (phone-page-menu.render.test)
    const onPhone = (address: string) =>
      openV2(phone, address, (tab) => serveWerkstatt(tab, werkstatt.engine), shellOf(address), { pageMenu: true });
    const { context, tab, errors } = await onPhone(`${TABLE}?state=draft`);
    try {
      await tab.locator(".layout-header").getByRole("button", { name: "Mehr zu Rechnungen", exact: true }).click();
      const kinds = tab.getByRole("menuitem");
      await kinds.first().waitFor({ state: "visible" });
      expect((await kinds.allInnerTexts()).map((text) => text.trim())).toEqual(["Kacheln", "Kalender"]);
      expect(await kinds.evaluateAll((all) => all.map((entry) => entry.getAttribute("href")))).toEqual([
        `${TABLE}?state=draft&art=kacheln`,
        `${TABLE}?state=draft&art=kalender`,
      ]);
      await shoot(tab, "table-kinds-light-390");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
    // a table without a date has nothing to begin an entry at: no calendar, in the menu as in the switch
    const plain = await onPhone(CUSTOMERS);
    try {
      await plain.tab.locator(".layout-header").getByRole("button", { name: "Mehr zu Kunden", exact: true }).click();
      await plain.tab.getByRole("menuitem").first().waitFor({ state: "visible" });
      expect((await plain.tab.getByRole("menuitem").allInnerTexts()).map((text) => text.trim())).toEqual(["Kacheln"]);
    } finally {
      await plain.context.close();
    }
    const desk = await open(CUSTOMERS, wide);
    try {
      const kinds = desk.tab.getByRole("navigation", { name: "Art der Ansicht" });
      await kinds.waitFor({ state: "visible" });
      expect(await kinds.getByRole("link").allInnerTexts()).toEqual(["Tabelle", "Kacheln"]);
      expect(await desk.tab.getByRole("button", { name: "Mehr zu Kunden" }).filter({ visible: true }).count()).toBe(0);
    } finally {
      await desk.context.close();
    }
  }, 60_000);

  test("the switcher offers the person's other bases on every page of a base, not the open one alone", async () => {
    const record = werkstatt.ids.get("re-mia");
    for (const address of [TABLE, `${TABLE}/${record}`, `${TABLE}/konfiguration`, `${TABLE}/konfiguration/regeln`]) {
      const { context, tab, errors } = await open(address);
      try {
        await tab.getByRole("button", { name: "Base wechseln, jetzt Werkstatt" }).click();
        const bases = tab.getByRole("menuitemradio");
        await bases.first().waitFor({ state: "visible" });
        expect((await bases.allInnerTexts()).map((text) => text.trim())).toEqual(["Inventar", "Werkstatt"]);
        expect(await tab.getByRole("menuitemradio", { checked: true }).innerText()).toBe("Werkstatt");
        if (address === TABLE) await shoot(tab, "table-bases-light-1440");
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
    // a list that could not be read is no person with one base: the switcher says so and reads the page again
    const { context, tab, errors } = await open(`${TABLE}?bases=fail`);
    try {
      await tab.getByRole("button", { name: "Base wechseln, jetzt Werkstatt" }).click();
      const again = tab.getByRole("menuitem", { name: /Basen erneut laden/ });
      await again.waitFor({ state: "visible" });
      expect(await again.innerText()).toContain("Deine anderen Basen ließen sich nicht laden.");
      await shoot(tab, "table-bases-failed-light-1440");
      const read = tab.waitForRequest((request) => new URL(request.url()).pathname === TABLE);
      await again.click();
      await read;
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 90_000);

  test("a table is set up on a computer: no settings on the phone, and its configuration says so there", async () => {
    for (const view of [wide, phone]) {
      const { context, tab, errors } = await open(ALLE, view);
      try {
        const settings = tab.getByRole("link", { name: "Tabelle konfigurieren" });
        await settings.first().waitFor({ state: view === wide ? "visible" : "hidden" });
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
      const config = await openV2(view, "/app/grids/werkstatt/rechnungen/konfiguration");
      try {
        const hint = config.tab.getByText("Tabellen richtest du am Computer ein");
        await hint.waitFor({ state: view === wide ? "hidden" : "visible" });
        await config.tab
          .getByRole("heading", { level: 1 })
          .first()
          .waitFor({ state: view === wide ? "visible" : "hidden" });
        if (view === phone) await shoot(config.tab, "config-phone-light-390");
        expect(config.errors).toEqual([]);
      } finally {
        await config.context.close();
      }
    }
  }, 60_000);

  test("Ja/Nein groups by its value, with each group's head", async () => {
    const { context, tab, errors } = await open("/app/grids/werkstatt/kunden?group=stammkunde");
    try {
      const heads = await table(tab).locator("tr[data-group]").allInnerTexts();
      expect(heads.map((head) => head.replace(/\s+/g, " ").trim())).toEqual(["Nein 6", "Ja 4"]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a choice with colours shows its options as chips in their colour, in the table and in a finalised record", async () => {
    const own = await werkstattEngine();
    const anna = { id: "account:anna" };
    const zahlart = {
      name: "zahlart",
      label: "Zahlart",
      type: "select" as const,
      options: ["Überweisung", "Karte", "Bar"],
      colors: { Karte: "blue" as const, Bar: "emerald" as const },
    };
    // one table per step, as the configuration saves them
    for (const name of ["kunden", "rechnungen"]) {
      const schema = own.engine.schema;
      await applySchema(
        own.engine,
        anna,
        { ...schema, tables: schema.tables.map((t) => (t.name === name ? { ...t, fields: [...t.fields, zahlart] } : t)) },
        { expectVersion: schema.version, backupName: `vor Zahlart in ${name}` },
      );
    }
    const customers = await own.engine.store.query("SELECT id FROM kunden ORDER BY id");
    for (const [index, customer] of customers.entries())
      await own.engine.update(anna, "kunden", Number(customer.id), { zahlart: zahlart.options[index % 4] ?? null });
    const invoice = await own.engine.insert(anna, "rechnungen", {
      kunde: Number(customers[0]!.id),
      datum: "2026-11-30",
      zahlart: "Karte",
      positionen: [{ bezeichnung: "Werkstattleistung", menge: 1_000, einzelpreis: 1_000_000, ust_satz: 1_900 }],
    });
    const net = Number((await own.engine.get("rechnungen", invoice))!.netto);
    await own.engine.finalise(anna, "rechnungen", invoice, { ust: 1_900, brutto: net + 1_900 });
    const tint = (chip: Locator) => chip.evaluate((element) => (element as HTMLElement).style.getPropertyValue("--k2-c"));

    for (const view of [wide, phone]) {
      const { context, tab, errors } = await open("/app/grids/werkstatt/kunden", view, own.engine);
      try {
        if (view === phone) {
          // the phone row is the name and two quiet values in words, as the mockup draws it: no chip in that line
          await tab.locator(".k2-table-phone .k2-row-l2", { hasText: "Karte" }).first().waitFor();
          expect(await tab.locator("[data-k2-part=Chip]").filter({ visible: true }).count()).toBe(0);
        } else {
          await table(tab).locator("td [data-k2-part=Chip]").first().waitFor();
          expect(await tint(table(tab).locator("td [data-k2-part=Chip]", { hasText: "Karte" }).first())).toBe(BLUE);
          expect(await tint(table(tab).locator("td [data-k2-part=Chip]", { hasText: "Bar" }).first())).toBe(EMERALD);
          // an option without a colour stays plain words
          expect(await table(tab).locator("td [data-k2-part=Chip]", { hasText: "Überweisung" }).count()).toBe(0);
          expect(await words(table(tab))).toContain("Überweisung");
        }
        await shoot(tab, `table-option-colors-light-${view.name}`);
        await expectClean(tab);
        expect(await axeViolations(tab)).toEqual([]);
        if (view === wide) {
          // axe cannot read a colour mixed by `color-mix`: the chips' words are measured against their ground here
          expect(Math.min(...(await chipContrasts(tab)))).toBeGreaterThanOrEqual(4.5);
          await tab.emulateMedia({ colorScheme: "dark" });
          await tab.evaluate(
            () => document.documentElement.classList.replace("light", "dark") || document.documentElement.classList.add("dark"),
          );
          await settled(tab);
          await shoot(tab, `table-option-colors-dark-${view.name}`);
          expect(await axeViolations(tab)).toEqual([]);
          const dark = await chipContrasts(tab);
          expect(dark.length).toBe(5);
          expect(Math.min(...dark)).toBeGreaterThanOrEqual(4.5);
        }
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }

    for (const view of [wide, phone]) {
      const { context, tab, errors } = await open(`${TABLE}/${invoice}`, view, own.engine);
      try {
        await tab.getByRole("heading", { level: 1, name: "RE-2026-00212" }).waitFor();
        expect(await tint(tab.locator("dd [data-k2-part=Chip]", { hasText: "Karte" }))).toBe(BLUE);
        await shoot(tab, `record-option-colors-light-${view.name}`);
        await expectClean(tab);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 120_000);

  test("a coloured choice that leads its table shows as its chip inside the record link, and every palette colour reads in light and dark", async () => {
    const own = await werkstattEngine();
    const anna = { id: "account:anna" };
    // a table without a text or reference field: its choice leads the row
    const options = BASE_COLORS.map((color) => `Art ${color}`);
    const schema = own.engine.schema;
    await applySchema(
      own.engine,
      anna,
      {
        ...schema,
        tables: [
          ...schema.tables,
          {
            name: "zahlarten",
            label: "Zahlarten",
            record: "Zahlart",
            fields: [
              {
                name: "art",
                label: "Art",
                type: "select",
                options,
                colors: Object.fromEntries(BASE_COLORS.map((color) => [`Art ${color}`, color])),
              },
            ],
            rules: {},
          },
        ],
      },
      { expectVersion: schema.version, backupName: "vor Zahlarten" },
    );
    const ids = new Map<string, number>();
    for (const option of options) ids.set(option, await own.engine.insert(anna, "zahlarten", { art: option }));
    const lead = (tab: Page, option: string) => tab.locator(".k2-table:visible td a, .k2-table-phone:visible .k2-row", { hasText: option });

    for (const view of [wide, phone]) {
      const { context, tab, errors } = await open("/app/grids/werkstatt/zahlarten", view, own.engine);
      try {
        await lead(tab, "Art blue").waitFor();
        for (const [index, color] of BASE_COLORS.entries()) {
          const link = lead(tab, options[index]!);
          // the record link stays: the chip stands inside it
          expect(await (view === wide ? link : link.getByRole("link")).getAttribute("href")).toBe(
            `/app/grids/werkstatt/zahlarten/${ids.get(options[index]!)}`,
          );
          const chip = link.locator("[data-k2-part=Chip]");
          expect(await chip.filter({ visible: true }).count()).toBe(1);
          // the chip is the row's mark: no face beside it in a second colour
          expect(await link.locator("[data-k2-part=Avatar]").count()).toBe(0);
          // a row of one line stands in the middle of its row, on the phone too
          const [box, row] = await Promise.all([
            chip.boundingBox(),
            (view === wide ? link.locator("xpath=ancestor::td[1]") : link.locator(".k2-row-title")).boundingBox(),
          ]);
          expect(box !== null && row !== null && Math.abs(box.y + box.height / 2 - (row.y + row.height / 2)) <= 1).toBe(true);
          if (view === phone) expect((await link.boundingBox())?.height).toBe(56);
          expect(await chip.evaluate((element) => (element as HTMLElement).style.getPropertyValue("--k2-c"))).toBe(optionColor(color));
        }
        await shoot(tab, `table-option-colors-lead-light-${view.name}`);
        await expectClean(tab);
        expect(await axeViolations(tab)).toEqual([]);
        if (view === wide) {
          // axe cannot read a colour mixed by `color-mix`: each of the nine chips' words against its ground, light and dark
          const light = await chipContrasts(tab);
          expect(light.length).toBe(BASE_COLORS.length);
          expect(Math.min(...light)).toBeGreaterThanOrEqual(4.5);
          await tab.emulateMedia({ colorScheme: "dark" });
          await tab.evaluate(
            () => document.documentElement.classList.replace("light", "dark") || document.documentElement.classList.add("dark"),
          );
          await settled(tab);
          await shoot(tab, `table-option-colors-lead-dark-${view.name}`);
          expect(await axeViolations(tab)).toEqual([]);
          const dark = await chipContrasts(tab);
          expect(dark.length).toBe(BASE_COLORS.length);
          expect(Math.min(...dark)).toBeGreaterThanOrEqual(4.5);
        }
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 120_000);

  test("a reversal names the original it cancels; the cancelled original is struck through and names its reversal", async () => {
    // the engine numbers the invoices as it finalises them: read the numbers it gave, without the table's prefix
    const numberOf = async (key: string) =>
      String((await werkstatt.engine.get("rechnungen", werkstatt.ids.get(key)!))!.nr).replace("RE-2026-", "");
    const [original, reversal] = [await numberOf("re-00209"), await numberOf("re-00211")];
    const { context, tab, errors } = await open(TABLE);
    try {
      const row = (number: string) => rows(tab).filter({ hasText: `RE-2026-${number}` });
      const cancelling = row(reversal).getByRole("cell", { name: `Storno zu ${original}` });
      await cancelling.waitFor();
      const cancelled = row(original).getByRole("cell", { name: `Storniert durch ${reversal}` });
      await cancelled.waitFor();
      await settled(tab);
      expect(await cancelled.locator("s").innerText()).toBe("Storniert");
      expect(await cancelled.locator("s").evaluate((state) => getComputedStyle(state).textDecorationLine)).toBe("line-through");
      // The cancelled amounts use the same quiet ink as the cancelled state.
      const muted = await cancelled.locator("s").evaluate((state) => getComputedStyle(state).color);
      const amounts = row(original).locator('td[data-align="end"]:visible [data-k2-part="Text"]');
      expect(await amounts.count()).toBeGreaterThan(0);
      expect(await amounts.evaluateAll((nodes, ink) => nodes.every((node) => getComputedStyle(node).color === ink), muted)).toBe(true);
      expect(await table(tab).locator("thead").innerText()).not.toContain("Storno zu");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("keeps the v2 rules and axe at 1440 and 390 px", async () => {
    for (const view of [wide, phone]) {
      const { context, tab, errors } = await open(ALLE, view);
      try {
        if (view === wide) {
          // as the mockup draws it: the first draft selected, the deeds of the next under the pointer
          await tab.getByRole("checkbox", { name: "Mia Lindqvist auswählen" }).check();
          await hoverInPlace(tab.getByRole("row", { name: /Campus-Café Nord/ }).first());
          // both actions fit at 1440
          await settled(tab);
          const deeds = await tab.getByRole("button", { name: "Löschen: Mia Lindqvist" }).boundingBox();
          expect(deeds !== null && deeds.x + deeds.width <= 1440 - 8).toBe(true);
          expect(await tab.locator(".k2-table-scroll").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
        }
        await shoot(tab, `table-light-${view.name}`);
        await expectClean(tab);
        expect(await axeViolations(tab, "[data-k2-workspace]")).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 120_000);

  test("sorting keeps the visible rows, selection and focused heading until the ordered page arrives", async () => {
    const { context, tab, errors } = await open(CUSTOMERS);
    const release = Promise.withResolvers<void>();
    try {
      const link = table(tab).locator("thead th").filter({ hasText: "Name" }).getByRole("link").first();
      await link.waitFor();
      const first = rows(tab).first().getByRole("checkbox");
      await first.check();
      const selected = await first.getAttribute("aria-label");
      const before = await rows(tab).allTextContents();
      const original = tab.url();
      const next = new URL((await link.getAttribute("href"))!, original);
      await tab.route("**/kunden/records/query", async (route) => {
        await release.promise;
        if (!tab.isClosed()) await route.fallback();
      });
      const request = tab.waitForRequest("**/kunden/records/query");
      const direction = () => link.evaluate((node) => node.closest("th")?.getAttribute("aria-sort"));
      const confirmed = await direction();
      await link.press("Enter");
      await request;
      await table(tab).locator('thead a[aria-busy="true"][data-sorting]').waitFor();
      await settled(tab);
      expect(await direction()).toBe(confirmed);
      expect(await rows(tab).allTextContents()).toEqual(before);
      expect(await first.isChecked()).toBe(true);
      expect(await link.evaluate((node) => document.activeElement === node)).toBe(true);
      expect(tab.url()).toBe(original);
      release.resolve();
      await tab.waitForURL(next.href);
      expect(await rows(tab).allTextContents()).not.toEqual(before);
      expect(await direction()).not.toBe(confirmed);
      expect(await link.getAttribute("aria-busy")).toBeNull();
      expect(await tab.getByRole("checkbox", { name: selected!, exact: true }).isChecked()).toBe(true);
      expect(await link.evaluate((node) => document.activeElement === node)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      release.resolve();
      await context.close();
    }
  }, 60_000);

  test("visible table search follows the address and clears selection only when the set of records changes", async () => {
    const { engine } = await werkstattEngine();
    await engine.insert({ id: "account:anna" }, "kunden", { name: "Kranich" });
    const { context, tab, errors } = await open(CUSTOMERS + "?q=Kranich", wide, engine);
    try {
      const field = tab.locator('input[name="q"]:visible');
      const check = () => tab.getByRole("checkbox", { name: "Kranich auswählen" });
      await field.waitFor();
      expect(await field.inputValue()).toBe("Kranich");
      expect(await rows(tab).count()).toBe(1);
      expect(await words(tab.locator(".k2-tabs-nav .k2-tab-count:visible"))).toContain("1 von");
      expect(await tab.locator(".k2-fbar-results").count()).toBe(0);
      await check().check();
      await table(tab).locator("thead th").filter({ hasText: "Name" }).getByRole("link").first().click();
      await tab.waitForFunction(() => new URLSearchParams(location.search).has("sort"));
      expect(await check().isChecked()).toBe(true);
      const length = await tab.evaluate(() => {
        history.pushState({ ...history.state }, "", location.href);
        return history.length;
      });
      const calls: unknown[] = [];
      tab.on("request", (request) => {
        if (request.method() === "POST" && request.url().endsWith("/query")) calls.push(request.postDataJSON());
      });
      await field.fill("");
      await field.press("Enter");
      await tab.waitForFunction(() => !new URLSearchParams(location.search).has("q"));
      expect(await tab.evaluate(() => history.length)).toBe(length);
      expect(await rows(tab).count()).toBeGreaterThan(1);
      expect(await check().isChecked()).toBe(false);
      await tab.goBack();
      await loaded(tab, 1);
      expect(await field.inputValue()).toBe("Kranich");
      expect(await rows(tab).count()).toBe(1);
      expect(calls.at(-1)).toMatchObject({ search: "Kranich" });
      await field.fill("nichtvorhandenerkundentext");
      await field.press("Enter");
      await tab.getByText("Keine Kunden für diese Filter").waitFor();
      await tab.getByRole("link", { name: "Filter zurücksetzen" }).click();
      await tab.waitForFunction(() => !new URLSearchParams(location.search).has("q"));
      expect(await field.inputValue()).toBe("");
      expect(await rows(tab).count()).toBeGreaterThan(1);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a failed search leaves the previous address and retries just that search", async () => {
    const { context, tab, errors } = await open(CUSTOMERS);
    try {
      const field = tab.locator('input[name="q"]:visible');
      await field.waitFor();
      const before = tab.url();
      const calls: unknown[] = [];
      await tab.route("**/kunden/records/query", async (route) => {
        calls.push(route.request().postDataJSON());
        if (calls.length > 1) return route.fallback();
        return route.fulfill({ status: 503, json: { code: "UNAVAILABLE" } });
      });
      await field.fill("Mia");
      await field.press("Enter");
      const retry = tab.getByRole("button", { name: "Erneut versuchen" }).first();
      await retry.waitFor();
      expect(tab.url()).toBe(before);
      await retry.click();
      await tab.waitForFunction(() => new URLSearchParams(location.search).get("q") === "Mia");
      expect(calls).toHaveLength(2);
      for (const body of calls) expect(body).toMatchObject({ search: "Mia" });
      expect(await field.inputValue()).toBe("Mia");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("scrolling asks for the page after the last row shown, by its keyset cursor, and keeps only the rows in view", async () => {
    const { context, tab, errors } = await open(ALLE);
    try {
      const asked: Record<string, unknown>[] = [];
      tab.on("request", (request) => {
        if (request.method() === "POST" && request.url().endsWith("/query")) asked.push(request.postDataJSON());
      });
      await scrollPage(tab, 200);
      // the last row shown was a finalised invoice: the next page continues its group after it, never at an offset
      expect(asked).toHaveLength(1);
      expect(asked[0]).not.toHaveProperty("offset");
      expect(asked[0]?.after).toMatchObject({ groupField: "state", group: "final" });
      expect(typeof (asked[0]?.after as { id?: unknown } | undefined)?.id).toBe("number");
      expect(await rows(tab).count()).toBeLessThanOrEqual(WINDOW);
      // the tail reaches the last 14 records without a button
      await scrollPage(tab, 214);
      expect(await held(tab)).toBe(216);
      // scrolled to the end: the column heads hold at the pane's top, and no name of a customer ends in "…"
      expect(await heads(tab)).toEqual({ stuck: true, cut: [] });
      await shoot(tab, "table-more-light-1440");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
    // on a wider screen the customers' column takes the room the others leave
    const { context: wider, tab: big, errors: bigErrors } = await open(ALLE, { ...wide, width: 1920, name: "1920" });
    try {
      expect(await heads(big)).toEqual({ stuck: true, cut: [] });
      await shoot(big, "table-light-1920");
      await scrollPage(big, 200);
      await scrollPage(big, 214);
      expect(await held(big)).toBe(216);
      expect(await heads(big)).toEqual({ stuck: true, cut: [] });
      await shoot(big, "table-more-light-1920");
      expect(bigErrors).toEqual([]);
    } finally {
      await wider.close();
    }
  }, 60_000);

  test("a record deleted between two pages ends the list only where no record follows", async () => {
    // 201 customers: after the first page one of its rows is deleted, so after the second page as many rows are shown as
    // still match, and one more follows them
    const own = await werkstattEngine();
    const before = (await tablePage(own.engine, "kunden", { limit: 1 })).matching;
    for (let n = before; n < 201; n++) await own.engine.insert({ id: "account:anna" }, "kunden", { name: `Kunde ${n}` });
    const { context, tab, errors } = await open("/app/grids/werkstatt/kunden", wide, own.engine);
    try {
      const href = await rows(tab).first().locator("a[href*='/kunden/']").first().getAttribute("href");
      await own.engine.delete({ id: "account:anna" }, "kunden", Number(href!.split("/").at(-1)));
      await scrollPage(tab, 200);
      await scrollPage(tab, 201);
      // the deleted row stays shown until the table reads again; the last customer is reached
      expect(await held(tab)).toBe(201);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("reload and Back after three pages read the rows again in one request and come back to the place", async () => {
    const { context, tab, errors } = await open(ALLE);
    try {
      await scrollPage(tab, 200);
      await scrollPage(tab, 214);
      // a place in the second page, far past the server's first
      await table(tab).evaluate((element) => {
        element.closest<HTMLElement>(".k2-table-scroll, .k2-scroll")!.scrollTop = 150 * 40;
      });
      await settled(tab);
      const there = await place(tab);
      expect(there.index).toBeGreaterThan(140);
      // the place is kept under the base, the table and the list state, so another base's table of the same name has its own
      expect(
        await tab.evaluate(() => Object.keys(sessionStorage).some((key) => key.startsWith("k2-virtual:grids-table:werkstatt:rechnungen:"))),
      ).toBe(true);
      const asked: Record<string, unknown>[] = [];
      tab.on("request", (request) => {
        if (request.method() === "POST" && request.url().endsWith("/query")) asked.push(request.postDataJSON());
      });
      const comesBack = async (navigate: () => Promise<unknown>) => {
        // Module top-level await does not hold document load: the fixture can still be reading its view then.
        // Hold that response until the restoration predicate has seen the new document without its table.
        const render = Promise.withResolvers<void>();
        await tab.route(
          "**/__grids-view**",
          async (route) => {
            await render.promise;
            await route.fallback();
          },
          { times: 1 },
        );
        const restored = (offset: number) =>
          document.querySelector(".k2-table")?.closest<HTMLElement>(".k2-table-scroll, .k2-scroll")?.scrollTop === offset;
        try {
          const reading = tab.waitForRequest("**/__grids-view**");
          await navigate();
          await reading;
          expect(await table(tab).count()).toBe(0);
          expect(await tab.evaluate(restored, there.offset)).toBe(false);
          render.resolve();
          await tab.waitForFunction(restored, there.offset);
          await settled(tab);
          // after the server's first page, the other 114 rows in one request after its last row
          expect(asked).toHaveLength(1);
          expect(asked[0]).toMatchObject({ limit: 114, after: { groupField: "state", group: "final" } });
          expect(await place(tab)).toEqual(there);
          expect(await tab.getByRole("button", { name: / weitere$/ }).count()).toBe(0);
          expect(await held(tab)).toBe(216);
        } finally {
          render.resolve();
        }
      };
      await comesBack(() => tab.reload());
      // Back from a record: as after the reload
      await table(tab).evaluate((element) => {
        element.closest<HTMLElement>(".k2-table-scroll, .k2-scroll")!.scrollTop = 150 * 40;
      });
      await settled(tab);
      expect(await place(tab)).toEqual(there);
      asked.length = 0;
      await tab.goto(`${new URL(tab.url()).origin}/app/grids/werkstatt/rechnungen/1`);
      // the record's page stands, its scripts loaded, before Back leaves it
      await tab.waitForLoadState("networkidle");
      await settled(tab);
      await comesBack(() => tab.goBack());
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 90_000);

  test("a reload reads more rows than one request may again, in requests one after the other, and keeps their number", async () => {
    // 2,400 rows held: past the server's page of 100, at most 1,000 in one request, so three follow each other
    const own = await werkstattEngine();
    const before = (await tablePage(own.engine, "kunden", { limit: 1 })).matching;
    for (let n = before; n < 2500; n++) await own.engine.insert({ id: "account:anna" }, "kunden", { name: `Kunde ${n}` });
    const { context, tab, errors } = await open("/app/grids/werkstatt/kunden", wide, own.engine);
    try {
      await tab.waitForFunction(() => (history.state as { gridsTable?: { rows: number } } | null)?.gridsTable?.rows === 100);
      // 1,100 rows loaded and the view past the first 1,000 of them: the place a reload comes back to
      for (let rows = 200; rows <= 1100; rows += 100) {
        await scrollPage(tab, rows);
      }
      // near the place, then the last 100 px with the wheel, as a person scrolls: in Chromium the window can miss a lone
      // jump of the offset after pages were appended until the next scroll comes (an engine matter of its own)
      await table(tab).evaluate((element) => {
        element.closest<HTMLElement>(".k2-table-scroll, .k2-scroll")!.scrollTop = 1050 * 40 - 100;
      });
      await tab.locator(".k2-table-scroll").hover();
      await tab.mouse.wheel(0, 100);
      // read the place once the scroll stands still (WebKit scrolls smoothly) and a drawn row stands at the top of the view
      await still(tab);
      await covered(tab);
      const there = await place(tab);
      expect(there.index).toBeGreaterThan(1000);
      await tab.evaluate(() => {
        const state = history.state as { gridsTable: { key: string; rows: number } };
        history.replaceState({ ...state, gridsTable: { ...state.gridsTable, rows: 2400 } }, "");
      });
      const asked: Record<string, unknown>[] = [];
      tab.on("request", (request) => {
        if (request.method() === "POST" && request.url().endsWith("/query")) asked.push(request.postDataJSON());
      });
      await tab.reload();
      // 2,400 of the 2,500 customers stand again: the 100 after them are still to load
      // The history entry already holds the desired count before any response arrives.
      // Wait until those rows have actually extended the table.
      await tab.waitForFunction(() => (document.querySelector(".k2-table-scroll")?.scrollHeight ?? 0) >= 2400 * 40);
      await covered(tab);
      expect(asked.map((body) => body.limit)).toEqual([1000, 1000, 300]);
      // the same place: the offset and the first row in view
      expect(await place(tab)).toEqual(there);
      expect(await table(tab).getAttribute("aria-rowcount")).toBe("-1");
      expect(await tab.evaluate(() => (history.state as { gridsTable: { rows: number } }).gridsTable.rows)).toBe(2400);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 120_000);

  test("a place still waiting for its rows gives way to a scroll of one's own, and the rows still load", async () => {
    const { context, tab, errors } = await open(ALLE);
    try {
      await scrollPage(tab, 200);
      await scrollPage(tab, 214);
      await table(tab).evaluate((element) => {
        element.closest<HTMLElement>(".k2-table-scroll, .k2-scroll")!.scrollTop = 150 * 40;
      });
      await settled(tab);
      // the rows a reload reads again wait until the test lets them through
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      await tab.route("**/query", async (route) => {
        await gate;
        await route.fallback();
      });
      await tab.reload();
      await settled(tab);
      // a scroll of one's own while they wait
      await tab.locator(".k2-table-scroll").hover();
      await tab.mouse.wheel(0, 1200);
      await settled(tab);
      const scrolled = (await place(tab)).offset;
      expect(scrolled).toBeGreaterThan(600);
      expect(scrolled).toBeLessThan(3000);
      release();
      await loaded(tab, 214);
      await settled(tab);
      // the rows came, and the view stayed where it was scrolled to
      expect(Math.abs((await place(tab)).offset - scrolled)).toBeLessThanOrEqual(2);
      expect(await held(tab)).toBe(216);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 90_000);

  test("1,200 more customers with worst-case names: each next page appends, and the page holds only the rows in view", async () => {
    const own = await werkstattEngine();
    const worst = ["Aleksandra Wiśniewska-Kowalczyk", "ZweiradwerkstattBodenseeErsatzteilversorgung", "李明 🚲", "J"];
    for (let n = 0; n < 1200; n++)
      await own.engine.insert({ id: "account:anna" }, "kunden", { name: `${worst[n % worst.length]} ${n}`, stammkunde: n % 3 === 0 });
    for (const view of [wide, phone]) {
      const { context, tab, errors } = await open("/app/grids/werkstatt/kunden", view, own.engine);
      try {
        // ten next pages: the first 1,100 customers, never more than a window of them in the page
        for (let next = 1; next <= 10; next++) {
          const offset = await scrollPage(tab, 100 * (next + 1));
          const current = await tab
            .locator(".k2-table-scroll:visible, .k2-table-phone:visible")
            .evaluate((element) => element.closest<HTMLElement>(".k2-table-scroll, .k2-scroll")!.scrollTop);
          expect(current).toBe(offset);
          expect(await rows(tab).count()).toBeLessThanOrEqual(WINDOW);
        }
        await loaded(tab, 1100);
        expect(await rows(tab).count()).toBeLessThanOrEqual(WINDOW);
        expect(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await shoot(tab, `table-1100-light-${view.name}`);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 180_000);
});
