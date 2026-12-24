import { afterAll, beforeAll, expect, test } from "bun:test";
import { launchHookMs } from "../../../../../../../packages/ui/test/browser";
import { GridsBase } from "../../engine/base";
import { MemoryHost } from "../../engine/memory-store";
import { tablePage } from "../../engine/page";
import {
  axeViolations,
  expectClean,
  FIXTURE_NOW,
  open,
  phone,
  shoot,
  start,
  stop,
  wide,
} from "../../frontend/v2/_harness/lane-b.browser-page";
import type { Base } from "../../frontend/v2/model";
import { viewTable } from "../../frontend/v2/record-values";
import { pageQueryOf, tableQuery } from "../../frontend/v2/table/query";
import type { TableScreenProps } from "../../frontend/v2/table/TableScreen";
import type { ViewScreenProps } from "../../frontend/v2/views/ViewScreen";
import { displayOf } from "../../frontend/v2/views/view-model";
import { entryOf } from "../../frontend/v2/views/view-records";
import { weekOf, weekWindow } from "../../frontend/v2/views/week";
import { installTemplate } from ".";
import { appointmentsTemplate } from "./termine";
import { appointmentTexts } from "./termine-texts";

beforeAll(() => start(process.env.GRIDS_V2_SHOTS), launchHookMs);
afterAll(stop);

for (const viewport of [wide, phone])
  for (const kind of ["calendar", "table"] as const)
    test(`the installed appointment ${kind} shows purposes, resources and times (${viewport.name})`, async () => {
      const template = appointmentsTemplate("de", "Europe/Berlin");
      const engine = await GridsBase.create(new MemoryHost(), "termine", template.schema, () => FIXTURE_NOW);
      await installTemplate(engine, { id: "account:template-creator" }, template, true, { now: FIXTURE_NOW, timeZone: "Europe/Berlin" });
      const table = engine.table("buchungen");
      const shown = viewTable(table, engine.schema.tables, 1, true);
      const displayRows = await engine.store.query("SELECT value FROM grids_meta WHERE key = ?", ["display:buchungen"]);
      const display = displayOf(table, JSON.parse(String(displayRows[0]!.value)));
      const views = template.views.map(({ name, kind }, index) => ({ id: String(index + 1), name, kind, count: 10 }));
      const base: Base = {
        id: "termine",
        name: "Terminplanung",
        icon: template.sign.icon,
        color: "#0891b2",
        groups: [
          {
            label: "",
            places: template.schema.tables.map((table) => ({
              id: table.name,
              name: table.label,
              icon: "table",
              count: table.name === "buchungen" ? 10 : 4,
            })),
          },
        ],
      };
      const view = views.find((view) => view.kind === kind)!;
      const week = weekOf(FIXTURE_NOW.slice(0, 10)).start;
      const saved = await engine.store.query("SELECT config FROM grids_views WHERE id = ?", [Number(view.id)]);
      const query = JSON.parse(String(saved[0]!.config)).query ?? "";
      const state = tableQuery(base.id, shown, "de").parse(query).state;
      const page = await tablePage(
        engine,
        table.name,
        kind === "calendar"
          ? { window: weekWindow(table, "beginn", weekOf(week), "Europe/Berlin"), sort: { field: "beginn", direction: "asc" } }
          : pageQueryOf(shown, state),
      );
      const bases = [{ id: base.id, name: base.name }];
      const calendar: ViewScreenProps = {
        base,
        bases,
        table,
        shown,
        display,
        views,
        view: view.id,
        viewQuery: "",
        query: "",
        kind: "calendar",
        writable: true,
        calendar: {
          week,
          now: FIXTURE_NOW,
          timeZone: "Europe/Berlin",
          entries: page.rows.flatMap(
            (row) => entryOf(row, { baseId: base.id, table, display, locale: "de", titles: page.titles, people: {} }) ?? [],
          ),
        },
      };
      const list: TableScreenProps = {
        base,
        bases,
        table: shown,
        state: { ...state, view: view.id },
        page: { ...page, people: {} },
        today: week,
        timeZone: "Europe/Berlin",
        views: { tabs: views, open: view.id, query: "", calendar: true },
      };
      const { context, tab, errors } = await open(viewport, `/app/grids/termine/buchungen/view-template?kind=${kind}`, (tab) =>
        tab.route("**/__grids-template**", (route) =>
          route.fulfill({ json: kind === "calendar" ? { kind, props: calendar } : { kind, props: list } }),
        ),
      );
      try {
        const records =
          kind === "table"
            ? tab.locator(
                ".k2-table:visible tbody tr[data-virtual-index]:not([data-group],[aria-hidden=true]), .k2-table-phone:visible .k2-row",
              )
            : viewport === wide
              ? tab.locator(".gc-week a[href^='/app/grids/termine/buchungen/']")
              : tab.locator(".gc-agenda .gc-row");
        await records.first().waitFor();
        expect(await records.count()).toBe(10);
        const text = (await records.allInnerTexts()).join(" ");
        expect(text).toContain(appointmentTexts("de").examplePurpose1);
        expect(text).toContain(appointmentTexts("de").exampleResource1);
        if (kind === "calendar" && viewport === wide) {
          const first = await tab.locator('[data-calendar-entry="1"]').boundingBox();
          const concurrent = await tab.locator('[data-calendar-entry="9"]').boundingBox();
          const other = await tab.locator('[data-calendar-entry="10"]').boundingBox();
          expect(first).not.toBeNull();
          expect(concurrent).not.toBeNull();
          expect(other).not.toBeNull();
          expect(Math.abs(concurrent!.y - first!.y)).toBeLessThan(1);
          expect(Math.abs(other!.y - concurrent!.y)).toBeLessThan(1);
          expect((await tab.getByRole("group", { name: "Farben" }).innerText()).replace(/\s+/g, " ")).toBe(
            "Besprechung Workshop Wartung Extern",
          );
          const colors = await tab
            .locator(".gc-week [data-calendar-entry]")
            .evaluateAll((bands) => [
              ...new Set(bands.map((band) => getComputedStyle(band).getPropertyValue("--k2b-calendar-accent").trim())),
            ]);
          expect(colors).toHaveLength(4);
        } else expect(text).toContain("09:00");
        if (kind === "table") {
          expect(await records.first().innerText()).toContain(appointmentTexts("de").examplePurpose1);
          expect(await records.nth(1).innerText()).toContain(appointmentTexts("de").examplePurpose2);
          expect(state.sort).toEqual({ field: "beginn", direction: "asc" });
          // every column has room, also the last one after the kind
          if (viewport === wide)
            for (const name of [/^Art/, "Person"]) await tab.getByRole("columnheader", { name, exact: true }).waitFor();
        }
        expect(await tab.getByRole("link", { name: view.name }).getAttribute("aria-current")).toBeTruthy();
        await expectClean(tab);
        expect(await axeViolations(tab, "[data-k2-workspace]")).toEqual([]);
        expect(errors).toEqual([]);
        await shoot(tab, `termine-${kind}-light-${viewport.name}`);
      } finally {
        await context.close();
      }
    }, 90_000);
