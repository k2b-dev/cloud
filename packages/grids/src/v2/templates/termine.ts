import { bookingReadme, bookingSource } from "./booking-source";
import type { BaseTemplate } from "./model";
import { appointmentSummary, appointmentTexts } from "./termine-texts";

export function appointmentsTemplate(locale: string, timeZone: string): BaseTemplate {
  const t = appointmentTexts(locale);
  return {
    id: "termine",
    code: { entry: "code.ts", files: { "code.ts": bookingSource(locale, timeZone), "README.md": bookingReadme(locale) } },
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
      // Monday to Friday of the creation week, in the creator's local time.
      ...[
        { resource: "room1", day: 0, from: "09:00", to: "10:30", purpose: t.examplePurpose1, kind: t.meeting },
        { resource: "room2", day: 0, from: "11:00", to: "13:00", purpose: t.examplePurpose2, kind: t.workshop },
        { resource: "van", day: 1, from: "08:00", to: "10:00", purpose: t.examplePurpose3, kind: t.external },
        { resource: "projector", day: 1, from: "10:30", to: "12:00", purpose: t.examplePurpose4, kind: t.meeting },
        { resource: "room2", day: 2, from: "09:00", to: "11:00", purpose: t.examplePurpose5, kind: t.maintenance },
        { resource: "room1", day: 2, from: "14:00", to: "16:00", purpose: t.examplePurpose6, kind: t.meeting },
        { resource: "room1", day: 3, from: "08:30", to: "10:00", purpose: t.examplePurpose7, kind: t.meeting },
        { resource: "van", day: 3, from: "13:00", to: "15:00", purpose: t.examplePurpose8, kind: t.external },
        { resource: "room2", day: 4, from: "09:00", to: "10:30", purpose: t.examplePurpose9, kind: t.workshop },
        { resource: "room1", day: 4, from: "09:00", to: "10:30", purpose: t.examplePurpose10, kind: t.meeting },
      ].map(({ resource, day, from, to, purpose, kind }, index) => ({
        key: `booking${index + 1}`,
        table: "buchungen",
        values: { ressource: { record: resource }, beginn: { day, time: from }, ende: { day, time: to }, zweck: purpose, art: kind },
      })),
    ],
  };
}
