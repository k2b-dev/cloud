import { expect, spyOn, test } from "bun:test";
import { icons } from "@k2b/cloud/shared";
import { GridsBase } from "../../engine/base";
import { frozenClock } from "../../engine/engine.test-fixture";
import { FILE_CHUNK } from "../../engine/files";
import { MemoryHost } from "../../engine/memory-store";
import { tablePage } from "../../engine/page";
import { baseTemplate, installTemplate } from ".";
import { receiptsTemplate } from "./belege";
import { AVAILABLE_TEMPLATE_IDS, templateSummaries } from "./summaries";
import { templatesSuite } from "./templates.suite";

templatesSuite(new MemoryHost());

test("Code template README leads fit the overview's two to three lines", () => {
  // Approved code-ueberall v4 overview at 1440: about 240 characters for a 2–3 line lead.
  const overviewLeadBudget = 240;
  for (const locale of ["de", "en"])
    for (const id of AVAILABLE_TEMPLATE_IDS) {
      const code = baseTemplate(id, locale)?.code;
      if (!code) continue;
      const readme = code.files["README.md"];
      if (!readme) throw new Error(`Missing README: ${id}/${locale}`);
      const lead = readme.trim().split(/\n\s*\n/, 1)[0]!;
      expect(lead.length).toBeGreaterThan(0);
      expect(lead.length).toBeLessThanOrEqual(overviewLeadBudget);
      expect(readme).toContain("\n\n");
    }
});

test("an invoice draft can omit line items and later restore its complete items", async () => {
  const template = baseTemplate("rechnungen", "de")!;
  const base = await GridsBase.create(new MemoryHost(), "invoice-draft", template.schema, frozenClock());
  const actor = { id: "account:template-creator" };
  await installTemplate(base, actor, template, true);
  const complete = await base.get("rechnungen", 1);
  if (!complete) throw new Error("Missing invoice example");
  await base.update(actor, "rechnungen", 1, { positionen: null });
  expect(await base.get("rechnungen", 1)).toMatchObject({ state: "draft", positionen: [] });
  await base.update(actor, "rechnungen", 1, { positionen: complete.positionen });
  expect(await base.get("rechnungen", 1)).toMatchObject({ positionen: complete.positionen });
});

for (const fixture of [
  {
    timeZone: "Europe/Berlin",
    now: "2026-12-13T22:30:00.000Z",
    days: ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11"],
    first: "2026-12-07T08:00:00Z",
  },
  {
    timeZone: "Europe/Berlin",
    now: "2027-07-11T22:30:00.000Z",
    days: ["2027-07-12", "2027-07-13", "2027-07-14", "2027-07-15", "2027-07-16"],
    first: "2027-07-12T07:00:00Z",
  },
  // Creation is after the Sunday clock change, while each example day was still UTC+1.
  {
    timeZone: "Europe/Berlin",
    now: "2027-03-28T10:00:00.000Z",
    days: ["2027-03-22", "2027-03-23", "2027-03-24", "2027-03-25", "2027-03-26"],
    first: "2027-03-22T08:00:00Z",
  },
  {
    timeZone: "Africa/Cairo",
    now: "2027-04-30T10:00:00.000Z",
    days: ["2027-04-26", "2027-04-27", "2027-04-28", "2027-04-29", "2027-04-30"],
    first: "2027-04-26T07:00:00Z",
  },
])
  test(`appointment examples fill the creation week in ${fixture.timeZone} at ${fixture.now}`, async () => {
    const template = baseTemplate("termine", "de", fixture.timeZone)!;
    expect(template.code?.files["code.ts"]).toContain(`const bookingTimeZone = ${JSON.stringify(fixture.timeZone)};`);
    const base = await GridsBase.create(new MemoryHost(), "appointments", template.schema, () => fixture.now);
    await installTemplate(base, { id: "account:template-creator" }, template, true, { now: fixture.now, timeZone: fixture.timeZone });
    expect((await tablePage(base, "ressourcen", {})).rows).toHaveLength(4);
    const bookings = (await tablePage(base, "buchungen", { sort: { field: "beginn", direction: "asc" } })).rows.map((row) => {
      if (typeof row.beginn !== "string" || typeof row.ende !== "string") throw new Error("Example booking needs times");
      return { start: row.beginn, end: row.ende, resource: row.ressource, kind: row.art };
    });
    const formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone: fixture.timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    const local = (instant: string) => {
      const p = Object.fromEntries(formatter.formatToParts(new Date(instant)).map(({ type, value }) => [type, value]));
      return { day: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) };
    };
    expect(bookings).toHaveLength(10);
    expect(bookings[0]?.start).toBe(fixture.first);
    expect([...new Set(bookings.map((booking) => local(booking.start).day))]).toEqual(fixture.days);
    expect(new Set(bookings.map((booking) => booking.kind)).size).toBe(4);
    expect(bookings.map((booking) => local(booking.start).minutes)).toEqual([540, 660, 480, 630, 540, 840, 510, 780, 540, 540]);
    for (const booking of bookings) {
      const start = local(booking.start);
      const end = local(booking.end);
      expect(end.day).toBe(start.day);
      expect(start.minutes).toBeGreaterThanOrEqual(8 * 60);
      expect(end.minutes).toBeLessThanOrEqual(17 * 60);
      expect(booking.start < booking.end).toBe(true);
      const concurrent = bookings.filter((other) => other.start <= booking.start && other.end > booking.start);
      expect(concurrent.length).toBeLessThanOrEqual(2);
      expect(concurrent.filter((other) => other.resource === booking.resource)).toHaveLength(1);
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
