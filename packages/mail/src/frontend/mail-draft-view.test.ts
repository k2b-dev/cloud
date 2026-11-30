import { describe, expect, test } from "bun:test";
import { mailDraftView } from "./mail-draft-view";

// Invented draft; the clock and time zone are fixed, so the words never depend on the day the test runs.
const draft = {
  subject: "Re: Treppe Haus am Hang",
  to: [{ name: "Architekturbüro Winter", address: "planung@architektur-winter.example" }],
  cc: [{ name: null, address: "jan@solberg-kramer.example" }],
  bcc: [],
  body: "Hallo Herr Winter,\n\n- Lauflänge 3,40 m\n- Handlauf beidseitig\n\nViele Grüße\nJan Kroll",
  format: "markdown" as const,
  attachments: [
    {
      id: "Att001",
      filename: "Treppe-Hang-v3.pdf",
      contentType: "application/pdf",
      byteLength: 1_258_291,
      contentHash: "0".repeat(64),
      position: 0,
      createdAt: "2026-11-25T16:00:00.000Z",
    },
  ],
  state: "draft" as const,
  lastEditedByDisplayName: "Jan Kroll",
  updatedAt: "2026-11-25T16:20:00.000Z",
};
const view = (overrides: Partial<Parameters<typeof mailDraftView>[0]> = {}) =>
  mailDraftView({
    locale: "de",
    dateConfig: { locale: "de", timeZone: "UTC" },
    mailboxId: "Box001",
    draftId: "Drf001",
    draft,
    rights: "read",
    ...overrides,
  });

describe("a draft's page view", () => {
  test("shows the lines as Mail sends them: a single line break stays a break", () => {
    expect(view().body).toEqual({
      format: "markdown",
      text: "Hallo Herr Winter,\n\n- Lauflänge 3,40 m  \n- Handlauf beidseitig\n\nViele Grüße  \nJan Kroll",
    });
  });

  test("a reader's head: who wrote it, its state, the writer, read only; files lead to their download", () => {
    const shown = view();
    expect(shown.meta).toStartWith("Entwurf von Jan Kroll · zuletzt ");
    expect(shown.facts.map((fact) => [fact.label, fact.value, Boolean(fact.wide)])).toEqual([
      ["Stand", "Entwurf", false],
      ["Schreibt", "Jan Kroll", false],
      ["Deine Rechte", "Nur lesen", true],
    ]);
    expect(shown.message).toEqual({
      face: "Jan Kroll",
      to: "Architekturbüro Winter <planung@architektur-winter.example>",
      copy: "Cc jan@solberg-kramer.example",
    });
    expect(shown.attachments).toEqual([
      {
        name: "Treppe-Hang-v3.pdf",
        size: "1,2 MB",
        icon: "file-type-pdf",
        href: "/api/mail/mailboxes/Box001/drafts/Drf001/attachments/Att001",
      },
    ]);
  });

  test("a waiting draft says so with a warning dot; a review names its version; a sent one says who sent it", () => {
    expect(view({ waiting: true, rights: "edit" }).facts[0]).toEqual({ label: "Stand", value: "Wartet auf Freigabe", dot: "warn" });
    expect(view({ revision: 3 }).facts.at(-1)).toEqual({ label: "Prüfung", value: "Stand 3", wide: true });
    const sent = view({ draft: { ...draft, state: "sent" } });
    expect(sent.meta).toStartWith("Die Nachricht wurde von Jan Kroll gesendet · ");
    expect(sent.facts[0]).toEqual({ label: "Stand", value: "Gesendet", dot: "ok" });
  });
});
