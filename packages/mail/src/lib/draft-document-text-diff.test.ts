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

const paragraph =
  "Please send the revised delivery schedule and the final offer for the kitchen. We need the dimensions, material samples and installation dates before confirming the order. Thank you for checking these details.";
const revised =
  "We have confirmed the order for the kitchen and reserved the installation dates. The attached offer includes the agreed materials, final dimensions and delivery schedule. Please let us know if anything needs adjusting.";
const middle = "The project notes stay unchanged.\n".repeat(60);
for (const { label, before, next } of [
  {
    label: "a 200-character paragraph replacement in a 2 KB draft",
    before: middle.slice(0, 900) + paragraph.slice(0, 200) + middle.slice(0, 900),
    next: middle.slice(0, 900) + revised.slice(0, 200) + middle.slice(0, 900),
  },
  {
    label: "greeting and signature replacement",
    before: `Hello Ada,\n${middle}\nKind regards,\nSam\nSales team`,
    next: `Dear project team,\n${middle}\nBest wishes,\nAlex\nCustomer service`,
  },
  {
    label: "two distant 60-character sentence replacements",
    before: paragraph.slice(0, 60) + middle + paragraph.slice(60, 120),
    next: revised.slice(0, 60) + middle + revised.slice(60, 120),
  },
  {
    label: "80 scattered single-character corrections",
    before: Array.from({ length: 80 }, (_, i) => `Item ${i}: status x, details unchanged.\n`).join(""),
    next: Array.from({ length: 80 }, (_, i) => `Item ${i}: status y, details unchanged.\n`).join(""),
  },
]) {
  test(`realistic medium edits accept ${label}`, () => result(before, next));
}

test("a complete 201-character replacement exceeds the measured search budget", () => {
  expect(() => compileDraftTextChanges("a".repeat(201), "b".repeat(201))).toThrow("editing budget");
});

test("a genuinely large scattered change is refused", () => {
  const before = Array.from({ length: 2048 }, (_, i) => `Item ${i}: status x, details unchanged.\n`).join("");
  expect(() => compileDraftTextChanges(before, before.replaceAll("status x", "status y"))).toThrow("editing budget");
});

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
