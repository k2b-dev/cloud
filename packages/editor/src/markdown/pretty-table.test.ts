import { describe, expect, test } from "bun:test";
import { evaluateFormula } from "../formula";
import { evaluatePrettyTable, formatFormulaError, renderPrettyTableHtml } from "./pretty-table";
import { tableOptions } from "./table-options.fixture";

describe("pretty table rendering", () => {
  test("circular formulas keep the same referenced column as direct evaluation", () => {
    const data = { headers: ["a", "b"], rows: [["=b+1", "=a+1"]] };
    const result = evaluateFormula("=b+1", { ...data, currentRow: 0, currentCol: 0 });
    expect(result).toMatchObject({ kind: "error", code: "CIRCULAR_REF" });
    if (result.kind !== "error") throw new Error("Expected a circular reference");
    expect(result.message).toContain('"b"');
    expect(evaluatePrettyTable(data)[0]?.cells[0]?.result).toEqual(result);
    expect(renderPrettyTableHtml(data, { locale: "en" })).toContain(`title="${formatFormulaError(result, "en")}">⚠ =b+1`);
  });

  test("a number that cannot be read names its cell in the reader's language and shows its text", () => {
    const data = { headers: ["Preis"], rows: [["5"], ["1,234"], ["=SUM(Preis)"]] };
    const result = evaluatePrettyTable(data)[2]!.cells[0]!.result;
    if (result.kind !== "error") throw new Error("Expected an unread number");
    expect(formatFormulaError(result, "de")).toBe(
      "„1,234“ in „Preis“, Zeile 2, kann 1234 oder 1,234 heißen. Eindeutig sind 1234 und 1,2340.",
    );
    expect(formatFormulaError(result, "en")).toBe("“1,234” in “Preis”, row 2, can mean 1234 or 1.234. Write 1234 or 1.2340.");
    expect(renderPrettyTableHtml(data, { locale: "de" })).toContain("⚠ =SUM(Preis): 1,234?</span>");
    // Both proposed forms are certain.
    for (const written of ["1234", "1,2340", "1.2340"])
      expect(evaluatePrettyTable({ ...data, rows: [["5"], [written], ["=SUM(Preis)"]] })[2]!.cells[0]!.result.kind, written).toBe("ok");
    const range = evaluatePrettyTable({ headers: ["Preis"], rows: [["10-20"], ["=SUM(Preis)"]] })[1]!.cells[0]!.result;
    if (range.kind !== "error") throw new Error("Expected an unread number");
    expect(formatFormulaError(range, "de")).toBe("„10-20“ in „Preis“, Zeile 1, ist nicht genau eine Zahl");
  });

  test("a decimal comma adds up and shows in the reader's language", () => {
    const data = { headers: ["Preis"], rows: [["89,40"], ["14,90"], ["1.234,50"], ["=SUM(Preis)"]] };
    expect(renderPrettyTableHtml(data, { locale: "de" })).toContain("</i>1338,8</span>");
    expect(renderPrettyTableHtml(data, { locale: "en" })).toContain("</i>1338.8</span>");
  });

  test("delegates only inline content while keeping raw formula context and results", () => {
    const rendered: string[] = [];
    const html = renderPrettyTableHtml(
      {
        headers: ["Total Cost", "Result"],
        rows: [
          ["2", '=CONCAT("**literal**", `Total Cost`)'],
          ["2026-05-14T18:01:15.575Z", ""],
        ],
      },
      {
        locale: "en",
        renderInline: (raw) => {
          rendered.push(raw);
          return `<em>${raw}</em>`;
        },
      },
    );
    expect(rendered).toEqual(["Total Cost", "Result", "2", ""]);
    expect(html).toContain('<th scope="col"><span class="md-table-cell"><em>Total Cost</em>');
    expect(html).toContain("</i>**literal**2</span>");
    expect(html).toContain('<time datetime="2026-05-14T18:01:15.575Z"');
    expect(html).not.toContain("md-formula-error");
  });

  test("renders inline markdown formatting in body cells", () => {
    const html = renderPrettyTableHtml({
      headers: ["Item", "Meta"],
      rows: [["**Summary**", "`code` and *italic* and ~~done~~"]],
    });

    expect(html).toContain("<strong>Summary</strong>");
    expect(html).not.toContain("**Summary**");
    expect(html).toContain("<code>code</code>");
    expect(html).toContain("<em>italic</em>");
    expect(html).toContain("<s>done</s>");
  });

  test("web, mail and relative links render with the same kinds as in Book", () => {
    const html = renderPrettyTableHtml(
      {
        headers: ["Links"],
        rows: [["[Site](https://example.test) [Mail](mailto:a@b.test) [Guide](/files/guide.pdf) [Top](#top) [x](javascript:alert(1))"]],
      },
      { ...tableOptions(), locale: "en" },
    );

    expect(html).toContain(
      '<a href="https://example.test" class="k2b-text-link" data-link="web" aria-label="Site (example.test)" target="_blank" rel="noopener noreferrer">Site<span class="k2b-text-link__host" aria-hidden="true">example.test</span>',
    );
    expect(html).toContain(
      '<a href="mailto:a@b.test" class="k2b-text-link" data-link="mail" target="_blank" rel="noopener noreferrer">Mail</a>',
    );
    expect(html).toContain('<a href="/files/guide.pdf" class="k2b-reference" data-reference="pdf" aria-label="PDF: Guide">');
    expect(html).toContain('<a href="#top" class="k2b-reference" data-reference="heading" aria-label="Heading: Top">');
    expect(html).not.toContain('javascript:alert(1)"');
    expect(html).toContain("[x](javascript:alert(1))");
  });

  test("formats standalone ISO date-time strings", () => {
    const html = renderPrettyTableHtml({
      headers: ["created", "title"],
      rows: [["2026-05-14T18:01:15.575Z", "2026-05-13"]],
    });

    expect(html).toContain('<time datetime="2026-05-14T18:01:15.575Z"');
    expect(html).toContain("May 14, 2026, 18:01");
    expect(html).toContain(">2026-05-13<");
  });

  test("localizes formula numbers, errors, and suggestions without changing formula syntax", () => {
    const html = renderPrettyTableHtml(
      {
        headers: ["Preis"],
        rows: [["=1.5"], ["=pries"]],
      },
      { locale: "de-DE" },
    );

    expect(html).toContain(">1,5</span>");
    expect(html).toContain("Unbekannte Spalte");
    expect(html).toContain("Vorschlag: Preis");
    expect(html).toContain("=pries");
    expect(html).not.toContain("Unknown column");
    expect(html).not.toContain("Suggestion:");

    const swissHtml = renderPrettyTableHtml({ headers: ["Preis"], rows: [["=pries"]] }, { locale: "de-CH" });
    expect(swissHtml).toContain("Unbekannte Spalte");
  });
});
