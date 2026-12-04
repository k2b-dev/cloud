import { expect, test } from "bun:test";
import { MemoryHost } from "../../engine/memory-store";
import { baseTemplate } from ".";
import { templateSummaries } from "./summaries";
import { templatesSuite } from "./templates.suite";

templatesSuite(new MemoryHost());

test("the template picker bundles for browsers without the installation engine or example records", async () => {
  const bundle = await Bun.build({ entrypoints: [import.meta.dir + "/summaries.ts"], target: "browser" });
  expect(bundle.success).toBe(true);
  const text = await bundle.outputs[0]!.text();
  expect(text).not.toContain("Küche Lindqvist");
  expect(text).not.toContain("class GridsBase");
  expect(templateSummaries("de-AT")[0]?.title).toBe("Rechnungen");
  expect(templateSummaries("en")[0]?.title).toBe("Invoices");
  expect(templateSummaries("fr")[0]?.title).toBe("Invoices");
  expect(templateSummaries("de").map((s) => s.id)).toEqual(["rechnungen"]);
  for (const locale of ["de", "en"]) {
    const summary = templateSummaries(locale)[0]!;
    const template = baseTemplate(summary.id, locale)!;
    expect(summary.tables).toEqual(template.schema.tables.map((t) => t.label));
    expect(summary.views).toEqual(template.views.map(({ name, kind }) => ({ name, kind })));
    expect(summary.examples).toEqual(
      template.schema.tables.map((t) => ({ table: t.label, count: template.examples.filter((r) => r.table === t.name).length })),
    );
    expect(summary.examples.every((t) => t.count <= 100)).toBe(true);
  }
  expect(baseTemplate("inventar", "de")).toBeUndefined();
});
