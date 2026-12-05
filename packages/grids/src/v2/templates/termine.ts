import type { BaseTemplate } from "./model";
import { appointmentSummary, appointmentTexts } from "./termine-texts";

export function appointmentsTemplate(locale: string): BaseTemplate {
  const t = appointmentTexts(locale);
  return {
    id: "termine",
    sign: appointmentSummary(locale).sign,
    schema: {
      version: 1,
      tables: [
        {
          name: "ressourcen",
          label: t.resources,
          record: t.resource,
          fields: [
            { name: "name", label: t.name, type: "text", maxLength: 200, required: true },
            { name: "beschreibung", label: t.description, type: "longtext" },
          ],
          rules: { search: ["name"] },
        },
        {
          name: "buchungen",
          label: t.bookings,
          record: t.booking,
          fields: [
            { name: "zweck", label: t.purpose, type: "text", maxLength: 200, required: true },
            { name: "ressource", label: t.resource, type: "reference", table: "ressourcen", required: true },
            { name: "beginn", label: t.start, type: "date", time: true, required: true },
            { name: "ende", label: t.end, type: "date", time: true, required: true },
            { name: "person", label: t.person, type: "person" },
          ],
          rules: {
            search: ["zweck"],
            noOverlap: [{ name: "ressourcenzeit", reference: "ressource", start: "beginn", end: "ende", message: t.overlapRule }],
          },
        },
      ],
    },
    displays: [
      {
        table: "ressourcen",
        value: {
          title: "name",
          facts: [],
          tiles: { picture: null, fields: [], choice: null, sum: null },
          calendar: { start: null, end: null, color: null },
        },
      },
      {
        table: "buchungen",
        value: {
          title: "zweck",
          facts: ["ressource", "beginn", "ende"],
          tiles: { picture: null, fields: ["ressource", "person"], choice: null, sum: null },
          calendar: { start: "beginn", end: "ende", color: null },
        },
      },
    ],
    views: [
      { table: "buchungen", name: t.week, kind: "calendar", config: {} },
      { table: "buchungen", name: t.all, kind: "table", config: { columns: ["zweck", "ressource", "beginn", "ende", "person"] } },
    ],
    examples: [
      { key: "room1", table: "ressourcen", values: { name: t.exampleResource1, beschreibung: t.exampleDescription1 } },
      { key: "room2", table: "ressourcen", values: { name: t.exampleResource2, beschreibung: t.exampleDescription2 } },
      {
        key: "booking1",
        table: "buchungen",
        values: { ressource: { record: "room1" }, beginn: "2026-12-07T09:00:00Z", ende: "2026-12-07T10:00:00Z", zweck: t.examplePurpose1 },
      },
      {
        key: "booking2",
        table: "buchungen",
        values: { ressource: { record: "room1" }, beginn: "2026-12-07T10:00:00Z", ende: "2026-12-07T11:00:00Z", zweck: t.examplePurpose2 },
      },
      {
        key: "booking3",
        table: "buchungen",
        values: { ressource: { record: "room2" }, beginn: "2026-12-07T09:00:00Z", ende: "2026-12-07T10:00:00Z", zweck: t.examplePurpose3 },
      },
      {
        key: "booking4",
        table: "buchungen",
        values: { ressource: { record: "room1" }, beginn: "2026-12-08T09:00:00Z", ende: "2026-12-08T10:00:00Z", zweck: t.examplePurpose4 },
      },
    ],
  };
}
