import { expect, test } from "bun:test";
import { renderNotebookBook } from "../../../../lib/book-renderer";
import type { NoteProperty } from "../../../../lib/note-properties";
import { headState, noteHeadHtml, printedValues } from "./note-head";
import { noteHeadOf } from "./note-head.fixture";

const options = { now: "2026-11-20T12:00:00.000Z", timeZone: "Europe/Berlin", locale: "en", notebookId: "book01" };
const [ADA, TWIN, GONE, HIDDEN] = ["1", "2", "3", "4"].map(
  (digit) => `${digit.repeat(8)}-${digit.repeat(4)}-4${digit.repeat(3)}-8${digit.repeat(3)}-${digit.repeat(12)}`,
);
const people = {
  [ADA!]: { id: ADA!, name: "Ada Renz", account: "ada", avatarHash: null },
  [TWIN!]: { id: TWIN!, name: "Ada Renz", account: "ada.r", avatarHash: "abc" },
  [GONE!]: null,
};
const link = {
  noteId: "note07",
  title: "Seed <list>",
  notebookId: "book01",
  notebookName: "Garden",
  updatedAt: options.now,
  icon: "emoji:🌱",
};
const properties: NoteProperty[] = [
  { key: "owner", name: "Owner", kind: "person" },
  { key: "topics", name: "Topics", kind: "tags" },
  { key: "related", name: "Related", kind: "link" },
  { key: "made", name: "Made", kind: "created" },
  { key: "changed", name: "Changed", kind: "updated" },
  { key: "from", name: "From", kind: "backlinks" },
  { key: "to", name: "To", kind: "links" },
  { key: "papers", name: "Papers", kind: "files" },
  { key: "steps", name: "Steps", kind: "tasks" },
];
const block = (...lines: string[]) => `@_properties\n:::data\n${lines.join("\n")}\n:::\n`;
const text = `${block(
  `owner: user:${ADA}`,
  `owner: user:${TWIN}`,
  `owner: user:${GONE}`,
  `owner: user:${HIDDEN}`,
  "topics: #garden",
  "topics: #soil",
  "related: note://note07",
  "related: note://note08",
  "related: https://example.com/a",
)}# Plan\n\n#garden #harvest\n\n- [x] Dig\n- [ ] Sow\n- [ ] Water\n`;
const state = (kinds = properties) =>
  headState(
    noteHeadOf(text, {
      properties: kinds,
      people,
      outgoing: [link],
      backlinks: [link],
      backlinksTotal: 1,
      noteAuthors: { createdBy: null, lastEditedBy: { kind: "user", id: ADA!, displayName: "Ada Renz", avatarHash: null } },
      updatedAt: "2026-11-19T12:00:00.000Z",
      attachments: [
        {
          id: "File01",
          notebookId: "book01",
          filename: "bed.pdf",
          mimeType: "application/pdf",
          sizeBytes: 1,
          kind: "file",
          createdBy: null,
          createdAt: options.now,
        },
      ],
    }),
  );
const rowOf = (html: string, key: string) =>
  new RegExp(`data-nb-key="p:${key}"[\\s\\S]*?(?=<div class="nb-prop"|<button type="button" class="nb-prop-add"|<nav|$)`).exec(html)![0];
const words = (html: string) => html.replace(/<[^>]*>/g, "|").replace(/\|+/g, "|");

test("a person stands by today's name, two with one name by their accounts, and a deleted or unknown account says so", () => {
  const row = rowOf(noteHeadHtml(state(), options), "owner");
  expect(words(row)).toContain("Ada Renz (ada)");
  expect(words(row)).toContain("Ada Renz (ada.r)");
  expect(words(row)).toContain("Deleted account");
  expect(words(row)).toContain("Unknown account");
  expect(row).toContain(`/api/accounts/users/${TWIN}/avatar?rev=abc`);
  expect(words(row)).not.toContain(GONE!);
});

test("tags and links open what they name, and a note nobody tells the reader about shows only what the text holds", () => {
  const html = noteHeadHtml(state(), { ...options, addsTags: true });
  expect(rowOf(html, "topics").match(/ nb-tag"/g)).toHaveLength(2);
  const related = rowOf(html, "related");
  expect(related).toContain("Seed &lt;list&gt;");
  expect(related).toContain("🌱");
  expect(words(related)).toContain("note://note08");
  expect(related).toContain('href="https://example.com/a"');
  expect(words(related)).toContain("example.com/a");
  // No link lies in a button.
  for (const button of html.match(/<button[\s\S]*?<\/button>/g)!) expect(button).not.toContain("<a ");
  // The row "Tags" tells only those that stand in no property.
  const tags = /data-nb-key="tags"[\s\S]*?<\/div>/.exec(html)![0];
  expect(words(tags)).toContain("harvest");
  expect(words(tags)).not.toContain("garden");
});

test("a fact that stands as a property is missing in the line, and cannot be changed", () => {
  const html = noteHeadHtml(state(), { ...options, addsTags: true });
  expect(/<div class="nb-title-meta"[^>]*>([\s\S]*?)<\/div>/.exec(html)![1]).toBe("");
  for (const key of ["made", "changed", "from", "to", "papers", "steps"]) expect(rowOf(html, key)).not.toContain("data-nb-value");
  expect(words(rowOf(html, "steps"))).toContain("1 of 3");
  expect(words(rowOf(html, "papers"))).toContain("bed.pdf");
  // The name of the property says "last changed" already.
  expect(words(rowOf(html, "changed"))).toContain("|Ada Renz · Nov 19, 13:00|");
  expect(printedValues(state(), options).facts.get("changed")).toBe("Ada Renz · Nov 19, 13:00");
  const only = noteHeadHtml(state([{ key: "steps", name: "Steps", kind: "tasks" }]), options);
  const line = /<div class="nb-title-meta"[^>]*>([\s\S]*?)<\/div>/.exec(only)![1]!;
  expect(line).toContain('data-nb-part="links"');
  expect(line).not.toContain('data-nb-part="tasks"');
});

test("print and PDF tell the same words", () => {
  const { nameOf, facts } = printedValues(state(), options);
  const { html } = renderNotebookBook({ markdown: text, notebookId: "book01", locale: "en", print: true, properties, nameOf, facts });
  const printed = [...html.matchAll(/md-data-key">([^<]*)<\/dt><dd class="md-data-value">([^<]*)/g)].map(([, name, value]) => [
    name,
    value,
  ]);
  expect(Object.fromEntries(printed)).toMatchObject({
    Owner: "Ada Renz (ada), Ada Renz (ada.r), Deleted account, Unknown account",
    Topics: "#garden, #soil",
    Related: "Seed &lt;list&gt;, note://note08, example.com/a",
    From: "Seed &lt;list&gt;",
    To: "Seed &lt;list&gt;",
    Papers: "bed.pdf",
    Steps: "1 of 3",
  });
  expect(printed.map(([name]) => name)).toEqual(properties.map(({ name }) => name));
});
