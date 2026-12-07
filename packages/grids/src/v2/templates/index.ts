import { dates } from "@k2b/stdlib";
import type { Actor, GridsBase, Row } from "../../engine/base";
import { FILE_CHUNK } from "../../engine/files";
import { GridsDbError } from "../../engine/store";
import { dayOf } from "../../frontend/v2/calendar/calendar-model";
import { dayStart, momentOf, shiftDay, weekOf } from "../../frontend/v2/views/week";
import { receiptsTemplate } from "./belege";
import { crmTemplate } from "./crm";
import { inventoryTemplate } from "./inventar";
import type { BaseTemplate } from "./model";
import { projectsTemplate } from "./projekte";
import { invoicesTemplate } from "./rechnungen";
import { appointmentsTemplate } from "./termine";

export { type TemplateId, type TemplateSummary, templateSummaries } from "./summaries";

export const baseTemplate = (id: string, locale: string, timeZone: string): BaseTemplate | undefined =>
  id === "rechnungen"
    ? invoicesTemplate(locale)
    : id === "projekte"
      ? projectsTemplate(locale)
      : id === "belege"
        ? receiptsTemplate(locale)
        : id === "inventar"
          ? inventoryTemplate(locale)
          : id === "crm"
            ? crmTemplate(locale)
            : id === "termine"
              ? appointmentsTemplate(locale, timeZone)
              : undefined;

/** Ordinary engine writes enforce formulas, references, rules and creator audit stamps on the private base. */
export async function installTemplate(
  base: GridsBase,
  actor: Actor,
  template: BaseTemplate,
  examples: boolean,
  creation?: { now: string; timeZone: string },
) {
  const fileKeys = new Set<string>();
  for (const file of template.exampleFiles ?? []) {
    if (fileKeys.has(file.key)) throw new GridsDbError("duplicate template file key", "schema");
    fileKeys.add(file.key);
  }
  for (const example of template.examples)
    for (const [field, value] of Object.entries(example.values))
      if (value !== null && typeof value === "object" && !Array.isArray(value) && "file" in value) {
        const table = template.schema.tables.find((table) => table.name === example.table);
        if (!fileKeys.has(value.file) || table?.fields.find((entry) => entry.name === field)?.type !== "file")
          throw new GridsDbError("template file must name an example file for a file field", "schema");
      }
  await base.writeOwn(actor, [
    ...(template.code ? [{ kind: "template.code.set" as const, table: template.schema.tables[0]!.name, value: template.code }] : []),
    ...template.displays.map(({ table, value }) => ({ kind: "display.set" as const, table, value })),
    ...template.views.map(({ table, name, kind, config }) => ({ kind: "view.create" as const, table, name, viewKind: kind, config })),
  ]);
  if (!examples) return;
  const files = new Map<string, string>();
  for (const file of template.exampleFiles ?? []) {
    const sha256 = new Bun.CryptoHasher("sha256").update(file.bytes).digest("hex");
    const chunks = Math.max(1, Math.ceil(file.bytes.byteLength / FILE_CHUNK));
    for (let n = 0; n < chunks; n++)
      await base.stageFileChunk(actor, {
        sha256,
        n,
        bytes: file.bytes.subarray(n * FILE_CHUNK, (n + 1) * FILE_CHUNK),
        maxBytes: file.bytes.byteLength,
      });
    const upload = await base.readFileUpload(sha256);
    if (!upload) throw new GridsDbError("template file upload is missing", "file");
    await base.publishFile(actor, { sha256, uploadId: upload.uploadId, type: file.type, size: file.bytes.byteLength, chunks });
    files.set(file.key, `file:${sha256}:${file.name}`);
  }
  const ids = new Map<string, { table: string; id: number }>();
  for (const example of template.examples) {
    const table = base.schema.tables.find((t) => t.name === example.table);
    if (!table || ids.has(example.key)) throw new GridsDbError("invalid template example key or table", "schema");
    const values: Row = {};
    for (const [field, value] of Object.entries(example.values)) {
      if (value !== null && typeof value === "object" && !Array.isArray(value)) {
        if ("day" in value) {
          if (!creation) throw new GridsDbError("template week dates need the creation instant and time zone", "schema");
          const day = shiftDay(weekOf(dayOf(creation.now, creation.timeZone)).start, value.day);
          // Resolve each day separately and set wall-clock time, also when DST changes at midnight.
          const localDay = dayOf(dayStart(day, creation.timeZone), creation.timeZone);
          values[field] = momentOf(new Date(dates.zonedDateTimeToInstant(`${localDay}T${value.time}`, creation.timeZone)));
          continue;
        }
        if ("file" in value) {
          values[field] = files.get(value.file)!;
          continue;
        }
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
