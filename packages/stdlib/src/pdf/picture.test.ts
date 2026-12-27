import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { deflateSync } from "node:zlib";
import { protectedFiles, readable } from "../../test/pdf/collection";
import { chunk, GRAYS, type JpegOptions, jpeg, PNG_START, type PngOptions, png, QUARTERS, swappedProfile } from "../../test/pdf/pictures";
import { apart, nearest, type Place, placesFor, quartersAt, wrongDots } from "../../test/pdf/placed";
import { concat, latin1, RawPdf } from "../../test/pdf/raw-pdf";
import { drawPdfjs, type ReadPdf, readPdfjs } from "../../test/pdf/readers";
import { type PdfError, type PdfPageInfo, type PdfResult, pdf } from ".";
import { openEnd } from "./content";
import { Pace } from "./source";

// pdf.js draws each page before and after, and all dots are compared. scripts/pdf-collection.ts does the same with
// Poppler and with public files.
setDefaultTimeout(30_000);

const data = <T>(result: PdfResult<T>): T => {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.data;
};
const refused = (result: PdfResult<unknown>): PdfError => {
  if (result.ok) throw new Error("expected a refusal");
  return result.error;
};
const text = (bytes: Uint8Array) => Buffer.from(bytes).toString("latin1");
const files = new Map(readable().map((sample) => [sample.name, sample.bytes]));
const file = (name: string) => files.get(name)!;
const pagesOf = async (bytes: Uint8Array): Promise<PdfPageInfo[]> => {
  const info = data(await pdf.inspect(bytes));
  if (info.protection === "password") throw new Error("unreachable");
  return info.pages;
};
/** Everything that a reader finds except what the pages draw. */
const around = ({ pages, ...rest }: ReadPdf) => ({ ...rest, pages: pages.map((page) => ({ ...page, drawn: "" })) });

/** Places a picture and finds out what is wrong with each page. */
const place = async (bytes: Uint8Array, picture: Uint8Array, places: readonly Place[], options?: Parameters<typeof wrongDots>[4]) => {
  const result = data(await pdf.placePicture(bytes, picture, places));
  const [pages, before, after] = [await pagesOf(bytes), await drawPdfjs(bytes), await drawPdfjs(result.bytes)];
  expect(after).toHaveLength(before.length);
  const wrong = pages.flatMap((page, index) =>
    wrongDots(
      before[index]!,
      after[index]!,
      page,
      places.filter(({ page }) => page === index + 1),
      options,
    ).map((problem) => `page ${index + 1}: ${problem}`),
  );
  return { ...result, wrong, pages, after };
};

describe("on every page of every file of the collection", () => {
  for (const [name, bytes] of files)
    test(name, async () => {
      const [input, picture] = [bytes.slice(), png()];
      const { bytes: result, wrong } = await place(bytes, picture, placesFor(await pagesOf(bytes)), { hole: true });
      expect(wrong).toEqual([]);
      expect(around(await readPdfjs(result))).toEqual(around(await readPdfjs(bytes)));
      expect(await pagesOf(result)).toEqual(await pagesOf(bytes));
      expect(bytes).toEqual(input);
      expect(picture).toEqual(png());
    });
});

/** A file with one page that has this content and these entries. */
const onePage = (
  contents: string | readonly string[] | undefined,
  { entries = "/MediaBox [0 0 300 200]", resources = true, deflate = false } = {},
) => {
  const draft = new RawPdf();
  const [catalog, tree] = [draft.reserve(), draft.reserve()];
  const font = draft.add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const hidden = draft.add("<< /Type /OCG /Name (hidden) >>");
  const streams = [contents ?? []].flat().map((content) => `${draft.stream("", content, deflate)} 0 R`);
  const value = contents === undefined ? "" : `/Contents ${typeof contents === "string" ? streams[0] : `[${streams.join(" ")}]`}`;
  const lists = resources ? `/Resources << /Font << /F1 ${font} 0 R >> /Properties << /Off ${hidden} 0 R >> >>` : "";
  const page = draft.add(`<< /Type /Page /Parent ${tree} 0 R ${entries} ${value} ${lists} >>`);
  draft.set(tree, `<< /Type /Pages /Count 1 /Kids [${page} 0 R] >>`);
  draft.set(catalog, `<< /Type /Catalog /Pages ${tree} 0 R /OCProperties << /OCGs [${hidden} 0 R] /D << /OFF [${hidden} 0 R] >> >> >>`);
  return draft.build(catalog);
};
const PLACE: Place = { page: 1, x: 150, y: 20, width: 120, height: 60 };
const PAPER = [128, 230, 230] as const;
const COLORED = "0.502 0.902 0.902 rg 0 0 300 200 re f";

