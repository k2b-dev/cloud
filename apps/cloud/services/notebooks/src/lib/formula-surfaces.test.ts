/** One table with the whole new spelling: the editor, Book, the PDF, `cld notebooks` and the assistant show one result. */
import { afterEach, expect, spyOn, test } from "bun:test";
import { localChartPreviews } from "@k2b/editor/markdown";
import { renderPrettyTableHtml } from "@k2b/editor/markdown/pretty-table";
import { useUnitClients } from "../../../../../../scripts/fixtures/unit-clients";
import { testPermissions } from "../permissions.test-fixture";
import { loadBookBlockPreview } from "../service/book";
import { buildNotePdfHtml } from "../service/note-pdf";
import * as notes from "../service/notes";
import { renderNotebookBook } from "./book-renderer";
import { notebookChartOptions } from "./chart-options";

useUnitClients();

// One title is a number, as in a list of discounts: the table writes decimals with a point, so it is one thousand.
const headers = ["Item", "1,000", "Price", "Count", "Result"];
const body = [
  ["Oak", "Wood", "10", "2", "=C2*D2"],
  ["Ash", "Wood", "0.5", "4", "=PRODUCT(C3:D3)"],
  ["Slate", "Stone", "30", "1", "=ROUNDDOWN(D4 * 2.9)"],
  ["Granite", "Stone", "25", "3", '=SUMIF(C2:C7, B2:B7, "Stone")'],
  ["Marble", "Stone", "99", "", "=0 + COUNT(C5:D6)"],
  ["Flint", "Stone", "7", "8", "=LEN(B3)"],
  ["Row 7", "", "", "", '=LEN(CONCAT(A2, " / ", A3))'],
  ["Row 8", "", "", "", "=IFS(C2 > 50, 1, C2 = 10, 2, 3)"],
  ["Row 9", "", "", "", "=ROUNDUP(C3 + 0.61, 1)"],
  ["Row 10", "", "", "", "=ROUNDDOWN(C3 + 0.69, 1)"],
  ["Row 11", "", "", "", '=DAY(DATEADD("2027-01-31", 1, "months"))'],
  ["Row 12", "", "", "", '=YEAR("2026-10-12") + MONTH("2026-10-12")'],
  ["Row 13", "", "", "", '=WEEK("2027-01-01") * 10 + WEEKDAY("2027-01-01")'],
  ["Row 14", "", "", "", "=(A2 = A3) + (A2 <> A3) * 10"],
  ["Row 15", "", "", "", "=2^10"],
  ["Row 16", "", "", "", "=0 + SUM(D)"],
  ["Row 17", "", "", "", "=B1 * C3"],
  ["Row 18", "", "", "", "=ROUNDUP(100.2 - 100, 1) * 100"],
];
const results = [20, 2, 2, 161, 3, 4, 9, 2, 1.2, 1.1, 28, 2036, 535, 10, 1024, 18, 500, 20].map(String);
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

