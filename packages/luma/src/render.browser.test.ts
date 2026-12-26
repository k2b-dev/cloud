import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Browser } from "playwright";
import { browserName, launchBrowser } from "../../ui/test/browser";
import { png } from "../test/files";
import { openPage } from "../test/page";
import { type EditState, initialState, lookNames, type Mark, shapeNames } from "./state";

setDefaultTimeout(60_000);
let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, 30_000);
afterAll(() => browser?.close());

const plain = initialState();
const adjusted = (adjustments: Partial<EditState["adjustments"]>): EditState => ({
  ...plain,
  adjustments: { ...plain.adjustments, ...adjustments },
});
const marks: Mark[] = [
  { id: 1, tool: "pen", color: "#e03131", width: 8, points: [0.1, 0.2, 0.3, 0.4].map((x, index) => ({ x, y: 0.2 + 0.1 * (index % 2) })) },
  {
    id: 2,
    tool: "highlighter",
    color: "#ffd43b",
    width: 40,
    points: [
      { x: 0.2, y: 0.6 },
      { x: 0.7, y: 0.55 },
    ],
  },
  {
    id: 3,
    tool: "arrow",
    color: "#1971c2",
    width: 6,
    points: [
      { x: 0.8, y: 0.8 },
      { x: 0.55, y: 0.45 },
    ],
  },
  {
    id: 4,
    tool: "shape",
    shape: "star",
    top: 90,
    color: "#2f9e44",
    fill: "#ffd43b",
    width: 5,
    points: [
      { x: 0.6, y: 0.15 },
      { x: 0.9, y: 0.4 },
    ],
  },
  {
    id: 5,
    tool: "shape",
    shape: "ellipse",
    top: 0,
    color: "rgb(255 255 255 / 0.6)",
    fill: null,
    width: 12,
    points: [
      { x: 0.15, y: 0.65 },
      { x: 0.45, y: 0.9 },
    ],
  },
  { id: 6, tool: "text", color: "#ffffff", width: 50, text: "Kaffee & Brühe", font: "plain", points: [{ x: 0.3, y: 0.35 }] },
  { id: 7, tool: "pen", color: "#ff00ff", width: 30, points: [{ x: 0.5, y: 0.5 }] },
];
const turned: EditState = {
  ...plain,
  rotation: 90,
  straighten: 7,
  flipX: true,
  crop: { x: 0.1, y: 0.15, width: 0.7, height: 0.6 },
};
const everything: EditState = {
  ...turned,
  rotation: 270,
  straighten: -12,
  look: "vintage",
  adjustments: { brightness: 1.1, contrast: 1.1, saturation: 1.3, warmth: -0.1, vignette: 0.2, grain: 0.4 },
  marks,
  redactions: [
    {
      id: 8,
      tool: "redact",
      points: [
        { x: 0.4, y: 0.4 },
        { x: 0.6, y: 0.5 },
      ],
    },
  ],
};
const smallCrop: EditState = { ...plain, crop: { x: 0.41, y: 0.37, width: 0.13, height: 0.11 }, look: "vintage", marks };
const states: Record<string, EditState> = {
  "no edit": plain,
  "dark and flat": adjusted({ brightness: 0.6, contrast: 0.7, saturation: 0.3, warmth: -0.4 }),
  "bright and strong": adjusted({ brightness: 1.2, contrast: 1.3, saturation: 1.4, warmth: 0.3 }),
  "contrast at its end": adjusted({ contrast: 2 }),
  vignette: adjusted({ vignette: 1 }),
  grain: adjusted({ grain: 1 }),
  ...Object.fromEntries(lookNames.map((look) => [`look ${look}`, { ...plain, look }])),
  turned,
  "turned with marks": { ...turned, marks },
  "a small crop": smallCrop,
  everything,
};
/** Smooth colors over the whole range, from opaque on the left to transparent on the right. */
const fading = png(900, 600, (x, y) => [(x * 255) / 899, (y * 255) / 599, 255 - (x * 255) / 899, 255 - (x * 255) / 899]);

/**
 * Allowed difference between preview and saved picture, in levels of 0 to 255: the average of the whole picture, and the
 * average of its worst square of 16 pixels. Colors and geometry fit much closer than the thin edges of marks and
 * redactions, which a small preview can only show with fewer pixels.
 */
