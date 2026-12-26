/** One table with the whole new spelling: the editor, Book, the PDF, `cld notebooks` and the assistant show one result. */
import { afterEach, expect, spyOn, test } from "bun:test";
import { renderPrettyTableHtml } from "@k2b/editor/markdown/pretty-table";
import { useUnitClients } from "../../../../../../scripts/fixtures/unit-clients";
import { testPermissions } from "../permissions.test-fixture";
import { loadBookBlockPreview } from "../service/book";
import { buildNotePdfHtml } from "../service/note-pdf";
import * as notes from "../service/notes";
import { renderNotebookBook } from "./book-renderer";

useUnitClients();

const headers = ["Item", "Group", "Price", "Count", "Result"];
const body = [
  ["Oak", "Wood", "10", "2", "=C2*D2"],
  ["Ash", "Wood", "0.5", "4", "=PRODUCT(C3:D3)"],
  ["Slate", "Stone", "30", "1", "=RANK(C4, C2:C6)"],
  ["Granite", "Stone", "25", "3", '=SUMIFS(Price, Group, "Stone")'],
  ["Marble", "Stone", "99", "", '=COUNTIFS(Group, "Stone", Price, ">=30")'],
  ["Flint", "Stone", "7", "8", '=LEN(LOOKUP("Ash", A:A, B:B))'],
  ["Row 7", "", "", "", '=LEN(JOIN(A2:A4, " / "))'],
  ["Row 8", "", "", "", "=IFS(C2 > 50, 1, C2 = 10, 2, 3)"],
  ["Row 9", "", "", "", "=ROUNDUP(C3 + 0.61, 1)"],
  ["Row 10", "", "", "", "=ROUNDDOWN(C3 + 0.69, 1)"],
  ["Row 11", "", "", "", '=DAY(DATEADD("2027-01-31", 1, "months"))'],
  ["Row 12", "", "", "", '=YEAR("2026-10-12") + MONTH("2026-10-12")'],
  ["Row 13", "", "", "", '=WEEK("2027-01-01") * 10 + WEEKDAY("2027-01-01")'],
  ["Row 14", "", "", "", '=LEN(A2 & " and " & A3)'],
  ["Row 15", "", "", "", "=2^10"],
  ["Row 16", "", "", "", "=0 + SUM(D)"],
];
const results = [20, 2, 2, 161, 2, 4, 17, 2, 1.2, 1.1, 28, 2036, 535, 11, 1024, 18].map(String);
const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
const markdown = [
  "@results",
  line(headers),
  line(headers.map(() => "---")),
  ...body.map(line),
  "",
  ":::chart",
  "type: bar",
  "title: Results",
  "data: @results",
  "x: Item",
  "y: Result",
  ":::",
].join("\n");

const shown = (html: string) => [...html.matchAll(/md-formula-ok[^>]*>(?:<i[^>]*><\/i>)?([^<]*)</g)].map((match) => match[1]);

const spies: { mockRestore(): void }[] = [];
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

test("one table calculates the same in the editor, Book, the PDF and the preview of the CLI and the assistant", async () => {
  const editor = renderPrettyTableHtml({ headers, rows: body, align: headers.map(() => null) }, { locale: "en" });
  expect(shown(editor)).toEqual(results);

  const book = renderNotebookBook({ markdown, notebookId: "ABC123", locale: "en" });
  expect(book.diagnostics).toEqual([]);
  expect(shown(book.html)).toEqual(results);

  const pdf = buildNotePdfHtml({ markdown, notebookShortId: "ABC123", publicOrigin: "https://cloud.example.test", locale: "en" });
  expect(shown(pdf.html)).toEqual(results);

  // `cld notebooks preview` and the assistant's `notebooks.note.preview` answer from this one function.
  const userId = "22222222-2222-4222-8222-222222222222";
  const notebookId = "11111111-1111-4111-8111-111111111111";
  spies.push(
    spyOn(notes, "getWithContentByShortId").mockResolvedValue({
      id: "33333333-3333-4333-8333-333333333333",
      shortId: "note01",
      notebookId,
      parentId: null,
      title: "Results",
      position: 0,
      hasChildren: false,
      historyIncomplete: false,
      yjsSnapshotAt: null,
      contentMd: markdown,
      yjsSnapshot: null,
      yjsRestoreRevision: "0",
      createdBy: userId,
      createdAt: "2026-09-03T10:00:00Z",
      updatedAt: "2026-09-03T10:00:00Z",
      lockedAt: null,
    }),
  );
  const answer = await loadBookBlockPreview({
    permissions: testPermissions(userId, true),
    bypassAccess: true,
    notebookId,
    notebookShortId: "book01",
    noteShortId: "note01",
    userId,
    locale: "en",
  });
  if (answer.kind !== "ok") throw new Error(answer.kind);
  expect(answer.preview.diagnostics).toEqual([]);
  // The chart writes each result next to its bar.
  const chart = answer.preview.blocks
    .map((block) => block.html)
    .join("")
    .replace(/<[^>]*>/g, " ")
    .split(/\s+/);
  for (const result of results) expect(chart).toContain(Number(result).toLocaleString("en"));
});

test("text that a formula writes shows numbers and progress as their cells do, in the language of the page", () => {
  const columns = ["Item", "Price", "Gross", "Done", "Label"];
  const cells = [
    ["Oak", "89,40", "=B2 * 1,1", "=PROGRESS(0.5, 2)", '=A2 & " " & C2 & " EUR"'],
    ["Ash", "1.500", "=B3 * 1", "=PROGRESS(0.5)", '=A3 & " " & D2'],
    ["Elm", "2.250,50", "=B4 / 1000", "", "=JOIN(B2:C4)"],
    ["Fir", "250", '=SUMIFS(B2:B5, B2:B5, ">=" & B3)', "", '=COUNTIFS(B2:B5, ">1.000") & " / " & B3'],
  ];
  const shownIn = {
    de: ["98,34", "Oak 98,34 EUR", "1500", "Ash 0,5/2", "2,2505", "89,40, 98,34, 1.500, 1500, 2.250,50, 2,2505", "3750,5", "2 / 1.500"],
    en: ["98.34", "Oak 98.34 EUR", "1500", "Ash 0.5/2", "2.2505", "89,40, 98.34, 1.500, 1500, 2.250,50, 2.2505", "3750.5", "2 / 1.500"],
  };
  const source = ["@texts", line(columns), line(columns.map(() => "---")), ...cells.map(line), ""].join("\n");
  const chart = [":::chart", "type: bar", "title: Texts", "data: @texts", "x: Label", "y: Gross", ":::"].join("\n");
  for (const locale of ["de", "en"] as const) {
    expect(shown(renderPrettyTableHtml({ headers: columns, rows: cells }, { locale }))).toEqual(shownIn[locale]);
    const book = renderNotebookBook({ markdown: `${source}\n${chart}`, notebookId: "ABC123", locale });
    expect(book.diagnostics).toEqual([]);
    expect(shown(book.html)).toEqual(shownIn[locale]);
    // The chart names its bars as the cells of the table read.
    expect(book.html.slice(book.html.indexOf("notebook-book-chart"))).toContain(shownIn[locale][1]!);
    const pdf = buildNotePdfHtml({ markdown: source, notebookShortId: "ABC123", publicOrigin: "https://cloud.example.test", locale });
    expect(shown(pdf.html)).toEqual(shownIn[locale]);
  }
});