test("a text that a formula writes reads like its cells on every page, in the language of the page", () => {
  const columns = ["Item", "Price", "Gross", "Done", "Label"];
  const cells = [
    ["**Oak**", "89,40", "=B2 * 1,1", "=PROGRESS(0.5, 2)", '=A2 & " " & C2 & " EUR"'],
    ["[Ash](https://example.org/ash)", "1.500", "=B3 * 1", "=PROGRESS(0.5)", '=A3 & " " & D2'],
    ["Elm", "2.250,50", "=B4 / 1000", "", "=JOIN(B2:C4)"],
    ["Fir", "250", '=SUMIFS(B2:B5, B2:B5, ">=" & B3)', "", '=COUNTIFS(B2:B5, ">1.000") & " / " & B3'],
    ["Yew", "=LOOKUP(A2, A2:A5, B2:B5)", "=RANK(B2, B2:B5)", "", '=LOOKUP("Elm", A2:A5, B2:B5) & " kg"'],
  ];
  const shownIn = {
    de: [
      ...["98,34", "Oak 98,34 EUR", "1500", "Ash 0,5/2", "2,2505", "89,40, 98,34, 1.500, 1500, 2.250,50, 2,2505"],
      ...["3750,5", "2 / 1.500", "89,40", "4", "2.250,50 kg"],
    ],
    en: [
      ...["98.34", "Oak 98.34 EUR", "1500", "Ash 0.5/2", "2.2505", "89,40, 98.34, 1.500, 1500, 2.250,50, 2.2505"],
      ...["3750.5", "2 / 1.500", "89,40", "4", "2.250,50 kg"],
    ],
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

/** The names below the bars of the first chart in the HTML. */
const chartLabels = (html: string): string[] => {
  const data = html
    .match(/data-chart="([^"]*)"/)![1]!
    .replace(/&(quot|lt|gt|amp|#39);/g, (_entity, name: string) => ({ quot: '"', lt: "<", gt: ">", amp: "&", "#39": "'" })[name]!);
  return JSON.parse(data).data.map((entry: { label: string }) => entry.label);
};

test("a chart names its bars as the table beside it reads", () => {
  const names = [
    ["H~2~O", "H2O"],
    ["x^2^", "x2"],
    ["$x^2$", "x^2"],
    ["&copy; Yew", "© Yew"],
    ["Caf&eacute;", "Café"],
    ["Cr&egrave;me &#233; &Omega; 5", "Crème é Ω 5"],
    ["&check; &infin; &permil; &approx;", "✓ ∞ ‰ ≈"],
    ["a\\*b", "a*b"],
    ["[**Oak**](https://example.org)", "Oak"],
    ["[Ash][home]", "Ash"],
    ["![A map](https://example.org/map.png)", "A map"],
    ["Elm -> Fir", "Elm → Fir"],
    ["2026-10-12T09:30:00Z", undefined],
  ] as const;
  const table = [
    line(["Item", "Count", "Label", "List"]),
    line(["---", "---", "---", "---"]),
    ...names.map(([name], index) =>
      line([name, String(index + 1), `=A${index + 2} & " (new)"`, `=JOIN(A${index + 2}:B${index + 2}, " / ")`]),
    ),
  ].join("\n");
  const chart = (x: string) => [":::chart", "type: bar", "title: Items", "data: @items", `x: ${x}`, "y: Count", ":::"].join("\n");
  const home = "[home]: https://example.org/home";
  for (const [column, x] of [
    [0, "Label"],
    [1, "List"],
  ] as const)
    for (const note of [`@items\n${table}\n\n${chart(x)}\n\n${home}`, `${chart(x)}\n\n@items\n${table}\n\n${home}`]) {
      const book = renderNotebookBook({ markdown: note, notebookId: "ABC123", locale: "en" });
      expect(book.diagnostics).toEqual([]);
      const results = shown(book.html).filter((_, index) => index % 2 === column);
      const wanted = names.map(([, text], index) => (column ? `${text} / ${index + 1}` : `${text} (new)`));
      expect(results.slice(0, -1)).toEqual(wanted.slice(0, -1));
      expect(chartLabels(book.html)).toEqual(results.map(String));

      const pdf = buildNotePdfHtml({ markdown: note, notebookShortId: "ABC123", publicOrigin: "https://cloud.example.test", locale: "en" });
      for (const label of results) expect(pdf.html.split(label!).length).toBeGreaterThan(2);
    }

  // A page with its own Markdown for tables hands it to its charts too.
  const renderInline = (raw: string) => raw.replace(/~(\w)~/g, "<sub>$1</sub>");
  const rows = [["H~2~O", "1", '=A2 & " (new)"', ""]];
  const own = renderPrettyTableHtml({ headers: ["Item", "Count", "Label", "List"], rows }, { locale: "en", renderInline });
  const markdown = `@items\n${line(["Item", "Count", "Label", "List"])}\n${line(["---", "---", "---", "---"])}\n${line(rows[0]!)}\n\n${chart("Label")}`;
  const local = localChartPreviews(markdown, "en", { ...notebookChartOptions, renderInline }, ({ code }) => code);
  expect(chartLabels(local.blocks[0]!.html)).toEqual(shown(own).map(String));
});

test("a formula in a list writes its text in the language of the page, as the chart of the list does", () => {
  const markdown = '@items\n- =1/2 & " kg": 3\n\n:::chart\ntype: bar\ntitle: Items\ndata: @items\n:::';
  for (const [locale, label] of [
    ["de", "0,5 kg"],
    ["en", "0.5 kg"],
  ] as const)
    expect(chartLabels(renderNotebookBook({ markdown, notebookId: "ABC123", locale }).html)).toEqual([label]);
});
