import { describe, expect, test } from "bun:test";
import type { PdfNotice } from "@k2b/stdlib/pdf";
import "../../test-ssr";
import { ENTRIES } from "../../../../../packages/stdlib/src/pdf/entries";
import { locales } from "../../site";
import { entryWords, errorTexts, noticeText, noticeTexts, pdfMessages } from "./messages";

const { pdfPages } = await import("./tool");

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
  });

  test("say for every entry that is not kept what a person notices, never the bare name", () => {
    // the second description of a form has a finding of its own
    const gone = [...ENTRIES].flatMap(([name, decision]) => (decision === "gone" && name !== "AcroForm.XFA" ? [name] : []));
    expect(gone).toEqual(["Perms"]);
    for (const locale of locales) {
      // the others are what packages/stdlib/docs/pdf.md names
      const named = ["DPartRoot", "ViewerPreferences.PrintPageRange", "Private", "PageLabels.St", "PageLabels.S", "PageLabels.Nums"];
      for (const name of [...gone, ...named]) {
        expect(entryWords[locale][name], name).toBeDefined();
      }
      expect(Object.keys(entryWords[locale])).toEqual(Object.keys(entryWords.en));
    }
    const unknown: PdfNotice = { code: "document_entry_removed", entry: "Page.Example" };
    expect(noticeText("en", unknown, "a.pdf")).toBe("Not taken over from a.pdf: extra data of a page (Page.Example).");
    const program: PdfNotice = { code: "document_entry_removed", entry: "Trailer.Example" };
    expect(noticeText("de", program, "a.pdf")).toBe(
      "Aus a.pdf nicht übernommen: Zusatzdaten, die nur manche Programme nutzen (Trailer.Example).",
    );
  });

  test("speak of an attached file or a signature without a name", () => {
    const files: PdfNotice = { code: "attachments_removed", count: 2, files: ["note.txt", ""] };
    expect(noticeText("en", files, "a.pdf")).toBe("Attached files from a.pdf are missing: note.txt, a file without a name.");
    const signature: PdfNotice = { code: "signature_invalidated", field: "" };
    expect(noticeText("de", signature, "a.pdf")).toStartWith("Eine Unterschrift in a.pdf wird ungültig.");
  });

  test("speak of one thing in the singular", () => {
    for (const code of ["bookmarks_removed", "links_removed", "destinations_removed"] as const) {
      expect(noticeText("en", { code, count: 1 }, "a.pdf")).toMatch(/^1 [a-z ]*?(bookmark|link|place) /);
      expect(noticeText("en", { code, count: 2 }, "a.pdf")).toMatch(/^2 [a-z ]*?(bookmarks|links|places) /);
      expect(noticeText("de", { code, count: 1 }, "a.pdf")).toMatch(/ (entfällt|führte)[ ,;]/);
      expect(noticeText("de", { code, count: 2 }, "a.pdf")).toMatch(/ (entfallen|führten)[ ,;]/);
    }
  });

  test("promise one file, nowhere several or joining them", () => {
    const { oneAtATime: _en, ...en } = pdfMessages.resolve(["en"]).t;
    const { oneAtATime: _de, ...de } = pdfMessages.resolve(["de"]).t;
    const words = [en, de].flatMap((texts) => Object.values(texts).map((text) => (typeof text === "string" ? text : String(text))));
    const found = [...words, ...pdfPages.keywords, ...Object.values(pdfPages.text).flatMap(Object.values)].filter((text) =>
      /\b(files|dateien|merge|combine|join|append|several|mehrere|zusammen|anhängen|verbinden)/i.test(text),
    );
    expect(found).toEqual([]);
  });
});
