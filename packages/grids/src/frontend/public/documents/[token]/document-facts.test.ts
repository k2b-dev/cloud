import { describe, expect, test } from "bun:test";
import type { Document } from "../../../../contracts";
import { sharedDocumentFacts } from "./document-facts";

const document = {
  filename: "RE-2026-0182.pdf",
  artifacts: [
    { key: "pdf", filename: "RE-2026-0182.pdf", mimeType: "application/pdf", sizeBytes: 84_000, fileId: "f", sha256: "0".repeat(64) },
  ],
  primaryArtifactKey: "pdf",
  templateSnapshot: { name: "Rechnung" },
  createdAt: "2026-11-27T09:00:00.000Z",
} satisfies Pick<Document, "filename" | "artifacts" | "primaryArtifactKey" | "templateSnapshot" | "createdAt">;
const dateConfig = { locale: "de", timeZone: "Europe/Berlin" };
// a fixed clock: Saturday 28.11.2026, 10:00 in Berlin
const now = new Date("2026-11-28T09:00:00.000Z");
const facts = (overrides: Partial<Parameters<typeof sharedDocumentFacts>[0]> = {}) =>
  sharedDocumentFacts({ document, expiresAt: "2026-12-02T17:00:00.000Z", downloadHref: "/d", dateConfig, now, ...overrides });

describe("what the shared document page says", () => {
  test("the file in words: what it is and from whom, its size, the day it was issued and how long the link lasts", () => {
    expect(facts({ sharedBy: "Jonas Kern" })).toEqual({
      filename: "RE-2026-0182.pdf",
      kind: "PDF",
      sentence: "Rechnung · geteilt von Jonas Kern",
      size: "84 KB",
      issued: "Fr., 27.11.2026",
      validUntil: "Mi., 02.12.",
      left: "noch 4 Tage",
      endsToday: false,
      downloadHref: "/d",
    });
  });

  test("whole days count by the visitor's calendar, also across midnight", () => {
    expect(facts({ expiresAt: "2026-11-29T00:30:00.000Z" }).left).toBe("noch 1 Tag");
  });

  test("on its last day the link says until which hour, and is marked", () => {
    const today = facts({ expiresAt: "2026-11-28T17:00:00.000Z" });
    expect(today.left).toBe("noch bis 18:00");
    expect(today.endsToday).toBe(true);
  });

  test("without a template or a sharer the sentence says only what is known", () => {
    expect(facts({ sharedBy: "Jonas Kern", document: { ...document, templateSnapshot: {} } }).sentence).toBe("Geteilt von Jonas Kern");
    expect(facts().sentence).toBe("Rechnung");
    expect(facts({ document: { ...document, templateSnapshot: {} } }).sentence).toBeUndefined();
  });
});
