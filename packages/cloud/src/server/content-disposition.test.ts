import { describe, expect, test } from "bun:test";
import { contentDisposition } from "./content-disposition";

/** Name, plain name for old programs, value of `filename*`. */
const names: [string, string, string][] = [
  ["Report.pdf", "Report.pdf", "Report.pdf"],
  ["Q3 review.pdf", "Q3 review.pdf", "Q3%20review.pdf"],
  ["Offer – March 📄.pdf", "Offer _ March __.pdf", "Offer%20%E2%80%93%20March%20%F0%9F%93%84.pdf"],
  ["Team – 2027.ics", "Team _ 2027.ics", "Team%20%E2%80%93%202027.ics"],
  ["Über € „quoted“ 見積.txt", "_ber _ _quoted_ __.txt", "%C3%9Cber%20%E2%82%AC%20%E2%80%9Equoted%E2%80%9C%20%E8%A6%8B%E7%A9%8D.txt"],
  [`a"b\\c'd(e)f*g%h.txt`, "a_b_c'd(e)f*g%h.txt", "a%22b%5Cc%27d%28e%29f%2Ag%25h.txt"],
  ["line\r\nbreak\ttab\u0000nul\u007f.txt", "line__break_tab_nul_.txt", "line%0D%0Abreak%09tab%00nul%7F.txt"],
  ["half \ud83d.txt", "half _.txt", "half%20%EF%BF%BD.txt"],
];

describe("contentDisposition", () => {
  for (const [name, plain, exact] of names)
    test(`writes ${JSON.stringify(name)} as a header that a response accepts`, () => {
      const value = contentDisposition(name, "attachment");
      expect(value).toBe(`attachment; filename="${plain}"; filename*=UTF-8''${exact}`);
      expect(new Response(null, { headers: { "Content-Disposition": value } }).headers.get("Content-Disposition")).toBe(value);
      expect(decodeURIComponent(exact)).toBe(name.toWellFormed());
    });

  test("says whether the browser shows or saves the file", () => {
    expect(contentDisposition("photo.png", "inline")).toBe(`inline; filename="photo.png"; filename*=UTF-8''photo.png`);
  });

  test("names no file for an empty name", () => {
    expect(contentDisposition("", "attachment")).toBe("attachment");
    expect(contentDisposition("", "inline")).toBe("inline");
  });
});
