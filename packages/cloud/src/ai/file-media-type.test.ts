import { expect, test } from "bun:test";
import { aiUploadFileName } from "./file-media-type";

const EMOJI = "\u{1F600}";
const nameOf = (name: string) => aiUploadFileName(new File([], name));

test("the name of an upload has at most 160 characters and never ends in half a one", () => {
  const names: [name: string, stored: string][] = [
    ["invoice.pdf", "invoice.pdf"],
    [`${EMOJI}.pdf`, `${EMOJI}.pdf`],
    ["a/b\\c.pdf", "a_b_c.pdf"],
    // The cut falls into the emoji, right before it, and right behind it.
    [`${"a".repeat(159)}${EMOJI}.pdf`, "a".repeat(159)],
    [`${"a".repeat(160)}${EMOJI}.pdf`, "a".repeat(160)],
    [`${"a".repeat(158)}${EMOJI}.pdf`, `${"a".repeat(158)}${EMOJI}`],
    [EMOJI.repeat(100), EMOJI.repeat(80)],
    [`a${EMOJI.repeat(100)}`, `a${EMOJI.repeat(79)}`],
  ];
  for (const [name, stored] of names) expect(nameOf(name)).toBe(stored);
});

test("a name whose normal form is longer still has at most 160 characters in that form", () => {
  const name = nameOf("\uFB2C".repeat(160));
  expect(name).toHaveLength(160);
  expect(name.normalize("NFC")).toBe(name);
});
