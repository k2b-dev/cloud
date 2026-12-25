import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Browser } from "playwright";
import { browserName, launchBrowser } from "../../ui/test/browser";
import { openPage } from "../test/page";
import { visibleArea } from "./geometry";
import { type EditState, initialState } from "./state";

setDefaultTimeout(60_000);
let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, 30_000);
afterAll(() => browser?.close());

const plain = initialState();
/** An eighth of the width of a photo with 8000 × 6000 pixels. */
const eighth: EditState = { ...plain, crop: { x: 0.4, y: 0.3, width: 0.125, height: 0.125 } };
const turned: EditState = { ...eighth, rotation: 90, straighten: 8, flipX: true };
/** Turned, mirrored and straightened, first an eighth and then a third, which has more pixels than a copy may have. */
const states: EditState[] = [turned, { ...turned, crop: { x: 0.2, y: 0.1, width: 0.34, height: 0.34 }, look: "vintage" }];
/** The same at the corner of a photo with fewer pixels, where the part ends with the photo. */
const corner: EditState = { ...plain, straighten: -20, crop: { x: 0, y: 0.875, width: 0.125, height: 0.125 } };

test("the part of the photo that a crop shows holds all four corners, in every direction", () => {
  const photo = { width: 8000, height: 6000 };
  expect(visibleArea(photo, plain)).toEqual({ x: 0, y: 0, ...photo });
  expect(visibleArea(photo, eighth)).toEqual({ x: 3176, y: 1776, width: 1048, height: 798 });
  // A quarter turn to the right moves the left of the turned photo to the bottom of the original.
  expect(visibleArea(photo, { ...eighth, rotation: 90 })).toEqual({ x: 2376, y: 2826, width: 1048, height: 798 });
});