const close = { mean: 1.2, worst: 3 };
const withEdges = { mean: 1.5, worst: 13 };
/** The strongest contrast turns the smallest difference between neighboring pixels into a large one. */
const extreme = { mean: 3, worst: 9 };
const allowedFor = (title: string, { marks }: EditState) =>
  title === "contrast at its end" ? extreme : marks.length > 0 ? withEdges : close;

describe(`one calculation for the preview and the saved picture (${browserName})`, () => {
  for (const name of ["photo", "logo", "fading"])
    test(`${name}: every state looks the same when it is saved, although the preview is much smaller`, async () => {
      const { page } = await openPage(browser, { fading });
      const results = await page.evaluate(
        async ([name, states]) => {
          const { open, previewAgainstSaved } = window.luma;
          const photo = await open(name);
          const results = [];
          for (const [title, state] of Object.entries(states))
            results.push({ title, ...(await previewAgainstSaved(photo, state, { previewEdge: 400, format: "image/png" })) });
          return results;
        },
        [name, states] as const,
      );
      expect(results.length).toBe(Object.keys(states).length);
      for (const { title, mean, worst } of results) {
        const allowed = allowedFor(title, states[title]!);
        expect(mean, `${title}, mean`).toBeLessThanOrEqual(allowed.mean);
        expect(worst, `${title}, worst square`).toBeLessThanOrEqual(allowed.worst);
      }
      await page.close();
    });

  test("48 megapixels: the preview has a fifteenth of the pixels and looks like the full picture in every format", async () => {
    const { page } = await openPage(browser);
    const results = await page.evaluate(
      async (states) => {
        const { enlarged, openPhoto, previewAgainstSaved, supportedFormats } = window.luma;
        const photo = await openPhoto(await enlarged("photo", 8000, 6000));
        const results = [];
        const formats = await supportedFormats();
        for (const [index, state] of states.entries())
          results.push(await previewAgainstSaved(photo, state, { format: formats[index % formats.length] }));
        return results;
      },
      [plain, everything, smallCrop],
    );
    expect(results.map(({ preview, saved }) => [preview, saved])).toEqual([
      [
        [2048, 1536],
        [8000, 6000],
      ],
      [
        [1075, 1229],
        [4200, 4800],
      ],
      [
        [266, 169],
        [1040, 660],
      ],
    ]);
    for (const [index, { mean, worst }] of results.entries()) {
      // The worst square is the edge of white letters on a dark ground, in a preview with a fifteenth of the pixels.
      const allowed = index === 0 ? close : { mean: 3, worst: 15 };
      expect(mean).toBeLessThanOrEqual(allowed.mean);
      expect(worst).toBeLessThanOrEqual(allowed.worst);
    }
    await page.close();
  });

  test("a state that went through JSON gives the same bytes, and so does a drawing that reuses the placed photo", async () => {
    const { page } = await openPage(browser);
    const same = await page.evaluate(
      async (states) => {
        const { bytesOf, draw, loadFont, open, readState, savePhoto } = window.luma;
        await loadFont("plain");
        const results: Record<string, boolean[]> = {};
        for (const name of ["photo", "logo"])
          for (const [title, state] of Object.entries(states)) {
            const photo = await open(name);
            const again = readState(JSON.parse(JSON.stringify(state)));
            const first = draw(photo, state).data;
            const reused = draw(photo, again).data;
            const saved = await bytesOf((await savePhoto(photo, state)).blob);
            const savedAgain = await bytesOf((await savePhoto(photo, again)).blob);
            results[`${name} ${title}`] = [
              first.length > 0 && first.every((value, index) => value === reused[index]),
              saved.length > 0 && saved.every((value, index) => value === savedAgain[index]) && saved.length === savedAgain.length,
            ];
            photo.close();
          }
        return results;
      },
      { plain, everything, "bright and strong": states["bright and strong"]! },
    );
    for (const [title, results] of Object.entries(same)) expect(results, title).toEqual([true, true]);
    await page.close();
  });

  test("undo gives back the picture from before, byte for byte", async () => {
    const { page } = await openPage(browser);
    const same = await page.evaluate(async (edited) => {
      const { commit, currentStep, draw, open, startHistory, undo } = window.luma;
      const photo = await open("photo");
      let history = startHistory();
      const before = draw(photo, currentStep(history).state).data;
      history = commit(history, edited);
      const after = draw(photo, currentStep(history).state).data;
      const undone = draw(photo, currentStep(undo(history)).state).data;
      return {
        undone: before.every((value, index) => value === undone[index]),
        edited: before.some((value, index) => value !== after[index]),
      };
    }, states["look vintage"]!);
    expect(same).toEqual({ undone: true, edited: true });
    await page.close();
  });

  test("a hidden mark is neither drawn nor saved", async () => {
    const { page } = await openPage(browser);
    const [shown, hidden] = await page.evaluate(
      async ([shown, hidden]) => {
        const { draw, difference, loadFont, open, previewAgainstSaved } = window.luma;
        await loadFont("plain");
        const photo = await open("photo");
        const without = draw(photo, { ...shown, marks: [] });
        return [
          { drawn: difference(without, draw(photo, shown)).mean },
          {
            drawn: difference(without, draw(photo, hidden)).mean,
            saved: (await previewAgainstSaved(photo, hidden, { format: "image/png" })).mean,
          },
        ] as const;
      },
      [
        { ...plain, marks },
        { ...plain, marks: marks.map((mark) => ({ ...mark, hidden: true })) },
      ] as const,
    );
    expect(shown.drawn).toBeGreaterThan(1);
    expect(hidden).toEqual({ drawn: 0, saved: 0 });
    await page.close();
  });

  test("Auto sees only the visible part, ignores the sliders and always gives the same values", async () => {
    const { page } = await openPage(browser);
    const values = await page.evaluate(async (dark) => {
      const { initialState, open, suggestAdjustments } = window.luma;
      const photo = await open("photo");
      return [
        suggestAdjustments(photo, initialState()),
        suggestAdjustments(photo, dark),
        suggestAdjustments(photo, { ...initialState(), crop: { x: 0.8, y: 0, width: 0.2, height: 0.2 } }),
      ];
    }, states["dark and flat"]!);
    // A dark photo with little range gets more light and contrast.
    expect(values[0]!.brightness).toBeGreaterThan(1);
    expect(values[1]).toEqual(values[0]!);
    expect(values[2]).not.toEqual(values[0]!);
    await page.close();
  });
});

