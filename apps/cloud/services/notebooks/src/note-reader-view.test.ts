import { expect, test } from "bun:test";
import { bindView, validateBlocks } from "@k2b/cloud/blocks";
import { NOTE_PREVIEW_LIMITS, noteReaderView } from "./note-reader-view";

const markdown = [
  "# Küchenmontage – Checkliste",
  "",
  "#montage #checkliste",
  "",
  "## Vor der Montage",
  "- Wände auf Lot prüfen",
  "- Anschlüsse mit dem Plan abgleichen",
  "```query",
  "SELECT secret FROM grids",
  "```",
  ":::data",
  '{"hidden":true}',
  ":::",
  "### Lastenaufzug",
  "## Korpusse stellen",
  "Mit dem Eckschrank beginnen.",
].join("\n");
const source = {
  title: "Küchenmontage – Checkliste",
  notebook: "Werkstatt-Handbuch",
  updatedAt: "2026-11-14T23:30:00Z",
  tags: ["montage", "checkliste"],
  markdown,
  timeZone: "Europe/Berlin",
};

for (const [locale, labels, modified] of [
  ["de", { note: "Notiz", notebook: "Notizbuch", modified: "Geändert", tags: "Tags", outline: "Gliederung" }, "15.11.2026"],
  ["en", { note: "Note", notebook: "Notebook", modified: "Modified", tags: "Tags", outline: "Outline" }, "11/15/2026"],
] as const)
  test(`a note preview in ${locale} names its notebook, change date and tags, then its outline and opening`, () => {
    const view = noteReaderView({ ...source, locale });
    // The view passes the search preview's own host check.
    validateBlocks(view.blocks, "preview", { appId: "notebooks", appPrefixes: ["/app/notebooks"] });
    expect(view.blocks).toEqual([
      {
        kind: "Detail",
        title: labels.note,
        items: [
          { label: labels.notebook, value: "Werkstatt-Handbuch" },
          // 23:30 UTC is already the next day in the installation's zone.
          { label: labels.modified, value: modified },
          { label: labels.tags, value: "#montage #checkliste" },
        ],
      },
      {
        kind: "Section",
        title: labels.outline,
        children: [{ kind: "Text", format: "markdown", text: "- Vor der Montage\n  - Lastenaufzug\n- Korpusse stellen" }],
      },
      {
        kind: "Text",
        format: "markdown",
        text: [
          "#montage #checkliste",
          "",
          "## Vor der Montage",
          "- Wände auf Lot prüfen",
          "- Anschlüsse mit dem Plan abgleichen",
          "### Lastenaufzug",
          "## Korpusse stellen",
          "Mit dem Eckschrank beginnen.",
        ].join("\n"),
      },
    ]);
  });

test("a short note shows no outline, no tags row, and no empty opening", () => {
  const view = noteReaderView({ ...source, tags: [], markdown: "# Küchenmontage – Checkliste\n\n## Nur ein Abschnitt" });
  expect(view.blocks.map((block) => block.kind)).toEqual(["Detail", "Text"]);
  expect(view.blocks[0]).toMatchObject({ items: [{ value: "Werkstatt-Handbuch" }, { value: expect.any(String) }] });
  expect(noteReaderView({ ...source, tags: [], markdown: "" }).blocks.map((block) => block.kind)).toEqual(["Detail"]);
});

test("the outline shows the words of each heading, and none of their signs begins anything in it", () => {
  const markdown = "# Plan\n\n## 1\\. snake_case_name\n\n## See [Harbour](https://example.test) `<b>`";
  const outline = noteReaderView({ ...source, tags: [], markdown }).blocks[1];
  expect(outline).toMatchObject({ children: [{ text: "- 1\\. snake\\_case\\_name\n- See Harbour \\<b\\>" }] });
});

test("a long note stays a bounded preview", () => {
  const long = Array.from({ length: 200 }, (_, index) => `## Abschnitt ${index}\n${"Text ".repeat(40)}`).join("\n");
  const tags = Array.from({ length: 40 }, (_, index) => `tag${index}`);
  const [detail, outline, opening] = bindView(noteReaderView({ ...source, tags, markdown: long }), {}).blocks;
  if (detail?.kind !== "Detail" || outline?.kind !== "Section" || opening?.kind !== "Text") throw new Error("Expected three blocks");
  expect(String(detail.items[2]?.value).split(" ")).toHaveLength(NOTE_PREVIEW_LIMITS.tags);
  const outlineText = outline.children[0];
  if (outlineText?.kind !== "Text") throw new Error("Expected outline text");
  expect(outlineText.text.split("\n")).toHaveLength(NOTE_PREVIEW_LIMITS.outline);
  expect(opening.text.length).toBeLessThanOrEqual(NOTE_PREVIEW_LIMITS.excerptChars);
  expect(opening.text.split("\n").length).toBeLessThanOrEqual(NOTE_PREVIEW_LIMITS.excerptLines);
  // One endless first paragraph still shows its start.
  const paragraph = noteReaderView({ ...source, markdown: "x".repeat(5_000) }).blocks.at(-1);
  expect(paragraph).toMatchObject({ kind: "Text", text: `${"x".repeat(NOTE_PREVIEW_LIMITS.excerptChars - 1)}…` });
});
