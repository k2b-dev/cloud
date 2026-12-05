import type { Actor, GridsBase, Row } from "../../engine/base";
import { GridsDbError } from "../../engine/store";
import type { BaseTemplate } from "./model";
import { projectsTemplate } from "./projekte";
import { invoicesTemplate } from "./rechnungen";
import { appointmentsTemplate } from "./termine";

export { type TemplateId, type TemplateSummary, templateSummaries } from "./summaries";

export const baseTemplate = (id: string, locale: string): BaseTemplate | undefined =>
  id === "rechnungen"
    ? invoicesTemplate(locale)
    : id === "projekte"
      ? projectsTemplate(locale)
      : id === "termine"
        ? appointmentsTemplate(locale)
        : undefined;

/** Ordinary engine writes enforce formulas, references, rules and creator audit stamps on the private base. */
export async function installTemplate(base: GridsBase, actor: Actor, template: BaseTemplate, examples: boolean) {
  await base.writeOwn(actor, [
    ...template.displays.map(({ table, value }) => ({ kind: "display.set" as const, table, value })),
    ...template.views.map(({ table, name, kind, config }) => ({ kind: "view.create" as const, table, name, viewKind: kind, config })),
  ]);
  if (!examples) return;
  const ids = new Map<string, { table: string; id: number }>();
  for (const example of template.examples) {
    const table = base.schema.tables.find((t) => t.name === example.table);
    if (!table || ids.has(example.key)) throw new GridsDbError("invalid template example key or table", "schema");
    const values: Row = {};
    for (const [field, value] of Object.entries(example.values)) {
      if (value !== null && typeof value === "object" && !Array.isArray(value)) {
        const target = ids.get(value.record);
        const reference = table.fields.find((f) => f.name === field);
        if (!target || reference?.type !== "reference" || reference.table !== target.table)
          throw new GridsDbError("template reference must name an earlier example of its target table", "schema");
        values[field] = target.id;
      } else values[field] = value;
    }
    ids.set(example.key, { table: example.table, id: await base.insert(actor, example.table, values) });
  }
}
