import { describe, expect, test } from "bun:test";
import { kindSource, standIn } from "./lightbox-sign";

// The name of an item is for people: an application may give a title or a time instead of the name of the file.
describe("a picture made of a file", () => {
  for (const [name, path, expected] of [
    ["Scan.tiff", "Scan.tiff.webp", true],
    ["Meadow.webp", "Meadow.webp.webp", true],
    ["Plan.PDF", "previews/Plan.PDF.webp", true],
    ["Notes.md", "Notes.md.txt", true],
    ["Angebot #12.pdf", "Angebot #12.pdf.webp", true],
    ["Was nun?.docx", "Was nun?.docx.webp", true],
    ["Wiese #3.tiff", "Fotos #1/Wiese #3.tiff.webp", true],
    ["Angebot #12.pdf", "Budget #1/Angebot #12.pdf", false],
    ["28.12.26, 09:15:30", "/dictations/recording.wav", false],
    ["12/28/26, 9:15:30 AM", "/dictations/recording.wav", false],
    ["Umsatz 3.2026", "/charts/umsatz.png", false],
    ["Umsatz 3.2026", "/charts/Umsatz 3.2026.png", false],
    ["Comparison with data.csv", "/charts/comparison.png", false],
    ["Photo.jpeg", "charts/photo.jpg", false],
    ["Photo.jpg", "charts/Photo.jpg", false],
    ["Report", "Report.pdf", false],
  ] as const)
    test(`${name} at ${path}: ${expected ? "yes" : "no"}`, () => {
      expect(standIn({ name, file: { path } })).toBe(expected);
    });

  test("an item without a path is never one", () => {
    expect(standIn({ name: "Scan.tiff" })).toBe(false);
  });
});

describe("what tells the kind of a file", () => {
  const cases: [string, Parameters<typeof kindSource>[0], ReturnType<typeof kindSource>][] = [
    [
      "the type before a path that could be a video",
      { name: "28.12.26, 09:15:30", file: { path: "a.webm", mediaType: "audio/webm" } },
      { name: "", mediaType: "audio/webm" },
    ],
    [
      "the type of a path without an ending",
      { name: "Umsatz 3.2026", file: { path: "blob/42", mediaType: "image/png" } },
      { name: "", mediaType: "image/png" },
    ],
    ["the path before the name", { name: "Comparison with data.csv", file: { path: "charts/comparison.m4v" } }, { name: "comparison.m4v" }],
    ["the path in a folder with a #", { name: "Umsatz 3.2026", file: { path: "Budget #1/costs.xlsx" } }, { name: "costs.xlsx" }],
    ["the name when the path says nothing", { name: "Offer.pdf", file: { path: "blob/42" } }, { name: "Offer.pdf" }],
    [
      "a general type does not hide the ending",
      { name: "Costs", file: { path: "costs.xlsx", mediaType: "application/zip" } },
      { name: "costs.xlsx", mediaType: "application/zip" },
    ],
    ["an ending nobody knows stays with the path", { name: "Stairs 2.0", file: { path: "stairs.dwg" } }, { name: "stairs.dwg" }],
    [
      "the name of the file for its picture",
      { name: "Scan.tiff", file: { path: "Scan.tiff.webp", mediaType: "image/webp" } },
      { name: "Scan.tiff" },
    ],
  ];
  for (const [why, item, expected] of cases)
    test(why, () => {
      expect(kindSource(item)).toEqual(expected);
    });
});
