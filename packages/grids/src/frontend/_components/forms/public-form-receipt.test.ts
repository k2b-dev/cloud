import { expect, test } from "bun:test";
import { publicFormFixture } from "../../public/public-fixtures";
import { buildFormSubmitPayload } from "./form-submit-payload";
import { publicFormReceipt } from "./public-form-receipt";

test("the receipt formats only submitted user answers, with option labels, money, locale dates and booleans", () => {
  const fixture = publicFormFixture({ worst: true, thanks: true });
  const entries = fixture.form.config.fields.filter((entry) => entry.kind === "user_input");
  const data = { ...Object.fromEntries(entries.map((entry) => [entry.fieldId, entry.defaultValue])), F13: true, hidden: "server-applied" };
  const consent = fixture.fields.find((field) => field.id === "F13")!;
  const optional = { ...consent, id: "F14", name: "Newsletter", required: false };
  const receipt = publicFormReceipt({
    entries: [...entries, { kind: "user_input", fieldId: "F14" }],
    fields: [...fixture.fields, optional],
    data: { ...data, F14: true },
    relationLabels: {},
    inlineCreates: {},
    unnamedRecord: "Verknüpfter Datensatz",
    dateConfig: { locale: "de", timeZone: "Europe/Berlin" },
  });
  expect(receipt.map((answer) => answer.value)).toContain("Bremsbeläge und Bremsscheiben, Kette und Ritzel");
  expect(receipt.map((answer) => answer.value)).toContain("150,00\u00a0€");
  expect(receipt.map((answer) => answer.value)).toContain("Sa., 05.12.2026, 16:30");
  expect(receipt.filter((answer) => answer.value === "Ja").map((answer) => answer.label)).toEqual(["Newsletter"]);
  expect(receipt.some((answer) => answer.value.includes("server-applied"))).toBe(false);
  expect(receipt.some((answer) => answer.label === "Telefon")).toBe(false);
  const english = publicFormReceipt({
    entries: [...entries, { kind: "user_input", fieldId: "F14" }],
    fields: [...fixture.fields, optional],
    data: { F14: false },
    relationLabels: {},
    inlineCreates: {},
    unnamedRecord: "Verknüpfter Datensatz",
    dateConfig: { locale: "en" },
  });
  expect(english.map((answer) => answer.value)).toEqual(["No"]);
});

test("receipt dates include the locale weekday, preserving date-only days and datetime zones", () => {
  const fixture = publicFormFixture({ worst: true, thanks: true });
  const base = fixture.fields[0]!;
  const fields = [
    { ...base, id: "day", name: "Day", type: "date", config: {} },
    { ...base, id: "moment", name: "Moment", type: "datetime", config: {} },
  ];
  const input = {
    entries: fields.map((field) => ({ kind: "user_input" as const, fieldId: field.id })),
    fields,
    data: { day: "2026-12-04", moment: "2026-12-04T15:30:00.000Z" },
    relationLabels: {},
    inlineCreates: {},
    unnamedRecord: "Verknüpfter Datensatz",
  };
  for (const locale of ["de", "en"]) {
    const receipt = publicFormReceipt({ ...input, dateConfig: { locale, timeZone: "America/New_York" } });
    expect(receipt[0]?.value).toBe(locale === "de" ? "Fr., 04.12.2026" : "Fri, 12/04/2026");
    expect(receipt[0]?.value.startsWith(locale === "de" ? "Fr." : "Fri")).toBe(true);
    expect(receipt[1]?.value).toContain("10:30");
  }
});

test("linked answers use known titles and the title of a newly created record; one without a title keeps its row, never an opaque id", () => {
  const fixture = publicFormFixture();
  const base = fixture.fields[0]!;
  const fields = [{ ...base, id: "relation", name: "Rad", type: "relation", config: { targetTableId: "bikes" } }];
  const receipt = publicFormReceipt({
    entries: [{ kind: "user_input", fieldId: "relation" }],
    fields,
    data: { relation: ["bike1", "tmp_new", "unknown-id"] },
    relationLabels: { bike1: "Gazelle Orange C7" },
    inlineCreates: { relation: [{ tempId: "tmp_new", data: { title: "Riese & Müller Load 75" } }] },
    inlineTargetFields: { bikes: [{ ...base, id: "title", name: "Titel", type: "text" }] },
    unnamedRecord: "Verknüpfter Datensatz",
    dateConfig: { locale: "de" },
  });
  expect(receipt).toEqual([{ label: "Rad", value: "Gazelle Orange C7, Riese & Müller Load 75, Verknüpfter Datensatz" }]);
});

test("empty submitted values do not become receipt rows", () => {
  const fixture = publicFormFixture();
  const entries = fixture.form.config.fields.filter((entry) => entry.kind === "user_input");
  const payload = buildFormSubmitPayload(fixture.fields, { F1: "", F2: null, F3: [] }, {}, { omitEmpty: true });
  expect(
    publicFormReceipt({
      entries,
      fields: fixture.fields,
      data: payload,
      relationLabels: {},
      inlineCreates: {},
      unnamedRecord: "Verknüpfter Datensatz",
      dateConfig: { locale: "de" },
    }),
  ).toEqual([]);
});
