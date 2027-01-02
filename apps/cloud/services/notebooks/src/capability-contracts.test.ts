import { expect, test } from "bun:test";
import { noteTags } from "@k2b/editor/markdown/lib/note-tags";
import { normalizeTag } from "@k2b/editor/markdown/lib/tags";
import {
  ActivityDataSchema,
  CommentDataSchema,
  NotebookDataSchema,
  NotebookListInputSchema,
  NoteChildrenInputSchema,
  NoteDetailDataSchema,
  NoteEditInputSchema,
  NoteMoveInputSchema,
  NoteTreeInputSchema,
  TagNotesInputSchema,
} from "./capability-contracts";

test("existing reader fields and accepted tree requests survive compact additions", () => {
  expect(Object.keys(NotebookDataSchema.shape)).toEqual([
    "id",
    "name",
    "description",
    "icon",
    "homepageNoteId",
    "permission",
    "createdAt",
    "updatedAt",
    "links",
    // Additive standard reader view for consumers such as discussion providers.
    "view",
  ]);
  for (const key of ["id", "notebookId", "noteId", "authorUserId", "authorDisplayName", "content", "createdAt", "updatedAt"]) {
    expect(CommentDataSchema.shape).toHaveProperty(key);
  }
  for (const key of [
    "content",
    "contentOffset",
    "contentLength",
    "contentHash",
    "contentComplete",
    "nextContentOffset",
    "blocks",
    "blocksTruncated",
  ]) {
    expect(NoteDetailDataSchema.shape).toHaveProperty(key);
  }
  expect(NoteTreeInputSchema.parse({ notebookId: "abc123", limit: 2000 }).limit).toBe(2000);
  expect(NotebookListInputSchema.parse({}).minimumPermission).toBe("read");
});

test("compact paths keep local bounds without requiring new inputs on existing edits", () => {
  expect(NoteChildrenInputSchema.parse({ notebookId: "abc123" })).toEqual({ notebookId: "abc123", limit: 25 });
  expect(NoteChildrenInputSchema.safeParse({ notebookId: "abc123", parentId: "not-an-id" }).success).toBeFalse();
  const edit = { noteId: "def456", operations: [{ kind: "append", content: "Useful text" }] };
  expect(NoteEditInputSchema.safeParse(edit).success).toBeTrue();
  expect(NoteEditInputSchema.parse({ ...edit, blockLimit: 0 }).blockLimit).toBe(0);
  expect(NoteEditInputSchema.safeParse({ ...edit, blockLimit: 501 }).success).toBeFalse();
});

test("move supports an optional parent and mutually exclusive placements", () => {
  for (const placement of [{}, { position: 0 }, { position: 99 }, { before: "abc123" }, { after: "abc123" }]) {
    expect(NoteMoveInputSchema.safeParse({ noteId: "def456", ...placement }).success).toBeTrue();
    expect(NoteMoveInputSchema.safeParse({ noteId: "def456", parentId: null, ...placement }).success).toBeTrue();
  }
  for (const placement of [
    { position: -1 },
    { position: 0.5 },
    { position: "first" },
    { position: "last" },
    { before: "abc123", after: "ghi789" },
    { position: 0, before: "abc123" },
    { position: 99, after: "abc123" },
  ]) {
    expect(NoteMoveInputSchema.safeParse({ noteId: "def456", ...placement }).success).toBeFalse();
  }
  const ambiguous = NoteMoveInputSchema.safeParse({ noteId: "def456", before: "abc123", after: "ghi789" });
  if (!ambiguous.success) expect(ambiguous.error.issues[0]?.message).toContain("at most one placement");
});

test("only append accepts the explicit exact separator and existing bounds still apply", () => {
  const operation = { kind: "append", content: "fragment", separator: "none" } as const;
  expect(NoteEditInputSchema.parse({ noteId: "abc123", operations: [operation] }).operations).toEqual([operation]);
  for (const kind of ["prepend", "set-content", "append-block"]) {
    expect(NoteEditInputSchema.safeParse({ noteId: "abc123", operations: [{ ...operation, kind, name: "block" }] }).success).toBeFalse();
  }
  expect(NoteEditInputSchema.safeParse({ noteId: "abc123", operations: [{ ...operation, separator: "paragraph" }] }).success).toBeFalse();
  expect(NoteEditInputSchema.safeParse({ noteId: "abc123", operations: Array(21).fill(operation) }).success).toBeFalse();
  expect(
    NoteEditInputSchema.safeParse({ noteId: "abc123", operations: [{ ...operation, content: "x".repeat(10_001) }] }).success,
  ).toBeFalse();
});

test("activity links use bounded same-origin semantic paths", () => {
  const href = ActivityDataSchema.element.shape.href;
  expect(href.parse(undefined)).toBeUndefined();
  expect(href.parse("/open/notebooks.annotation/~11111111-1111-4111-8111-111111111111")).toContain("/open/");
  expect(href.parse(`/${"x".repeat(2047)}`)).toHaveLength(2048);
  for (const value of [
    "https://example.invalid",
    "//example.invalid",
    "javascript:alert(1)",
    "/\\example.invalid",
    "/path\nnext",
    "",
    `/${"x".repeat(2048)}`,
  ])
    expect(href.safeParse(value).success).toBeFalse();
});

test("tag.notes takes every name that it took before the rule for tags, and asks the index for the same tag", () => {
  // The pattern and the length that were published.
  const before = /^[a-zA-Z][\w-]*(?:\/[\w-]+)*$/;
  const signs = ["a", "Z", "9", "-", "_", "/"];
  let names = [""];
  const all: string[] = [];
  for (let length = 1; length <= 5; length++) {
    names = names.flatMap((name) => signs.map((sign) => name + sign));
    all.push(...names.filter((name) => before.test(name)));
  }
  expect(all.length).toBeGreaterThan(1_000);
  for (const letter of "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz") all.push(letter, `${letter}0123456789-_/${letter}`);
  all.push("x".repeat(128), `A${"/b".repeat(63)}c`, `T${"-".repeat(127)}`);
  for (const name of all) {
    expect(before.test(name) && name.length <= 128, name).toBe(true);
    expect(TagNotesInputSchema.safeParse({ notebookId: "Book01", tag: name }).success, name).toBe(true);
    // The index held the name in small letters, and the query asked for it in small letters.
    expect(normalizeTag(name), name).toBe(name.toLowerCase());
    expect(noteTags(`See #${name} here`), name).toEqual([name.toLowerCase()]);
  }
});
