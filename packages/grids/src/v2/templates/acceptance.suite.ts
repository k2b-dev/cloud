import { describe, expect, spyOn, test } from "bun:test";
import { type Actor, GridsBase, importBase } from "../../engine/base";
import { frozenClock } from "../../engine/engine.test-fixture";
import { tablePage } from "../../engine/page";
import type { Host } from "../../engine/store";
import { pageQueryOf } from "../../frontend/v2/table/query";
import { canonical, displayIssue, listTable } from "../../frontend/v2/views/view-model";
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
          const template = baseTemplate(id, locale)!;
          const started = performance.now();
          const base = await GridsBase.create(host, name(), template.schema, frozenClock());
          const writes = spyOn(base.store, "transaction");
          const reads = spyOn(base.store, "query");
          await installTemplate(base, actor, template, examples);
          expect(writes).toHaveBeenCalledTimes(1 + (examples ? template.examples.length : 0));
          expect(reads).not.toHaveBeenCalled();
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
            const query = canonical(table, view.config.query);
            expect(query.issues).toEqual([]);
            const queries = spyOn(base.store, "query");
            await tablePage(base, table.name, pageQueryOf(listTable(table), query.state));
            expect(queries).toHaveBeenCalledTimes(1);
            queries.mockRestore();
          }
          const audit = await base.store.query("SELECT actor, op FROM grids_audit ORDER BY id");
          expect(audit).toHaveLength(examples ? template.examples.length : 0);
          expect(audit.every((r) => r.actor === actor.id && r.op === "insert")).toBe(true);
          const imported = await importBase(host, name(), await base.store.exportFile(), frozenClock(), { bytes: 16 * 1024 * 1024 });
          expect(imported.schema).toEqual(base.schema);
          expect(await imported.store.query("SELECT table_name, name, kind, config FROM grids_views ORDER BY id")).toEqual(views);
          expect(await imported.store.query("SELECT key, value FROM grids_meta WHERE key LIKE ? ORDER BY key", ["display:%"])).toEqual(
            await base.store.query("SELECT key, value FROM grids_meta WHERE key LIKE ? ORDER BY key", ["display:%"]),
          );
          expect(await imported.store.query("SELECT actor, op FROM grids_audit ORDER BY id")).toEqual(audit);
          for (const table of template.schema.tables)
            expect((await tablePage(imported, table.name, {})).rows).toEqual((await tablePage(base, table.name, {})).rows);
        }, 30_000);

    test("ordinary writes enforce every declared rule", async () => {
      const template = baseTemplate(id, "de")!;
      const base = await GridsBase.create(host, name(), template.schema, frozenClock());
      await installTemplate(base, actor, template, true);
      await rules(base, actor);
    });
  });
}
