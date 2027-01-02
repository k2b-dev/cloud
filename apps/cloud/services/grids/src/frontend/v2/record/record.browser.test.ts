import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page, WebSocketRoute } from "playwright";
import { browserName, launchHookMs, settled } from "../../../../../../../../packages/ui/test/browser";
import { publishedDetails } from "../../../../../../../../scripts/fixtures/panel-references";
import type { GridsBase } from "../../../engine/base";
import { applySchema } from "../../../engine/schema-change";
import { activeTableIdentity } from "../../../engine/table-lifetimes";
import { fileOfRecord } from "../../../v2/files";
import { BASE, memoryClaims, serveWerkstatt, werkstattEngine } from "../_fixtures/werkstatt-engine";
import { belowTable } from "../titles";
import {
  axeViolations,
  buildV2Browser,
  expectClean,
  expectResizableColumn,
  openV2,
  phone,
  shoot,
  startV2Browser,
  stopV2Browser,
  v2BuildMs,
  wide,
} from "../v2.browser-fixture";
import { defaultDisplay } from "../views/view-model";

// A record of Grids v2 (mockup cloud-dev/grids-v2-neu v19, part 5, approved) on a real engine, in a real browser inside
// the Cloud shell: the flat field list with the compact list editor, computed sums that follow the rows with the
// engine's arithmetic, a missing value as a red ring with one sentence, a refusal of the base under the head with the
// way to its field, a record changed meanwhile, a new record, the phone's list of rows, and the v2 rules and axe.

beforeAll(buildV2Browser, v2BuildMs);
beforeAll(() => startV2Browser(process.env.GRIDS_V2_SHOTS), launchHookMs);
afterAll(stopV2Browser);

type Calls = { method: string; path: string; body: unknown }[];
let werkstatt: { engine: GridsBase; ids: Map<string, number> };
beforeAll(async () => {
  werkstatt = await werkstattEngine();
});

const TABLE = "/app/grids/werkstatt/rechnungen";
const mia = (ids = werkstatt.ids) => `${TABLE}/${ids.get("re-mia")}`;
/** Text as a person reads it: the narrow spaces of numbers and units as plain spaces. */
const words = async (locator: { innerText: () => Promise<string> }) => (await locator.innerText()).replace(/[\u00A0\u202F]/g, " ");
const bar = (tab: Page) => tab.getByRole("region", { name: "Ungespeicherte Änderungen" });
const cell = (tab: Page, column: string, row: number) => tab.getByRole("textbox", { name: `${column}, Zeile ${row}`, exact: true });
const open = (address: string, view = wide, engine = werkstatt.engine, calls?: Calls) =>
  openV2(view, address, (tab) => serveWerkstatt(tab, engine, calls));

