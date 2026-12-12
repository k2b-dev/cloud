import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs, settled } from "../../../../../ui/test/browser";
import { WERKSTATT_BASE } from "../_fixtures/bases";
import {
  cutOutcome,
  openInvoicesOutcome,
  REVENUE_BY_CUSTOMER,
  sqlConsoleFixture,
  unknownTableOutcome,
  worstOutcome,
} from "../_fixtures/sql";
import {
  axeViolations,
  buildV2Browser,
  expectClean,
  openV2,
  origin,
  phone,
  shoot,
  startV2Browser,
  stopV2Browser,
  type View,
  v2BuildMs,
  wide,
} from "../v2.browser-fixture";

beforeAll(buildV2Browser, v2BuildMs);
beforeAll(() => startV2Browser(process.env.GRIDS_V2_SHOTS), launchHookMs);
afterAll(stopV2Browser);

const laptop: View = { width: 1024, height: 768, touch: false, name: "1024" };
const CONSOLE = `/app/grids/${WERKSTATT_BASE.id}/-/sql`;
/** The page as Cloud serves it: on the phone the shell's bar names the page and carries its one "…" (`page.tsx`). */
const openConsole = (view: View, address: string, configure: (tab: Page) => Promise<void>) =>
  openV2(view, address, configure, { title: "SQL-Konsole", headTitle: "page" }, { pageMenu: true });
type Call = { method: string; path: string; query: string; body: unknown };

/**
 * Stands in for the console's API: a query with `json_each` is cut, one naming the table "kunde" fails, and one with
 * "-- langsam" answers only once `slow` is done.
 */
