import { describe, expect, spyOn, test } from "bun:test";
import { type Actor, GridsBase, importBase } from "../../engine/base";
import { frozenClock } from "../../engine/engine.test-fixture";
import { FILE_CHUNK } from "../../engine/files";
import { PAGE_MAX, tablePage } from "../../engine/page";
import type { Host } from "../../engine/store";
import { pageQueryOf } from "../../frontend/v2/table/query";
import { boardOf, COLUMN_CARDS } from "../../frontend/v2/views/board";
import { canonical, displayIssue, displayOf, listTable } from "../../frontend/v2/views/view-model";
import { entryOf } from "../../frontend/v2/views/view-records";
import { weekOf, weekWindow } from "../../frontend/v2/views/week";
import { baseTemplate, installTemplate } from ".";
import type { TemplateId } from "./summaries";

/** Every template crosses the same installation, saved-view and portable-file boundaries. */
export function templateAcceptance(host: Host, id: TemplateId, rules: (base: GridsBase, actor: Actor) => Promise<void>) {
  describe(`${id} template on ${host.kind}`, () => {
    const actor = { id: "account:template-creator" };
    let serial = 0;
    const name = () => `tpl_${id}_${++serial}`;
    for (const locale of ["de", "en"])
      for (const examples of [false, true])
        test(`installs ${locale}, examples=${examples}, reads every view in one query and round-trips`, async () => {
          const template = baseTemplate(id, locale, "UTC")!;
          const started = performance.now();
          const clock = frozenClock();
          const now = clock();
          const base = await GridsBase.create(host, name(), template.schema, clock);
          const writes = spyOn(base.store, "transaction");
          const reads = spyOn(base.store, "query");
          await installTemplate(base, actor, template, examples, { now, timeZone: "Europe/Berlin" });
          const files = examples ? (template.exampleFiles ?? []) : [];
          const fileWrites = files.reduce((total, file) => total + Math.max(1, Math.ceil(file.bytes.byteLength / FILE_CHUNK)) + 1, 0);
          expect(writes).toHaveBeenCalledTimes(1 + (examples ? template.examples.length : 0) + fileWrites);
          expect(reads).toHaveBeenCalledTimes(files.length);
          writes.mockRestore();
          reads.mockRestore();
          console.info(`${id} ${host.kind}, ${locale}, examples=${examples}: ${Math.round(performance.now() - started)} ms`);
          expect(base.schema).toEqual(template.schema);
          for (const table of template.schema.tables) {
            const records = (await tablePage(base, table.name, {})).rows;
            expect(records).toHaveLength(examples ? template.examples.filter((r) => r.table === table.name).length : 0);
            expect(records.every((r) => r.created_by === actor.id && r.updated_by === actor.id)).toBe(true);
          }
          const views = await base.store.query("SELECT table_name, name, kind, config FROM grids_views ORDER BY id");
          if (template.code) {
            expect(await base.store.query("SELECT value FROM grids_meta WHERE key='template_code'")).toEqual([
              { value: JSON.stringify(template.code) },
            ]);
          }
          expect(views).toEqual(
            template.views.map((v) => ({ table_name: v.table, name: v.name, kind: v.kind, config: JSON.stringify(v.config) })),
          );
          for (const display of template.displays) {
            const table = template.schema.tables.find((t) => t.name === display.table)!;
            expect(displayIssue(table, display.value)).toBeNull();
            expect(await base.store.query("SELECT value FROM grids_meta WHERE key = ?", [`display:${display.table}`])).toEqual([
              { value: JSON.stringify(display.value) },
            ]);
          }
          for (const view of template.views) {
            const table = template.schema.tables.find((t) => t.name === view.table)!;
            const display = displayOf(table, template.displays.find((entry) => entry.table === view.table)?.value);
            const saved = canonical(table, view.config.query);
            expect(saved.issues).toEqual([]);
            const listed = pageQueryOf(listTable(table), saved.state);
            const records = (await tablePage(base, table.name, {})).rows;
            const context = { baseId: "template", table, display, locale, titles: {}, people: {} };
            const queries = spyOn(base.store, "query");
            if (view.kind === "tiles" && listed.group) {
              expect(table.fields.find((field) => field.name === listed.group)?.type).toBe("select");
              const query = { ...listed, group: listed.group, perGroup: COLUMN_CARDS, limit: PAGE_MAX };
              const page = await tablePage(base, table.name, query);
              const board = boardOf(page, { ...context, titles: page.titles }, query, { without: (field) => field, year: 2026 });
              expect(board.columns.reduce((count, column) => count + column.count, 0)).toBe(records.length);
              for (const column of board.columns) {
                const own = records.filter((row) => (row[query.group] ?? null) === column.key);
                expect(column.count).toBe(own.length);
                expect(column.cards).toHaveLength(Math.min(COLUMN_CARDS, own.length));
                if (display.tiles.sum) expect(column.sum).toBe(own.reduce((sum, row) => sum + Number(row[display.tiles.sum!] ?? 0), 0));
              }
            } else if (view.kind === "calendar") {
              const start = display.calendar.start!;
              expect(table.fields.find((field) => field.name === start)?.type).toBe("date");
              const first = records.find((row) => typeof row[start] === "string")?.[start];
              const week = weekOf(typeof first === "string" ? first.slice(0, 10) : "2026-12-07");
              const window = weekWindow(table, start, week, "UTC");
              // Same window and sort as page.tsx; calendars have no grouping.
              const page = await tablePage(base, table.name, {
                ...listed,
                group: undefined,
                window,
                sort: { field: start, direction: "asc" },
                limit: 500,
              });
              const expected = records.filter(
                (row) => typeof row[start] === "string" && row[start] >= window.from && row[start] < window.until,
              );
              expect(page.rows).toHaveLength(expected.length);
              expect(page.rows.flatMap((row) => entryOf(row, { ...context, titles: page.titles }) ?? [])).toHaveLength(expected.length);
            } else {
              // Ungrouped tiles use page.tsx's 48-card page; tables keep their saved query.
              await tablePage(base, table.name, view.kind === "tiles" ? { ...listed, group: undefined, limit: 48 } : listed);
            }
            expect(queries).toHaveBeenCalledTimes(1);
            queries.mockRestore();
          }
          const audit = await base.store.query("SELECT actor, op FROM grids_audit ORDER BY id");
          expect(audit).toHaveLength(examples ? template.examples.length : 0);
          expect(audit.every((r) => r.actor === actor.id && r.op === "insert")).toBe(true);
          const imported = await importBase(host, name(), await base.store.exportFile(), frozenClock(), { bytes: 16 * 1024 * 1024 });
          expect(imported.schema).toEqual(base.schema);
          if (template.code)
            expect(await imported.store.query("SELECT value FROM grids_meta WHERE key='template_code'")).toEqual([
              { value: JSON.stringify(template.code) },
            ]);
          expect(await imported.store.query("SELECT table_name, name, kind, config FROM grids_views ORDER BY id")).toEqual(views);
          expect(await imported.store.query("SELECT key, value FROM grids_meta WHERE key LIKE ? ORDER BY key", ["display:%"])).toEqual(
            await base.store.query("SELECT key, value FROM grids_meta WHERE key LIKE ? ORDER BY key", ["display:%"]),
          );
          expect(await imported.store.query("SELECT actor, op FROM grids_audit ORDER BY id")).toEqual(audit);
          for (const table of template.schema.tables)
            expect((await tablePage(imported, table.name, {})).rows).toEqual((await tablePage(base, table.name, {})).rows);
          const fileHeaders = await base.store.query("SELECT * FROM grids_files ORDER BY sha256");
          expect(fileHeaders).toHaveLength(files.length);
          expect(fileHeaders.every((file) => file.created_by === actor.id)).toBe(true);
          expect(await imported.store.query("SELECT * FROM grids_files ORDER BY sha256")).toEqual(fileHeaders);
          expect(await imported.store.query("SELECT sha256, n, hex(data) AS bytes FROM grids_file_chunks ORDER BY sha256, n")).toEqual(
            await base.store.query("SELECT sha256, n, hex(data) AS bytes FROM grids_file_chunks ORDER BY sha256, n"),
          );
        }, 30_000);

    test("ordinary writes enforce every declared rule", async () => {
      const template = baseTemplate(id, "de", "UTC")!;
      const clock = frozenClock();
      const now = clock();
      const base = await GridsBase.create(host, name(), template.schema, clock);
      await installTemplate(base, actor, template, true, { now, timeZone: "Europe/Berlin" });
      await rules(base, actor);
    });
  });
}