describe("Datensatz", () => {
  test("the context column has a full-height draggable separator", async () => {
    const { context, tab, errors } = await open(mia());
    try {
      await expectResizableColumn(tab, ".gv-dside");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("on the phone the bar names the table as the record's way up; on a wide screen nothing of it shows", async () => {
    // the record page's own title array (record/page.tsx), from the helper it uses
    const shell = { title: belowTable("werkstatt", { id: "rechnungen", name: "Rechnungen" }, "Mia Lindqvist · Rechnungen") };
    for (const view of [phone, wide]) {
      const { context, tab, errors } = await openV2(view, mia(), (tab) => serveWerkstatt(tab, werkstatt.engine), shell);
      try {
        const up = tab.locator(".layout-header").getByRole("link", { name: "Zurück zu Rechnungen" });
        if (view === phone) {
          await up.waitFor({ state: "visible" });
          expect(await up.innerText()).toBe("Rechnungen");
          expect(await up.getAttribute("href")).toBe(TABLE);
          await tab.locator(".layout-header-title-menu").waitFor({ state: "hidden" });
          await shoot(tab, "record-up-light-390");
        } else {
          await up.waitFor({ state: "hidden" });
          // the shell's own row of the way up gives way to the workspace, as before
          await tab.locator(".layout-page-head").waitFor({ state: "hidden" });
          await shoot(tab, "record-up-light-1440");
        }
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("a blank note uses a full-width subtle field and saves line breaks and Markdown", async () => {
    for (const view of [wide, phone]) {
      const own = await werkstattEngine();
      const calls: Calls = [];
      const { context, tab, errors } = await open("/app/grids/werkstatt/notizen/1", view, own.engine, calls);
      try {
        const note = tab.getByRole("textbox", { name: "Notiz", exact: true });
        expect(await note.getAttribute("placeholder")).toBe("–");
        expect(await note.evaluate((field) => field.closest("[data-variant]")?.getAttribute("data-variant"))).toBe("subtle");
        expect(await note.evaluate((field) => field.clientWidth / (field.closest("dd")?.clientWidth || 1))).toBeGreaterThan(0.7);
        const box = tab.locator("dd").filter({ has: note });
        const tools = box.getByRole("toolbar");
        const height = () => box.evaluate((field) => field.getBoundingClientRect().height);
        const blank = await height();
        expect(blank).toBeLessThan(60);
        await tab.locator('label[for="gv-f-notiz"]').click();
        await tools.waitFor();
        const expanded = await height();
        expect(expanded).toBeGreaterThanOrEqual(160);
        expect(expanded).toBeLessThanOrEqual(166);
        expect(await tools.getByRole("button").count()).toBe(10);
        expect(await tools.evaluate((bar) => bar.getBoundingClientRect().height)).toBe(view.touch ? 45 : 26);
        await note.fill("Erste Zeile\nZweite Zeile");
        await note.evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(0, 5));
        await tools.getByRole("button").first().click();
        expect(await note.inputValue()).toBe("**Erste** Zeile\nZweite Zeile");
        await note.press("Escape");
        await tools.waitFor({ state: "hidden" });
        await box.locator("strong", { hasText: "Erste" }).waitFor();
        expect(await height()).toBeGreaterThan(blank);
        expect(await height()).toBeLessThan(expanded);
        await box.getByText("Erste", { exact: true }).click();
        await tools.waitFor();
        expect(await note.evaluate((input) => input === document.activeElement)).toBe(true);
        await bar(tab).getByRole("button", { name: "Speichern" }).click();
        await bar(tab).waitFor({ state: "hidden" });
        expect(JSON.stringify(calls)).toContain("**Erste** Zeile\\nZweite Zeile");
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("a long note scrolls inside its field, formats without fetching remote images and leaves the next control usable", async () => {
    for (const view of [wide, phone, { ...phone, width: 320 }]) {
      const { engine } = await werkstattEngine();
      const { context, tab, errors } = await open("/app/grids/werkstatt/notizen/1", view, engine);
      try {
        const attempted: string[] = [];
        await tab.route("https://external.invalid/**", async (route) => {
          attempted.push(route.request().url());
          await route.abort();
        });
        const note = tab.getByRole("textbox", { name: "Notiz", exact: true });
        const box = tab.locator("dd").filter({ has: note });
        const tools = box.getByRole("toolbar");
        const short = "**Lampenschirme** auf Kratzer prüfen.";
        const long = [
          short,
          ...Array.from({ length: 16 }, (_, index) => `- Absatz ${index}`),
          "![Rand](https://external.invalid/scan.png)",
        ].join("\n");
        await tab.getByRole("textbox", { name: "Titel", exact: true }).press("Tab");
        await tools.waitFor();
        await note.fill(long);
        await note.press("Escape");
        const title = box.getByText("Lampenschirme", { exact: true });
        await title.waitFor();
        const reader = title.locator("../..");
        const geometry = await reader.evaluate((node) => ({
          height: node.clientHeight,
          scroll: node.scrollHeight,
          overflow: node.scrollWidth - node.clientWidth,
          images: node.querySelectorAll("img").length,
        }));
        expect(geometry.height).toBe(158);
        expect(geometry.scroll).toBeGreaterThan(geometry.height);
        expect(geometry.overflow).toBeLessThanOrEqual(1);
        expect(geometry.images).toBe(0);
        expect(attempted).toEqual([]);
        await reader.evaluate((node) => {
          node.scrollTop = 0;
        });
        await shoot(tab, `note-read-${view.width}`);
        if (view.touch) await title.tap();
        else await title.click();
        await tools.waitFor();
        expect(await note.inputValue()).toBe(long);
        const at = await note.evaluate((node: HTMLTextAreaElement) => node.selectionStart);
        expect(at).toBeGreaterThan(1);
        expect(at).toBeLessThan(short.length);
        await note.fill(short);
        await shoot(tab, `note-edit-${view.width}`);
        const next = tab.getByRole("checkbox", { name: "Wichtig", exact: true });
        if (view.touch) await next.tap();
        else await next.click();
        await tools.waitFor({ state: "hidden" });
        expect(await next.isChecked()).toBe(true);
        expect(await note.inputValue()).toBe(short);
        expect(await box.evaluate((field) => field.clientHeight)).toBeLessThan(160);
        expect(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await bar(tab).getByRole("button", { name: "Verwerfen" }).click();
        await bar(tab).waitFor({ state: "hidden" });
        expect(await note.inputValue()).toBe("");
        expect(await next.isChecked()).toBe(false);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 90_000);

  test("a record finalised meanwhile refuses deletion with the reversal message", async () => {
    const own = await werkstattEngine();
    const { context, tab, errors } = await open(mia(own.ids), wide, own.engine);
    try {
      await tab.route("**/records/*", async (route) => {
        if (route.request().method() !== "DELETE") return route.fallback();
        await route.fulfill({
          status: 409,
          contentType: "application/json",
          body: JSON.stringify({ code: "FINAL_RECORD", message: "Final record" }),
        });
      });
      await tab.getByRole("button", { name: "Löschen", exact: true }).click();
      const dialog = tab.getByRole("alertdialog");
      await dialog.getByRole("button", { name: "Löschen", exact: true }).click();
      await tab
        .getByText("Finalisierte Datensätze lassen sich nicht löschen. Erstelle stattdessen einen Storno oder eine Gegenbuchung.", {
          exact: true,
        })
        .waitFor();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("Finalisieren is the record's main action: in the head on a wide screen, in the fixed foot beside Speichern on the phone", async () => {
    const own = await werkstattEngine();
    for (const view of [wide, phone]) {
      const { context, tab, errors } = await open(mia(own.ids), view, own.engine);
      try {
        const finalise = tab.getByRole("button", { name: "Finalisieren" });
        expect(await finalise.count()).toBe(1);
        expect(await finalise.getAttribute("data-variant")).toBe("primary");
        const foot = tab.locator('[data-slot="foot"]');
        if (view === phone) {
          // the foot stands at the window's bottom with the save, dimmed while nothing changed
          expect(await foot.evaluate((element) => getComputedStyle(element).position)).toBe("fixed");
          expect(await foot.getByRole("button", { name: "Finalisieren" }).count()).toBe(1);
          expect(await foot.getByRole("button", { name: "Speichern" }).isDisabled()).toBe(true);
        } else await foot.waitFor({ state: "hidden" });
        await expectClean(tab);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("long names and mixed scripts keep the record and its rows inside the screen", async () => {
    const worst = await werkstattEngine({ names: ["Aleksandra Wiśniewska-Kowalczyk-Ersatzteilversorgung und Werkstattkoordination"] });
    for (const view of [wide, phone]) {
      const { context, tab, errors } = await open(mia(worst.ids), view, worst.engine);
      try {
        await expectClean(tab);
        expect(await axeViolations(tab)).toEqual([]);
        if (view === phone) {
          const visible = await tab.evaluate(() =>
            [...document.querySelectorAll<HTMLElement>(".gv-pr-top b, .gv-ref")].every((item) => {
              const box = item.getBoundingClientRect();
              return box.right <= innerWidth - 16;
            }),
          );
          expect(visible).toBe(true);
        }
        expect(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await shoot(tab, `record-worst-light-${view.name}`);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 120_000);

  test("a person field reads as people with faces and its pencil, inside its column; the pencil opens the platform's picker", async () => {
    for (const view of [wide, phone, { ...phone, width: 320, name: "320" }]) {
      const { context, tab, errors } = await open(mia(), view);
      try {
        const value = tab.locator("dd[data-gv-field=zustaendig]");
        const pencil = value.getByRole("button", { name: "Zuständig ändern" });
        await pencil.waitFor();
        // the mockup's read look: no chips, no field around them
        expect(await value.locator("[data-k2-part=Chip]").count()).toBe(0);
        expect(await value.locator(".gv-pp").count()).toBeGreaterThan(0);
        await shoot(tab, `record-person-light-${view.name}`);
        const parts = await value.evaluate((dd) => {
          const rect = (element: Element | null) => element?.getBoundingClientRect();
          const column = rect(dd);
          const pencil = rect(dd.querySelector("button"));
          return column && pencil
            ? { column: { left: column.left, right: column.right }, pencil: { left: pencil.left, right: pencil.right } }
            : undefined;
        });
        expect(parts).toBeTruthy();
        if (!parts) continue;
        expect(parts.pencil.left).toBeGreaterThanOrEqual(parts.column.left - 0.5);
        expect(parts.pencil.right).toBeLessThanOrEqual(parts.column.right + 0.5);
        expect(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        // the pencil opens the platform's picker, where people are added and taken away
        await pencil.click();
        const popover = tab.getByRole("dialog", { name: "Zuständig" });
        await popover.getByRole("button", { name: "Hinzufügen" }).waitFor();
        await tab.keyboard.press("Escape");
        await popover.waitFor({ state: "hidden" });
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 90_000);

  test("every label stands on the baseline of its value's first line", async () => {
    for (const view of [wide, phone]) {
      const { context, tab, errors } = await open(mia(), view);
      try {
        await tab.locator(".gv-fl dd").first().waitFor();
        await settled(tab);
        const rows = await tab.locator(".gv-fl").evaluateAll((lists) => {
          const pen = document.createElement("canvas").getContext("2d");
          /** The baseline of the first line a person reads in an element: its words, or the text of its field. */
          const baseline = (element: Element) => {
            const field = element.querySelector("input, textarea");
            const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, (node) =>
              node.textContent?.trim() && !node.parentElement?.closest("[data-k2-part=Avatar], .ti, button")
                ? NodeFilter.FILTER_ACCEPT
                : NodeFilter.FILTER_SKIP,
            );
            const text = field ? null : walker.nextNode();
            const owner = field ?? text?.parentElement;
            if (!pen || !owner) return undefined;
            const style = getComputedStyle(owner);
            pen.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
            const { fontBoundingBoxAscent: up, fontBoundingBoxDescent: down } = pen.measureText("H");
            let line = owner.getBoundingClientRect();
            if (text) {
              const range = document.createRange();
              range.selectNodeContents(text);
              line = range.getClientRects()[0] ?? line;
            } else if (owner.tagName === "TEXTAREA") {
              const top = line.top + Number.parseFloat(style.borderTopWidth) + Number.parseFloat(style.paddingTop);
              line = new DOMRect(line.left, top, line.width, Number.parseFloat(style.lineHeight));
            }
            return line.top + line.height / 2 + (up - down) / 2;
          };
          return lists.flatMap((list) =>
            [...list.querySelectorAll(":scope > dt")].flatMap((label) => {
              const value = label.nextElementSibling;
              const [own, its] = [baseline(label), value ? baseline(value) : undefined];
              // a list of rows has no first line: it stands whole under its label
              return own === undefined || its === undefined || value?.matches(".gv-blk")
                ? []
                : [{ label: label.textContent, off: Math.round((own - its) * 10) / 10 }];
            }),
          );
        });
        await shoot(tab, `record-labels-${view.name}`);
        expect(rows.length).toBeGreaterThan(5);
        expect(rows.filter(({ off }) => Math.abs(off) > 1.5)).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("a reference with a long name keeps its face and its pencil on the name's first line; the name wraps between them", async () => {
    const own = await werkstattEngine();
    const anna = { id: "account:anna" };
    // two references: the customer, and a second one to the customers' table
    const schema = own.engine.schema;
    await applySchema(
      own.engine,
      anna,
      {
        ...schema,
        tables: schema.tables.map((t) =>
          t.name === "rechnungen"
            ? { ...t, fields: [...t.fields, { name: "empfaenger", label: "Empfänger", type: "reference" as const, table: "kunden" }] }
            : t,
        ),
      },
      { expectVersion: schema.version, backupName: "vor Empfänger" },
    );
    const invoice = own.ids.get("re-mia")!;
    const customer = Number((await own.engine.get("rechnungen", invoice))!.kunde);
    const other = (await own.engine.store.query("SELECT id FROM kunden ORDER BY id"))
      .map((row) => Number(row.id))
      .find((id) => id !== customer)!;
    // a very long name, and one long word
    await own.engine.update(anna, "kunden", customer, {
      name: "Aleksandra Wiśniewska-Kowalczyk, Ersatzteilversorgung und Werkstattkoordination Nord",
    });
    await own.engine.update(anna, "kunden", other, { name: "Kraftfahrzeugersatzteilgroßhandelsgesellschaft" });
    await own.engine.update(anna, "rechnungen", invoice, { empfaenger: other });
    for (const view of [phone, { ...phone, width: 320, name: "320" }]) {
      const { context, tab, errors } = await open(mia(own.ids), view, own.engine);
      try {
        await tab.locator("dd[data-gv-field=empfaenger] .gv-ref").waitFor();
        await shoot(tab, `record-reference-long-light-${view.name}`);
        for (const [field, label] of [
          ["kunde", "Kunde"],
          ["empfaenger", "Empfänger"],
        ] as const) {
          const value = tab.locator(`dd[data-gv-field=${field}]`);
          const parts = await value.evaluate((dd, name) => {
            const box = (element: Element | null) => {
              const rect = element?.getBoundingClientRect();
              return rect
                ? { top: rect.top, middle: rect.top + rect.height / 2, left: rect.left, right: rect.right, height: rect.height }
                : undefined;
            };
            const words = dd.querySelector(".gv-ref");
            const range = document.createRange();
            if (words) range.selectNodeContents(words);
            const lines = [...range.getClientRects()];
            const first = lines[0];
            return {
              face: box(dd.querySelector("[data-k2-part=Avatar]")),
              words: box(words),
              pencil: box(dd.querySelector(`[aria-label="${name} ändern"]`)),
              firstLine: first ? first.top + first.height / 2 : undefined,
              lines: new Set(lines.map((line) => Math.round(line.top))).size,
              lineHeight: words ? getComputedStyle(words).lineHeight : "",
              inside: dd.scrollWidth <= dd.clientWidth,
              // a long word is split by the page's language first: German, with hyphens
              lang: words?.closest("[lang]")?.getAttribute("lang") ?? "",
              hyphens: words ? getComputedStyle(words).hyphens : "",
            };
          }, label);
          expect(parts.lang).toStartWith("de");
          expect(parts.hyphens).toBe("auto");
          const { face, words: name, pencil, firstLine } = parts;
          expect(face && name && pencil && firstLine !== undefined).toBe(true);
          if (!face || !name || !pencil || firstLine === undefined) continue;
          // one row: the face, the name, the pencil, in this order
          expect(face.right <= name.left && name.right <= pencil.left).toBe(true);
          // the face and the pencil stand on the name's first line, and the name wraps between them
          expect(Math.abs(face.middle - firstLine)).toBeLessThanOrEqual(1);
          expect(Math.abs(pencil.middle - firstLine)).toBeLessThanOrEqual(1);
          expect(parts.lines).toBeGreaterThan(1);
          expect(parts.inside).toBe(true);
        }
        expect(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await expectClean(tab);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 120_000);

  test("keeps the v2 rules and axe at 1440 and 390 px", async () => {
    for (const view of [wide, phone]) {
      const { context, tab, errors } = await open(mia(), view);
      try {
        await shoot(tab, `record-light-${view.name}`);
        await expectClean(tab);
        expect(await axeViolations(tab)).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 120_000);

  test("rows change the sums at once; a row without its name is a red ring and one sentence; saving sends the changes at the revision", async () => {
    const own = await werkstattEngine();
    const calls: Calls = [];
    const { context, tab, errors } = await open(mia(own.ids), wide, own.engine, calls);
    try {
      const record = tab.locator(".gv-rec");
      expect(await words(record)).toContain("Netto\n217,32 €");
      await cell(tab, "Menge", 3).fill("2");
      await cell(tab, "Menge", 3).press("Tab");
      await settled(tab);
      expect(await cell(tab, "Menge", 3).inputValue()).toBe("2,000");
      expect(await words(record)).toContain("Netto\n223,56 €");
      expect(await bar(tab).textContent()).toContain("1 Änderung");
      await tab.getByRole("button", { name: "Zeile", exact: true }).click();
      await cell(tab, "Einzelpreis", 4).fill("12,4");
      await cell(tab, "Einzelpreis", 4).press("Tab");
      await settled(tab);
      expect(await cell(tab, "Einzelpreis", 4).inputValue()).toMatch(/^12,4000\s€$/);
      expect(await tab.locator(".gv-perr").innerText()).toContain("Zeile 4: Bezeichnung fehlt.");
      expect(await cell(tab, "Bezeichnung", 4).getAttribute("aria-invalid")).toBe("true");
      // a row that cannot be computed yet is no part of the sum
      expect(await words(record)).toContain("Netto\n223,56 €");
      await shoot(tab, "record-a-light-1440");
      // the problem stands at its place and the focus goes there; the bar keeps "Speichern", nothing is sent
      await bar(tab).getByRole("button", { name: "Speichern" }).click();
      await tab.waitForFunction(() => document.activeElement?.closest('[data-gv-field="positionen"]') !== null);
      expect(await tab.locator(".gv-perr").innerText()).toContain("Zeile 4: Bezeichnung fehlt.");
      expect(await bar(tab).getByRole("button", { name: "Erneut versuchen" }).count()).toBe(0);
      // no note in the record's head: the problem stands at its field
      expect(await tab.getByText("Nicht gespeichert.", { exact: true }).count()).toBe(0);
      expect(calls).toEqual([]);
      await cell(tab, "Bezeichnung", 4).fill("Schlauch 28 Zoll");
      await cell(tab, "Menge", 4).fill("1");
      await cell(tab, "Menge", 4).press("Tab");
      await bar(tab).getByRole("button", { name: "Speichern" }).click();
      await bar(tab).waitFor({ state: "detached" });
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({ method: "PATCH", body: { revision: 0 } });
      // computed columns are the base's to compute: the page sends what a person typed
      expect((calls[0]!.body as { values: { positionen: object[] } }).values.positionen[3]).toEqual({
        bezeichnung: "Schlauch 28 Zoll",
        menge: 1000,
        einzelpreis: 124_000,
      });
      expect(Object.keys((calls[0]!.body as { values: object }).values)).toEqual(["positionen"]);
      expect((await own.engine.get("rechnungen", own.ids.get("re-mia")!))?.netto).toBe(23_596);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("removing a row keeps what is typed in the rows below; a refused save leads to that cell, on the phone in its opened row", async () => {
    const { context, tab, errors } = await open(mia());
    try {
      await cell(tab, "Menge", 2).fill("2,5005");
      await cell(tab, "Menge", 2).press("Tab");
      await cell(tab, "Menge", 1).hover();
      await tab.locator(".gv-rm").first().click();
      expect(await cell(tab, "Menge", 1).inputValue()).toBe("2,5005");
      expect(await cell(tab, "Menge", 1).getAttribute("aria-invalid")).toBe("true");
      await bar(tab).getByRole("button", { name: "Speichern" }).click();
      await tab.locator('.gv-grid td[data-row="0"] input[aria-invalid="true"]:focus').waitFor();
      await tab.setViewportSize({ width: 390, height: 844 });
      await bar(tab).getByRole("button", { name: "Speichern" }).click();
      const dialog = tab.getByRole("dialog", { name: "Zeile 1" });
      const amount = dialog.getByRole("textbox", { name: "Menge" });
      const reason = dialog.getByText("Zeile 1: Menge hat höchstens 3 Nachkommastellen.");
      await reason.waitFor();
      expect(await amount.inputValue()).toBe("2,5005");
      expect(await amount.getAttribute("aria-invalid")).toBe("true");
      await settled(tab);
      await shoot(tab, "record-row-invalid-light-390");
      await amount.fill("3");
      await reason.waitFor({ state: "detached" });
      await dialog.getByRole("button", { name: "Fertig" }).click();
      await tab.locator(".gv-perr, #gv-e-positionen").waitFor({ state: "detached" });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a save without a required value leads to its field, whatever control it has, on both widths", async () => {
    const own = await werkstattEngine();
    const schema = own.engine.schema;
    await applySchema(
      own.engine,
      { id: "account:anna" },
      {
        ...schema,
        tables: [
          ...schema.tables,
          {
            name: "pruefungen",
            label: "Prüfungen",
            record: "Prüfung",
            fields: [
              { name: "titel", label: "Titel", type: "text" },
              { name: "bericht", label: "Bericht", type: "longtext", required: true },
              { name: "ergebnis", label: "Ergebnis", type: "select", options: ["Gut", "Mangel"], required: true },
              { name: "beginn", label: "Beginn", type: "date", time: true, required: true },
              { name: "sicher", label: "Sicher", type: "boolean", required: true },
              {
                name: "teile",
                label: "Teile",
                type: "list",
                required: true,
                maxItems: 20,
                fields: [{ name: "teil", label: "Teil", type: "text" }],
              },
            ],
            rules: {},
          },
        ],
      },
      { expectVersion: schema.version, backupName: "vor Prüfungen" },
    );
    for (const view of [wide, phone]) {
      const { context, tab, errors } = await open("/app/grids/werkstatt/pruefungen/neu", view, own.engine);
      try {
        await tab.locator("#gv-f-titel").fill("Bremse");
        const save = () => bar(tab).getByRole("button", { name: "Speichern" }).click();
        const focused = (name: string) =>
          tab.waitForFunction(
            (field) => document.activeElement?.closest("dd")?.previousElementSibling?.textContent === field && document.hasFocus(),
            name,
          );
        await save();
        await focused("Bericht");
        await tab.keyboard.type("Läuft rund");
        await save();
        await focused("Ergebnis");
        await tab.getByRole("combobox", { name: "Ergebnis" }).click();
        await tab.getByRole("option", { name: "Gut" }).click();
        await save();
        await focused("Beginn");
        await tab.getByRole("group", { name: "Beginn" }).getByRole("textbox").first().fill("01.12.2026");
        await tab.getByRole("group", { name: "Beginn" }).getByRole("textbox").last().fill("09:30");
        await tab.keyboard.press("Tab");
        await save();
        await focused("Sicher");
        await tab.keyboard.press("Space");
        await save();
        await focused("Teile");
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 120_000);

  /** The workshop with a table whose records have a day with a time, which may be empty. */
  const withMoments = async () => {
    const own = await werkstattEngine();
    const schema = own.engine.schema;
    await applySchema(
      own.engine,
      { id: "account:anna" },
      {
        ...schema,
        tables: [
          ...schema.tables,
          {
            name: "pruefungen",
            label: "Prüfungen",
            record: "Prüfung",
            fields: [
              { name: "titel", label: "Titel", type: "text" },
              { name: "beginn", label: "Beginn", type: "date", time: true },
            ],
            rules: {},
          },
        ],
      },
      { expectVersion: schema.version, backupName: "vor Prüfungen" },
    );
    return own;
  };
  const beginn = (tab: Page) => {
    const parts = tab.getByRole("group", { name: "Beginn" }).getByRole("textbox");
    return [parts.first(), parts.last()] as const;
  };
  /** What the page sent to store, in order. */
  const written = (calls: Calls) => calls.map((call) => [call.method, (call.body as { values: Record<string, unknown> }).values]);

  test("a record with a moment that is none is not saved, whatever moment stood there before", async () => {
    const own = await withMoments();
    for (const view of [wide, phone]) {
      const calls: Calls = [];
      const { context, tab, errors } = await open("/app/grids/werkstatt/pruefungen/neu", view, own.engine, calls);
      try {
        await tab.locator("#gv-f-titel").fill("Bremse");
        const moment = tab.getByRole("group", { name: "Beginn" });
        const [day, time] = [moment.getByRole("textbox").first(), moment.getByRole("textbox").last()];
        const save = bar(tab).getByRole("button", { name: "Speichern" });
        for (const before of ["", "30.11.2026"]) {
          await day.fill(before);
          await time.fill(before ? "09:30" : "");
          await day.fill("31.11.2026");
          await save.click();
          await settled(tab);
          expect(calls).toEqual([]);
          await tab.getByText(/^Kein gültiges Datum/).waitFor();
          expect(await day.evaluate((input) => input === document.activeElement)).toBe(true);
        }
        await shoot(tab, `record-moment-refused-light-${view.width}`);
        await day.fill("01.12.2026");
        await time.fill("10:15");
        await save.click();
        await bar(tab).waitFor({ state: "hidden" });
        expect(calls[0]).toMatchObject({ method: "POST", body: { values: { titel: "Bremse", beginn: "2026-12-01T09:15:00Z" } } });
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 120_000);

  // a moment with one part is neither a moment nor "no moment": saved as the second, it deleted the stored one
  for (const stored of [false, true])
    test(`${stored ? "an existing" : "a new"} record is not saved while its moment has only a day or only a time`, async () => {
      const own = await withMoments();
      const anna = { id: "account:anna" };
      for (const view of [wide, phone]) {
        const values = { titel: "Bremse", beginn: "2026-12-01T09:15:00Z" };
        const id = stored ? await own.engine.insert(anna, "pruefungen", values) : "neu";
        const calls: Calls = [];
        const { context, tab, errors } = await open(`/app/grids/werkstatt/pruefungen/${id}`, view, own.engine, calls);
        try {
          const [day, time] = beginn(tab);
          const save = bar(tab).getByRole("button", { name: "Speichern" });
          await tab.locator("#gv-f-titel").fill("Bremse vorn");
          for (const { filled, words, missing } of [
            { filled: ["01.12.2026", ""], words: "Bitte auch eine Uhrzeit eingeben.", missing: time },
            { filled: ["", "10:15"], words: "Bitte auch einen Tag eingeben.", missing: day },
          ] as const) {
            await day.fill(filled[0]);
            await time.fill(filled[1]);
            await save.click();
            await settled(tab);
            expect(written(calls)).toEqual([]);
            await tab.getByText(words).waitFor();
            expect(await missing.evaluate((input) => input === document.activeElement)).toBe(true);
            expect([await day.inputValue(), await time.inputValue()]).toEqual([...filled]);
            await shoot(tab, `record-half-moment-${stored ? "stored" : "new"}-${missing === day ? "day" : "time"}-light-${view.width}`);
          }
          // both parts empty say "no moment"
          await day.fill("");
          await time.fill("");
          await save.click();
          await bar(tab).waitFor({ state: "hidden" });
          expect(written(calls)).toEqual(
            stored ? [["PATCH", { titel: "Bremse vorn", beginn: null }]] : [["POST", { titel: "Bremse vorn" }]],
          );
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }
    }, 120_000);

  test("Verwerfen empties a moment that has only its day, and brings the stored one back over refused text", async () => {
    const own = await withMoments();
    const id = await own.engine.insert({ id: "account:anna" }, "pruefungen", { titel: "Bremse", beginn: "2026-12-01T09:15:00Z" });
    for (const { record, typed, shown } of [
      { record: "neu", typed: ["01.12.2026", ""], shown: ["", ""] },
      { record: id, typed: ["31.11.2026", "10:15"], shown: ["01.12.2026", "10:15"] },
    ]) {
      const calls: Calls = [];
      const { context, tab, errors } = await open(`/app/grids/werkstatt/pruefungen/${record}`, wide, own.engine, calls);
      try {
        const [day, time] = beginn(tab);
        await tab.locator("#gv-f-titel").fill("Bremse vorn");
        await day.fill(typed[0]!);
        await time.fill(typed[1]!);
        await bar(tab).getByRole("button", { name: "Speichern" }).click();
        await tab.locator(".k2-field-message[role=alert]").waitFor();
        await bar(tab).getByRole("button", { name: "Verwerfen" }).click();
        await bar(tab).waitFor({ state: "hidden" });
        expect([await day.inputValue(), await time.inputValue()]).toEqual(shown);
        expect(await tab.locator(".k2-field-message[role=alert]").count()).toBe(0);
        expect(written(calls)).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  // what the field does not take reaches no value: the page has to ask the field, or it goes without a word (#6693)
  const untaken = [
    { kind: "a day without its time", typed: ["01.12.2026", ""], words: "Bitte auch eine Uhrzeit eingeben." },
    { kind: "a time without its day", typed: ["", "10:15"], words: "Bitte auch einen Tag eingeben." },
    { kind: "text that is no date", typed: ["31.11.2026", ""], words: "Kein gültiges Datum." },
  ];
  for (const [index, { kind, typed, words }] of untaken.entries())
    test(`${kind} is an unsaved change: Speichern sends nothing, Verwerfen empties the field`, async () => {
      const own = await withMoments();
      const id = await own.engine.insert({ id: "account:anna" }, "pruefungen", { titel: "Bremse" });
      const list = "/app/grids/werkstatt/pruefungen";
      for (const view of [wide, phone]) {
        const calls: Calls = [];
        const { context, tab, errors } = await open(list, view, own.engine, calls);
        try {
          const record = `${list}/${id}`;
          await tab.locator(`a[href="${record}"]:visible`).first().click();
          await tab.waitForURL(`**${record}`);
          const [day, time] = beginn(tab);
          const shown = async () => [await day.inputValue(), await time.inputValue()];
          await day.waitFor();
          expect(await bar(tab).count()).toBe(0);
          await day.fill(typed[0]!);
          await time.fill(typed[1]!);
          await time.press("Tab");
          await bar(tab).filter({ hasText: "1 Änderung" }).waitFor();
          await settled(tab);
          await shoot(tab, `record-untaken-${index}-light-${view.width}`);

          // the question on leaving is tested on the server's page: page-swap.browser.test.ts
          expect(await tab.evaluate(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true })))).toBe(true);

          await bar(tab).getByRole("button", { name: "Speichern" }).click();
          await tab.locator(".k2-field-message[role=alert]").getByText(words, { exact: false }).waitFor();
          expect(written(calls)).toEqual([]);
          await bar(tab).filter({ hasText: "1 Änderung" }).waitFor();

          await bar(tab).getByRole("button", { name: "Verwerfen" }).click();
          await bar(tab).waitFor({ state: "detached" });
          expect(await shown()).toEqual(["", ""]);
          expect(await tab.locator(".k2-field-message[role=alert]").count()).toBe(0);
          expect(await tab.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })))).toBe(true);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }
    }, 120_000);

  test("Finalisieren asks for the missing time instead of opening its dialog", async () => {
    const own = await werkstattEngine();
    const schema = own.engine.schema;
    await applySchema(
      own.engine,
      { id: "account:anna" },
      {
        ...schema,
        tables: schema.tables.map((table) =>
          table.name !== "rechnungen"
            ? table
            : { ...table, fields: [...table.fields, { name: "beginn", label: "Beginn", type: "date", time: true }] },
        ),
      },
      { expectVersion: schema.version, backupName: "vor Beginn" },
    );
    const calls: Calls = [];
    const { context, tab, errors } = await open(mia(own.ids), wide, own.engine, calls);
    try {
      const [day, time] = beginn(tab);
      await day.fill("01.12.2026");
      await tab.getByRole("button", { name: "Finalisieren", exact: true }).click();
      await tab.getByText("Bitte auch eine Uhrzeit eingeben.").waitFor();
      expect(await time.evaluate((input) => input === document.activeElement)).toBe(true);
      expect(await tab.getByRole("dialog").count()).toBe(0);
      expect(written(calls)).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a list choice offers only its options in the grid and the phone editor", async () => {
    const own = await werkstattEngine();
    const schema = own.engine.schema;
    await applySchema(
      own.engine,
      { id: "account:anna" },
      {
        ...schema,
        tables: schema.tables.map((table) =>
          table.name !== "rechnungen"
            ? table
            : {
                ...table,
                fields: table.fields.map((field) =>
                  field.type !== "list"
                    ? field
                    : { ...field, fields: [...field.fields, { name: "art", label: "Art", type: "select", options: ["Ware", "Zeit"] }] },
                ),
              },
        ),
      },
      { expectVersion: schema.version, backupName: "vor Art" },
    );
    const calls: Calls = [];
    const { context, tab, errors } = await open(mia(own.ids), wide, own.engine, calls);
    try {
      expect(await tab.getByRole("textbox", { name: "Art, Zeile 1" }).count()).toBe(0);
      await tab.getByRole("combobox", { name: "Art, Zeile 1" }).click();
      await tab.getByRole("option", { name: "Zeit" }).click();
      // the whole choice reads in its cell, and the cell keeps the row's height
      const cell = tab.getByRole("combobox", { name: "Art, Zeile 1" });
      await settled(tab);
      expect(
        await cell.evaluate((control) =>
          [control, ...control.querySelectorAll("*")].some(
            (part) => part.scrollWidth > part.clientWidth && getComputedStyle(part).display !== "inline",
          ),
        ),
      ).toBe(false);
      expect(
        await tab
          .locator(".gv-grid tbody tr")
          .first()
          .evaluate((row) => row.getBoundingClientRect().height),
      ).toBe(32);
      await shoot(tab, "record-list-choice-light-1440");
      await tab.setViewportSize({ width: 390, height: 844 });
      await tab.locator(".gv-pr").first().click();
      const choice = tab.getByRole("dialog").getByRole("combobox", { name: "Art" });
      expect(await choice.innerText()).toContain("Zeit");
      await settled(tab);
      await shoot(tab, "record-list-choice-light-390");
      await choice.click();
      await tab.getByRole("option", { name: "Ware" }).click();
      await tab.getByRole("button", { name: "Fertig" }).click();
      await tab.setViewportSize({ width: 1280, height: 900 });
      await settled(tab);
      // on a laptop the grid has less room than its columns want: the choice keeps its text, and the grid stays in its pane
      expect(await tab.getByRole("combobox", { name: "Art, Zeile 1" }).innerText()).toContain("Ware");
      expect(
        await tab
          .getByRole("combobox", { name: "Art, Zeile 1" })
          .locator(".k2-input-value")
          .evaluate((value) => value.clientWidth > 0 && value.scrollWidth <= value.clientWidth),
      ).toBe(true);
      expect(
        await tab.locator(".gv-dmain").evaluate((pane) => {
          const list = pane.querySelector(".gv-blk")!;
          return list.getBoundingClientRect().right <= pane.getBoundingClientRect().right && pane.scrollWidth <= pane.clientWidth;
        }),
      ).toBe(true);
      await shoot(tab, "record-list-choice-light-1280");
      await bar(tab).getByRole("button", { name: "Speichern" }).click();
      await bar(tab).waitFor({ state: "detached" });
      expect((calls[0]!.body as { values: { positionen: Record<string, unknown>[] } }).values.positionen[0]?.art).toBe("Ware");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("the rows of a list stand under their label over the whole record, and every amount reads in full", async () => {
    const own = await werkstattEngine();
    await own.engine.update({ id: "account:anna" }, "rechnungen", own.ids.get("re-mia")!, {
      positionen: [
        { bezeichnung: "Montage Förderband Halle 3", menge: 2_500, einzelpreis: 123_456_789, ust_satz: 1_900 },
        { bezeichnung: "Steuerung mit Schaltschrank", menge: 1_000, einzelpreis: 480_375_000, ust_satz: 1_900 },
        { bezeichnung: "Kabelbinder schwarz", menge: 3_000, einzelpreis: 3_333, ust_satz: 1_900 },
        { bezeichnung: "Fachbuch Fördertechnik", menge: 12_000, einzelpreis: 1_084_112, ust_satz: 700 },
      ],
    });
    const pictures = [];
    for (const view of [wide, { ...wide, width: 1280 }, { ...wide, width: 1024 }, phone]) {
      const { context, tab, errors } = await open(mia(own.ids), view, own.engine);
      try {
        await tab.locator(".gv-fl .gv-blk").waitFor();
        await settled(tab);
        await shoot(tab, `record-rows-light-${view.width}`);
        const { text, ...picture } = await tab.locator(".gv-fl .gv-blk").evaluate((block) => {
          const list = block.parentElement!.getBoundingClientRect();
          const label = block.previousElementSibling!.getBoundingClientRect();
          const rows = block.getBoundingClientRect();
          const inputs = [...block.querySelectorAll<HTMLInputElement>("tbody input")].filter((input) => input.checkVisibility());
          return {
            under: rows.top >= label.bottom - 0.5,
            wide: Math.abs(rows.left - list.left) <= 0.5 && Math.abs(rows.right - list.right) <= 0.5,
            scrolls: block.scrollWidth > block.clientWidth,
            cut: inputs
              .filter((input) => input.inputMode === "decimal" && input.scrollWidth > input.clientWidth)
              .map((input) => input.value),
            text: Math.min(...inputs.filter((input) => input.inputMode !== "decimal").map((input) => input.clientWidth)),
          };
        });
        // the text keeps room for some words; the phone has a list of its own
        pictures.push({ width: view.width, ...picture, words: view === phone || text >= 112 });
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
    expect(pictures).toEqual(
      [1440, 1280, 1024, 390].map((width) => ({ width, under: true, wide: true, scrolls: false, cut: [], words: true })),
    );
  }, 90_000);

  test("a number with more places than its field is refused with the reason, never rounded", async () => {
    const { context, tab, errors } = await open(mia());
    try {
      await cell(tab, "Menge", 1).fill("2,5005");
      await cell(tab, "Menge", 1).press("Tab");
      expect(await cell(tab, "Menge", 1).getAttribute("aria-invalid")).toBe("true");
      expect(await tab.locator(".gv-perr").innerText()).toContain("Zeile 1: Menge hat höchstens 3 Nachkommastellen.");
      expect(await cell(tab, "Menge", 1).inputValue()).toBe("2,5005");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("the grid keeps its approved measures: rows of 32 px with their line, a square ring in the focus, 49 px on the phone", async () => {
    const heights = (rows: Element[]) => rows.map((row) => row.getBoundingClientRect().height);
    const desk = await open(mia());
    try {
      await settled(desk.tab);
      expect(await desk.tab.locator(".gv-grid tbody tr").evaluateAll(heights)).toEqual([32, 32, 32, 32]);
      await cell(desk.tab, "Menge", 1).focus();
      await settled(desk.tab);
      const value = cell(desk.tab, "Menge", 1).locator("..");
      expect(await value.getAttribute("data-variant")).toBe("subtle");
      expect(await value.evaluate((field) => getComputedStyle(field).borderRadius)).toBe("0px");
      expect(await desk.tab.locator(".gv-grid tbody tr").evaluateAll(heights)).toEqual([32, 32, 32, 32]);
      expect(desk.errors).toEqual([]);
    } finally {
      await desk.context.close();
    }
    const hand = await open(mia(), phone);
    try {
      await settled(hand.tab);
      expect(await hand.tab.locator(".gv-pr").evaluateAll(heights)).toEqual([49, 49, 49]);
      expect(hand.errors).toEqual([]);
    } finally {
      await hand.context.close();
    }
  }, 60_000);

  test("up and down move between the rows of a column; Enter in the last row adds one", async () => {
    const { context, tab, errors } = await open(mia());
    try {
      await cell(tab, "Menge", 1).focus();
      await tab.keyboard.press("ArrowDown");
      expect(await tab.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Menge, Zeile 2");
      await cell(tab, "Bezeichnung", 3).focus();
      await tab.keyboard.press("Enter");
      await cell(tab, "Bezeichnung", 4).waitFor();
      expect(await tab.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Bezeichnung, Zeile 4");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a new record: a missing value stands at its field, the bar keeps Speichern; saving opens the record without asking", async () => {
    const own = await werkstattEngine();
    const calls: Calls = [];
    const { context, tab, errors } = await open(`${TABLE}/neu`, wide, own.engine, calls);
    const dialogs: string[] = [];
    tab.on("dialog", (dialog) => {
      dialogs.push(dialog.message());
      void dialog.dismiss();
    });
    try {
      expect(await tab.getByRole("heading", { level: 1 }).innerText()).toBe("Neu: Rechnung");
      await tab.locator("#gv-f-datum").fill("01.12.2026");
      await tab.locator("#gv-f-datum").press("Tab");
      await bar(tab).getByRole("button", { name: "Speichern" }).click();
      const problem = tab.locator("#gv-e-kunde");
      await problem.waitFor();
      expect(await problem.innerText()).toContain("Kunde fehlt noch.");
      // no note in the record's head: the problem stands at its field
      expect(await tab.getByText("Nicht gespeichert.", { exact: true }).count()).toBe(0);
      expect(await bar(tab).getByRole("button", { name: "Erneut versuchen" }).count()).toBe(0);
      await tab.waitForFunction(() => document.activeElement?.closest('[data-gv-field="kunde"]') !== null);
      await shoot(tab, "record-c-light-1440");
      await tab.keyboard.press("Enter");
      await tab.getByRole("searchbox", { name: "Kunde" }).fill("Haus");
      await tab.getByRole("option", { name: "Haus Bergmann" }).click();
      await bar(tab).getByRole("button", { name: "Speichern" }).click();
      await tab.waitForURL(/\/rechnungen\/\d+$/);
      await tab.getByRole("heading", { level: 1, name: "Haus Bergmann" }).waitFor();
      // the missing customer was named before anything was sent; leaving after the save asked nothing
      expect(calls.map((call) => call.method)).toEqual(["POST"]);
      expect(calls[0]!.body).toEqual({ values: { kunde: 3, datum: "2026-12-01" } });
      expect(dialogs).toEqual([]);
      expect(await tab.getByRole("dialog").count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a change made while a new record is saved stays; the page takes the record's address and saves the change to it", async () => {
    const own = await werkstattEngine();
    const calls: Calls = [];
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let holding = false;
    const { context, tab, errors } = await openV2(wide, `${TABLE}/neu`, (tab) =>
      serveWerkstatt(tab, own.engine, calls, async () => {
        if (holding) await held;
      }),
    );
    try {
      const table = await activeTableIdentity(own.engine.store, "rechnungen");
      const parent = { type: "grids.base-table", id: `${BASE}:${table}` };
      expect(await tab.evaluate(publishedDetails)).toEqual([parent]);
      await tab.locator("#gv-f-datum").fill("01.12.2026");
      await tab.locator("#gv-f-datum").press("Tab");
      await tab.locator('[data-gv-field="kunde"] button').first().click();
      await tab.getByRole("searchbox", { name: "Kunde" }).fill("Haus");
      await tab.getByRole("option", { name: "Haus Bergmann" }).click();
      holding = true;
      await bar(tab).getByRole("button", { name: "Speichern" }).click();
      await tab.locator("#gv-f-bestellnummer").fill("BN-77");
      expect(await tab.evaluate(publishedDetails)).toEqual([parent]);
      holding = false;
      release();
      await tab.waitForURL(/\/rechnungen\/\d+$/);
      await bar(tab).filter({ hasText: "1 Änderung" }).waitFor();
      const id = new URL(tab.url()).pathname.split("/").at(-1);
      expect(await tab.evaluate(publishedDetails)).toEqual([{ type: "grids.base-record", id: `${parent.id}:${id}` }, parent]);
      expect(await tab.locator("#gv-f-bestellnummer").inputValue()).toBe("BN-77");
      await bar(tab).getByRole("button", { name: "Speichern" }).click();
      await bar(tab).waitFor({ state: "detached" });
      expect(calls.map((call) => call.method)).toEqual(["POST", "PATCH"]);
      expect(calls[1]!.body).toEqual({ revision: 0, values: { bestellnummer: "BN-77" } });
      expect(errors).toEqual([]);
    } finally {
      release();
      await context.close();
    }
  }, 60_000);

  test("what is typed in a list while a save runs stays at its row, also below a row nobody filled in", async () => {
    for (const view of [wide, phone]) {
      const own = await werkstattEngine();
      const id = own.ids.get("re-mia")!;
      let gate: PromiseWithResolvers<void> | undefined;
      const { context, tab, errors } = await openV2(wide, mia(own.ids), (tab) =>
        serveWerkstatt(tab, own.engine, [], () => gate?.promise ?? Promise.resolve()),
      );
      const rows = async () =>
        ((await own.engine.get("rechnungen", id))!.positionen as { bezeichnung: string }[]).map((row) => row.bezeichnung);
      try {
        const before = await rows();
        const first = before.length + 1;
        // three new rows, the first of them blank
        for (let row = first; row < first + 3; row++) await tab.getByRole("button", { name: "Zeile", exact: true }).click();
        for (const [row, name] of [
          [first + 1, "Kette"],
          [first + 2, "Bremszug"],
        ] as const) {
          await cell(tab, "Bezeichnung", row).fill(name);
          await cell(tab, "Menge", row).fill("1");
          await cell(tab, "Einzelpreis", row).fill("10");
          await cell(tab, "Einzelpreis", row).press("Tab");
        }
        await tab.setViewportSize({ width: view.width, height: view.height });
        gate = Promise.withResolvers<void>();
        await bar(tab).getByRole("button", { name: "Speichern" }).click();
        await bar(tab).locator('[aria-busy="true"]').waitFor();
        // the write is held at the base while the person goes on in the row "Kette"
        if (view === wide) {
          const names = tab.getByRole("textbox", { name: /^Bezeichnung, Zeile/ });
          const at = await names.evaluateAll((cells) => cells.findIndex((entry) => (entry as HTMLInputElement).value === "Kette"));
          await names.nth(at).fill("Kette 11-fach");
        } else {
          await tab.locator(".gv-pr", { hasText: "Kette" }).click();
          await tab.getByRole("dialog").getByRole("textbox", { name: "Bezeichnung" }).fill("Kette 11-fach");
        }
        gate.resolve();
        await bar(tab).locator('[aria-busy="true"]').waitFor({ state: "detached" });
        expect(await rows()).toEqual([...before, "Kette", "Bremszug"]);
        if (view === phone) await tab.getByRole("dialog").getByRole("button", { name: "Fertig" }).click();
        await bar(tab).getByRole("button", { name: "Speichern" }).click();
        await bar(tab).waitFor({ state: "detached" });
        expect(await rows()).toEqual([...before, "Kette 11-fach", "Bremszug"]);
        expect(errors).toEqual([]);
      } finally {
        gate?.resolve();
        await context.close();
      }
    }
  }, 90_000);

  test("on the phone the foot and the bar save one new record: a second press while the first write runs makes no second", async () => {
    const own = await werkstattEngine();
    const calls: Calls = [];
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let holding = false;
    const { context, tab, errors } = await openV2(phone, `${TABLE}/neu`, (tab) =>
      serveWerkstatt(tab, own.engine, calls, async () => {
        if (holding) await held;
      }),
    );
    try {
      await tab.locator("#gv-f-datum").fill("01.12.2026");
      await tab.locator("#gv-f-datum").press("Tab");
      await tab.locator('[data-gv-field="kunde"] button').first().click();
      await tab.getByRole("searchbox", { name: "Kunde" }).fill("Haus");
      await tab.getByRole("option", { name: "Haus Bergmann" }).click();
      holding = true;
      await tab.locator('[data-slot="foot"]').getByRole("button", { name: "Speichern" }).click();
      await tab.waitForFunction(() => document.querySelector('[data-slot="foot"] [aria-busy="true"]') !== null);
      // the write is held at the server; the bar's own Speichern is pressed meanwhile
      await bar(tab).getByRole("button", { name: "Speichern" }).click();
      holding = false;
      release();
      await tab.waitForURL(/\/rechnungen\/\d+$/);
      await tab.getByRole("heading", { level: 1, name: "Haus Bergmann" }).waitFor();
      expect(calls.map((call) => call.method)).toEqual(["POST"]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a new record follows the base once it is stored: a change of someone else reads the record again", async () => {
    const own = await werkstattEngine();
    const calls: Calls = [];
    let viewed = Promise.withResolvers<string>();
    const subscribed = Promise.withResolvers<{ scope: unknown }>();
    const subscriptions: { scope: unknown }[] = [];
    let socket: WebSocketRoute | undefined;
    let id = "";
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let holding = false;
    const { context, tab, errors } = await openV2(wide, `${TABLE}/neu?live=1`, async (tab) => {
      await tab.routeWebSocket("**/api/grids/live", (route) => {
        socket = route;
        route.onMessage((raw) => {
          const message = JSON.parse(String(raw));
          if (message.t !== "sub") return;
          id = message.id;
          subscriptions.push(message);
          subscribed.resolve(message);
          route.send(JSON.stringify({ t: "ready", id, cursor: "1" }));
        });
      });
      await serveWerkstatt(
        tab,
        own.engine,
        calls,
        async () => {
          if (holding) await held;
        },
        (path) => viewed.resolve(path),
      );
    });
    try {
      // a record not stored yet follows nothing
      expect(subscriptions).toEqual([]);
      await tab.locator("#gv-f-datum").fill("01.12.2026");
      await tab.locator("#gv-f-datum").press("Tab");
      await tab.locator('[data-gv-field="kunde"] button').first().click();
      await tab.getByRole("searchbox", { name: "Kunde" }).fill("Haus");
      await tab.getByRole("option", { name: "Haus Bergmann" }).click();
      holding = true;
      await bar(tab).getByRole("button", { name: "Speichern" }).click();
      await tab.locator("#gv-f-bestellnummer").fill("BN-78");
      holding = false;
      release();
      await tab.waitForURL(/\/rechnungen\/\d+$/);
      await bar(tab).getByRole("button", { name: "Speichern" }).click();
      await bar(tab).waitFor({ state: "detached" });
      // stored, it follows its base; someone else's change reads the record page again, with its Verlauf
      expect((await subscribed.promise).scope).toEqual({ base: "werkstatt" });
      viewed = Promise.withResolvers<string>();
      socket!.send(
        JSON.stringify({ t: "event", id, cursor: "2", data: { type: "record.saved", table: "rechnungen", record: 1, revision: 1 } }),
      );
      expect(await viewed.promise).toMatch(/\/rechnungen\/\d+$/);
      expect(subscriptions).toHaveLength(1);
      expect(calls.map((call) => call.method)).toEqual(["POST", "PATCH"]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a day being typed is an unsaved change at once; Verwerfen brings the stored day back", async () => {
    const { context, tab, errors } = await open(mia());
    try {
      await tab.locator("#gv-f-datum").fill("01.12.2026");
      await bar(tab).filter({ hasText: "1 Änderung" }).waitFor();
      await settled(tab);
      await shoot(tab, "record-date-typed-light-1440");
      await bar(tab).getByRole("button", { name: "Verwerfen" }).click();
      await bar(tab).waitFor({ state: "detached" });
      expect(await tab.locator("#gv-f-datum").inputValue()).toBe("30.11.2026");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a number being typed is an unsaved change at once; Verwerfen clears it", async () => {
    const { context, tab, errors } = await open(mia());
    try {
      await cell(tab, "Menge", 2).fill("4");
      await bar(tab).filter({ hasText: "1 Änderung" }).waitFor();
      await tab.getByRole("textbox", { name: "Bestellnummer" }).focus();
      await bar(tab).getByRole("button", { name: "Verwerfen" }).click();
      await bar(tab).waitFor({ state: "detached" });
      expect(await cell(tab, "Menge", 2).inputValue()).toBe("3,000");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a finalised record shows its values without controls to change them", async () => {
    const { context, tab, errors } = await open(`${TABLE}/${werkstatt.ids.get("re-00214")}`);
    try {
      await tab.getByRole("heading", { level: 1, name: "RE-2026-00211" }).waitFor();
      expect(await tab.locator(".gv-grid input").count()).toBe(0);
      expect(await tab.getByRole("button", { name: "Zeile", exact: true }).count()).toBe(0);
      expect(await tab.locator(".gv-rec input:not([disabled])").count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  // The same list before and after finalising: its fields become plain values, which keep the distance to the line. A long
  // name ends with "…" while its field rests; finalised, no field opens it, so it wraps and the amounts stay in view. The
  // first row has the widest amounts that still fit at 1280 px, so a number column that takes more than it needs shows.
  test("the values of a list keep their distance to the line when the record is finalised, and a long name never ends unseen", async () => {
    const own = await werkstattEngine();
    const anna = { id: "account:anna" };
    const id = own.ids.get("re-mia")!;
    const long = "Montage und Einweisung am Förderband in Halle 3 mit Abnahme";
    await own.engine.update(anna, "rechnungen", id, {
      positionen: [
        { bezeichnung: long, menge: 1_250_000, einzelpreis: 480_375_000, ust_satz: 1_900 },
        { bezeichnung: "Kabelbinder", menge: 3_000, einzelpreis: 3_333, ust_satz: 1_900 },
      ],
    });
    /** Per row: how far each value stands from the line on the side it is aligned to. */
    const distances = (tab: Page) =>
      tab.locator(".gv-grid").evaluate((grid) =>
        [...grid.querySelectorAll<HTMLElement>("tbody tr")].flatMap((row) => {
          const cells = [...row.querySelectorAll<HTMLElement>("td[data-row]")];
          if (cells.length === 0) return [];
          return [
            cells.map((cell) => {
              const box = cell.getBoundingClientRect();
              const text = document.createRange();
              text.selectNodeContents(cell);
              const value = (cell.querySelector("input") ?? text).getBoundingClientRect();
              return Math.round(cell.matches(".gv-num") ? box.right - value.right : value.left - box.left);
            }),
          ];
        }),
      );
    const even = [
      [8, 8, 8, 8, 8],
      [8, 8, 8, 8, 8],
    ];
    const address = `${TABLE}/${id}`;
    const narrow = { ...wide, width: 1280 };
    const draft = await open(address, narrow, own.engine);
    try {
      await settled(draft.tab);
      expect(await distances(draft.tab)).toEqual(even);
      const name = cell(draft.tab, "Bezeichnung", 1);
      const end = () => name.evaluate((input) => [input.scrollWidth > input.clientWidth, getComputedStyle(input).textOverflow]);
      expect(await end()).toEqual([true, "ellipsis"]);
      await name.focus();
      await settled(draft.tab);
      expect(await end()).toEqual([true, "clip"]);
      expect(draft.errors).toEqual([]);
    } finally {
      await draft.context.close();
    }

    const net = Number((await own.engine.get("rechnungen", id))?.netto);
    await own.engine.finalise(anna, "rechnungen", id, { ust: 0, brutto: net });
    for (const view of [narrow, wide]) {
      const final = await open(address, view, own.engine);
      try {
        await settled(final.tab);
        expect(await distances(final.tab)).toEqual(even);
        const list = await final.tab.locator(".gv-fl .gv-blk").evaluate((block) => ({
          sideways: block.scrollWidth > block.clientWidth,
          cut: [...block.querySelectorAll("td")].filter((value) => value.scrollWidth > value.clientWidth).map((value) => value.innerText),
          short: block.querySelectorAll("tbody tr")[1]!.getBoundingClientRect().height,
        }));
        expect(list).toEqual({ sideways: false, cut: [], short: 32 });
        expect(await final.tab.locator('.gv-grid td[data-row="0"]').first().innerText()).toBe(long);
        expect(final.errors).toEqual([]);
      } finally {
        await final.context.close();
      }
    }
  }, 60_000);

  test("a record someone changed meanwhile is not overwritten; the page says so", async () => {
    const own = await werkstattEngine();
    const { context, tab, errors } = await open(mia(own.ids), wide, own.engine);
    try {
      await own.engine.update({ id: "account:ben" }, "rechnungen", own.ids.get("re-mia")!, { bestellnummer: "BN-1" });
      await tab.locator("#gv-f-bestellnummer").fill("BN-2");
      await bar(tab).getByRole("button", { name: "Speichern" }).click();
      // the head says it as its note
      await tab.getByText("Nicht gespeichert.", { exact: true }).waitFor();
      await tab.getByText("Jemand hat diesen Datensatz inzwischen geändert.", { exact: false }).first().waitFor();
      expect((await own.engine.get("rechnungen", own.ids.get("re-mia")!))?.bestellnummer).toBe("BN-1");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a file the base refuses to set stands at its field in the catalog's words", async () => {
    const own = await werkstattEngine();
    const claims = memoryClaims();
    const { context, tab, errors } = await openV2(wide, mia(own.ids), (tab) =>
      serveWerkstatt(tab, own.engine, [], undefined, undefined, undefined, claims),
    );
    try {
      const field = tab.locator('[data-gv-field="pdf"]');
      const [chooser] = await Promise.all([
        tab.waitForEvent("filechooser"),
        field.getByRole("button", { name: "Datei hinzufügen" }).click(),
      ]);
      await chooser.setFiles({ name: "rechnung-mia.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.7 Mia") });
      await field.getByText("rechnung-mia.pdf").waitFor();
      // the base has no room for files right now: the page says that, not that the file is too large
      await tab.route("**/tables/rechnungen/files?**", (route) =>
        route.request().method() === "POST"
          ? route.fulfill({ status: 413, json: { code: "FILE_BUDGET", message: "budget" } })
          : route.fallback(),
      );
      const [again] = await Promise.all([tab.waitForEvent("filechooser"), field.getByRole("button", { name: "Ersetzen" }).click()]);
      await again.setFiles({ name: "noch-eine.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.7 2") });
      await tab.locator("#gv-e-pdf").getByText("Die Base nimmt gerade keine weiteren Dateien an.").waitFor();
      await tab.unroute("**/tables/rechnungen/files?**");
      // the refused file stays as its name with the way to send it again, and a save does not pass over it
      await field.getByText("noch-eine.pdf").waitFor();
      await bar(tab).getByRole("button", { name: "Speichern" }).click();
      await field.locator("button:focus").waitFor();
      await field.getByRole("button", { name: "Erneut versuchen" }).click();
      await tab.locator("#gv-e-pdf").waitFor({ state: "detached" });
      await field.getByRole("button", { name: "Erneut versuchen" }).waitFor({ state: "detached" });
      await field.getByText("noch-eine.pdf").waitFor();
      // the upload's claim is gone before the save (it expired): the base refuses the file, the page says why at it
      await claims.redeem([...claims.keys]);
      await bar(tab).getByRole("button", { name: "Speichern" }).click();
      await tab.locator("#gv-e-pdf").getByText("Diese Datei wurde nicht für dieses Feld hochgeladen. Lade sie noch einmal hoch.").waitFor();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a save waits for a file that is still uploading and sets it", async () => {
    const own = await werkstattEngine();
    const calls: Calls = [];
    const { context, tab, errors } = await open(mia(own.ids), wide, own.engine, calls);
    const gate = Promise.withResolvers<void>();
    try {
      await tab.route("**/files?**", async (route) => {
        await gate.promise;
        await route.fallback();
      });
      await cell(tab, "Menge", 1).fill("3");
      const [chooser] = await Promise.all([tab.waitForEvent("filechooser"), tab.getByRole("button", { name: "Datei hinzufügen" }).click()]);
      await Promise.all([
        tab.waitForRequest("**/files?**"),
        chooser.setFiles({ name: "scan.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.7") }),
      ]);
      await bar(tab).getByRole("button", { name: "Speichern" }).click();
      await bar(tab).locator('[aria-busy="true"]').waitFor();
      expect(calls).toEqual([]);
      gate.resolve();
      await bar(tab).waitFor({ state: "detached" });
      expect(calls.map((call) => call.method)).toEqual(["POST", "PATCH"]);
      expect(JSON.stringify(calls[1]?.body)).toContain("scan.pdf");
      expect(errors).toEqual([]);
    } finally {
      gate.resolve();
      await context.close();
    }
  }, 60_000);

  test("a row filled in on the phone while a save waits for a file stays, new or stored", async () => {
    const own = await werkstattEngine();
    const id = own.ids.get("re-mia")!;
    const rows = async () =>
      ((await own.engine.get("rechnungen", id))!.positionen as { bezeichnung: string }[]).map((row) => row.bezeichnung);
    const before = await rows();
    for (const [name, expected] of [
      ["Kette", [...before, "Kette"]],
      ["Riemen", ["Riemen", ...before.slice(1), "Kette"]],
    ] as const) {
      const calls: Calls = [];
      const { context, tab, errors } = await open(mia(own.ids), phone, own.engine, calls);
      const gate = Promise.withResolvers<void>();
      try {
        await tab.route("**/files?**", async (route) => {
          await gate.promise;
          await route.fallback();
        });
        const [chooser] = await Promise.all([
          tab.waitForEvent("filechooser"),
          tab.getByRole("button", { name: "Datei hinzufügen" }).click(),
        ]);
        await Promise.all([
          tab.waitForRequest("**/files?**"),
          chooser.setFiles({ name: `${name}.pdf`, mimeType: "application/pdf", buffer: Buffer.from(`%PDF-1.7 ${name}`) }),
        ]);
        await tab.locator('[data-slot="foot"]').getByRole("button", { name: "Speichern" }).click();
        if (name === "Kette") {
          await tab.getByRole("button", { name: "Zeile", exact: true }).filter({ visible: true }).click();
          await tab.locator(".gv-pr").last().click();
        } else await tab.locator(".gv-pr").first().click();
        const dialog = tab.getByRole("dialog");
        await dialog.getByRole("textbox", { name: "Bezeichnung" }).fill(name);
        if (name === "Kette") {
          await dialog.getByRole("textbox", { name: "Menge" }).fill("1");
          await dialog.getByRole("textbox", { name: "Einzelpreis" }).fill("10");
        }
        const saved = tab.waitForResponse((response) => response.request().method() === "PATCH");
        gate.resolve();
        await saved;
        await settled(tab);
        await dialog.getByRole("button", { name: "Fertig" }).click();
        await bar(tab).getByRole("button", { name: "Speichern" }).click();
        await bar(tab).waitFor({ state: "detached" });
        expect(await rows()).toEqual([...expected]);
        expect(errors).toEqual([]);
      } finally {
        gate.resolve();
        await context.close();
      }
      if (name === "Kette") await own.engine.update({ id: "account:anna" }, "rechnungen", id, { pdf: null });
    }
  }, 90_000);

  test("Finalisieren waits for a file that is still uploading: the finalised record holds it", async () => {
    const own = await werkstattEngine();
    const calls: Calls = [];
    const { context, tab, errors } = await open(mia(own.ids), wide, own.engine, calls);
    const gate = Promise.withResolvers<void>();
    try {
      await tab.route("**/files?**", async (route) => {
        await gate.promise;
        await route.fallback();
      });
      await tab.locator("#gv-f-ust").fill("41,29");
      await tab.locator("#gv-f-brutto").fill("258,61");
      const [chooser] = await Promise.all([tab.waitForEvent("filechooser"), tab.getByRole("button", { name: "Datei hinzufügen" }).click()]);
      await Promise.all([
        tab.waitForRequest("**/files?**"),
        chooser.setFiles({ name: "scan.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.7") }),
      ]);
      const finalise = tab.getByRole("button", { name: "Finalisieren", exact: true });
      await finalise.click();
      await tab.waitForFunction(() => document.activeElement?.getAttribute("aria-busy") === "true");
      const dialog = tab.getByRole("dialog", { name: "Rechnung finalisieren?" });
      expect(await dialog.count()).toBe(0);
      gate.resolve();
      await dialog.getByText(/^RE-2026-/).waitFor();
      await dialog.getByRole("button", { name: "Finalisieren", exact: true }).click();
      await dialog.waitFor({ state: "detached" });
      const stored = await own.engine.get("rechnungen", own.ids.get("re-mia")!);
      expect(stored?.state).toBe("final");
      expect(String(stored?.pdf)).toContain("scan.pdf");
      expect(errors).toEqual([]);
    } finally {
      gate.resolve();
      await context.close();
    }
  }, 60_000);

  test("Verwerfen on the phone ends a save that waits for a file: nothing is written, and the page is as stored", async () => {
    const own = await werkstattEngine();
    const calls: Calls = [];
    const { context, tab, errors } = await open(mia(own.ids), phone, own.engine, calls);
    const gate = Promise.withResolvers<void>();
    try {
      await tab.route("**/files?**", async (route) => {
        await gate.promise;
        await route.fallback();
      });
      await tab.locator("#gv-f-bestellnummer").fill("BN-77");
      const [chooser] = await Promise.all([tab.waitForEvent("filechooser"), tab.getByRole("button", { name: "Datei hinzufügen" }).click()]);
      await Promise.all([
        tab.waitForRequest("**/files?**"),
        chooser.setFiles({ name: "scan.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.7") }),
      ]);
      const foot = tab.locator('[data-slot="foot"]');
      await foot.getByRole("button", { name: "Speichern" }).click();
      await foot.locator('[aria-busy="true"]').waitFor();
      await bar(tab).getByRole("button", { name: "Verwerfen" }).click();
      // the upload ends with it, so the save does not hang on until the file has arrived
      await foot.locator('[aria-busy="true"]').waitFor({ state: "detached" });
      expect(await bar(tab).count()).toBe(0);
      expect(await tab.locator('[data-gv-field="pdf"]').getByText("scan.pdf").count()).toBe(0);
      expect(await tab.locator("#gv-f-bestellnummer").inputValue()).toBe("");
      expect(calls.filter((call) => call.method === "PATCH")).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      gate.resolve();
      await context.close();
    }
  }, 60_000);

  test("a file is stored at once, set by the save, and then downloads from its record", async () => {
    const own = await werkstattEngine();
    const calls: Calls = [];
    const { context, tab, errors } = await open(mia(own.ids), wide, own.engine, calls);
    try {
      const field = tab.locator('[data-gv-field="pdf"]');
      const [chooser] = await Promise.all([
        tab.waitForEvent("filechooser"),
        field.getByRole("button", { name: "Datei hinzufügen" }).click(),
      ]);
      await chooser.setFiles({ name: "rechnung-mia.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.7 Mia") });
      await field.getByText("rechnung-mia.pdf").waitFor();
      expect(await bar(tab).textContent()).toContain("1 Änderung");
      await bar(tab).getByRole("button", { name: "Speichern" }).click();
      await bar(tab).waitFor({ state: "detached" });
      expect(calls.map((call) => call.method)).toEqual(["POST", "PATCH"]);
      const ref = (calls[1]!.body as { values: { pdf: string } }).values.pdf;
      expect(ref).toMatch(/^file:[0-9a-f]{64}:rechnung-mia\.pdf$/);
      // the stored file downloads from its record; the base holds exactly its bytes
      const link = field.getByRole("link", { name: "rechnung-mia.pdf" });
      expect(await link.getAttribute("href")).toBe(`/api/grids/bases/werkstatt/tables/rechnungen/files/${own.ids.get("re-mia")}/pdf`);
      const stored = await fileOfRecord(own.engine, { table: "rechnungen", record: String(own.ids.get("re-mia")), field: "pdf" });
      expect(stored.ok).toBe(true);
      // Playwright's WebKit hands an intercepted multipart body to the test without the file's bytes
      if (browserName === "chromium")
        expect(stored.ok && new TextDecoder().decode(await new Response(stored.data.stream()).arrayBuffer())).toBe("%PDF-1.7 Mia");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a file field: empty, with its file, as a reader, and a file that is too large", async () => {
    // the picture's bytes only reach the fixture's base in Chromium (see the test above)
    if (browserName !== "chromium") return;
    const own = await werkstattEngine();
    const record = own.ids.get("re-mia")!;
    for (const view of [wide, phone]) {
      const { context, tab, errors } = await open(mia(own.ids), view, own.engine);
      try {
        const field = tab.locator('[data-gv-field="pdf"]');
        await field.scrollIntoViewIfNeeded();
        await settled(tab);
        await shoot(tab, `file-empty-light-${view.name}`);
        // too large: the problem stands at the field, nothing is set
        const [large] = await Promise.all([
          tab.waitForEvent("filechooser"),
          field.getByRole("button", { name: "Datei hinzufügen" }).click(),
        ]);
        await large.setFiles({ name: "scan.pdf", mimeType: "application/pdf", buffer: Buffer.alloc(1024 * 1024 + 1) });
        await tab.locator("#gv-e-pdf").getByText("Die Datei ist größer, als diese Cloud annimmt.").waitFor();
        expect(await bar(tab).textContent()).toContain("1 Änderung");
        // the picture shows the field with its sentence, also on the phone where it stands below the fold
        await tab.locator("#gv-e-pdf").scrollIntoViewIfNeeded();
        await settled(tab);
        await shoot(tab, `file-too-large-light-${view.name}`);
        // its "×" goes back to the field as it is stored
        await field.getByRole("button", { name: "Datei aus PDF entfernen" }).click();
        await bar(tab).waitFor({ state: "detached" });
        expect(await tab.locator("#gv-e-pdf").count()).toBe(0);
      } finally {
        await context.close();
      }
      expect(errors).toEqual([]);
    }
    // then a file, stored with the record
    {
      const { context, tab, errors } = await open(mia(own.ids), wide, own.engine);
      try {
        const field = tab.locator('[data-gv-field="pdf"]');
        const [chooser] = await Promise.all([
          tab.waitForEvent("filechooser"),
          field.getByRole("button", { name: "Datei hinzufügen" }).click(),
        ]);
        await chooser.setFiles({ name: "rechnung-mia.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.7 Mia") });
        await bar(tab).getByRole("button", { name: "Speichern" }).click();
        await bar(tab).waitFor({ state: "detached" });
      } finally {
        await context.close();
      }
      expect(errors).toEqual([]);
    }
    expect(typeof (await own.engine.get("rechnungen", record))?.pdf).toBe("string");
    for (const view of [wide, phone])
      for (const [as, name] of [
        ["", "stored"],
        ["?as=read", "reader"],
      ] as const) {
        const { context, tab, errors } = await open(`${mia(own.ids)}${as}`, view, own.engine);
        try {
          const field = tab.locator('[data-gv-field="pdf"]');
          await field.getByRole("link", { name: "rechnung-mia.pdf" }).waitFor();
          const buttons = await field.getByRole("button").allInnerTexts();
          expect(buttons.map((text) => text.trim()).filter(Boolean)).toEqual(as ? [] : ["Ersetzen"]);
          expect(await field.getByRole("button", { name: "Datei aus PDF entfernen" }).count()).toBe(as ? 0 : 1);
          await field.scrollIntoViewIfNeeded();
          await settled(tab);
          await shoot(tab, `file-${name}-light-${view.name}`);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }
  }, 120_000);

  test("the record's head stays with its deeds while the record scrolls; on the phone it goes with it", async () => {
    for (const view of [wide, phone]) {
      const { context, tab, errors } = await open(mia(), view);
      try {
        // hydrated, the head holds each deed once
        expect(await tab.getByRole("button", { name: "Löschen", exact: true }).filter({ visible: true }).count()).toBe(1);
        await shoot(tab, `record-head-top-light-${view.name}`);
        // a wide screen shows the whole record: lower, its column scrolls
        if (view === wide) await tab.setViewportSize({ width: 1440, height: 600 });
        await tab.locator('[data-scroll-preserve^="grids-record-"]').evaluate((column) => {
          column.scrollTop = column.scrollHeight;
        });
        await settled(tab);
        const head = await tab.locator(".k2-ohead").evaluate((head) => {
          const top = head.closest("[data-scroll-preserve]")!.getBoundingClientRect().top;
          return Math.max(0, Math.round(head.getBoundingClientRect().bottom - top));
        });
        expect(head).toBe(view === phone ? 0 : 56);
        const inSight = await tab.getByRole("button", { name: "Löschen", exact: true }).evaluateAll(
          (all) =>
            all.filter((element) => {
              const box = element.getBoundingClientRect();
              return box.width > 0 && box.top >= 0 && box.bottom <= innerHeight && getComputedStyle(element).visibility !== "hidden";
            }).length,
        );
        expect(inSight).toBe(view === phone ? 0 : 1);
        await shoot(tab, `record-head-scrolled-light-${view.name}`);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("a rule of the table that names no field stands in the record's head", async () => {
    const own = await werkstattEngine();
    for (const view of [wide, phone]) {
      const { context, tab, errors } = await open(`${TABLE.replace("rechnungen", "kunden")}/1`, view, own.engine);
      try {
        await tab.locator("#gv-f-name").fill("?");
        await bar(tab).getByRole("button", { name: "Speichern" }).click();
        await tab.getByText("Nicht gespeichert.", { exact: true }).waitFor();
        // the head names the stored record; the draft stands in its field
        expect(await tab.getByRole("heading", { level: 1 }).innerText()).toBe("Mia Lindqvist");
        await settled(tab);
        await shoot(tab, `record-note-light-${view.name}`);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("Verwerfen brings a reference back by its name", async () => {
    const { context, tab, errors } = await open(mia());
    try {
      await tab.getByRole("button", { name: "Kunde ändern" }).click();
      await tab.getByRole("searchbox", { name: "Kunde" }).fill("Haus");
      await tab.getByRole("option", { name: "Haus Bergmann" }).click();
      await bar(tab).getByRole("button", { name: "Verwerfen" }).click();
      expect(await tab.locator(".gv-refv .gv-ref").innerText()).toBe("Mia Lindqvist");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a saved change of a reference names its new record in the head", async () => {
    const own = await werkstattEngine();
    const { context, tab, errors } = await open(mia(own.ids), wide, own.engine);
    try {
      // a record without a number: its title and its first date (mockup cloud/grids-v2-gesamt v3)
      expect(await tab.getByRole("heading", { level: 1 }).innerText()).toBe("Mia Lindqvist · 30.11.2026");
      await tab.getByRole("button", { name: "Kunde ändern" }).click();
      await tab.getByRole("searchbox", { name: "Kunde" }).fill("Haus");
      await tab.getByRole("option", { name: "Haus Bergmann" }).click();
      await bar(tab).getByRole("button", { name: "Speichern" }).click();
      await bar(tab).waitFor({ state: "hidden" });
      await tab.getByRole("heading", { level: 1, name: "Haus Bergmann" }).waitFor();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("finalising names what is missing, then the number; a number taken meanwhile is shown again; a reversal opens as a draft", async () => {
    for (const view of [wide, phone]) {
      const own = await werkstattEngine();
      const calls: Calls = [];
      const { context, tab, errors } = await open(mia(own.ids), view, own.engine, calls);
      try {
        const dialog = tab.getByRole("dialog", { name: "Rechnung finalisieren?" });
        // USt and Brutto are what the table requires to finalise: the dialog names them and offers no finalising
        await tab.getByRole("button", { name: "Finalisieren" }).click();
        await dialog.getByText("Zum Finalisieren fehlen noch USt und Brutto.").waitFor();
        expect(await dialog.getByRole("button", { name: "Finalisieren" }).count()).toBe(0);
        await settled(tab);
        await shoot(tab, `finalise-missing-light-${view.name}`);
        // the foot's button with its words (the dialog's own close button has the same name)
        await dialog.getByRole("button", { name: "Schließen" }).filter({ hasText: "Schließen" }).click();
        await dialog.waitFor({ state: "hidden" });

        // with them, the dialog names the number the record takes; the values go with the finalising write
        await tab.locator("#gv-f-ust").fill("41,29");
        await tab.locator("#gv-f-brutto").fill("258,61");
        // leaving the field commits it
        await tab.locator("#gv-f-brutto").blur();
        const number = await own.engine.nextNumber("rechnungen");
        await tab.getByRole("button", { name: "Finalisieren" }).click();
        await dialog.getByText(number, { exact: true }).waitFor();
        await settled(tab);
        await shoot(tab, `finalise-dialog-light-${view.name}`);

        // another invoice takes the number meanwhile: the dialog shows the one this record takes now
        const campus = own.ids.get("re-campus")!;
        const net = Number((await own.engine.get("rechnungen", campus))!.netto);
        await own.engine.finalise({ id: "account:ben" }, "rechnungen", campus, { ust: 1_000, brutto: net + 1_000 });
        const next = await own.engine.nextNumber("rechnungen");
        await dialog.getByRole("button", { name: "Finalisieren" }).click();
        await dialog.getByText("Ein anderer Datensatz hat die Nummer inzwischen bekommen.", { exact: false }).waitFor();
        await dialog.getByText(next, { exact: true }).waitFor();
        await dialog.getByRole("button", { name: "Finalisieren" }).click();
        await dialog.waitFor({ state: "hidden" });

        // finalised: the head leads with the number and says the record is locked; no draft is left to save
        await tab.getByRole("heading", { level: 1, name: `${next} · Mia Lindqvist` }).waitFor();
        await tab.getByText("Korrekturen gehen nur mit einem Storno.").waitFor();
        // the history shows the finalising at once, without a reload
        const history = tab.getByRole("complementary", { name: "Verlauf" });
        await history.getByRole("listitem").filter({ hasText: "Rechnung finalisiert" }).waitFor();
        expect(await history.getByRole("listitem").filter({ visible: true }).count()).toBe(2);
        expect(await bar(tab).count()).toBe(0);
        const stored = await own.engine.get("rechnungen", own.ids.get("re-mia")!);
        expect([stored?.state, stored?.nr, stored?.ust, stored?.brutto]).toEqual(["final", next, 4_129, 25_861]);
        const finalising = calls.filter((call) => call.method === "PATCH").map((call) => call.body);
        expect(finalising).toEqual([
          { revision: 0, values: { ust: 4_129, brutto: 25_861 }, options: { finalize: true, expectNumber: number } },
          { revision: 0, values: { ust: 4_129, brutto: 25_861 }, options: { finalize: true, expectNumber: next } },
        ]);
        await settled(tab);
        await shoot(tab, `record-final-light-${view.name}`);

        // a reversal is a new draft that names the invoice it cancels. On the phone the name (the number and the
        // customer) takes two lines, so the deed stands beside it
        await tab.getByRole("button", { name: "Stornieren" }).click();
        await tab.waitForURL((url) => !url.pathname.endsWith(`/${own.ids.get("re-mia")}`));
        await tab.getByText(next, { exact: true }).waitFor();
        const reversal = await own.engine.get("rechnungen", Number(new URL(tab.url()).pathname.split("/").at(-1)));
        expect([reversal?.state, reversal?.reverses_id, reversal?.ust, reversal?.brutto]).toEqual([
          "draft",
          own.ids.get("re-mia"),
          -4_129,
          -25_861,
        ]);
        await tab.getByRole("button", { name: "Finalisieren" }).waitFor();
        await settled(tab);
        await shoot(tab, `reversal-draft-light-${view.name}`);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 90_000);

  test("someone the record did not name yet finalises it and is named; a finalised reversal is not reversed again", async () => {
    const own = await werkstattEngine();
    const miaId = own.ids.get("re-mia")!;
    const ben = { id: "account:ben" };
    const first = await openV2(wide, mia(own.ids), (tab) => serveWerkstatt(tab, own.engine, [], undefined, undefined, ben));
    try {
      const { tab, errors } = first;
      await tab.locator("#gv-f-ust").fill("41,29");
      await tab.locator("#gv-f-brutto").fill("258,61");
      // leaving the field commits it
      await tab.locator("#gv-f-brutto").blur();
      await tab.getByRole("button", { name: "Finalisieren" }).click();
      const dialog = tab.getByRole("dialog", { name: "Rechnung finalisieren?" });
      await dialog.getByText(/^RE-2026-\d{5}$/).waitFor();
      await dialog.getByRole("button", { name: "Finalisieren" }).click();
      await tab.getByText("finalisiert am 30.11.2026, 10:00 von Ben Roth", { exact: false }).filter({ visible: true }).waitFor();
      expect(await tab.getByText("Gelöschte Person").filter({ visible: true }).count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await first.context.close();
    }

    // the reversal of it, finalised: it names the invoice it cancels by its number and offers no reversal of its own
    const original = await own.engine.get("rechnungen", miaId);
    const reversal = await own.engine.reverse({ id: "account:anna" }, "rechnungen", miaId);
    await own.engine.finalise({ id: "account:anna" }, "rechnungen", reversal);
    const second = await open(`${TABLE}/${reversal}`, wide, own.engine);
    try {
      const { tab, errors } = second;
      await tab.getByText("Ein finalisierter Datensatz lässt sich nicht mehr ändern.").waitFor();
      await tab.getByText(String(original?.nr), { exact: true }).waitFor();
      expect(await tab.getByRole("button", { name: "Stornieren" }).filter({ visible: true }).count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await second.context.close();
    }
  }, 60_000);

  test("the head and the question before finalising show the title and the facts the display chose", async () => {
    const own = await werkstattEngine();
    const id = own.ids.get("re-mia")!;
    const invoices = own.engine.schema.tables.find((t) => t.name === "rechnungen")!;
    await own.engine.update({ id: "account:anna" }, "rechnungen", id, { bestellnummer: "B-2207", ust: 4_129, brutto: 25_861 });
    await own.engine.writeOwn({ id: "account:anna" }, [
      {
        kind: "display.set",
        table: "rechnungen",
        value: { ...defaultDisplay(invoices), title: "bestellnummer", facts: ["zustaendig", "brutto"] },
      },
    ]);
    for (const view of [wide, phone]) {
      const { context, tab, errors } = await open(mia(own.ids), view, own.engine);
      try {
        const head = tab.locator('[data-k2-part="RecordHead"]').filter({ visible: true }).first();
        // the title leads, its date follows
        await head
          .getByText(/^B-2207 · /)
          .first()
          .waitFor({ state: "visible" });
        // the facts stand in the white row under the head, or beside the name
        const read = `${await words(head)} ${await words(tab.locator(".k2-ohead-more").filter({ visible: true }).first())}`;
        expect(read).toContain("Anna Roth");
        expect(read).toContain("258,61 €");
        // the numbers the page chooses by itself give way to the chosen facts
        expect(read).not.toContain("Offen");
        await shoot(tab, `record-facts-light-${view.name}`);
        await tab.getByRole("button", { name: "Finalisieren" }).filter({ visible: true }).first().click();
        const dialog = tab.getByRole("dialog", { name: "Rechnung finalisieren?" });
        await dialog.getByText(/^RE-2026-\d{5}$/).waitFor();
        expect(await words(dialog)).toContain("B-2207 · Anna Roth · 258,61 €");
        await shoot(tab, `record-facts-finalise-light-${view.name}`);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  /**
   * Notes the top of the field that has the focus twice in each frame, from now on: when the frame begins, and as it is
   * painted. A resize observer reads the second one: it runs after every step of the frame that can still change the layout.
   */
  const watchTop = (tab: Page) =>
    tab.evaluate(() => {
      const seen = window as unknown as { __tops?: Set<number>; __probe?: HTMLElement };
      seen.__tops = new Set();
      if (seen.__probe) return;
      const probe = document.createElement("div");
      probe.style.cssText = "position: fixed; top: 0; left: 0; width: 1px; height: 1px; visibility: hidden";
      document.body.append(probe);
      seen.__probe = probe;
      const note = () => {
        const active = document.activeElement;
        if (active?.matches("input, textarea")) seen.__tops!.add(Math.round(active.getBoundingClientRect().top * 10) / 10);
      };
      new ResizeObserver(note).observe(probe);
      const next = () => {
        note();
        probe.style.width = probe.style.width === "1px" ? "2px" : "1px";
        requestAnimationFrame(next);
      };
      next();
    });
  const topsSeen = (tab: Page) => tab.evaluate(() => [...((window as unknown as { __tops?: Set<number> }).__tops ?? [])]);
  /** The facts of the head: how many stand, whether one lies over anything or ends without a word about it. */
  const factsOf = (tab: Page) =>
    tab.evaluate(() => {
      const box = (element: Element) => element.getBoundingClientRect();
      const facts = [...document.querySelectorAll<HTMLElement>(".k2-ohead-fact")];
      const others = [...document.querySelectorAll(".k2-ohead-end > *, .k2-ohead-name")]
        .filter((part) => part.getClientRects().length > 0)
        .map(box);
      return {
        shown: facts.filter((fact) => box(fact).width > 30 && box(fact).right <= innerWidth).length,
        over: facts.some((fact) =>
          others.some((other) => {
            const own = box(fact);
            return own.left < other.right && own.right > other.left && own.top < other.bottom && own.bottom > other.top;
          }),
        ),
        told: facts.every((fact) => {
          const value = fact.querySelector<HTMLElement>("dd")!;
          return value.scrollWidth <= value.clientWidth || value.title === value.textContent;
        }),
      };
    });

  /** Mia's invoice with "Bestellnummer" and "Brutto" as the facts of its head; the number is its title too. */
  const openWithFacts = async () => {
    const own = await werkstattEngine();
    const invoices = own.engine.schema.tables.find((t) => t.name === "rechnungen")!;
    const values = { bestellnummer: "B-22", ust: 4_129, brutto: 25_861 };
    await own.engine.update({ id: "account:anna" }, "rechnungen", own.ids.get("re-mia")!, values);
    await own.engine.writeOwn({ id: "account:anna" }, [
      {
        kind: "display.set",
        table: "rechnungen",
        value: { ...defaultDisplay(invoices), title: "bestellnummer", facts: ["bestellnummer", "brutto"] },
      },
    ]);
    const page = await open(mia(own.ids), wide, own.engine);
    const field = page.tab.getByRole("textbox", { name: "Bestellnummer", exact: true });
    /** The short number at a new width, where the head finds its form anew, and the cursor behind it. */
    const start = async (width: number) => {
      await field.fill("B-22");
      await page.tab.setViewportSize({ width, height: 900 });
      await settled(page.tab);
      await field.press("End");
      await settled(page.tab);
      await watchTop(page.tab);
    };
    return { ...page, field, start };
  };
  const everyFact = { shown: 3, over: false, told: true };

  test("nothing under the head moves while a person types a value that the head shows", async () => {
    const { context, tab, errors, field, start } = await openWithFacts();
    try {
      const moves: { width: number; tops: number[] }[] = [];
      // where the facts once left the head for the white row in the middle of a word, and the phone
      for (const width of [1420, 1400, 1380, 1366, 390]) {
        await start(width);
        await field.pressSequentially("07 Nachlieferung Mai");
        await settled(tab);
        const tops = await topsSeen(tab);
        if (tops.length !== 1) moves.push({ width, tops });
        expect({ width, ...(await factsOf(tab)) }).toEqual({ width, ...everyFact });
        if (width === 1366 || width === 390) await shoot(tab, `record-typed-fact-light-${width}`);
      }
      expect(moves).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 90_000);

  test("on a slow machine no frame shows the field at another place while a person types", async () => {
    const { context, tab, errors, field, start } = await openWithFacts();
    try {
      if (browserName === "chromium") {
        const session = await context.newCDPSession(tab);
        await session.send("Emulation.setCPUThrottlingRate", { rate: 6 });
      }
      // WebKit has no such switch: each frame has 60 ms of other work
      else
        await tab.evaluate(() => {
          const work = () => {
            const end = performance.now() + 60;
            while (performance.now() < end);
            requestAnimationFrame(work);
          };
          work();
        });
      for (const width of [1366, 390]) {
        await start(width);
        await field.pressSequentially("07 Nachlieferung Mai");
        await settled(tab);
        expect({ width, tops: (await topsSeen(tab)).length }).toEqual({ width, tops: 1 });
      }
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("saving or discarding what the head shows loses no fact, and discarding moves nothing", async () => {
    const { context, tab, errors, field, start } = await openWithFacts();
    try {
      for (const width of [1366, 390])
        for (const deed of ["Verwerfen", "Speichern"]) {
          await start(width);
          // another text at each width: what is stored already is no change to save
          await field.pressSequentially(`07 Nachlieferung Mai und Juni, Teil ${width}`);
          await bar(tab).waitFor();
          // as a press of its key does: the focus stays in the field
          await bar(tab)
            .getByRole("button", { name: deed })
            .evaluate((button: HTMLElement) => button.click());
          await bar(tab).waitFor({ state: "detached" });
          // a saved record is read again, here as a whole page: it opens with every fact
          if (deed === "Speichern") await tab.waitForFunction(() => !("__tops" in window) && document.querySelector(".k2-ohead-fact"));
          await settled(tab);
          if (deed === "Verwerfen") expect({ width, tops: (await topsSeen(tab)).length }).toEqual({ width, tops: 1 });
          expect({ width, deed, ...(await factsOf(tab)) }).toEqual({ width, deed, ...everyFact });
        }
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a sum that grows in the head moves no field when the person goes on with the Tab key", async () => {
    const own = await werkstattEngine();
    const { context, tab, errors } = await open(mia(own.ids), wide, own.engine);
    try {
      const moves: { width: number; tops: number[] }[] = [];
      const amount = cell(tab, "Menge", 1);
      // where the longer sum once sent the facts into the white row
      for (const width of [1360, 1340, 1320]) {
        await amount.fill("1");
        await amount.press("Tab");
        await tab.setViewportSize({ width, height: 900 });
        await settled(tab);
        await amount.focus();
        await settled(tab);
        await watchTop(tab);
        await amount.fill("300000");
        await amount.press("Tab");
        await settled(tab);
        // the row grows by nothing either: both cells stand on one line
        const tops = await topsSeen(tab);
        if (tops.length !== 1) moves.push({ width, tops });
        const facts = await factsOf(tab);
        expect({ width, over: facts.over, told: facts.told }).toEqual({ width, over: false, told: true });
      }
      expect(moves).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("the finalise dialog keeps its size while the next number loads", async () => {
    const own = await werkstattEngine();
    const { context, tab, errors } = await open(mia(own.ids), wide, own.engine);
    try {
      await tab.locator("#gv-f-ust").fill("41,29");
      await tab.locator("#gv-f-brutto").fill("258,61");
      // leaving the field commits it
      await tab.locator("#gv-f-brutto").blur();
      // the next number answers only when the test lets it
      let answer = () => {};
      const answered = new Promise<void>((resolve) => {
        answer = resolve;
      });
      await tab.route("**/records/next-number", async (route) => {
        await answered;
        await route.fallback();
      });
      await tab.getByRole("button", { name: "Finalisieren" }).click();
      const dialog = tab.getByRole("dialog", { name: "Rechnung finalisieren?" });
      await dialog.getByText("…", { exact: true }).waitFor();
      await settled(tab);
      const loading = (await dialog.boundingBox())!.height;
      expect(await dialog.getByRole("button", { name: "Finalisieren" }).isDisabled()).toBe(true);
      answer();
      await dialog.getByText(await own.engine.nextNumber("rechnungen"), { exact: true }).waitFor();
      await settled(tab);
      expect((await dialog.boundingBox())!.height).toBe(loading);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("Alle N opens the whole history, newest first, loading as it scrolls, down to the record's making", async () => {
    const own = await werkstattEngine();
    const id = own.ids.get("re-mia")!;
    const anna = { id: "account:anna" };
    const ben = { id: "account:ben" };
    // 55 writes by two people to different fields (with the making: 56), after the making (30 November, 10:00) and
    // spread over time: minutes, a quarter of an hour, an hour or half a day apart in turn, over three days
    const steps = [2, 19, 74, 242].map((minutes) => minutes * 60_000);
    let moment = Date.parse("2026-11-30T09:00:00.000Z");
    for (let n = 1; n <= 55; n++) {
      moment += steps[n % steps.length]!;
      own.at(new Date(moment).toISOString());
      const current = (await own.engine.get("rechnungen", id))!;
      const write: [{ id: string }, Record<string, unknown>] =
        n % 4 === 0
          ? [anna, { datum: `2026-11-${String((n % 28) + 1).padStart(2, "0")}` }]
          : n % 4 === 1
            ? [ben, { bestellnummer: `BN-${n}` }]
            : n % 4 === 2
              ? [ben, { zustaendig: n % 8 === 2 ? ["account:ben"] : ["account:anna", "group:buero"] }]
              : [anna, { bestellnummer: `BN-${n}`, datum: "2026-11-30" }];
      await own.engine.update(write[0], "rechnungen", id, write[1], { expectRevision: current.revision as number });
    }
    for (const view of [wide, phone]) {
      const { context, tab, errors } = await open(mia(own.ids), view, own.engine);
      const history = Promise.withResolvers<void>();
      try {
        await tab.route(
          /\/records\/[^/]+\/changes\?/,
          async (route) => {
            await history.promise;
            await route.fallback();
          },
          { times: 1 },
        );
        await tab.getByRole("button", { name: "56 insgesamt" }).click();
        const dialog = tab.getByRole("dialog", { name: "Verlauf" });
        const loading = dialog.locator('[data-k2-part="Loading"]').first();
        await dialog.waitFor();
        await settled(tab);
        expect(await loading.count()).toBe(1);
        const marker = loading.locator("[data-timeline] .k2-row-lead .k2-skel").first();
        expect(await marker.count()).toBe(1);
        const reserved = await marker.boundingBox();
        expect(reserved).toMatchObject({ width: 17, height: 17 });
        history.resolve();
        // The small list and the paged dialog use the same activity, including actor and timestamp.
        await dialog.getByRole("listitem").filter({ hasText: "Datum und Bestellnummer geändert" }).first().waitFor();
        await settled(tab);
        const current = dialog.locator('[data-k2-part="Digest.Entry"][data-virtual-event]').first();
        expect(await current.locator(".k2-row-lead > .k2-av").boundingBox()).toEqual(reserved);
        expect(await current.locator("time").getAttribute("datetime")).toBe(new Date(moment).toISOString());
        expect(await current.innerText()).not.toContain("account:");
        if (view === wide) {
          const recent = tab.locator(".gv-dside [data-k2-part='Digest.Entry']").first();
          expect(await recent.textContent()).toBe(await current.textContent());
        }
        await shoot(tab, `history-all-light-${view.name}`);
        // scrolled a little: the dialog's head draws its line over the rows that went beneath it
        await dialog.locator("[data-virtual-index]").last().scrollIntoViewIfNeeded();
        await settled(tab);
        await shoot(tab, `history-all-scrolled-light-${view.name}`);
        // the list loads on as it scrolls, down to the making; every write once
        const rows = dialog.locator("[data-virtual-index]");
        const creation = dialog.getByRole("listitem").filter({ hasText: "Rechnung angelegt", visible: true });
        for (let step = 0; step < 20 && !(await creation.count()); step++) {
          await rows.last().scrollIntoViewIfNeeded();
          await settled(tab);
        }
        const last = dialog.locator('[aria-posinset="56"]');
        await last.filter({ hasText: "Rechnung angelegt" }).waitFor();
        expect(await last.getAttribute("aria-setsize")).toBe("56");
        expect(await dialog.getByRole("button", { name: "Weitere laden" }).count()).toBe(0);
        expect(errors).toEqual([]);
      } finally {
        history.resolve();
        await context.close();
      }
    }
  }, 120_000);

  test("on the phone the rows are a list; a row opens to edit and Fertig applies it", async () => {
    const { context, tab, errors } = await open(mia(), phone);
    try {
      const rows = tab.getByRole("list", { name: "Positionen" });
      await rows.waitFor();
      expect(await words(rows)).toContain("Arbeitszeit Inspektion\n210,08 €");
      await rows.getByRole("button", { name: /Kabelbinder/ }).click();
      const dialog = tab.getByRole("dialog", { name: "Zeile 2" });
      await dialog.waitFor();
      await shoot(tab, "record-row-light-390");
      await dialog.getByRole("textbox", { name: "Menge" }).fill("6");
      await dialog.getByRole("button", { name: "Fertig" }).click();
      await dialog.waitFor({ state: "detached" });
      expect(await words(rows)).toContain("Kabelbinder schwarz\n2,00 €");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
});
