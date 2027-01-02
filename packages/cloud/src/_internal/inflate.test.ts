import { expect, test } from "bun:test";
import { deflateRawSync, constants as zlib } from "node:zlib";
import { inflate } from "./inflate";

const texts = {
  empty: "",
  short: ".a{color:red}",
  repeated: "a".repeat(100_000),
  sheet: Array.from({ length: 4000 }, (_, index) => `.k2-part-${index}{color:var(--ink-${index % 17});padding:${index}px}`).join("\n"),
  signs: "ä€😀\u{eb4c}".repeat(500),
};

// Level 0 stores, a fixed table and one made for the text are the other two kinds of blocks.
for (const [name, text] of Object.entries(texts))
  for (const options of [{ level: 0 }, { level: 1 }, { level: 9 }, { strategy: zlib.Z_FIXED }, { strategy: zlib.Z_HUFFMAN_ONLY }])
    test(`unpacks the ${name} text packed with ${JSON.stringify(options)}`, () => {
      const data = Buffer.from(text);
      expect(Buffer.from(inflate(deflateRawSync(data, options), data.length)).equals(data)).toBe(true);
    });

test("works alone from its own text, as in the head of a page", () => {
  const alone = new Function(`return (${inflate})`)() as typeof inflate;
  expect(Buffer.from(alone(deflateRawSync(texts.sheet), texts.sheet.length)).toString()).toBe(texts.sheet);
});