describe("where the picture lands", () => {
  const content = "0.2 0.4 0.6 rg 20 20 60 30 re f BT /F1 14 Tf 20 70 Td (made up) Tj ET";
  const boxes = {
    "a plain page": "/MediaBox [0 0 300 300]",
    "a crop box that does not start at zero": "/MediaBox [0 0 700 700] /CropBox [40 60 340 360]",
    "a media box with negative values": "/MediaBox [-150 -250 150 50]",
    "a media box from the top right": "/MediaBox [300 310 0 10]",
    "a crop box larger than the page": "/MediaBox [5 5 305 305] /CropBox [-90 -90 900 900]",
    "a crop box that starts on the page and is wider": "/MediaBox [0 0 330 340] /CropBox [30 40 700 800]",
    "a larger unit": "/MediaBox [0 0 150 150] /UserUnit 2",
    "a larger unit and a crop box": "/MediaBox [0 0 350 350] /CropBox [100 50 250 200] /UserUnit 2",
  };
  for (const [name, entries] of Object.entries(boxes))
    for (const turn of [0, 90, 180, 270, -90, 450])
      test(`${name}, turned by ${turn}`, async () => {
        // Not in the middle, so that every mistake shows.
        const places = [
          { page: 1, x: 10, y: 20, width: 100, height: 50 },
          { page: 1, x: 220, y: 230, width: 60, height: 40 },
        ];
        const { wrong } = await place(onePage(content, { entries: `${entries} /Rotate ${turn}` }), png(), places, { hole: true });
        expect(wrong).toEqual([]);
      });
  test("up to the edges, also when inspect rounded the size", async () => {
    const bytes = onePage(content, { entries: "/MediaBox [0 0 200.12345 100.98765]" });
    const [page] = await pagesOf(bytes);
    expect(page).toMatchObject({ width: 200.123, height: 100.988 });
    expect((await pdf.placePicture(bytes, png(), [{ page: 1, x: 0, y: 0, width: page!.width, height: page!.height }])).ok).toBe(true);
  });
  test("without a height it keeps its proportions, also when a camera was turned", async () => {
    const bytes = onePage(content, { entries: "/MediaBox [0 0 300 300]" });
    for (const [picture, height] of [
      [png({ width: 40, height: 24 }), 60],
      [jpeg({ width: 40, height: 24, turn: 1 }), 60],
      [jpeg({ width: 40, height: 24, turn: 6 }), 100 / 0.6],
    ] as const) {
      const [without, with_] = [
        await pdf.placePicture(bytes, picture, [{ page: 1, x: 120, y: 20, width: 100 }]),
        await pdf.placePicture(bytes, picture, [{ page: 1, x: 120, y: 20, width: 100, height }]),
      ];
      expect(await drawPdfjs(data(without).bytes)).toEqual(await drawPdfjs(data(with_).bytes));
    }
  });
});

