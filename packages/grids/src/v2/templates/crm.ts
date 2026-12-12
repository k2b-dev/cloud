import { crmReadme, crmSource } from "./crm-source";
import { crmSummary, crmTexts } from "./crm-texts";
import type { BaseTemplate } from "./model";

export function crmTemplate(locale: string): BaseTemplate {
  const t = crmTexts(locale);
  return {
    id: "crm",
    code: { entry: "code.ts", files: { "code.ts": crmSource(locale), "README.md": crmReadme(locale) } },
    sign: crmSummary(locale).sign,
    schema: {
      version: 1,
      tables: [
        {
          name: "firmen",
          label: t.companies,
          record: t.company,
          fields: [
            { name: "name", label: t.name, type: "text", maxLength: 200, required: true },
            { name: "telefon", label: t.phone, type: "text", maxLength: 100 },
          ],
          rules: { search: ["name"] },
        },
        {
          name: "kontakte",
          label: t.contacts,
          record: t.contact,
          fields: [
            { name: "name", label: t.name, type: "text", maxLength: 200, required: true },
            { name: "firma", label: t.company, type: "reference", table: "firmen" },
            { name: "e_mail", label: t.email, type: "text", maxLength: 320, unique: true },
            { name: "telefon", label: t.phone, type: "text", maxLength: 100 },
          ],
          rules: { search: ["name", "e_mail"] },
        },
        {
          name: "deals",
          label: t.deals,
          record: t.deal,
          fields: [
            { name: "name", label: t.name, type: "text", maxLength: 200, required: true },
            { name: "firma", label: t.company, type: "reference", table: "firmen", required: true },
            { name: "kontakt", label: t.contact, type: "reference", table: "kontakte" },
            {
              name: "phase",
              label: t.phase,
              type: "select",
              options: [t.new, t.qualified, t.proposal, t.won, t.lost],
              colors: { [t.new]: "zinc", [t.qualified]: "blue", [t.proposal]: "amber", [t.won]: "emerald", [t.lost]: "red" },
              required: true,
            },
            { name: "wert", label: t.value, type: "money", currency: "EUR", required: true },
            { name: "wahrscheinlichkeit", label: t.probability, type: "decimal", scale: 2, unit: "%", min: "0", required: true },
            {
              name: "gewichteter_wert",
              label: t.weighted,
              type: "money",
              currency: "EUR",
              rounding: "half-up",
              formula: { op: "div", args: [{ op: "mul", args: [{ ref: "wert" }, { ref: "wahrscheinlichkeit" }] }, { const: "100" }] },
            },
            { name: "abschluss", label: t.closing, type: "date" },
          ],
          rules: {
            search: ["name"],
            checks: [
              {
                name: "wahrscheinlichkeit",
                when: { op: "lte", args: [{ ref: "wahrscheinlichkeit" }, { const: "100" }] },
                message: t.probabilityRule,
              },
            ],
          },
        },
        {
          name: "aktivitaeten",
          label: t.activities,
          record: t.activity,
          fields: [
            { name: "name", label: t.name, type: "text", maxLength: 200, required: true },
            { name: "deal", label: t.deal, type: "reference", table: "deals" },
            { name: "kontakt", label: t.contact, type: "reference", table: "kontakte" },
            { name: "datum", label: t.date, type: "date", time: true, required: true },
            { name: "person", label: t.person, type: "person" },
            { name: "notiz", label: t.note, type: "longtext" },
          ],
          rules: { search: ["name"] },
        },
      ],
    },
    displays: [
      {
        table: "firmen",
        value: {
          title: "name",
          facts: ["telefon"],
          tiles: { picture: null, fields: ["telefon"], choice: null, sum: null },
          calendar: { start: null, end: null, color: null },
        },
      },
      {
        table: "kontakte",
        value: {
          title: "name",
          facts: ["firma", "e_mail", "telefon"],
          tiles: { picture: null, fields: ["firma", "e_mail", "telefon"], choice: null, sum: null },
          calendar: { start: null, end: null, color: null },
        },
      },
      {
        table: "deals",
        value: {
          title: "name",
          facts: ["firma", "wert", "gewichteter_wert"],
          tiles: { picture: null, fields: ["firma", "wert", "abschluss"], choice: "phase", sum: "gewichteter_wert" },
          calendar: { start: "abschluss", end: null, color: "phase" },
        },
      },
      {
        table: "aktivitaeten",
        value: {
          title: "name",
          facts: ["kontakt", "deal", "person"],
          tiles: { picture: null, fields: ["kontakt", "deal", "datum"], choice: null, sum: null },
          calendar: { start: "datum", end: null, color: null },
        },
      },
    ],
    views: [
      { table: "deals", name: t.board, kind: "tiles", config: { query: "group=phase" } },
      { table: "aktivitaeten", name: t.calendar, kind: "calendar", config: {} },
      {
        table: "deals",
        name: t.all,
        kind: "table",
        config: { columns: ["name", "firma", "phase", "wert", "wahrscheinlichkeit", "gewichteter_wert", "abschluss"] },
      },
    ],
    examples: [
      { key: "company1", table: "firmen", values: { name: t.exampleCompany1 } },
      { key: "company2", table: "firmen", values: { name: t.exampleCompany2 } },
      {
        key: "contact1",
        table: "kontakte",
        values: { name: t.exampleContact1, firma: { record: "company1" }, e_mail: "alex@example.invalid" },
      },
      {
        key: "contact2",
        table: "kontakte",
        values: { name: t.exampleContact2, firma: { record: "company2" }, e_mail: "sam@example.invalid" },
      },
      ...[t.exampleDeal1, t.exampleDeal2, t.exampleDeal3].map((name, i) => ({
        key: `deal${i}`,
        table: "deals",
        values: {
          name,
          firma: { record: i === 1 ? "company2" : "company1" },
          kontakt: { record: i === 1 ? "contact2" : "contact1" },
          phase: [t.proposal, t.qualified, t.new][i]!,
          wert: [480000, 120000, 250000][i]!,
          wahrscheinlichkeit: [5000, 2500, 1000][i]!,
          abschluss: "2026-12-18",
        },
      })),
      {
        key: "activity1",
        table: "aktivitaeten",
        values: { name: t.exampleActivity1, deal: { record: "deal1" }, kontakt: { record: "contact2" }, datum: "2026-12-07T10:00:00Z" },
      },
      {
        key: "activity2",
        table: "aktivitaeten",
        values: { name: t.exampleActivity2, deal: { record: "deal0" }, kontakt: { record: "contact1" }, datum: "2026-12-08T14:00:00Z" },
      },
    ],
  };
}
