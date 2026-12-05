import { expect, test } from "bun:test";
import { icons } from "@k2b/cloud/shared";
import { MemoryHost } from "../../engine/memory-store";
import { baseTemplate } from ".";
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
});