describe("whatever the content of the page leaves behind", () => {
  const box = "1 0 0 rg 20 20 60 30 re f";
  const contents: Record<string, string | string[] | undefined> = {
    "a smaller scale": `0.5 0 0 0.5 10 10 cm ${box}`,
    "a turned page in two saved states": `q 0 1 -1 0 200 0 cm q 2 0 0 2 0 0 cm ${box}`,
    "states that are closed": `q 2 0 0 2 0 0 cm ${box} Q ${box}`,
    "a restore too many, behind a change": `0.5 0 0 0.5 60 0 cm Q ${box} q Q Q Q ${box}`,
    "a clip": `${box} 0 0 90 90 re W n`,
    "an open text": "BT /F1 12 Tf 20 20 Td (open) Tj",
    "a text that clips": "BT /F1 40 Tf 7 Tr 20 20 Td (open) Tj",
    "an open layer that is hidden": `${box} /OC /Off BDC 0 0 50 50 re f`,
    "two open marks, one state and a text": "/A BMC q /OC /Off BDC BT /F1 12 Tf 20 20 Td (open) Tj",
    "letters in texts, comments, names and lists": `BT /F1 12 Tf 20 60 Td (a Q \\) \\\\) Tj (q (Q q) Q) Tj <51> Tj ET % Q q Q\n/Q MP /q << /Q (q) /L [/q (Q)] >> DP 0.5 0 0 0.5 0 0 cm ${box}`,
    "numbers without a space behind them": `q 0.5 0 0 0.5 0 0cm ${box} 0Q ${box}`,
    "a picture in the content": `q 40 0 0 40 20 20 cm BI /W 4 /H 4 /BPC 8 /CS /G ID  Q EI\x80q Q\x00\x01EI\xff EI Q 0.5 0 0 0.5 0 0 cm ${box}`,
    "a picture packed twice in the content": `q 40 0 0 40 20 20 cm BI /W 2 /H 2 /BPC 8 /CS /G /Filter [ /ASCIIHexDecode /AHx ] ID 3030\n EI Q 4646 383046463E> EI Q 0.5 0 0 0.5 0 0 cm ${box}`,
    "a packed picture in the content": `q 40 0 0 40 20 20 cm BI /W 2 /H 2 /BPC 8 /CS /G /F [/AHx] ID 00FF\n80FF> EI Q 0.5 0 0 0.5 0 0 cm ${box}`,
    ...Object.fromEntries(
      Object.entries({
        "a text": "EI\nQ\nBT\n(\xc4) Tj ET",
        "a text on the same line": "EI\nQ BT/F1 9 Tf(\xc4)Tj ET",
        "a text as the first value": "EI (\xc4\xd6 \\) (EI) x) pop Q",
        "a comment": "EI Q % \xc4\xd6\n",
        "a comment at once": "EI %\xc4\xd6\nQ",
        "a name": "EI /\xc4\xd6 MP Q",
        "a word that nobody knows": "EI \xc4\xd6 Q",
      }).flatMap(([name, rest]) => [
        [
          `a picture in the content, then ${name} with other letters`,
          `/F1 20 Tf q 40 0 0 40 20 120 cm BI /W 2 /H 2 /BPC 8 /CS /G ID abcd\n${rest} 0.5 0 0 0.5 0 0 cm ${box}`,
        ],
        [
          `a packed picture in the content, then ${name} with other letters`,
          `/F1 20 Tf q 40 0 0 40 20 120 cm BI /W 2 /H 2 /BPC 8 /CS /G /F /AHx ID 00FF80FF> ${rest} 0.5 0 0 0.5 0 0 cm ${box}`,
        ],
      ]),
    ),
    "several parts": ["q 0.5 0 0 0.5 0 0 cm", box, "Q q 2 0 0 2 0 0 cm", box],
    "several parts with a restore too many": ["0.5 0 0 0.5 0 0 cm Q", `${box} q`, "Q Q"],
    "no parts": [],
    "no content": undefined,
  };
  for (const [name, content] of Object.entries(contents))
    for (const deflate of [false, true])
      test(`${name}${deflate ? ", packed" : ""}`, async () => {
        const bytes = onePage(content, { deflate });
        const input = bytes.slice();
        expect((await place(bytes, png(), [PLACE], { hole: true })).wrong).toEqual([]);
        expect(bytes).toEqual(input);
      });
  test("no resources", async () => {
    expect((await place(onePage(box, { resources: false }), png(), [PLACE], { hole: true })).wrong).toEqual([]);
  });
  test("content that ends in the middle", async () => {
    for (const content of ["(never ends", "[1 2", "/P << /MCID 0", "<41", "BI /W 1 /H 1 ID abc"])
      expect(refused(await pdf.placePicture(onePage(`${box} ${content}`), png(), [PLACE]))).toMatchObject({ code: "DAMAGED" });
  });
  test("the end of a picture is the first one that content can follow", async () => {
    const start = "q BI /W 2 /H 2 /BPC 8 /CS /G ID ";
    for (const [content, states] of [
      // The next picture has an end as well. What stands between them counts.
      [`${start}abcd EI (\xc4) Tj q q ${start}abcd EI Q`, 3],
      [`${start}abcd EI % \xc4\nQ ${start}abcd EI Q`, 0],
      // These bytes of a picture look like an end.
      [`${start}a EI \x80 q EI \0\0\0 q EI 7 q\xff EI Q`, 0],
      [`${start}abcd EI`, 1],
      // Only a part of what follows is read, and it can end inside a word.
      ...[124, 125, 126, 127, 128].map((spaces) => [`${start}abcd EI${" ".repeat(spaces)}SCN q ${start}abcd EI Q`, 2] as const),
    ] as const)
      expect({ content, ...(await openEnd(latin1(content), new Pace())) }).toMatchObject({ content, states, cleaned: false });
  });
  test("a list that names one long part many times", async () => {
    for (const deflate of [false, true]) {
      const draft = new RawPdf();
      const [catalog, tree] = [draft.reserve(), draft.reserve()];
      const part = draft.stream("", " ".repeat(1024 * 1024), deflate);
      const page = (count: number) =>
        draft.add(`<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 300 200] /Contents [${`${part} 0 R `.repeat(count)}] >>`);
      draft.set(tree, `<< /Type /Pages /Count 2 /Kids [${page(4)} 0 R ${page(20_000)} 0 R] >>`);
      draft.set(catalog, `<< /Type /Catalog /Pages ${tree} 0 R >>`);
      const bytes = draft.build(catalog);
      expect((await pdf.placePicture(bytes, png(), [PLACE])).ok).toBe(true);
      expect(refused(await pdf.placePicture(bytes, png(), [{ ...PLACE, page: 2 }]))).toMatchObject({ code: "TOO_LARGE" });
    }
  });
  test("many pages that share one long content", async () => {
    for (const deflate of [false, true]) {
      const draft = new RawPdf();
      const [catalog, tree] = [draft.reserve(), draft.reserve()];
      const content = draft.stream("", " ".repeat(200_000), deflate);
      const count = 500;
      const pages = Array.from({ length: count }, () =>
        draft.add(`<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 300 200] /Contents ${content} 0 R >>`),
      );
      draft.set(tree, `<< /Type /Pages /Count ${count} /Kids [${pages.map((page) => `${page} 0 R`).join(" ")}] >>`);
      draft.set(catalog, `<< /Type /Catalog /Pages ${tree} 0 R >>`);
      const bytes = draft.build(catalog);
      const places = pages.map((_, index) => ({ ...PLACE, page: index + 1 }));
      expect((await pdf.placePicture(bytes, png(), places.slice(0, 20))).ok).toBe(true);
      expect(refused(await pdf.placePicture(bytes, png(), places)).code).toBe("TOO_LARGE");
    }
  });
  test("a long row of one letter: the time grows with its length, and the work can be cancelled", async () => {
    for (const start of ["", "BI /F", "BI ID ", "BI /F /A85 ID "])
      for (const letters of [
        " ",
        "0",
        "(",
        "[",
        "<",
        "<<",
        "/",
        "/F ",
        "q ",
        "Q ",
        "BT ",
        "BI ID ",
        "E",
        "EI ",
        "EI (",
        "EI [[[[[[[[ x ",
        "%",
        "a",
      ]) {
        const run = async (count: number, signal?: AbortSignal) => {
          const result = await pdf.placePicture(onePage(start + letters.repeat(count / letters.length)), png(), [PLACE], { signal });
          return result.ok ? "ok" : result.error.code;
        };
        const time = async (count: number) => {
          const from = performance.now();
          expect(["ok", "DAMAGED"]).toContain(await run(count));
          return performance.now() - from;
        };
        const [half, full] = [await time(300_000), await time(600_000)];
        // With the square of the length it would take four times as long.
        expect({ start, letters, quick: full < half * 3 + 300 }).toEqual({ start, letters, quick: true });
      }
    const control = new AbortController();
    setTimeout(() => control.abort());
    const work = pdf.placePicture(onePage("q ".repeat(5_000_000)), png(), [PLACE], { signal: control.signal });
    expect(refused(await work).code).toBe("ABORTED");
  });
});

