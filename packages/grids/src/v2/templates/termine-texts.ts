import { i18n } from "@k2b/stdlib";
import type { TemplateSummary } from "./summaries";

const messages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      title: "Appointment planning",
      resources: "Resources",
      resource: "Resource",
      bookings: "Bookings",
      booking: "Booking",
      name: "Name",
      description: "Description",
      start: "Begin",
      end: "End",
      person: "Person",
      purpose: "Purpose",
      week: "Booking week",
      all: "All bookings",
      overlapRule: "Bookings must end after they begin and cannot overlap for the same resource.",
      exampleResource1: "Workshop room",
      exampleResource2: "Meeting room",
      exampleDescription1: "Shared room for practical work.",
      exampleDescription2: "Shared room for meetings.",
      examplePurpose1: "Prepare the workshop",
      examplePurpose2: "Team workshop",
      examplePurpose3: "Project meeting",
      examplePurpose4: "Plan the next workshop",
    },
    de: {
      title: "Terminplanung",
      resources: "Ressourcen",
      resource: "Ressource",
      bookings: "Buchungen",
      booking: "Buchung",
      name: "Name",
      description: "Beschreibung",
      start: "Beginn",
      end: "Ende",
      person: "Person",
      purpose: "Zweck",
      week: "Buchungswoche",
      all: "Alle Buchungen",
      overlapRule: "Buchungen müssen nach ihrem Beginn enden und dürfen sich je Ressource nicht überschneiden.",
      exampleResource1: "Werkraum",
      exampleResource2: "Besprechungsraum",
      exampleDescription1: "Gemeinsamer Raum für praktische Arbeiten.",
      exampleDescription2: "Gemeinsamer Raum für Besprechungen.",
      examplePurpose1: "Workshop vorbereiten",
      examplePurpose2: "Teamworkshop",
      examplePurpose3: "Projektbesprechung",
      examplePurpose4: "Nächsten Workshop planen",
    },
  },
});

export const appointmentTexts = (locale: string) => messages.resolve([locale]).t;

export function appointmentSummary(locale: string): TemplateSummary {
  const t = appointmentTexts(locale);
  return {
    id: "termine",
    title: t.title,
    tables: [t.resources, t.bookings],
    views: [
      { name: t.week, kind: "calendar" },
      { name: t.all, kind: "table" },
    ],
    rules: [t.overlapRule],
    examples: [
      { table: t.resources, count: 2 },
      { table: t.bookings, count: 4 },
    ],
    sign: { icon: "calendar", color: "cyan" },
  };
}