describe(`a preview of a crop from the full photo (${browserName})`, () => {
  test("after a strong crop the preview has the pixels that its place shows, and still matches the saved file", async () => {
    const { page } = await openPage(browser);
    const results = await page.evaluate(
      async ({ states, corner }) => {
        const { difference, draw, enlarged, openPhoto, readBack, savePhoto, sharpenPreview } = window.luma;
        const results = [];
        for (const [edge, edits] of [
          [8000, states],
          [4000, [corner]],
        ] as const) {
          const photo = await openPhoto(await enlarged("photo", edge, edge * 0.75));
          for (const state of edits) {
            const before = draw(photo, state).width;
            const sharper = await sharpenPreview(photo, state);
            const after = draw(photo, state);
            const { blob, width } = await savePhoto(photo, state, { format: "image/png" });
            const { mean, worst } = difference(after, await readBack(blob, after));
            results.push({ sharper, mean, worst, before, after: after.width, saved: width });
          }
          photo.close();
        }
        return results;
      },
      { states, corner },
    );
    // Pixels across. The third has as many as the limit of three million pixels leaves.
    expect(results.map(({ sharper, before, after, saved }) => ({ sharper, before, after, saved }))).toEqual([
      { sharper: true, before: 192, after: 750, saved: 750 },
      { sharper: true, before: 522, after: expect.any(Number), saved: 2040 },
      { sharper: true, before: 256, after: 500, saved: 500 },
    ]);
    expect(results[1]!.after).toBeGreaterThan(1400);
    for (const { mean, worst } of results) {
      expect(mean).toBeLessThanOrEqual(1.2);
      expect(worst).toBeLessThanOrEqual(3);
    }
    await page.close();
  });

  test("the newest crop wins, the photo is read once at a time, and a wider crop never gets the small part", async () => {
    const { page } = await openPage(browser);
    const result = await page.evaluate(
      async ({ plain, eighth, turned }) => {
        const { draw, enlarged, openPhoto, sharpenPreview } = window.luma;
        const photo = await openPhoto(await enlarged("photo", 4000, 3000));
        let readings = 0;
        window.Worker = class extends Worker {
          constructor(address: string | URL) {
            super(address);
            readings++;
          }
        };
        const covers = (state: typeof plain) => draw(photo, state).width;
        const size = { whole: covers(plain), eighth: covers(eighth), turned: covers(turned) };

        // Two crops in a row, and back to the whole photo while the part is on its way.
        const abandoned = [sharpenPreview(photo, eighth), sharpenPreview(photo, turned), sharpenPreview(photo, plain)];
        const nothing = { results: await Promise.all(abandoned), readings, part: photo.part?.area, eighth: covers(eighth) };

        readings = 0;
        const first = sharpenPreview(photo, eighth);
        const second = sharpenPreview(photo, { ...turned, crop: { ...turned.crop, y: 0.7 } });
        const newest = { results: await Promise.all([first, second]), readings, eighth: covers(eighth) };
        const newestSize = covers({ ...turned, crop: { ...turned.crop, y: 0.7 } });

        // A part that is already there is not read again, and neither is one that the place cannot show.
        readings = 0;
        const again = await sharpenPreview(photo, { ...turned, crop: { ...turned.crop, y: 0.7 }, look: "mono" });
        const small = await sharpenPreview(photo, eighth, { maxEdge: 100 });
        return { size, nothing, newest, newestSize, again, small, readings, whole: covers(plain) };
      },
      { plain, eighth, turned },
    );
    expect(result).toEqual({
      size: { whole: 2048, eighth: 256, turned: 192 },
      nothing: { results: [false, false, false], readings: 1, part: undefined, eighth: 256 },
      newest: { results: [true, true], readings: 1, eighth: 256 },
      newestSize: 375,
      again: false,
      small: false,
      readings: 0,
      whole: 2048,
    });
    await page.close();
  });

  test("without enough memory or without the file, the preview stays as it was and says why", async () => {
    const { page } = await openPage(browser);
    const result = await page.evaluate(async (eighth) => {
      const { draw, enlarged, errorOf, openPhoto, sharpenPreview } = window.luma;
      const photo = await openPhoto(await enlarged("photo", 4000, 3000));
      const original = window.createImageBitmap;
      const before = draw(photo, eighth);
      // A page whose rules forbid a worker reads the photo itself.
      window.Worker = class {
        constructor() {
          throw new DOMException("made up", "SecurityError");
        }
      } as unknown as typeof Worker;
      window.createImageBitmap = () => Promise.reject(new DOMException("made up", "InvalidStateError"));
      const refused = await errorOf(() => sharpenPreview(photo, eighth));
      // An empty picture instead of an error, as WebKit may give.
      const empty = document.createElement("canvas");
      empty.width = 4000;
      empty.height = 3000;
      window.createImageBitmap = () => original(empty);
      const blank = await errorOf(() => sharpenPreview(photo, eighth));
      photo.file = {
        slice: () => ({ arrayBuffer: () => Promise.reject(new DOMException("made up", "NotReadableError")) }),
      } as unknown as Blob;
      window.createImageBitmap = () => Promise.reject(new DOMException("made up", "NotReadableError"));
      const gone = await errorOf(() => sharpenPreview(photo, eighth));
      const after = draw(photo, eighth);
      photo.close();
      return { refused, blank, gone, same: before.data.every((value, index) => value === after.data[index]) };
    }, eighth);
    expect(result).toEqual({ refused: "too-large", blank: "too-large", gone: "unreadable", same: true });
    await page.close();
  });

  test("a transparent part of a logo is no error, and a photo closed in the meantime keeps no copy", async () => {
    const { page } = await openPage(browser);
    const result = await page.evaluate(async (eighth) => {
      const { enlarged, openPhoto, sharpenPreview } = window.luma;
      const source = document.createElement("canvas");
      source.width = 4000;
      source.height = 3000;
      source.getContext("2d")!.fillRect(3000, 2000, 100, 100);
      const logo = await openPhoto(await new Promise<Blob>((resolve) => source.toBlob((blob) => resolve(blob!), "image/png")));
      const transparent = await sharpenPreview(logo, eighth);
      const photo = await openPhoto(await enlarged("photo", 4000, 3000));
      const late = sharpenPreview(photo, eighth);
      photo.close();
      return { transparent, late: await late, part: photo.part };
    }, eighth);
    expect(result).toEqual({ transparent: true, late: false, part: undefined });
    await page.close();
  });

  test("a section of a zoomed preview has every pixel of the saved file, with all edits, and moves a little without a new reading", async () => {
    const { page } = await openPage(browser);
    const result = await page.evaluate(
      async (state) => {
        const { difference, draw, enlarged, openPhoto, previewEdge, readBack, savePhoto, sharpenPreview } = window.luma;
        const photo = await openPhoto(await enlarged("photo", 8000, 6000));
        const [width, height] = [6000, 4500];
        const section = { x: 2000 / width, y: 1500 / height, width: 900 / width, height: 700 / height };
        const before = draw(photo, state, { section }).width;
        const sharper = await sharpenPreview(photo, state, { section });
        const after = draw(photo, state, { section });
        const { blob } = await savePhoto(photo, state, { format: "image/png" });
        const saved = await readBack(blob);
        const cut = document.createElement("canvas");
        cut.width = 900;
        cut.height = 700;
        cut.getContext("2d")!.putImageData(saved, -2000, -1500);
        const { mean, worst } = difference(after, cut.getContext("2d")!.getImageData(0, 0, 900, 700));
        const moved = await sharpenPreview(photo, state, { section: { ...section, x: 2150 / width } });
        const far = await sharpenPreview(photo, state, { section: { ...section, x: 0.8 } });
        const farther = draw(photo, state, { section: { ...section, x: 0.8 } }).width;
        photo.close();
        return {
          saved: [saved.width, saved.height],
          edge: Math.round(previewEdge(photo, state)),
          before,
          sharper,
          after: [after.width, after.height],
          mean,
          worst,
          moved,
          far,
          farther,
          left: photo.detail,
        };
      },
      {
        ...plain,
        straighten: 3,
        flipX: true,
        look: "vintage",
        crop: { x: 0.1, y: 0.2, width: 0.75, height: 0.75 },
        marks: [
          {
            id: 1,
            tool: "pen",
            color: "#e03131",
            width: 8,
            points: [
              { x: 0.3, y: 0.3 },
              { x: 0.8, y: 0.8 },
            ],
          },
        ],
        redactions: [
          {
            id: 2,
            tool: "redact",
            points: [
              { x: 0.55, y: 0.5 },
              { x: 0.6, y: 0.55 },
            ],
          },
        ],
      } satisfies EditState,
    );
    const { mean, worst, before, edge, ...rest } = result;
    expect(rest).toEqual({
      saved: [6000, 4500],
      sharper: true,
      after: [900, 700],
      moved: false,
      far: true,
      farther: 900,
      left: undefined,
    });
    // The copy of the whole photo has a quarter of its pixels in each direction.
    expect(before).toBeLessThan(300);
    expect(edge).toBeLessThan(2500);
    expect(mean).toBeLessThanOrEqual(1.2);
    expect(worst).toBeLessThanOrEqual(3);
    await page.close();
  });

  test("the full photo is never in the memory twice, whichever work comes first", async () => {
    const { page } = await openPage(browser);
    const result = await page.evaluate(
      async ({ plain, eighth, turned }) => {
        const { enlarged, openPhoto, savePhoto, sharpenPreview } = window.luma;
        const file = await enlarged("photo", 4000, 3000);
        const [read, close] = [window.createImageBitmap.bind(window), ImageBitmap.prototype.close];
        let held = 0;
        let most = 0;
        let readings = 0;
        const begin = () => {
          readings++;
          most = Math.max(most, ++held);
        };
        /** Starts each piece of work once the one before holds the photo, or the first one waits for it. */
        const count = async (...works: ((photo: Awaited<ReturnType<typeof openPhoto>>) => Promise<unknown>)[]) => {
          const photo = await openPhoto(file);
          [held, most, readings] = [0, 0, 0];
          const Original = window.Worker;
          window.createImageBitmap = ((source: Blob) => {
            begin();
            return read(source);
          }) as typeof read;
          window.Worker = class extends Original {
            constructor(address: string | URL) {
              super(address);
              begin();
            }
          };
          ImageBitmap.prototype.close = function () {
            held--;
            close.call(this);
          };
          const [first, ...others] = works;
          const running = [first!(photo)];
          while (readings === 0) await new Promise((resolve) => setTimeout(resolve, 1));
          for (const work of others) running.push(work(photo));
          await Promise.all(running);
          window.createImageBitmap = read;
          window.Worker = Original;
          ImageBitmap.prototype.close = close;
          photo.close();
          return { most, readings, held };
        };
        const section = { x: 0.5, y: 0.5, width: 0.2, height: 0.2 };
        return [
          await count(
            (photo) => savePhoto(photo, eighth),
            (photo) => sharpenPreview(photo, eighth),
          ),
          await count(
            (photo) => sharpenPreview(photo, eighth),
            (photo) => savePhoto(photo, eighth),
          ),
          await count(
            (photo) => savePhoto(photo, eighth),
            (photo) => savePhoto(photo, plain),
            (photo) => sharpenPreview(photo, turned),
          ),
          // A crop and a section that are missing at the same time need one reading.
          await count(
            (photo) => savePhoto(photo, plain),
            (photo) => sharpenPreview(photo, turned),
            (photo) => sharpenPreview(photo, turned, { section }),
          ),
          // What was given up while a file is made is not read at all.
          await count(
            (photo) => savePhoto(photo, eighth),
            (photo) => sharpenPreview(photo, eighth),
            (photo) => sharpenPreview(photo, plain),
          ),
        ];
      },
      { plain, eighth, turned },
    );
    expect(result).toEqual([
      { most: 1, readings: 2, held: 0 },
      { most: 1, readings: 2, held: 0 },
      { most: 1, readings: 3, held: 0 },
      { most: 1, readings: 2, held: 0 },
      { most: 1, readings: 1, held: 0 },
    ]);
    await page.close();
  });
});