test("one picture in several places is in the file once", async () => {
  const picture = png({ width: 300, height: 200, depth: 16 });
  const places = [1, 2, 3, 4, 5].flatMap((page) => [0, 90].map((y) => ({ page, x: 100, y, width: 120, height: 60 })));
  const first = await place(file("plain"), picture, places, { hole: true });
  expect(first.wrong).toEqual([]);
  expect(text(first.bytes).match(/\/SMask/g)).toHaveLength(1);
  // A picture that comes later gets a name that is still free.
  const second = await place(first.bytes, jpeg(), [{ page: 1, x: 10, y: 200, width: 60, height: 60 }]);
  expect(second.wrong).toEqual([]);
});

describe("kinds of pictures", () => {
  /** The colors in the middle of the four quarters, on a page with a color, so that transparency shows. */
  const drawn = async (picture: Uint8Array) => {
    const { after, pages, wrong } = await place(onePage(COLORED), picture, [PLACE], { tolerance: 255 });
    expect(wrong).toEqual([]);
    return quartersAt(after[0]!, pages[0]!, PLACE);
  };
  const kinds: Required<Pick<PngOptions, "kind" | "depth">>[] = [
    ...([1, 2, 4, 8, 16] as const).map((depth) => ({ kind: 0 as const, depth })),
    ...([1, 2, 4, 8] as const).map((depth) => ({ kind: 3 as const, depth })),
    ...([2, 4, 6] as const).flatMap((kind) => ([8, 16] as const).map((depth) => ({ kind, depth }))),
  ];
  for (const { kind, depth } of kinds)
    for (const interlaced of [false, true])
      for (const clear of kind < 4 ? [false, true] : [false])
        test(`PNG kind ${kind} with ${depth} bits${interlaced ? ", interlaced" : ""}${clear ? ", with a clear color" : ""}`, async () => {
          const gray = (value: number) => [value, value, value] as const;
          const grays = (depth === 1 ? [0, 255, 255, 0] : GRAYS).map(gray);
          const colors = kind === 0 || kind === 4 ? grays : [0, 1, 2, 3].map((index) => QUARTERS[depth === 1 ? index % 2 : index]!);
          const covered = colors.map((color) => {
            if (!clear) return color;
            if (color.join() === colors[0]!.join()) return PAPER;
            const half = kind === 3 && color.join() === colors[1]!.join();
            return half ? ([0, 1, 2].map((i) => Math.round((color[i]! + PAPER[i]!) / 2)) as [number, number, number]) : color;
          });
          for (const [index, color] of (await drawn(png({ kind, depth, interlaced, clear, width: 43, height: 27 }))).entries())
            expect({ index, color, apart: apart(color, covered[index]!) < 4 }).toEqual({ index, color, apart: true });
        });
  test("the middle of a picture with transparency shows the page", async () => {
    for (const kind of [4, 6] as const)
      for (const depth of [8, 16] as const)
        for (const interlaced of [false, true]) {
          const { wrong } = await place(onePage(COLORED), png({ kind, depth, interlaced }), [PLACE], { hole: true, tolerance: 60 });
          expect(wrong.filter((problem) => problem.includes("middle"))).toEqual([]);
        }
  });
  const jpegs: JpegOptions[] = [
    ...(["usual", "rgb by name", "rgb by Adobe", "cmyk", "cmyk by Adobe", "ycck"] as const).map((colors) => ({ colors })),
    { progressive: true },
    { restarts: true },
    { width: 45, height: 29 },
  ];
  for (const options of jpegs)
    test(`JPEG ${JSON.stringify(options)}`, async () => {
      expect((await drawn(jpeg(options))).map((color) => nearest(color))).toEqual([0, 1, 2, 3]);
    });
  test("JPEG with grays", async () => {
    expect((await drawn(jpeg({ colors: "gray" }))).map(([red]) => red)).toEqual([...GRAYS]);
  });
  /** Which quarter of the stored dots is seen top left, top right, bottom left and bottom right. */
  const seen = [
    [0, 1, 2, 3],
    [1, 0, 3, 2],
    [3, 2, 1, 0],
    [2, 3, 0, 1],
    [0, 2, 1, 3],
    [2, 0, 3, 1],
    [3, 1, 2, 0],
    [1, 3, 0, 2],
  ];
  for (const [index, quarters] of seen.entries())
    for (const little of [false, true])
      test(`JPEG of a camera that was turned: ${index + 1}${little ? ", last byte first" : ""}`, async () => {
        const picture = jpeg({ turn: index + 1, little });
        expect((await drawn(picture)).map((color) => nearest(color))).toEqual(quarters);
        const { bytes } = data(await pdf.placePicture(onePage(""), picture, [PLACE]));
        for (const added of ["Exif", "Cam", "a comment"]) {
          expect(text(picture)).toContain(added);
          expect(text(bytes)).not.toContain(added);
        }
      });
  test("a color profile stays with the picture", async () => {
    const profile = swappedProfile();
    const run = async (picture: Uint8Array) => text(data(await pdf.placePicture(onePage(""), picture, [PLACE])).bytes);
    for (const picture of [png({ kind: 2, profile }), png({ kind: 6, profile }), png({ kind: 3, profile }), jpeg({ profile })])
      expect(await run(picture)).toContain("/ICCBased");
    // One for other colors, or a damaged one, changes nothing.
    for (const picture of [png({ kind: 0, profile }), png({ profile: profile.subarray(0, 200) }), jpeg({ colors: "gray", profile })])
      expect(await run(picture)).not.toContain("/ICCBased");
  });
  test("very small and very large pictures", async () => {
    const colors = await drawn(png({ width: 1, height: 1, kind: 2 }));
    expect(new Set(colors.map((color) => color.join())).size).toBe(1);
    const large = data(await pdf.placePicture(onePage(""), png({ width: 3000, height: 1000, kind: 3, depth: 2 }), [PLACE]));
    expect(text(large.bytes)).toMatch(/\/Width 3000\s*\/Height 1000/);
  });
});

