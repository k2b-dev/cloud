import { afterAll, beforeAll, expect, test } from "bun:test";
import { launchHookMs } from "../../../../ui/test/browser";
import { GridsBase } from "../../engine/base";
import { frozenClock } from "../../engine/engine.test-fixture";
import { MemoryHost } from "../../engine/memory-store";
import { tablePage } from "../../engine/page";
import { axeViolations, expectClean, open, phone, shoot, start, stop, wide } from "../../frontend/v2/_harness/lane-b.browser-page";
import type { Base } from "../../frontend/v2/model";
import { viewTable } from "../../frontend/v2/record-values";
import { tableQuery } from "../../frontend/v2/table/query";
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
      const template = appointmentsTemplate("de");
      const engine = await GridsBase.create(new MemoryHost(), "termine", template.schema, frozenClock());
      await installTemplate(engine, { id: "account:template-creator" }, template, true);
      const table = engine.table("buchungen");
      const shown = viewTable(table, engine.schema.tables, 1, true);
      const displayRows = await engine.store.query("SELECT value FROM grids_meta WHERE key = ?", ["display:buchungen"]);
      const display = displayOf(table, JSON.parse(String(displayRows[0]!.value)));
      const views = template.views.map(({ name, kind }, index) => ({ id: String(index + 1), name, kind, count: 4 }));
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
              count: table.name === "buchungen" ? 4 : 2,
            })),
          },
        ],
        pages: [],
      };
      const view = views.find((view) => view.kind === kind)!;
      const week = "2026-12-07";
      const page = await tablePage(
        engine,
        table.name,
        kind === "calendar"
          ? { window: weekWindow(table, "beginn", weekOf(week), "Europe/Berlin"), sort: { field: "beginn", direction: "asc" } }
          : {},
      );
      const calendar: ViewScreenProps = {
        base,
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
          now: "2026-12-07T09:18:00.000Z",
          timeZone: "Europe/Berlin",
          entries: page.rows.flatMap(
            (row) => entryOf(row, { baseId: base.id, table, display, locale: "de", titles: page.titles, people: {} }) ?? [],
          ),
        },
      };
      const list: TableScreenProps = {
        base,
        table: shown,
        state: { ...tableQuery(base.id, shown, "de", page.titles).parse("").state, view: view.id },
        page: { ...page, people: {} },
        today: week,
        timeZone: "Europe/Berlin",
        views: { tabs: views, open: view.id, query: "", calendar: true },
      };
      const { context, tab, errors } = await open(viewport, `/app/grids/v2/termine/buchungen/view-template?kind=${kind}`, (tab) =>
        tab.route("**/__grids-template**", (route) =>
          route.fulfill({ json: kind === "calendar" ? { kind, props: calendar } : { kind, props: list } }),
        ),
      );
      try {
        const records =
          kind === "table"
            ? tab.locator("tbody tr:not(.gv-grp, .gv-more)")
            : viewport === wide
              ? tab.locator(".gc-week a[href^='/app/grids/v2/termine/buchungen/']")
              : tab.locator(".gc-agenda .gc-row");
        await records.first().waitFor();
        expect(await records.count()).toBe(4);
        const text = (await records.allInnerTexts()).join(" ");
        expect(text).toContain(appointmentTexts("de").examplePurpose1);
        expect(text).toContain(appointmentTexts("de").exampleResource1);
        if (kind === "calendar" && viewport === wide) {
          const first = await tab.locator('[data-calendar-entry="1"]').boundingBox();
          const adjacent = await tab.locator('[data-calendar-entry="2"]').boundingBox();
          const concurrent = await tab.locator('[data-calendar-entry="3"]').boundingBox();
          expect(first).not.toBeNull();
          expect(adjacent).not.toBeNull();
          expect(concurrent).not.toBeNull();
          expect(Math.abs(adjacent!.y - first!.y - first!.height - 2)).toBeLessThan(3);
          expect(Math.abs(concurrent!.y - first!.y)).toBeLessThan(1);
        } else expect(text).toContain("10:00");
        expect(await tab.getByRole("link", { name: view.name }).getAttribute("aria-current")).toBeTruthy();
        await expectClean(tab);
        expect(await axeViolations(tab, "[data-k2-workspace]")).toEqual([]);
        expect(errors).toEqual([]);
        await shoot(tab, `termine-${kind}-light-${viewport.name}`);
      } finally {
        await context.close();
      }
    }, 90_000);