describe(`redactions (${browserName})`, () => {
  /** The redacted area is the only light part of the photo. Whatever is not black in a picture comes from inside the area. */
  const area = { left: 0.35, top: 0.4, right: 0.52, bottom: 0.47 };
  const secret = png(1500, 1000, (x, y) => {
    const inside = x >= area.left * 1500 && x < area.right * 1500 && y >= area.top * 1000 && y < area.bottom * 1000;
    return inside ? [255, 255, 255, 255] : [0, 0, 0, 255];
  });
  const from = { x: area.left, y: area.top };
  const to = { x: area.right, y: area.bottom };
  const covered = { id: 1, tool: "redact" as const, points: [from, to] as const };
  const lit = { ...plain.adjustments, brightness: 2, contrast: 1.5 };
  const attempts: Record<string, unknown> = {
    plain: { ...plain, redactions: [covered] },
    "marked as hidden and transparent": {
      ...plain,
      redactions: [{ ...covered, hidden: true, color: "transparent", opacity: 0, width: 0, tool: "none" }],
    },
    "drawn from the last corner to the first": { ...plain, redactions: [{ ...covered, points: [to, from] }] },
    straightened: { ...plain, straighten: 11, adjustments: lit, redactions: [covered] },
    "turned, mirrored and cropped": {
      ...plain,
      rotation: 90,
      straighten: -33.3,
      flipX: true,
      crop: { x: 0.313, y: 0.217, width: 0.41, height: 0.337 },
      adjustments: lit,
      redactions: [covered],
    },
    "a crop inside of the area": { ...plain, crop: { x: 0.4, y: 0.42, width: 0.01, height: 0.01 }, redactions: [covered] },
    "a crop at its corner": {
      ...plain,
      straighten: 3,
      crop: { x: 0.34, y: 0.39, width: 0.03, height: 0.03 },
      adjustments: lit,
      redactions: [covered],
    },
    "in two halves": {
      ...plain,
      straighten: 5,
      redactions: [
        { ...covered, points: [from, { x: 0.44, y: to.y }] },
        { ...covered, id: 2, points: [{ x: 0.44, y: from.y }, to] },
      ],
    },
  };

  test("nothing of a redacted area is left in any preview or saved file", async () => {
    const { page } = await openPage(browser, { secret });
    const brightest = await page.evaluate(async (attempts) => {
      const { draw, open, readBack, savePhoto, supportedFormats } = window.luma;
      const photo = await open("secret");
      const most = (pixels: ImageData) => pixels.data.reduce((most, value, at) => (at % 4 === 3 ? most : Math.max(most, value)), 0);
      const results: Record<string, number> = {};
      results.control = most(draw(photo, { ...window.luma.initialState() }));
      for (const [title, attempt] of Object.entries(attempts)) {
        const state = attempt as Parameters<typeof draw>[1];
        for (const maxEdge of [undefined, 700, 97]) {
          results[`${title}, preview, ${maxEdge}`] = most(draw(photo, state, { maxEdge }));
          for (const format of await supportedFormats())
            results[`${title}, ${format}, ${maxEdge}`] = most(await readBack((await savePhoto(photo, state, { format, maxEdge })).blob));
        }
      }
      return results;
    }, attempts);
    const { control, ...rest } = brightest;
    expect(control).toBe(255);
    expect(Object.keys(rest).length).toBeGreaterThanOrEqual(Object.keys(attempts).length * 9);
    expect(Object.entries(rest).filter(([, value]) => value > 0)).toEqual([]);
    await page.close();
  });

  test("a mark never shows on top of a redaction, and a transparent photo gets an opaque one", async () => {
    const { page } = await openPage(browser);
    const area = {
      id: 1,
      tool: "redact" as const,
      points: [
        { x: 0.3, y: 0.3 },
        { x: 0.7, y: 0.7 },
      ] as const,
    };
    const mark = {
      id: 9,
      tool: "shape" as const,
      shape: "rectangle" as const,
      top: 0 as const,
      color: "#ff0000",
      fill: "#ff0000",
      width: 200,
      points: [
        { x: 0.4, y: 0.4 },
        { x: 0.6, y: 0.6 },
      ],
    };
    const pixels = await page.evaluate(
      async (state) => {
        const { open, readBack, savePhoto } = window.luma;
        const saved = await readBack((await savePhoto(await open("logo"), state, { format: "image/png" })).blob);
        const seen = new Set<string>();
        for (let y = Math.ceil(saved.height * 0.3); y < saved.height * 0.7; y++)
          for (let x = Math.ceil(saved.width * 0.3); x < saved.width * 0.7; x++)
            seen.add(saved.data.slice((y * saved.width + x) * 4, (y * saved.width + x) * 4 + 4).join(" "));
        return [...seen];
      },
      { ...plain, marks: [mark], redactions: [area], look: "faded" as const },
    );
    expect(pixels).toEqual(["0 0 0 255"]);
    await page.close();
  });

  test("a redaction with a broken number is an error instead of a picture without it", async () => {
    const { page } = await openPage(browser);
    const codes = await page.evaluate(async (redaction) => {
      const { draw, errorOf, initialState, open, savePhoto } = window.luma;
      const photo = await open("photo");
      const results = [];
      for (const x of [Number.NaN, Number.POSITIVE_INFINITY]) {
        const state = {
          ...initialState(),
          redactions: [
            {
              ...redaction,
              points: [
                { x, y: 0 },
                { x: 1, y: 1 },
              ] as const,
            },
          ],
        };
        results.push(await errorOf(() => draw(photo, state)), await errorOf(() => savePhoto(photo, state)));
      }
      return results;
    }, covered);
    expect(codes).toEqual(["invalid-state", "invalid-state", "invalid-state", "invalid-state"]);
    await page.close();
  });

  test("text is level and readable however the photo is turned, mirrored and straightened, and its frame fits", async () => {
    const { page } = await openPage(browser, { sheet: png(800, 600, () => [255, 255, 255, 255]) });
    const text: Mark = { id: 1, tool: "text", font: "plain", color: "#000000", width: 60, text: "Lift", points: [{ x: 0.5, y: 0.5 }] };
    const state: EditState = { ...plain, marks: [text] };
    const states: EditState[] = [
      state,
      ...([90, 180, 270] as const).map((rotation) => ({ ...state, rotation })),
      { ...state, flipX: true },
      { ...state, flipY: true },
      { ...state, rotation: 90, flipX: true, straighten: 12 },
    ];
    const results = await page.evaluate(
      async ([states, text]) => {
        const { open, draw, layerFrame, loadFont, outputSize, pictureMatrix, resizeLayer, toPicture } = window.luma;
        await loadFont("plain");
        const photo = await open("sheet");
        const seen = states.map((state) => {
          const picture = draw(photo, state);
          const frame = layerFrame(state, text, photo);
          const matrix = pictureMatrix(photo, state, outputSize(photo, state));
          const middle = toPicture(matrix, frame.middle);
          const scale = Math.hypot(matrix.a, matrix.b);
          const [width, height] = [frame.width * scale, frame.height * scale];
          // The dark pixels as rows of the frame, and those outside of it.
          const inside = new Array<number>(24).fill(0);
          let outside = 0;
          for (let at = 0; at < picture.data.length; at += 4) {
            const ink = 255 - picture.data[at]!;
            const x = ((at / 4) % picture.width) - middle.x + width / 2;
            const y = Math.floor(at / 4 / picture.width) - middle.y + height / 2;
            if (x < -1 || y < -1 || x > width + 1 || y > height + 1) outside += ink;
            else {
              const cell =
                Math.min(3, Math.max(0, Math.floor((y / height) * 4))) * 6 + Math.min(5, Math.max(0, Math.floor((x / width) * 6)));
              inside[cell]! += ink / (width * height);
            }
          }
          return { inside, outside, angle: frame.angle };
        });
        const { width, height } = layerFrame(states[0]!, text, photo);
        const larger = resizeLayer(states[0]!, text, photo, { x: 1, y: 1 }, { x: width, y: height });
        return { seen, larger };
      },
      [states, text] as const,
    );
    const [level] = results.seen;
    expect(Math.max(...level!.inside)).toBeGreaterThan(3);
    for (const { inside, outside, angle } of results.seen) {
      expect(outside).toBe(0);
      expect(angle).toBe(0);
      for (const [cell, ink] of inside.entries()) expect(Math.abs(ink - level!.inside[cell]!)).toBeLessThan(1.5);
    }
    expect(results.larger.width).toBeCloseTo(120, 6);
    expect(results.larger.points[0]!.x).toBeCloseTo(0.5, 6);
    await page.close();
  });

  test("a text that is much longer than the picture is still drawn in the preview", async () => {
    const { page } = await openPage(browser, { sheet: png(800, 600, () => [255, 255, 255, 255]) });
    const text: Mark = {
      id: 1,
      tool: "text",
      font: "plain",
      color: "#000000",
      width: 60,
      text: "Lift ".repeat(2000),
      points: [{ x: 0, y: 0.5 }],
    };
    const ink = await page.evaluate(
      async (state) => {
        await window.luma.loadFont("plain");
        const { data } = window.luma.draw(await window.luma.open("sheet"), state, { maxEdge: 400 });
        return data.reduce((sum, value) => sum + 255 - value, 0);
      },
      { ...plain, marks: [text] },
    );
    expect(ink).toBeGreaterThan(100_000);
    await page.close();
  });

  test("every shape looks the same when it is saved: with a line, a fill or both, drawn in every direction, however the photo is turned", async () => {
    const { page } = await openPage(browser);
    const looks = [
      { color: "#dc2626", fill: null },
      { color: null, fill: "#2563eb" },
      { color: "#dc2626", fill: "#ffffff" },
    ];
    const ways = [
      [0, 0, 1, 1],
      [1, 0, 0, 1],
      [0, 1, 1, 0],
      [1, 1, 0, 0],
    ] as const;
    // Ten columns and six rows, each shape in every look and from every corner.
    const shapes: Mark[] = shapeNames
      .flatMap((shape) => looks.flatMap((colors) => ways.map((way) => ({ shape, colors, way }))))
      .map(({ shape, colors, way: [x1, y1, x2, y2] }, index) => {
        const at = (x: number, y: number) => ({
          x: ((index % 10) + 0.15 + 0.7 * x) / 10,
          y: (Math.floor(index / 10) + 0.15 + 0.7 * y) / 6,
        });
        const top = ([0, 90, 180, 270] as const)[index % 4]!;
        return { id: index + 1, tool: "shape", shape, top, ...colors, width: 6, points: [at(x1, y1), at(x2, y2)] };
      });
    expect(shapes.length).toBe(60);
    const drawn: Record<string, EditState> = {
      "as it is": { ...plain, marks: shapes },
      turned: { ...turned, marks: shapes },
      "turned the other way and mirrored": { ...plain, rotation: 270, straighten: -9, flipY: true, marks: shapes },
      cut: { ...plain, crop: { x: 0.31, y: 0.24, width: 0.3, height: 0.4 }, marks: shapes },
    };
    const results = await page.evaluate(async (states) => {
      const { open, previewAgainstSaved } = window.luma;
      const photo = await open("photo");
      const results = [];
      for (const [title, state] of Object.entries(states))
        results.push({ title, ...(await previewAgainstSaved(photo, state, { previewEdge: 900, format: "image/png" })) });
      return results;
    }, drawn);
    for (const { title, mean, worst } of results) {
      expect([title, mean < withEdges.mean, mean]).toEqual([title, true, mean]);
      expect([title, worst < withEdges.worst, worst]).toEqual([title, true, worst]);
    }
    await page.close();
  });

  test("a thick line has round corners at every tip, also where the outline begins", async () => {
    const { page } = await openPage(browser, { sheet: png(800, 800, () => [255, 255, 255, 255]) });
    const found = await page.evaluate(
      async ([state, shapes]) => {
        const photo = await window.luma.open("sheet");
        return shapes.map((shape) => {
          const points = [
            { x: 0.2, y: 0.2 },
            { x: 0.8, y: 0.8 },
          ];
          const mark = { id: 1, tool: "shape" as const, shape, top: 0 as const, color: "#000000", fill: null, width: 60, points };
          const { data, width, height } = window.luma.draw(photo, { ...state, marks: [mark] });
          const inkAt = (x: number, y: number) => 255 - data[(y * width + x) * 4]!;
          const seen = { shape, isDrawn: false, outside: 0, apart: 0 };
          // The line is 48 pixels wide, so its half reaches 24 pixels over the box from 160 to 640. A pointed corner goes further.
          const isOutside = (at: number) => at < 135 || at > 664;
          for (let y = 0; y < height; y++)
            for (let x = 0; x < width; x++) {
              const ink = inkAt(x, y);
              if (ink > 200) seen.isDrawn = true;
              if (isOutside(x) || isOutside(y)) seen.outside += ink;
              // Every shape is the same when it is mirrored. A browser smooths the two sides a little differently.
              seen.apart = Math.max(seen.apart, Math.abs(ink - inkAt(width - 1 - x, y)));
            }
          return seen;
        });
      },
      [plain, shapeNames] as const,
    );
    for (const { shape, isDrawn, outside, apart } of found) expect([shape, isDrawn, outside, apart < 80]).toEqual([shape, true, 0, true]);
    await page.close();
  });

  test("text waits for its font, and neither the preview nor the file ever uses another one", async () => {
    const { page, requests, served } = await openPage(browser, { sheet: png(800, 600, () => [255, 255, 255, 255]) });
    const fonts = Object.keys(served).filter((name) => name.endsWith(".woff2"));
    expect(fonts.length).toBe(6);
    const isAsked = () => requests.filter((name) => name.endsWith(".woff2"));
    const text = (font: "marker" | "serif"): EditState => ({
      ...plain,
      marks: [{ id: 1, tool: "text", font, color: "#000000", width: 90, text: "Größe äöü ß €", points: [{ x: 0.1, y: 0.4 }] }],
    });
    const states = { ...text("marker"), marks: [...text("marker").marks, { ...text("serif").marks[0]!, id: 2, hidden: true as const }] };
    const lost = fonts.find((name) => name.startsWith("permanent-marker"))!;
    const file = served[lost]!;
    delete served[lost];
    const attempt = () =>
      page.evaluate(async (state) => {
        const { draw, errorOf, open, savePhoto } = window.luma;
        const photo = await open("sheet");
        return [
          await errorOf(() => draw(photo, state)),
          await errorOf(() => savePhoto(photo, state)),
          await errorOf(() => draw(photo, state)),
        ];
      }, states);
    expect(isAsked()).toEqual([]);
    expect(await attempt()).toEqual(["font-missing", "font-missing", "font-missing"]);
    served[lost] = file;
    // Saving loads what the visible text needs, and nothing else.
    expect(await attempt()).toEqual(["font-missing", "no error", "no error"]);
    expect(new Set(isAsked())).toEqual(new Set([lost]));
    const { mean, worst } = await page.evaluate(
      async (state) => window.luma.previewAgainstSaved(await window.luma.open("sheet"), state, { previewEdge: 400, format: "image/png" }),
      states,
    );
    expect([mean < withEdges.mean, worst < withEdges.worst]).toEqual([true, true]);
    await page.close();
  });
});
