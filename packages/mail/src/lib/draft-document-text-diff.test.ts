import { expect, test } from "bun:test";
import { compileDraftTextChanges } from "./draft-document-text-diff";

const result = (before: string, next: string) => {
  const changes = compileDraftTextChanges(before, next);
  expect(
    changes
      .filter((part) => !part.added)
      .map((part) => part.value)
      .join(""),
  ).toBe(before);
  expect(
    changes
      .filter((part) => !part.removed)
      .map((part) => part.value)
      .join(""),
  ).toBe(next);
};

for (const size of [4096, 65536, 2 * 1024 * 1024]) {
  test(`signature insertion and small disjoint template edits at ${size} UTF-16 units`, () => {
    const body = "A realistic shared draft line.\n".repeat(Math.ceil(size / 31)).slice(0, size);
    result(body.slice(0, -256), body.slice(0, -256) + "\nRegards, Ada\n".repeat(16));
    result(body, body.replace("shared", "edited").slice(0, -6) + "ending");
    expect(() => compileDraftTextChanges("a".repeat(size), "b".repeat(size))).toThrow("editing budget");
    expect(() => compileDraftTextChanges("ab".repeat(size / 2), "ac".repeat(size / 2))).toThrow("editing budget");
  });
}

for (const [before, next] of [
  ["Hello 🌍", "Hello 🌎"],
  ["x𐀀tail", "y𐐀tail"],
  ["🌍🌎", "🌎"],
  ["", "🌍"],
  ["🌍", ""],
]) {
  test(`unchanged edges retain complete code points: ${JSON.stringify(before)} to ${JSON.stringify(next)}`, () => {
    result(before!, next!);
    for (const part of compileDraftTextChanges(before!, next!)) expect(part.value.isWellFormed()).toBe(true);
  });
}