describe("pictures and calls that are refused", () => {
  const bytes = onePage("");
  const whole = png({ kind: 2 });
  const photo = jpeg();
  const change = (picture: Uint8Array, at: number, ...values: number[]) =>
    picture.map((byte, index) => (index >= at && index < at + values.length ? values[index - at]! : byte));
  const find = (picture: Uint8Array, word: string) => text(picture).indexOf(word);
  const made = (header: readonly number[], ...rest: Uint8Array[]) =>
    concat([PNG_START, chunk("IHDR", header), ...(rest.length ? rest : [chunk("IDAT", [1])]), chunk("IEND", [])]);
  const frame = find(photo, "\xff\xc0");
  const pictures: Record<string, Uint8Array> = {
    nothing: new Uint8Array(),
    "another kind of file": latin1("GIF89a and more"),
    "a PDF": bytes,
    "only the start of a PNG": whole.subarray(0, 8),
    "a PNG that is cut off": whole.subarray(0, whole.length - 20),
    "a PNG without its end": whole.subarray(0, whole.length - 12),
    "a PNG with a changed byte": change(whole, find(whole, "IDAT") + 12, 1),
    "a PNG without dots": concat([PNG_START, chunk("IHDR", [0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]), chunk("IEND", [])]),
    "a PNG without a size": made([0, 0, 0, 0, 0, 0, 0, 1, 8, 2, 0, 0, 0]),
    "a PNG with half a header": made([0, 0, 0, 1, 0, 0]),
    "a PNG of a kind that does not exist": made([0, 0, 0, 1, 0, 0, 0, 1, 8, 5, 0, 0, 0]),
    "a PNG with a depth that does not fit": made([0, 0, 0, 1, 0, 0, 0, 1, 4, 2, 0, 0, 0]),
    "a PNG with damaged data": made([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]),
    "a PNG with too few dots": made([0, 0, 0, 1, 0, 0, 0, 9, 8, 2, 0, 0, 0], chunk("IDAT", deflateSync(new Uint8Array(12)))),
    "a PNG with an unknown filter": made([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0], chunk("IDAT", deflateSync(Uint8Array.of(5, 1, 1, 1)))),
    "a PNG without its list of colors": made([0, 0, 0, 1, 0, 0, 0, 1, 8, 3, 0, 0, 0]),
    "only the start of a JPEG": photo.subarray(0, 3),
    "a JPEG that is cut off": photo.subarray(0, photo.length - 6),
    "a JPEG without its end": photo.subarray(0, photo.length - 2),
    "a JPEG without dots": concat([photo.subarray(0, find(photo, "\xff\xda")), Uint8Array.of(0xff, 0xd9)]),
    "a JPEG of a rare kind": change(photo, frame + 1, 0xc3),
    "a JPEG without a size": change(photo, frame + 5, 0, 0),
    "a JPEG with a damaged mark": change(photo, find(photo, "\xff\xdb"), 0),
  };
  for (const [name, picture] of Object.entries(pictures))
    test(name, async () => {
      expect(refused(await pdf.placePicture(bytes, picture, [PLACE]))).toMatchObject({ code: "INVALID_PICTURE", status: 422 });
    });
  test("wrong bytes in a picture give a result or a named error", async () => {
    // The same places in every run: a row of numbers that looks random.
    let seed = 1;
    const next = (below: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % below;
    };
    const codes = new Set<string>();
    const profile = swappedProfile();
    for (const picture of [
      png(),
      png({ kind: 3, depth: 4, interlaced: true, clear: true }),
      photo,
      jpeg({ turn: 6, colors: "ycck", profile }),
    ])
      for (let round = 0; round < 150; round++) {
        const result = await pdf.placePicture(bytes, change(picture, next(picture.length), next(256)), [{ ...PLACE, height: undefined }]);
        codes.add(result.ok ? "ok" : result.error.code);
      }
    expect([...codes].filter((code) => !["ok", "INVALID_PICTURE", "INVALID_INPUT"].includes(code))).toEqual([]);
    expect(codes).toContain("INVALID_PICTURE");
  });
  test("a small picture that unpacks to more than it says or may", async () => {
    const bomb = made([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0], chunk("IDAT", deflateSync(new Uint8Array(64 * 1024 * 1024))));
    expect(refused(await pdf.placePicture(bytes, bomb, [PLACE])).code).toBe("INVALID_PICTURE");
    // Some programs write a few bytes too many. Readers skip them.
    const longer = made([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0], chunk("IDAT", deflateSync(new Uint8Array(20))));
    expect((await pdf.placePicture(bytes, longer, [PLACE])).ok).toBe(true);
    const huge = made([0, 1, 0, 0, 0, 1, 0, 0, 8, 6, 0, 0, 0]);
    expect(refused(await pdf.placePicture(bytes, huge, [PLACE])).code).toBe("TOO_LARGE");
  });
  test("a picture may be far larger than the file", async () => {
    const [width, height] = [3700, 3300];
    const rows = deflateSync(new Uint8Array(height * (width * 3 + 1)), { level: 0 });
    const picture = concat([
      PNG_START,
      chunk("IHDR", [width, height].flatMap((value) => [0, 0, value >> 8, value & 255]).concat([8, 2, 0, 0, 0])),
      chunk("IDAT", rows),
      chunk("IEND", []),
    ]);
    // More than any result may get from a small file.
    expect(picture.length).toBeGreaterThan(36_000_000);
    expect(data(await pdf.placePicture(bytes, picture, [PLACE])).bytes.length).toBeGreaterThan(picture.length);
  });
  test("a picture that is not completely on the page", async () => {
    const size = { page: 1, width: 100, height: 50 };
    for (const [x, y] of [
      [-1, 0],
      [0, -1],
      [200.1, 0],
      [0, 150.1],
      [900, 900],
    ] as const) {
      const error = refused(await pdf.placePicture(bytes, whole, [{ ...size, x, y }]));
      expect(error).toMatchObject({ code: "INVALID_INPUT", status: 400 });
      expect(error.message).toBe("The picture does not fit on page 1, which is 300 x 200 points.");
    }
    expect((await pdf.placePicture(bytes, whole, [{ ...size, x: 200, y: 150 }])).ok).toBe(true);
    // The proportions of the picture decide about the height.
    expect(refused(await pdf.placePicture(bytes, whole, [{ page: 1, x: 0, y: 100, width: 200 }])).code).toBe("INVALID_INPUT");
  });
  test("impossible calls", async () => {
    const calls = [
      [],
      ...[0, 2, 1.5, -1, Number.NaN].map((page) => [{ ...PLACE, page }]),
      ...[0, -5, Number.NaN, Number.POSITIVE_INFINITY].flatMap((value) => [[{ ...PLACE, width: value }], [{ ...PLACE, height: value }]]),
      [{ ...PLACE, x: Number.NaN }],
      [PLACE, { ...PLACE, page: 2 }],
    ];
    for (const places of calls) expect(refused(await pdf.placePicture(bytes, whole, places)).code).toBe("INVALID_INPUT");
  });
  test("limits and cancelling", async () => {
    const size = bytes.length + whole.length;
    expect(refused(await pdf.placePicture(bytes, whole, [PLACE], { maxBytes: size - 1 })).code).toBe("TOO_LARGE");
    expect((await pdf.placePicture(bytes, whole, [PLACE], { maxBytes: size })).ok).toBe(true);
    expect(refused(await pdf.placePicture(file("plain"), whole, [PLACE], { maxPages: 4 })).code).toBe("TOO_MANY_PAGES");
    expect(refused(await pdf.placePicture(bytes, whole, [PLACE], { signal: AbortSignal.abort() })).code).toBe("ABORTED");
    const control = new AbortController();
    const work = pdf.placePicture(bytes, png({ width: 1500, height: 1000 }), [PLACE], { signal: control.signal });
    setTimeout(() => control.abort(), 5);
    expect(refused(await work).code).toBe("ABORTED");
  });
  test("protected and damaged files", async () => {
    for (const { bytes, protection } of protectedFiles())
      expect(refused(await pdf.placePicture(bytes, whole, [PLACE])).code).toBe(protection === "open" ? "PASSWORD_REQUIRED" : "RESTRICTED");
    expect(refused(await pdf.placePicture(whole, whole, [PLACE]))).toMatchObject({ code: "DAMAGED" });
  });
});

