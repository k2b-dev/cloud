import { expect, spyOn, test } from "bun:test";
import { icons } from "@k2b/cloud/shared";
import { GridsBase } from "../../engine/base";
import { frozenClock } from "../../engine/engine.test-fixture";
import { FILE_CHUNK } from "../../engine/files";
import { MemoryHost } from "../../engine/memory-store";
import { baseTemplate, installTemplate } from ".";
import { receiptsTemplate } from "./belege";
import { AVAILABLE_TEMPLATE_IDS, templateSummaries } from "./summaries";
import { templatesSuite } from "./templates.suite";

templatesSuite(new MemoryHost());

test("appointment examples fill a working week with at most two concurrent bookings", () => {
  const template = baseTemplate("termine", "de")!;
  expect(template.examples.filter((example) => example.table === "ressourcen")).toHaveLength(4);
  const bookings = template.examples
    .filter((example) => example.table === "buchungen")
    .map(({ values }) => {
      if (typeof values.beginn !== "string" || typeof values.ende !== "string") throw new Error("Example booking needs times");
      return { start: values.beginn, end: values.ende, kind: values.art };
    });
  expect(bookings).toHaveLength(10);
  expect([...new Set(bookings.map((booking) => booking.start.slice(0, 10)))]).toEqual([
    "2026-11-30",
    "2026-12-01",
    "2026-12-02",
    "2026-12-03",
    "2026-12-04",
  ]);
  expect(new Set(bookings.map((booking) => booking.kind)).size).toBe(4);
  for (const booking of bookings) {
    expect(booking.end.slice(0, 10)).toBe(booking.start.slice(0, 10));
    // The fixed example week is UTC+1 in Europe/Berlin: 07:00–16:00 UTC is 08:00–17:00 local.
    expect(booking.start.slice(11) >= "07:00:00Z").toBe(true);
    expect(booking.end.slice(11) <= "16:00:00Z").toBe(true);
    expect(bookings.filter((other) => other.start <= booking.start && other.end > booking.start).length).toBeLessThanOrEqual(2);
  }
});

test("the template picker bundles for browsers without the installation engine or example records", async () => {
  const bundle = await Bun.build({ entrypoints: [import.meta.dir + "/summaries.ts"], target: "browser" });
  expect(bundle.success).toBe(true);
  const text = await bundle.outputs[0]!.text();
  expect(text).not.toContain("Küche Lindqvist");
  expect(text).not.toContain("class GridsBase");
  expect(templateSummaries("de-AT")[0]?.title).toBe("Rechnungen");
  expect(templateSummaries("en")[0]?.title).toBe("Invoices");
  expect(templateSummaries("fr")[0]?.title).toBe("Invoices");
  expect(templateSummaries("de").map((s) => s.id)).toEqual([...AVAILABLE_TEMPLATE_IDS]);
  for (const locale of ["de", "en"])
    for (const summary of templateSummaries(locale)) {
      const template = baseTemplate(summary.id, locale)!;
      expect(summary.tables).toEqual(template.schema.tables.map((t) => t.label));
      expect(summary.views).toEqual(template.views.map(({ name, kind }) => ({ name, kind })));
      expect(summary.examples).toEqual(
        template.schema.tables.map((t) => ({ table: t.label, count: template.examples.filter((r) => r.table === t.name).length })),
      );
      expect(summary.examples.every((t) => t.count <= 100)).toBe(true);
      expect(summary.sign).toEqual(template.sign);
      expect(icons.ICON_OPTIONS.some((option) => option.id === `ti ti-${summary.sign.icon}`)).toBe(true);
      const ruleCount = template.schema.tables.reduce(
        (count, table) =>
          count +
          table.fields.filter((field) => field.type === "text" && field.unique).length +
          Object.entries(table.rules).reduce(
            (total, [key, value]) =>
              total +
              (["checks", "unique", "noOverlap"].includes(key) && Array.isArray(value)
                ? value.length
                : key === "finalise" || key === "reversal"
                  ? 1
                  : 0),
            0,
          ),
        0,
      );
      expect(summary.rules).toHaveLength(ruleCount);
      for (const table of template.schema.tables)
        for (const rule of [...(table.rules.checks ?? []), ...(table.rules.unique ?? []), ...(table.rules.noOverlap ?? [])])
          expect(summary.rules).toContain(rule.message);
    }
  expect(baseTemplate("unknown-template", "de")).toBeUndefined();
  expect(templateSummaries("en").find((summary) => summary.id === "belege")?.sign.icon).toBe("paperclip");
});

test("example attachments are optional and cannot be assigned to an ordinary field", async () => {
  const host = new MemoryHost();
  const actor = { id: "account:template-creator" };
  const template = baseTemplate("rechnungen", "en")!;
  template.exampleFiles = receiptsTemplate("en").exampleFiles;
  template.examples = template.examples.map((row) =>
    row.table === "rechnungen" ? { ...row, values: { ...row.values, pdf: { file: "receipt" } } } : row,
  );
  for (const examples of [false, true]) {
    const base = await GridsBase.create(host, `attachments_${examples}`, template.schema, frozenClock());
    await installTemplate(base, actor, template, examples);
    expect(await base.store.query("SELECT count(*) AS n FROM grids_files")).toEqual([{ n: examples ? 1 : 0 }]);
    if (examples) expect((await base.get("rechnungen", 1))?.pdf).toMatch(/^file:[a-f0-9]{64}:example-receipt\.pdf$/);
  }
  const bad = await GridsBase.create(host, "attachments_bad_field", template.schema, frozenClock());
  template.examples = template.examples.map((row) =>
    row.table === "rechnungen" ? { ...row, values: { ...row.values, bestellnummer: { file: "receipt" } } } : row,
  );
  const writes = spyOn(bad.store, "transaction");
  await expect(installTemplate(bad, actor, template, true)).rejects.toMatchObject({ code: "schema" });
  expect(writes).not.toHaveBeenCalled();
  writes.mockRestore();
});

for (const invalid of ["unknown", "duplicate"] as const)
  for (const examples of [false, true])
    test(`rejects ${invalid} example file keys before any writes, examples=${examples}`, async () => {
      const template = receiptsTemplate("en");
      if (invalid === "duplicate") template.exampleFiles = [...template.exampleFiles!, template.exampleFiles![0]!];
      else template.examples[0]!.values.datei = { file: "unknown" };
      const base = await GridsBase.create(new MemoryHost(), `invalid_${invalid}_${examples}`, template.schema, frozenClock());
      const writes = spyOn(base.store, "transaction");
      await expect(installTemplate(base, { id: "account:template-creator" }, template, examples)).rejects.toMatchObject({ code: "schema" });
      expect(writes).not.toHaveBeenCalled();
      writes.mockRestore();
    });

test("the receipt example PDF fits in one upload chunk", () => {
  const files = receiptsTemplate("en").exampleFiles!;
  expect(files).toHaveLength(1);
  expect(files[0]!.bytes.byteLength).toBeGreaterThan(0);
  expect(files[0]!.bytes.byteLength).toBeLessThanOrEqual(FILE_CHUNK);
});
