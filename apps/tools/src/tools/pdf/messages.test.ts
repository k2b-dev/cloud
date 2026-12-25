import { describe, expect, test } from "bun:test";
import type { PdfNotice } from "@k2b/stdlib/pdf";
import { locales } from "../../site";
import { errorTexts, noticeText, noticeTexts, pdfMessages, standsOut } from "./messages";

describe("the words of the PDF tool", () => {
  test("are complete in German", () => {
    expect(pdfMessages.locales).toContain("de");
    expect(pdfMessages.check()).toEqual([]);
  });

  test("have a sentence for every error and every finding, in both languages", () => {
    for (const locale of locales) {
      for (const text of Object.values(errorTexts[locale])) expect(text("a.pdf")).toContain("a.pdf");
      expect(Object.keys(noticeTexts[locale])).toEqual(Object.keys(noticeTexts.en));
    }
    const shared: PdfNotice = { code: "document_entry_shared", entry: "Lang", document: 0 };
    expect(noticeText("de", shared, "a.pdf")).toContain("die Sprache zum Vorlesen (Lang)");
    expect(standsOut("document_entry_shared") && standsOut("signature_invalidated")).toBe(true);
    expect(standsOut("metadata_removed")).toBe(false);
  });
});
