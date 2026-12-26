import { describe, expect, test } from "bun:test";
import type { PdfNotice } from "@k2b/stdlib/pdf";
import { ACTIONS, ENTRIES } from "../../../../../packages/stdlib/src/pdf/entries";
import { locales } from "../../site";
import { entryWords, errorTexts, noticeText, noticeTexts, pdfMessages, standsOut } from "./messages";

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

  test("say for every entry and action of stdlib what a person notices, never the bare name", () => {
    // these have a finding code of their own
    const own = ["StructTreeRoot", "Metadata", "AcroForm.XFA"];
    const named = [...ENTRIES, ...ACTIONS].flatMap(([name, rule]) => {
      const decision = typeof rule === "string" ? rule : rule.decision;
      return decision === "each" || own.includes(name) ? [] : [name];
    });
    expect(named).toContain("PageMode");
    for (const locale of locales) expect(named.filter((name) => !entryWords[locale][name])).toEqual([]);
    const unknown: PdfNotice = { code: "document_entry_removed", entry: "Page.Private", document: 0 };
    expect(noticeText("en", unknown, "a.pdf")).toBe("A setting of a.pdf is not taken over: extra data of a page (Page.Private).");
  });

  test("speak of one thing in the singular", () => {
    for (const code of ["bookmarks_removed", "links_removed", "destinations_removed"] as const) {
      expect(noticeText("en", { code, count: 1, document: 0 }, "a.pdf")).toMatch(/^1 [a-z ]*?(bookmark|link|place) /);
      expect(noticeText("en", { code, count: 2, document: 0 }, "a.pdf")).toMatch(/^2 [a-z ]*?(bookmarks|links|places) /);
      expect(noticeText("de", { code, count: 1, document: 0 }, "a.pdf")).toMatch(/ (entfällt|tut)[ ,;]/);
      expect(noticeText("de", { code, count: 2, document: 0 }, "a.pdf")).toMatch(/ (entfallen|tun)[ ,;]/);
    }
  });
});
