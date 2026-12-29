import { expect, test } from "bun:test";
import { asFileStem, nameAs } from "./fileName";

test("a file in another format has the name of the photo and the ending of that format", () => {
  expect(nameAs("IMG_0001.HEIC", "image/jpeg")).toBe("IMG_0001.jpg");
  expect(nameAs("drawing.v2.svg", "image/png")).toBe("drawing.v2.png");
  expect(nameAs("scan", "image/webp")).toBe("scan.webp");
  // Only the ending of a picture goes, and only one.
  expect(nameAs("Walk 12.5 km", "image/jpeg")).toBe("Walk 12.5 km.jpg");
  expect(nameAs("photo.png.jpg", "image/png")).toBe("photo.png.png");
});

test("a name that a person wrote becomes one that every system can store", () => {
  const names: [written: string, stored: string][] = [
    ["Summer", "Summer"],
    ["  my.garden.v2  ", "my.garden.v2"],
    // The ending stands beside the field already.
    ["Summer.jpg", "Summer"],
    ["Summer.PNG ", "Summer"],
    ['in/out: "a\\b" <1|2>*?', "in-out- -a-b- -1-2---"],
    ["../../secret", "-..-secret"],
    [".hidden", "hidden"],
    ["the end...", "the end"],
    ["tab\tand\nline\u0000", "tabandline"],
    ["photo\u202egnp", "photognp"],
    ["Größe äöü 写真 👨‍👩‍👧", "Größe äöü 写真 👨‍👩‍👧"],
    ["   ", ""],
    ["...", ""],
    [".jpg", ""],
  ];
  for (const [written, stored] of names) expect([written, asFileStem(written)]).toEqual([written, stored]);
});

test("a very long name is cut between two characters, with room for its ending", () => {
  const bytes = (text: string) => new TextEncoder().encode(text).length;
  expect(asFileStem("a".repeat(400))).toBe("a".repeat(240));
  const wide = asFileStem("📷".repeat(100));
  expect([bytes(wide), wide]).toEqual([240, "📷".repeat(60)]);
  expect(asFileStem(`${"a".repeat(239)}é`)).toBe("a".repeat(239));
});