describe("what the result says", () => {
  const notices = async (name: string) => data(await pdf.placePicture(file(name), png(), [{ ...PLACE, x: 100 }])).notices;
  test("nothing for a plain file, or for a field that nobody signed yet", async () => {
    expect(await notices("plain")).toEqual([]);
    expect(await notices("form")).toEqual([]);
    const unsigned = latin1(text(file("signed")).replace(/ \/V \d+ 0 R/, (value) => " ".repeat(value.length)));
    expect(data(await pdf.inspect(unsigned))).toMatchObject({ signatures: [] });
    expect(data(await pdf.placePicture(unsigned, png(), [{ ...PLACE, x: 100 }])).notices).toEqual([]);
  });
  test("a digital signature is no longer valid", async () => {
    const notice = { code: "signature_invalidated", field: "Signature1" } as const;
    expect(await notices("signed")).toEqual([notice]);
    expect(await notices("signed-unlisted")).toEqual([notice]);
    expect(await notices("certified")).toEqual([notice, { code: "document_entry_removed", entry: "Perms" }]);
  });
  test("nobody checked the standard that the file claims", async () => {
    expect(await notices("page-files")).toEqual([{ code: "standard_unverified", standard: "PDF/UA-1" }]);
  });
  test("the same call gives the same bytes, and another picture or place gives another file ID", async () => {
    const run = async (picture: Uint8Array, place: Place) => data(await pdf.placePicture(file("plain"), picture, [place])).bytes;
    const id = (bytes: Uint8Array) => /\/ID \[[^\]]*\]/.exec(text(bytes))![0];
    const one = await run(png(), PLACE);
    expect(await run(png(), PLACE)).toEqual(one);
    const others = [await run(png({ width: 41 }), PLACE), await run(png(), { ...PLACE, y: 21 })];
    expect(new Set([one, ...others].map(id)).size).toBe(3);
  });
});
