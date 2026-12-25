import { expect, test } from "bun:test";
import { decode, encode, type Format } from "./codec";
import { encodingMessages } from "./messages";

const text = "Grüße 🌱\nzweite Zeile";

test("text goes into each format and back, with umlauts, emoji and line breaks", () => {
  expect(encode("base64", "Grüße 🌱")).toBe("R3LDvMOfZSDwn4yx");
  expect(encode("hex", "Grüße")).toBe("4772c3bcc39f65");
  expect(encode("base32", "Hallo")).toBe("JBQWY3DP");
  for (const format of ["base64", "hex", "base32"] as const) expect(decode(format, encode(format, text))).toEqual({ ok: true, text });
});

test("wrapped and padded values decode, also with a new line at the end", () => {
  expect(decode("base64", "R3LD\nvMOfZQ==\n")).toEqual({ ok: true, text: "Grüße" });
  expect(decode("base64", "R3LDvMOfZQ")).toEqual({ ok: true, text: "Grüße" });
  expect(decode("hex", " 4772C3BCC39F65\n")).toEqual({ ok: true, text: "Grüße" });
  expect(decode("base32", "jbqwy3dp")).toEqual({ ok: true, text: "Hallo" });
});

test("what is not of the format is refused, not guessed", () => {
  const wrong: [Format, string][] = [
    ["base64", "nicht base64!"],
    ["base64", "abcde"],
    ["base64", "ab="],
    ["hex", "abc"],
    ["hex", "zz"],
    ["base32", "JBQ1"],
    ["base32", "A"],
  ];
  for (const [format, data] of wrong) expect(decode(format, data), `${format} ${data}`).toEqual({ ok: false, reason: "format" });
  expect(decode("hex", "ff00ff")).toEqual({ ok: false, reason: "binary" });
});

test("the words are complete in German", () => {
  expect(encodingMessages.check()).toEqual([]);
  expect(encodingMessages.resolve(["de-CH"]).t.formatInputLabel({ format: "Base64" })).toBe("Base64-Eingabe");
  expect(encodingMessages.resolve(["en"]).t.formatOutputLabel({ format: "Base32" })).toBe("Base32 Output");
});
