import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Browser } from "playwright";
import { browserName, launchBrowser } from "../../ui/test/browser";
import { avif, bmp, boxes, gif, huge, jpegWithExif, photo, png } from "../test/files";
import { openPage } from "../test/page";

setDefaultTimeout(60_000);
let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, 30_000);
afterAll(() => browser?.close());

const part = (bytes: Uint8Array, share: number) => bytes.slice(0, Math.floor(bytes.length * share));
const gradient = png(300, 200, (x, y) => [x % 256, y, (x * y) % 256, 255]);

describe(`opening a photo (${browserName})`, () => {
  test("a file that is no picture, not supported or damaged has its own error, never an empty or half picture", async () => {
    const scratched = gradient.slice();
    scratched[Math.floor(scratched.length / 2)]! ^= 255;
    const garbled = avif.map((byte, at) => (at >= avif.length / 2 && at < avif.length / 2 + 40 ? byte ^ 0x5a : byte));
    const files: Record<string, [Uint8Array, string]> = {
      empty: [new Uint8Array(0), "not-a-picture"],
      text: [new TextEncoder().encode("This is a letter, not a photo."), "not-a-picture"],
      drawing: [new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>'), "not-a-picture"],
      "a movie": [new Uint8Array([0, 0, 0, 16, ...new TextEncoder().encode("ftypisom"), 0, 0, 0, 0]), "not-a-picture"],
      "a complete HEIC file": [boxes("heic"), "unsupported"],
      "a cut HEIC file": [part(boxes("heic"), 0.7), "damaged"],
      "the first bytes of a JPEG": [photo.slice(0, 12), "damaged"],
      "10 % of a JPEG": [part(photo, 0.1), "damaged"],
      "half a JPEG": [part(photo, 0.5), "damaged"],
      "98 % of a JPEG": [part(photo, 0.98), "damaged"],
      "a JPEG without its last two bytes": [photo.slice(0, -2), "damaged"],
      "half a JPEG, filled up with zeros": [new Uint8Array([...part(photo, 0.5), ...new Uint8Array(photo.length / 2)]), "damaged"],
      "half a PNG": [part(gradient, 0.5), "damaged"],
      "a PNG without its last part": [gradient.slice(0, -12), "damaged"],
      "a PNG with one wrong byte": [scratched, "damaged"],
      "half a GIF": [part(gif, 0.8), "damaged"],
      "a complete BMP": [bmp(90, 60), "no error"],
      "40 % of a BMP": [part(bmp(90, 60), 0.4), "damaged"],
      "95 % of a BMP": [part(bmp(90, 60), 0.95), "damaged"],
      "a complete AVIF": [avif, "no error"],
      "half an AVIF": [part(avif, 0.5), "damaged"],
      "an AVIF with wrong bytes in its image data": [garbled, "damaged"],
    };
    const { page } = await openPage(
      browser,
      Object.fromEntries(Object.entries(files).map(([name, [bytes]]) => [encodeURIComponent(name), bytes])),
    );
    const codes = await page.evaluate(async (names) => {
      const { errorOf, open } = window.luma;
      const codes: Record<string, string> = {};
      for (const name of names) codes[name] = await errorOf(() => open(encodeURIComponent(name)));
      return codes;
    }, Object.keys(files));
    expect(codes).toEqual(Object.fromEntries(Object.entries(files).map(([name, [, code]]) => [name, code])));
    await page.close();
  });

  test("a cut WebP is damaged, and a picture beyond every limit is too large", async () => {
    const { page, served } = await openPage(browser);
    served.webp = new Uint8Array(
      await page.evaluate(async () => {
        const { bytesOf, initialState, open, savePhoto } = window.luma;
        return bytesOf((await savePhoto(await open("photo"), initialState(), { format: "image/webp", maxEdge: 300 })).blob);
      }),
    );
    served.cut = part(served.webp, 0.6);
    served.huge = huge();
    const codes = await page.evaluate(async () => {
      const { errorOf, open } = window.luma;
      return [await errorOf(() => open("webp")), await errorOf(() => open("cut")), await errorOf(() => open("huge"))];
    });
    expect(codes).toEqual(["no error", "damaged", "too-large"]);
    await page.close();
  });

  test("the content decides about the format, whatever the ending says, and bytes after the end do no harm", async () => {
    const { page } = await openPage(browser, { followed: new Uint8Array([...photo, ...new Uint8Array(3000).fill(7)]) });
    const result = await page.evaluate(async () => {
      const { initialState, load, openPhoto, savePhoto } = window.luma;
      const photo = await openPhoto(await load("followed", "image/png"));
      return [photo.type, (await savePhoto(photo, initialState(), { maxEdge: 200 })).blob.type];
    });
    expect(result).toEqual(["image/jpeg", "image/jpeg"]);
    await page.close();
  });

  test("a photo stands upright for each of the eight ways to hold a camera, in the preview and in the saved file", async () => {
    const { page, served } = await openPage(browser);
    for (let orientation = 1; orientation <= 8; orientation++) {
      // Stores the pixels of an upright picture the way a camera held like this would have written them.
      const stored = await page.evaluate(async (orientation) => {
        const [width, height] = [96, 64];
        const place = (x: number, y: number) =>
          [
            [x, y],
            [width - 1 - x, y],
            [width - 1 - x, height - 1 - y],
            [x, height - 1 - y],
            [y, x],
            [y, width - 1 - x],
            [height - 1 - y, width - 1 - x],
            [height - 1 - y, x],
          ][orientation - 1]!;
        const canvas = document.createElement("canvas");
        [canvas.width, canvas.height] = orientation < 5 ? [width, height] : [height, width];
        const context = canvas.getContext("2d")!;
        for (let y = 0; y < height; y++)
          for (let x = 0; x < width; x++) {
            context.fillStyle = x < width / 2 ? (y < height / 2 ? "#ff0000" : "#0000ff") : y < height / 2 ? "#00ff00" : "#ffffff";
            const [column, row] = place(x, y);
            context.fillRect(column!, row!, 1, 1);
          }
        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 1));
        return window.luma.bytesOf(blob!);
      }, orientation);
      served[`held-${orientation}`] = jpegWithExif(new Uint8Array(stored), orientation);
      const seen = await page.evaluate(async (name) => {
        const { draw, initialState, open, readBack, savePhoto } = window.luma;
        const photo = await open(name);
        const corners = (pixels: ImageData) =>
          [
            [0.25, 0.25],
            [0.75, 0.25],
            [0.25, 0.75],
            [0.75, 0.75],
          ].map(([x, y]) => {
            const at = (Math.floor(y! * pixels.height) * pixels.width + Math.floor(x! * pixels.width)) * 4;
            return [0, 1, 2].map((channel) => (pixels.data[at + channel]! > 127 ? 1 : 0)).join("");
          });
        const saved = await readBack((await savePhoto(photo, initialState())).blob);
        return {
          size: [photo.width, photo.height, saved.width, saved.height],
          preview: corners(draw(photo, initialState())),
          saved: corners(saved),
        };
      }, `held-${orientation}`);
      const upright = ["100", "010", "001", "111"];
      expect(seen, `orientation ${orientation}`).toEqual({ size: [96, 64, 96, 64], preview: upright, saved: upright });
    }
    await page.close();
  });

  test("the smallest, a one pixel high and a very wide picture open, show and save", async () => {
    const color = (x: number, y: number) => [x % 251, 100, y % 251, 255] as const;
    const { page } = await openPage(browser, {
      dot: png(1, 1, color),
      line: png(3000, 1, color),
      wide: png(20_000, 60, color),
      high: png(3, 20_000, color),
    });
    const results = await page.evaluate(async () => {
      const { initialState, open, previewAgainstSaved } = window.luma;
      const results = [];
      for (const name of ["dot", "line", "wide", "high"])
        for (const straighten of [0, 20]) {
          const photo = await open(name);
          const { mean, preview, saved } = await previewAgainstSaved(photo, { ...initialState(), straighten }, { format: "image/png" });
          results.push({ name, straighten, mean, held: [photo.preview.image.width, photo.preview.image.height], preview, saved });
        }
      return results;
    });
    expect(results.map(({ saved }) => saved.join(" × "))).toEqual(
      ["1 × 1", "3000 × 1", "20000 × 60", "3 × 20000"].flatMap((size) => [size, size]),
    );
    for (const { name, mean } of results) expect(mean, name).toBeLessThanOrEqual(3);
    await page.close();
  });

  test("wide colors are converted to sRGB and look the same in the preview and in the saved file", async () => {
    // In Display P3, these numbers mean an orange that sRGB writes as about 215, 93, 31, and a red that sRGB cannot show.
    const { page } = await openPage(browser, {
      orange: png(8, 8, () => [200, 100, 50, 255], { wide: true }),
      red: png(8, 8, () => [255, 0, 0, 255], { wide: true }),
    });
    const result = await page.evaluate(async () => {
      const { bytesOf, draw, initialState, open, readBack, savePhoto } = window.luma;
      const results = [];
      for (const name of ["orange", "red"]) {
        const photo = await open(name);
        const { blob } = await savePhoto(photo, initialState());
        results.push({
          preview: [...draw(photo, initialState()).data.slice(0, 3)],
          saved: [...(await readBack(blob)).data.slice(0, 3)],
          bytes: await bytesOf(blob),
        });
      }
      return results;
    });
    for (const [index, expected] of [
      [215, 93, 31],
      [255, 0, 0],
    ].entries()) {
      const { preview, saved, bytes } = result[index]!;
      for (const channel of [0, 1, 2]) expect(Math.abs(preview[channel]! - expected[channel]!)).toBeLessThanOrEqual(2);
      expect(saved).toEqual(preview);
      expect(Buffer.from(bytes).includes("iCCP")).toBe(false);
    }
    await page.close();
  });

  test("the preview is limited in size, and closing the photo gives its memory back", async () => {
    const { page } = await openPage(browser);
    const result = await page.evaluate(async () => {
      const { draw, enlarged, initialState, openPhoto } = window.luma;
      const photo = await openPhoto(await enlarged("photo", 8000, 6000));
      const { width, height } = draw(photo, { ...initialState(), rotation: 90 });
      const held = [photo.preview.image.width, photo.preview.image.height];
      photo.close();
      return { size: [photo.width, photo.height], held, drawn: [width, height], closed: [photo.preview.image.width, photo.part] };
    });
    expect(result).toEqual({ size: [8000, 6000], held: [2048, 1536], drawn: [1536, 2048], closed: [0, undefined] });
    await page.close();
  });

  test("a closed photo can still be saved, and opens again as the same one with the same picture", async () => {
    const { page } = await openPage(browser);
    const result = await page.evaluate(async () => {
      const { difference, draw, errorOf, initialState, open, readBack, reopenPhoto, savePhoto } = window.luma;
      const photo = await open("photo");
      const state = { ...initialState(), rotation: 90 as const, look: "vintage" as const };
      const before = draw(photo, state, { maxEdge: 400 });
      photo.close();
      const saved = await readBack((await savePhoto(photo, state, { maxEdge: 400 })).blob, before);
      const read = window.createImageBitmap;
      window.createImageBitmap = () => Promise.reject(new DOMException("made up"));
      const failure = await errorOf(() => reopenPhoto(photo));
      const held = photo.preview.image.width;
      window.createImageBitmap = read;
      const stop = new AbortController();
      const stopped = reopenPhoto(photo, stop.signal).then(
        () => "open",
        () => "stopped",
      );
      stop.abort();
      await stopped;
      await reopenPhoto(photo);
      return {
        saved: difference(before, saved).mean,
        failure,
        held,
        stopped: await stopped,
        again: difference(before, draw(photo, state, { maxEdge: 400 })).largest,
      };
    });
    expect(result).toEqual({ saved: expect.any(Number), failure: "damaged", held: 0, stopped: "stopped", again: 0 });
    expect(result.saved).toBeLessThanOrEqual(3);
    await page.close();
  });

  test("a small picture shows the middle of the photo as a square, upright, and a file that is no photo fails", async () => {
    const { page } = await openPage(browser, {
      wide: png(300, 100, (x) => [x < 100 ? 255 : 0, x >= 100 && x < 200 ? 255 : 0, x >= 200 ? 255 : 0, 255]),
      text: new TextEncoder().encode("This is a letter, not a photo."),
    });
    const result = await page.evaluate(async () => {
      const { drawThumbnail, errorOf, load, pixelsOf } = window.luma;
      const canvas = document.createElement("canvas");
      await drawThumbnail(await load("wide"), canvas, 40);
      const { data, width, height } = pixelsOf(canvas);
      const colors = [0, width - 1, data.length / 4 - 1].map((pixel) => [...data.slice(pixel * 4, pixel * 4 + 3)].join());
      const text = await load("text");
      return { width, height, colors, failure: await errorOf(() => drawThumbnail(text, canvas, 40)) };
    });
    expect(result).toEqual({ width: 40, height: 40, colors: ["0,255,0", "0,255,0", "0,255,0"], failure: "damaged" });
    await page.close();
  });

  test("with several photos, no two full pictures are in the memory, whatever happens to them at once", async () => {
    const { page } = await openPage(browser);
    const result = await page.evaluate(async () => {
      const { drawThumbnail, enlarged, initialState, load, openPhoto, reopenPhoto, savePhoto, sharpenPreview } = window.luma;
      const [large, other] = [await enlarged("photo", 3000, 2000), await load("logo")];
      const [first, second] = [await openPhoto(large), await openPhoto(other)];
      second.close();
      const [read, Original, close] = [window.createImageBitmap.bind(window), window.Worker, ImageBitmap.prototype.close];
      let [held, most, readings] = [0, 0, 0];
      const begin = () => {
        readings++;
        most = Math.max(most, ++held);
      };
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
      const cropped = { ...initialState(), crop: { x: 0, y: 0, width: 0.1, height: 0.1 } };
      const canvas = document.createElement("canvas");
      await Promise.all([
        savePhoto(first, initialState()),
        drawThumbnail(other, canvas, 40),
        reopenPhoto(second),
        sharpenPreview(first, cropped),
        savePhoto(second, initialState()),
        openPhoto(large),
      ]);
      return { held, most, readings };
    });
    expect(result).toEqual({ held: 0, most: 1, readings: 6 });
    await page.close();
  });
});