const serve = async (tab: Page, slow?: Promise<void>) => {
  const calls: Call[] = [];
  await tab.route(`${origin}/api/grids/bases/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const body = request.postData() ? (request.postDataJSON() as Record<string, unknown>) : null;
    calls.push({
      method: request.method(),
      path: url.pathname.replace(`/api/grids/bases/${WERKSTATT_BASE.id}/sql`, ""),
      query: url.search,
      body,
    });
    const path = calls.at(-1)!.path;
    if (path === "" && request.method() === "POST") {
      const sql = String(body?.sql ?? "");
      if (sql.includes("-- langsam")) {
        await slow;
        // the console may have let go of the request meanwhile
        return route.fulfill({ json: openInvoicesOutcome }).catch(() => undefined);
      }
      return route.fulfill({
        json: sql.includes("-- worst")
          ? worstOutcome
          : sql.includes("JOIN kunde ")
            ? unknownTableOutcome
            : sql.includes("json_each")
              ? cutOutcome()
              : openInvoicesOutcome,
      });
    }
    if (path === "/runs") return route.fulfill({ json: sqlConsoleFixture().runs });
    if (path === "/saved" && request.method() === "GET")
      return route.fulfill({
        json: {
          items: [
            {
              id: "9c7e1f20-3a4b-4c5d-8e6f-000000000098",
              name: "Seite zwei",
              sql: "SELECT 2",
              rows: null,
              updatedAt: "2026-11-30T08:00:00.000Z",
            },
          ],
          total: 40,
          next: null,
        },
      });
    if (path === "/saved" && request.method() === "POST")
      return route.fulfill({
        json: { id: "9c7e1f20-3a4b-4c5d-8e6f-000000000099", rows: null, ...body, updatedAt: "2026-11-30T09:42:00.000Z" },
      });
    // a change to a saved query comes back as the saved query with that change
    if (path.startsWith("/saved/") && request.method() === "PATCH")
      return route.fulfill({
        json: {
          id: path.slice("/saved/".length),
          name: "Offene Rechnungen, älteste zuerst",
          rows: null,
          ...body,
          updatedAt: "2026-11-30T09:45:00.000Z",
        },
      });
    if (request.method() === "DELETE") return route.fulfill({ json: null });
    return route.fulfill({ status: 404, json: { code: "NOT_FOUND", message: "Not found" } });
  });
  return calls;
};

const editor = (tab: Page) => tab.getByRole("textbox", { name: "SQL-Abfrage", exact: true });
const runButton = (tab: Page) => tab.getByRole("button", { name: /^Ausführen/ }).first();

describe("Grids v2 SQL console", () => {
  test("the first render is whole: the open saved query, the tables, no loading and no call", async () => {
    for (const view of [wide, phone]) {
      let calls: Call[] = [];
      const { context, tab, errors } = await openConsole(view, CONSOLE, async (tab) => {
        calls = await serve(tab);
      });
      try {
        expect(await editor(tab).inputValue()).toStartWith("-- Offene Rechnungen");
        // the query reads in the mono face, its words and its line numbers too, as the mockup draws it
        const faces = await tab.evaluate(() =>
          [".k2-codefield-num", ".k2-codefield-text", '.k2-codefield-token[data-kind="keyword"]'].map(
            (part) => getComputedStyle(document.querySelector(`.sq-ed ${part}`)!).fontFamily,
          ),
        );
        // the first face of each list, without the quotes only Chromium writes
        expect(faces.map((face) => face.split(",")[0]!.replaceAll('"', ""))).toEqual(["Geist Mono", "Geist Mono", "Geist Mono"]);
        // the base's tables in their own colour
        expect(await tab.locator('.sq-ed .k2-codefield-token[data-kind="table"]').allInnerTexts()).toEqual(["rechnungen", "kunden"]);
        // the editor is the console's area: no frame and no foot of its own, from one pane edge to the other, right under
        // the head without a line, the result's line under it
        const look = await tab.evaluate(() => {
          const field = document.querySelector<HTMLElement>(".sq-ed .k2-codefield")!;
          const main = document.querySelector<HTMLElement>(".sq-main")!;
          const result = document.querySelector<HTMLElement>(".sq-res")!;
          const [box, place, bar] = [field, main, document.querySelector(".sq-bar")!].map((each) => each.getBoundingClientRect());
          return {
            plain: field.hasAttribute("data-plain"),
            edge: getComputedStyle(field).borderTopWidth,
            corner: getComputedStyle(field).borderTopLeftRadius,
            foot: field.querySelector(".k2-codefield-foot") !== null,
            left: Math.round(box!.left - place!.left),
            right: Math.round(place!.right - Number.parseFloat(getComputedStyle(main).borderRightWidth) - box!.right),
            underHead: Math.round(box!.top - bar!.bottom),
            headLine: getComputedStyle(document.querySelector(".sq-bar")!).borderBottomWidth,
            resultLine: [Math.round(result.getBoundingClientRect().top - box!.bottom), getComputedStyle(result).borderTopWidth],
          };
        });
        expect(look).toEqual({
          plain: true,
          edge: "0px",
          corner: "0px",
          foot: false,
          left: 0,
          right: 0,
          underHead: 0,
          headLine: "0px",
          resultLine: [0, "1px"],
        });
        // the head holds only "Ausführen" and the menu of the other ways
        expect(await tab.locator(".sq-bar button").filter({ visible: true }).count()).toBe(2);
        expect(
          await tab.locator('.sq-bar [data-k2-part="SplitButton"]').getByRole("button", { name: "Ausführen", exact: true }).count(),
        ).toBe(1);
        expect(await tab.getByText("Noch nichts ausgeführt", { exact: true }).count()).toBe(1);
        expect(await tab.locator('[data-k2-part="Loading"]').count()).toBe(0);
        expect(calls).toEqual([]);
        await shoot(tab, `sql-open-${view.name}`);
        expect(await axeViolations(tab)).toEqual([]);
        await expectClean(tab);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 30_000);

  test("search offers every matching column and a reset for no hits", async () => {
    const { context, tab } = await openConsole(wide, CONSOLE, async (tab) => {
      await serve(tab);
    });
    try {
      const search = tab.getByRole("searchbox", { name: "Tabelle oder Feld" });
      await search.fill("rechnungen");
      await tab
        .getByRole("button", { name: /weitere/ })
        .first()
        .click();
      await tab.locator(".sq-side").getByText("finalised_by", { exact: true }).waitFor();
      await search.fill("xxmissing");
      await tab.getByRole("button", { name: "Suche zurücksetzen" }).click();
      expect(await search.inputValue()).toBe("");
    } finally {
      await context.close();
    }
  }, 30000);

  test("the tables tree stays compact: fields 26 px high, indented under their table, without lines; more is a plain line", async () => {
    for (const view of [wide, phone]) {
      const { context, tab, errors } = await openConsole(view, CONSOLE, async (tab) => {
        await serve(tab);
      });
      try {
        if (view === phone) {
          await tab.getByRole("button", { name: "SQL-Konsole", exact: true }).click();
          await tab.getByRole("menuitem", { name: "Tabellen", exact: true }).click();
          await tab.getByRole("dialog", { name: "Tabellen" }).waitFor();
        }
        // on the phone the tree to measure is the one in the sheet
        const scope = view === phone ? "[role=dialog]" : ".sq-side";
        await tab.locator(`${scope} .sq-tree .fl`).first().waitFor();
        const tree = await tab.evaluate((scope) => {
          const group = document.querySelector<HTMLElement>(`${scope} .sq-tree .grp:has(.fl)`)!;
          const name = group.querySelector(".tb-name")!.getBoundingClientRect();
          const fields = [...group.querySelectorAll<HTMLElement>(".fl:not(.quiet)")];
          const more = group.querySelector<HTMLElement>(".fl.quiet");
          const next = group.nextElementSibling?.querySelector(".tb")?.getBoundingClientRect();
          const last = group.lastElementChild!.getBoundingClientRect();
          return {
            heights: [...new Set(fields.map((field) => Math.round(field.getBoundingClientRect().height)))],
            lines: [...new Set(fields.map((field) => getComputedStyle(field).borderBottomWidth))],
            // a field's name starts right of its table's name, and is never cut
            indented: fields.every((field) => field.querySelector(".mono")!.getBoundingClientRect().left > name.left),
            whole: fields.every((field) => {
              const text = field.querySelector<HTMLElement>(".mono")!;
              return text.scrollWidth <= text.clientWidth;
            }),
            more: more && {
              height: Math.round(more.getBoundingClientRect().height),
              icons: more.querySelectorAll("svg, [data-k2-part='Icon']").length,
              indented: more.getBoundingClientRect().left + Number.parseFloat(getComputedStyle(more).paddingLeft) > name.left,
            },
            gap: next ? Math.round(next.top - last.bottom) : 0,
            // the plain-button reset never outweighs the tree's own rules: the chevron stays quieter than its table
            quietChevron: getComputedStyle(group.querySelector(".chev")!).color !== getComputedStyle(group.querySelector(".tb")!).color,
          };
        }, scope);
        expect(tree).toEqual({
          heights: [26],
          lines: ["0px"],
          indented: true,
          whole: true,
          more: { height: 26, icons: 0, indented: true },
          gap: 4,
          quietChevron: true,
        });
        await shoot(tab, `sql-tree-${view.name}`);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 30_000);

  test("the saved queries and the runs keep the side's text edge: nothing touches or leaves the column", async () => {
    const { context, tab, errors } = await openConsole(wide, CONSOLE, async (tab) => {
      await serve(tab);
    });
    try {
      const edges = async (row: string) =>
        tab.evaluate((row) => {
          const side = document.querySelector(".sq-side")!.getBoundingClientRect();
          const rows = [...document.querySelectorAll<HTMLElement>(`.sq-side ${row}`)];
          return {
            count: rows.length > 0,
            // the text starts 18 px in, as the tree's does, and every part ends inside the column
            start: [...new Set(rows.map((each) => Math.round(each.querySelector(".q")!.getBoundingClientRect().left - side.left)))],
            inside: rows.every((each) =>
              [...each.querySelectorAll("*")].every((part) => part.getBoundingClientRect().right <= side.right + 0.5),
            ),
          };
        }, row);
      await tab
        .locator(".sq-seg")
        .getByText(/^Gemerkt/)
        .click();
      await tab.locator(".sq-side .h.sv").first().waitFor();
      expect(await edges(".h.sv")).toEqual({ count: true, start: [18], inside: true });
      await tab.locator(".sq-seg").getByText("Verlauf", { exact: true }).click();
      await tab.locator(".sq-side .h").first().waitFor();
      expect(await edges(".h")).toEqual({ count: true, start: [18], inside: true });
      // a failed run reads in the colour of the error, the query in the mono face
      const look = await tab.evaluate(() => {
        const color = (part: string) => getComputedStyle(document.querySelector(`.sq-side .h ${part}`)!).color;
        return {
          redError: color(".w.bad") !== color(".w:not(.bad):not(.at)"),
          mono: getComputedStyle(document.querySelector(".sq-side .h .q")!).fontFamily.includes("Mono"),
        };
      });
      expect(look).toEqual({ redError: true, mono: true });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test("running shows the rows in the order written, with their types, and keeps the run in the history", async () => {
    for (const view of [wide, laptop, phone]) {
      let calls: Call[] = [];
      const { context, tab, errors } = await openConsole(view, CONSOLE, async (tab) => {
        calls = await serve(tab);
      });
      try {
        await runButton(tab).click();
        await tab.getByText("Campus-Café Nord", { exact: true }).waitFor();
        expect(calls[0]).toMatchObject({ method: "POST", path: "", body: { sql: sqlConsoleFixture().text } });
        const heads = await tab.locator(".sq-tbl th").allInnerTexts();
        expect(heads.map((head) => head.split(/\s+/)[0]).filter((head) => head !== "#")).toEqual([
          "nr",
          "kunde",
          "datum",
          "brutto",
          "offen",
        ]);
        expect(await tab.locator(".sq-meta").innerText()).toContain("18");
        await tab.getByText("Geld in Cent", { exact: true }).waitFor();
        await shoot(tab, `sql-result-${view.name}`);
        await editor(tab).fill("SELECT 1");
        expect(await tab.locator(".sq-meta,.sq-tbl").count()).toBe(0);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 30_000);

  test("⌘↵ runs; an error names its place, underlines it and inserts the name meant", async () => {
    const { context, tab, errors } = await openConsole(wide, `${CONSOLE}?draft`, async (tab) => {
      await serve(tab);
    });
    try {
      await editor(tab).fill(REVENUE_BY_CUSTOMER);
      await editor(tab).press("ControlOrMeta+Enter");
      const alert = tab.locator(".sq-err");
      expect(await alert.innerText()).toContain("Zeile 3, Zeichen 27: Die Tabelle „kunde“ gibt es nicht.");
      // the field marks the line's number and puts a wavy line under the word
      expect(await tab.locator(".sq-ed [data-marked]").innerText()).toBe("3");
      expect(await tab.locator(".sq-ed [data-mistake]").innerText()).toBe("kunde");
      await shoot(tab, "sql-error-1440");
      await alert.getByRole("button", { name: "Einsetzen", exact: true }).click();
      expect(await editor(tab).inputValue()).toContain("JOIN kunden AS k");
      expect(await tab.locator(".sq-err").count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test("a result over 1 MB says it is cut and draws the first 1,000 rows", async () => {
    const { context, tab, errors } = await openConsole(wide, `${CONSOLE}?draft`, async (tab) => {
      await serve(tab);
    });
    try {
      await editor(tab).fill("SELECT r.nr, p.value ->> 'bezeichnung' AS bezeichnung\nFROM rechnungen AS r, json_each(r.positionen) AS p");
      await runButton(tab).click();
      await tab.getByText("Das Ergebnis ist bei 1 MB abgeschnitten.", { exact: false }).waitFor();
      expect(await tab.locator(".sq-tbl tbody tr").count()).toBe(1001);
      expect(await tab.locator(".sq-tbl tr.more").innerText()).toContain("5.214 weitere geladene Zeilen");
      await shoot(tab, "sql-cut-1440");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test("a table's name stands in its colour also quoted or in other letters; a quoted keyword or another name does not", async () => {
    const { context, tab, errors } = await openConsole(wide, CONSOLE, async (tab) => {
      await serve(tab);
    });
    try {
      await editor(tab).fill('SELECT "select", r.nr FROM "rechnungen" AS r JOIN Kunden AS k ON k.id = r.kunde');
      const tables = tab.locator('.sq-ed .k2-codefield-token[data-kind="table"]');
      await tab.waitForFunction(() => document.querySelectorAll('.sq-ed .k2-codefield-token[data-kind="table"]').length === 2);
      expect(await tables.allInnerTexts()).toEqual(['"rechnungen"', "Kunden"]);
      // a quoted name is a name, never a keyword
      expect(await tab.locator('.sq-ed .k2-codefield-token[data-kind="keyword"]').allInnerTexts()).toEqual([
        "SELECT",
        "FROM",
        "AS",
        "JOIN",
        "AS",
        "ON",
      ]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test("the menu beside Ausführen holds the assistant and keeping the query: a change to the open one, once there is one", async () => {
    for (const view of [wide, phone]) {
      let calls: Call[] = [];
      const { context, tab, errors } = await openConsole(view, CONSOLE, async (tab) => {
        calls = await serve(tab);
      });
      try {
        const more = tab.getByRole("button", { name: "Weitere Aktionen", exact: true });
        await more.click();
        const items = tab.getByRole("menuitem");
        await items.first().waitFor();
        const shown = await items.filter({ visible: true }).allInnerTexts();
        expect(shown.length).toBe(2);
        expect(shown[0]).toBe("Mit Gustav auswerten");
        // the open query is unchanged: keeping it waits, and says why
        expect(shown[1]).toStartWith("Änderung merken");
        expect(shown[1]).toContain("Seit dem Merken ist nichts geändert.");
        expect(await tab.getByRole("menuitem", { name: /^Änderung merken/ }).isDisabled()).toBe(true);
        await shoot(tab, `sql-menu-${view.name}`);
        await tab.keyboard.press("Escape");
        await items.first().waitFor({ state: "hidden" });

        await editor(tab).click();
        await editor(tab).press("ControlOrMeta+End");
        await editor(tab).pressSequentially(" ");
        await more.click();
        const keep = tab.getByRole("menuitem", { name: /^Änderung merken/ });
        await keep.waitFor();
        expect(await keep.isDisabled()).toBe(false);
        expect(await keep.innerText()).toBe("Änderung merken");
        expect(await tab.locator(".sq-bar .qname-changed").count()).toBe(1);
        // keeping the change sends the editor's text to the open saved query; the name no longer says "geändert"
        const sql = await editor(tab).inputValue();
        await keep.click();
        await tab.locator(".sq-bar .qname-changed").waitFor({ state: "detached" });
        expect(calls.filter((call) => call.method === "PATCH")).toEqual([
          { method: "PATCH", path: "/saved/9c7e1f20-3a4b-4c5d-8e6f-000000000001", query: "", body: { sql, rows: null } },
        ]);
        expect(await tab.locator(".sq-bar .qname-text").innerText()).toBe("Offene Rechnungen, älteste zuerst");
        await more.click();
        expect(await tab.getByRole("menuitem", { name: /^Änderung merken/ }).isDisabled()).toBe(true);
        await tab.keyboard.press("Escape");
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 30_000);

  test("on the phone the keys alone keep a new query: menu, name, cancel and save; the focus comes back to the menu's button", async () => {
    const { context, tab, errors } = await openConsole(phone, `${CONSOLE}?draft`, async (tab) => {
      await serve(tab);
    });
    try {
      const split = tab.locator('.sq-bar [data-k2-part="SplitButton"]');
      const more = split.getByRole("button", { name: "Weitere Aktionen", exact: true });
      const focusInSplit = () => split.evaluate((element) => element.contains(document.activeElement));
      const naming = tab.getByRole("dialog", { name: "Abfrage merken" });
      // the menu opens from its button with Enter; the arrows walk to "Merken", Enter takes it
      const openNaming = async () => {
        await more.focus();
        await tab.keyboard.press("Enter");
        await tab.getByRole("menuitem", { name: "Merken", exact: true }).waitFor();
        for (let step = 0; step < 4; step++) {
          if (await tab.getByRole("menuitem", { name: "Merken", exact: true }).evaluate((item) => item === document.activeElement)) break;
          await tab.keyboard.press("ArrowDown");
        }
        expect(await tab.getByRole("menuitem", { name: "Merken", exact: true }).evaluate((item) => item === document.activeElement)).toBe(
          true,
        );
        await tab.keyboard.press("Enter");
        await naming.waitFor();
        await settled(tab);
      };

      const cancel = naming.getByRole("button", { name: "Abbrechen", exact: true });
      const name = naming.getByRole("textbox", { name: "Name", exact: true });
      const isFocused = (target: typeof cancel) => target.evaluate((element) => element === document.activeElement);

      // on the phone the dialog starts on its first action, not in the text field, so no keyboard opens unasked
      await openNaming();
      expect(await isFocused(cancel)).toBe(true);
      await tab.keyboard.press("Enter");
      await naming.waitFor({ state: "hidden" });
      await settled(tab);
      expect(await focusInSplit()).toBe(true);
      expect(await tab.locator(".sq-bar .qname-text").innerText()).toBe("Neue Abfrage");

      // Escape cancels too
      await openNaming();
      await tab.keyboard.press("Escape");
      await naming.waitFor({ state: "hidden" });
      await settled(tab);
      expect(await focusInSplit()).toBe(true);

      // Shift+Tab reaches the name; Enter in it keeps the query under that name
      await openNaming();
      await tab.keyboard.press("Shift+Tab");
      expect(await isFocused(name)).toBe(true);
      await tab.keyboard.press("ControlOrMeta+a");
      await tab.keyboard.type("Umsatz je Monat");
      await tab.keyboard.press("Enter");
      await naming.waitFor({ state: "hidden" });
      await settled(tab);
      expect(await focusInSplit()).toBe(true);
      expect(await tab.locator(".sq-bar .qname-text").innerText()).toBe("Umsatz je Monat");
      expect(new URL(tab.url()).searchParams.get("q")).toBe("9c7e1f20-3a4b-4c5d-8e6f-000000000099");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test("typing a name after an alias offers the fields of its table", async () => {
    for (const view of [wide, phone]) {
      const { context, tab, errors } = await openConsole(view, CONSOLE, async (tab) => {
        await serve(tab);
      });
      try {
        const area = editor(tab);
        await area.click();
        await area.press("ControlOrMeta+End");
        await area.pressSequentially("\nAND r.br");
        const list = tab.getByRole("listbox");
        await list.waitFor();
        expect(await list.getByRole("option").first().innerText()).toContain("brutto");
        // each name with its field type's symbol, and under them whose fields they are and the keys
        expect(await list.getByRole("option").first().locator(".k2-icon").getAttribute("data-name")).toBe("currency-euro");
        const foot = tab.locator('[data-k2-part="CodeField.popup"] .k2-codefield-popfoot');
        expect(await foot.innerText()).toBe("Felder von rechnungen · ↵ einsetzen · Esc schließen");
        expect(await list.getAttribute("aria-describedby")).toBe(await foot.getAttribute("id"));
        await shoot(tab, `sql-complete-${view.name}`);
        await area.press("Enter");
        expect(await area.inputValue()).toEndWith("AND r.brutto");
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 30_000);

  test("a query is saved under a name, deleted and brought back; a run of the history loads without running", async () => {
    const { context, tab, errors } = await openConsole(wide, `${CONSOLE}?draft`, async (tab) => {
      await serve(tab);
    });
    try {
      // a new query is kept from the menu beside "Ausführen", under the name its first comment gives
      await tab.getByRole("button", { name: "Weitere Aktionen", exact: true }).click();
      await tab.getByRole("menuitem", { name: "Merken", exact: true }).click();
      const naming = tab.getByRole("dialog", { name: "Abfrage merken" });
      const name = naming.getByRole("textbox", { name: "Name", exact: true });
      expect(await name.inputValue()).toBe("Offene Rechnungen, älteste zuerst");
      await name.fill("Umsatz je Monat");
      await naming.getByRole("button", { name: "Merken", exact: true }).click();
      await naming.waitFor({ state: "hidden" });
      const saved = tab.locator(".sq-side .h.sv").first();
      expect(await saved.innerText()).toContain("Umsatz je Monat");
      expect(await saved.innerText()).toContain("gerade gemerkt");
      expect(new URL(tab.url()).searchParams.get("q")).toBe("9c7e1f20-3a4b-4c5d-8e6f-000000000099");
      await shoot(tab, "sql-saved-1440");

      await tab.getByRole("button", { name: "Mehr zu Umsatz je Kunde", exact: true }).click();
      await tab.getByRole("menuitem", { name: "Löschen", exact: true }).click();
      await tab.getByText("„Umsatz je Kunde“ gelöscht", { exact: true }).waitFor();
      expect(await tab.locator(".sq-side .h.sv").filter({ hasText: "Umsatz je Kunde" }).count()).toBe(0);

      await tab.locator(".sq-seg").getByText("Verlauf", { exact: true }).click();
      await tab.locator(".sq-side .h").nth(1).click();
      expect(await editor(tab).inputValue()).toStartWith("-- Umsatz je Kunde");
      expect(await tab.getByText("Noch nichts ausgeführt", { exact: true }).count()).toBe(1);
      await shoot(tab, "sql-history-1440");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test("opening another query ends a slow run: its answer never shows, and the new query runs at once", async () => {
    let release = () => {};
    const slow = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls: Call[] = [];
    const { context, tab, errors } = await openConsole(wide, CONSOLE, async (tab) => {
      calls = await serve(tab, slow);
    });
    try {
      await editor(tab).fill("-- langsam\nSELECT * FROM rechnungen");
      await runButton(tab).click();
      await tab.getByRole("button", { name: "Abbrechen", exact: true }).waitFor();
      await tab
        .locator(".sq-seg")
        .getByText(/^Gemerkt/)
        .click();
      const other = tab.locator(".sq-side").getByText("Umsatz je Kunde", { exact: true });
      await other.click();
      await tab.getByRole("alertdialog").getByRole("button", { name: "Abbrechen" }).click();
      expect(await editor(tab).inputValue()).toContain("-- langsam");
      await other.click();
      await tab.getByRole("alertdialog").getByRole("button", { name: "Verwerfen und öffnen" }).click();
      expect(await editor(tab).inputValue()).toStartWith("-- Umsatz je Kunde");
      expect(await tab.getByText("Noch nichts ausgeführt", { exact: true }).count()).toBe(1);
      // Run answers at once, for the query now in the editor
      await runButton(tab).click();
      await tab.locator(".sq-err").waitFor();
      expect(calls.filter((call) => call.method === "POST" && call.path === "").map((call) => (call.body as { sql: string }).sql)).toEqual([
        "-- langsam\nSELECT * FROM rechnungen",
        REVENUE_BY_CUSTOMER,
      ]);
      // the slow answer comes late and changes nothing
      release();
      await settled(tab);
      expect(await tab.locator(".sq-err").count()).toBe(1);
      expect(await tab.getByText("Campus-Café Nord", { exact: true }).count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      release();
      await context.close();
    }
  }, 30_000);

  test("after a saved query is deleted, the next page begins where the list now ends", async () => {
    let calls: Call[] = [];
    const { context, tab, errors } = await openConsole(wide, `${CONSOLE}?worst`, async (tab) => {
      calls = await serve(tab);
    });
    try {
      await tab
        .locator(".sq-seg")
        .getByText(/^Gemerkt/)
        .click();
      await tab.getByRole("button", { name: "Mehr zu Ü", exact: true }).click();
      await tab.getByRole("menuitem", { name: "Löschen", exact: true }).click();
      await tab.getByText("„Ü“ gelöscht", { exact: true }).waitFor();
      await tab.getByRole("button", { name: "Weitere laden" }).click();
      await tab.getByText("Seite zwei").waitFor();
      // two of the first page were read, one is gone: the third in the list is now the second
      expect(calls.filter((call) => call.method === "GET" && call.path === "/saved").map((call) => call.query)).toEqual(["?after=1"]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test("a saved query past the first page opens from the address; its Windows line ends count as one", async () => {
    let calls: Call[] = [];
    const { context, tab, errors } = await openConsole(wide, `${CONSOLE}?jenseits`, async (tab) => {
      calls = await serve(tab);
    });
    try {
      const text = "-- Zahlungen ohne Rechnung\nSELECT z.betrag\nFROM zahlungen AS z\nWHERE ";
      expect(await tab.locator(".sq-bar .qname").innerText()).toBe("Zahlungen ohne Rechnung");
      expect(await editor(tab).inputValue()).toBe(text);
      // a name from the side goes in where the caret stands, at the very end
      await editor(tab).click();
      await editor(tab).press("ControlOrMeta+End");
      await tab.locator(".sq-side .tb-name").filter({ hasText: "Rechnungen" }).first().click();
      expect(await editor(tab).inputValue()).toBe(`${text}rechnungen`);
      await runButton(tab).click();
      await tab.getByText("Campus-Café Nord", { exact: true }).waitFor();
      expect((calls.find((call) => call.method === "POST")?.body as { sql: string }).sql).toBe(`${text}rechnungen`);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test("the worst case keeps its shape: long names wrap or end in …, the page never scrolls sideways", async () => {
    for (const view of [wide, phone]) {
      const { context, tab, errors } = await openConsole(view, `${CONSOLE}?worst`, async (tab) => {
        await serve(tab);
      });
      try {
        await runButton(tab).click();
        // the result's own table: while the run lasts, a placeholder table of the same class stands in its place
        const rows = tab.getByRole("region", { name: "Ergebnis", exact: true }).locator("tbody tr");
        await rows.nth(1).waitFor();
        const sideways = await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(sideways).toBe(0);
        const cell = await rows.nth(1).locator("td").nth(2).boundingBox();
        expect(cell?.width).toBeLessThanOrEqual(481);
        await shoot(tab, `sql-worst-${view.name}`);
        if (view === wide) {
          await tab
            .locator(".sq-seg")
            .getByText(/^Gemerkt/)
            .click();
          await shoot(tab, "sql-worst-saved-1440");
          // a list longer than one page ends in "load more", which appends the next page
          await tab.getByRole("button", { name: "Weitere laden" }).click();
          await tab.getByText("Seite zwei").waitFor();
          expect(await tab.getByRole("button", { name: "Weitere laden" }).count()).toBe(0);
        }
        expect(await axeViolations(tab)).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 30_000);

  test("on the phone the side opens from the bar's menu as a sheet", async () => {
    const { context, tab, errors } = await openConsole(phone, CONSOLE, async (tab) => {
      await serve(tab);
    });
    try {
      await tab.getByRole("button", { name: "SQL-Konsole", exact: true }).click();
      await tab.getByRole("menuitem", { name: "Gemerkt", exact: true }).click();
      const sheet = tab.getByRole("dialog", { name: "Gemerkt" });
      await sheet.waitFor();
      expect(await sheet.getByText("Ersatzteile unter Mindestbestand", { exact: true }).count()).toBe(1);
      // the sheet's own line says who sees the list; its end does not say it again
      expect(await sheet.getByText("Nur für dich", { exact: true }).count()).toBe(1);
      await shoot(tab, "sql-saved-390");
      await sheet.getByText("Umsatz je Kunde", { exact: true }).click();
      expect(await editor(tab).inputValue()).toStartWith("-- Umsatz je Kunde");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);
});
