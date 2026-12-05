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
            {
              name: "art",
              label: t.kind,
              type: "select",
              required: true,
              options: [t.meeting, t.workshop, t.maintenance, t.external],
              colors: { [t.meeting]: "blue", [t.workshop]: "emerald", [t.maintenance]: "amber", [t.external]: "violet" },
            },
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
          calendar: { start: "beginn", end: "ende", color: "art" },
        },
      },
    ],
    views: [
      { table: "buchungen", name: t.week, kind: "calendar", config: {} },
      {
        table: "buchungen",
        name: t.all,
        kind: "table",
        config: { query: "sort=beginn.asc", columns: ["zweck", "ressource", "art", "beginn", "ende", "person"] },
      },
    ],
    examples: [
      ...[
        ["room1", t.exampleResource1, t.exampleDescription1],
        ["room2", t.exampleResource2, t.exampleDescription2],
        ["van", t.exampleResource3, t.exampleDescription3],
        ["projector", t.exampleResource4, t.exampleDescription4],
      ].map(([key, name, beschreibung]) => ({ key: key!, table: "ressourcen", values: { name: name!, beschreibung: beschreibung! } })),
      // Fixed examples for the initially shown week in the frozen browser clock (Europe/Berlin, UTC+1).
      ...[
        ["room1", "2026-11-30T08:00:00Z", "2026-11-30T09:30:00Z", t.examplePurpose1, t.meeting],
        ["room2", "2026-11-30T10:00:00Z", "2026-11-30T12:00:00Z", t.examplePurpose2, t.workshop],
        ["van", "2026-12-01T07:00:00Z", "2026-12-01T09:00:00Z", t.examplePurpose3, t.external],
        ["projector", "2026-12-01T09:30:00Z", "2026-12-01T11:00:00Z", t.examplePurpose4, t.meeting],
        ["room2", "2026-12-02T08:00:00Z", "2026-12-02T10:00:00Z", t.examplePurpose5, t.maintenance],
        ["room1", "2026-12-02T13:00:00Z", "2026-12-02T15:00:00Z", t.examplePurpose6, t.meeting],
        ["room1", "2026-12-03T07:30:00Z", "2026-12-03T09:00:00Z", t.examplePurpose7, t.meeting],
        ["van", "2026-12-03T12:00:00Z", "2026-12-03T14:00:00Z", t.examplePurpose8, t.external],
        ["room2", "2026-12-04T08:00:00Z", "2026-12-04T09:30:00Z", t.examplePurpose9, t.workshop],
        ["room1", "2026-12-04T08:00:00Z", "2026-12-04T09:30:00Z", t.examplePurpose10, t.meeting],
      ].map(([resource, beginn, ende, zweck, art], index) => ({
        key: `booking${index + 1}`,
        table: "buchungen",
        values: { ressource: { record: resource! }, beginn: beginn!, ende: ende!, zweck: zweck!, art: art! },
      })),
    ],
  };
}
