import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Browser } from "playwright";
import { browserName, launchBrowser } from "../../ui/test/browser";
import { avif, camera, gif, jpegWithExif, photo, png, webpWithExif } from "../test/files";
import { openPage } from "../test/page";

setDefaultTimeout(60_000);
let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, 30_000);
afterAll(() => browser?.close());

/** Browsers add the same general sRGB profile to JPEG and WebP. Any other profile keeps its own name in the list. */
const profileOr = (name: string, data: Buffer) => (data.toString("latin1").replaceAll("\0", "").includes("sRGB") ? "sRGB profile" : name);
/** The names of all parts of a picture file. EXIF, XMP, comments and color profiles each need a part of their own. */
const partsOf = (bytes: Uint8Array): string[] => {
  const data = Buffer.from(bytes);
  const parts: string[] = [];
  if (data[0] === 0xff) {
    for (let at = 2; data[at] === 0xff && data[at + 1] !== 0xda; at += 2 + data.readUInt16BE(at + 2)) {
      const name = data[at + 1]!.toString(16);
      parts.push(name === "e2" ? profileOr(name, data.subarray(at + 4, at + 2 + data.readUInt16BE(at + 2))) : name);
    }
  } else if (data[0] === 0x89) {
    for (let at = 8; at < data.length; at += 12 + data.readUInt32BE(at)) parts.push(data.toString("latin1", at + 4, at + 8));
  } else {
    for (let at = 12, size = 0; at < data.length; at += 8 + size + (size % 2)) {
      size = data.readUInt32LE(at + 4);
      const name = data.toString("latin1", at, at + 4).trim();
      parts.push(name === "ICCP" ? profileOr(name, data.subarray(at + 8, at + 8 + size)) : name);
    }
  }
  return parts;
};
/** Parts that only describe the pixels: JPEG tables, frame and JFIF header; PNG header and data; WebP's own image parts. */
const harmless = /^(?:e0|db|c0|c1|c2|c4|dd|sRGB profile|IHDR|sRGB|gAMA|cHRM|sBIT|IDAT|IEND|VP8|VP8L|VP8X|ALPH)$/;

describe(`saving a photo (${browserName})`, () => {
  test("no saved file has the place or the camera of the photo", async () => {
    const { page, served } = await openPage(browser);
    const webp = await page.evaluate(async () => {
      const { bytesOf, initialState, open, savePhoto } = window.luma;
      return bytesOf((await savePhoto(await open("photo"), initialState(), { format: "image/webp", maxEdge: 300 })).blob);
    });
    served.jpeg = jpegWithExif(photo);
    served.png = png(300, 200, (x, y) => [x % 256, y, 90, 255], { exif: true });
    served.webp = webpWithExif(new Uint8Array(webp), 300, 200);
    for (const name of ["jpeg", "png", "webp"]) {
      expect(Buffer.from(served[name]!).includes(camera.model), name).toBe(true);
      expect(
        partsOf(served[name]!).filter((part) => !harmless.test(part)),
        name,
      ).not.toEqual([]);
    }
    const saved = await page.evaluate(async () => {
      const { bytesOf, initialState, open, savePhoto, supportedFormats } = window.luma;
      const saved: { from: string; format: string; bytes: number[] }[] = [];
      for (const from of ["jpeg", "png", "webp"])
        for (const format of [undefined, ...(await supportedFormats())]) {
          const { blob } = await savePhoto(await open(from), initialState(), { format, maxEdge: 200 });
          saved.push({ from, format: format ?? "its own", bytes: await bytesOf(blob) });
        }
      return saved;
    });
    expect(saved.length).toBe(12);
    for (const { from, format, bytes } of saved) {
      const title = `${from} saved as ${format}`;
      const file = Buffer.from(bytes);
      expect(
        partsOf(file).filter((part) => !harmless.test(part)),
        title,
      ).toEqual([]);
      expect(partsOf(file).length, title).toBeGreaterThan(0);
      for (const word of [camera.make, camera.model, "Exif", "EXIF", "eXIf", "GPS"])
        expect(file.includes(word), `${title}: ${word}`).toBe(false);
    }
    await page.close();
  });

  test("a photo keeps its format; one that cannot be saved becomes a PNG when it is transparent, otherwise a JPEG", async () => {
    const { page } = await openPage(browser, { gif, avif });
    const result = await page.evaluate(async () => {
      const { initialState, open, ownFormat, savePhoto } = window.luma;
      // The format is known before saving, and it is the one of the file.
      const saved = async (name: string, state = initialState()) => {
        const photo = await open(name);
        const named = await ownFormat(photo);
        const { type } = (await savePhoto(photo, state)).blob;
        return named === type ? type : `${named} was named, ${type} was saved`;
      };
      return [
        await saved("photo"),
        await saved("logo"),
        await saved("gif"),
        // This half of the photo has nothing transparent. The format is that of the photo, so a crop does not change it.
        await saved("gif", { ...initialState(), crop: { x: 0, y: 0, width: 0.5, height: 1 } }),
        await saved("avif"),
      ];
    });
    expect(result).toEqual(["image/jpeg", "image/png", "image/png", "image/png", "image/jpeg"]);
    await page.close();
  });

  test("a crop of a transparent part is saved as it is, because only there nothing is visible", async () => {
    const { page } = await openPage(browser);
    const seen = await page.evaluate(async () => {
      const { initialState, open, readBack, savePhoto } = window.luma;
      const { blob } = await savePhoto(await open("logo"), { ...initialState(), crop: { x: 0, y: 0, width: 0.05, height: 0.05 } });
      const { width, height, data } = await readBack(blob);
      return { type: blob.type, size: [width, height], visible: data.some((value) => value > 0) };
    });
    expect(seen).toEqual({ type: "image/png", size: [80, 53], visible: false });
    await page.close();
  });

  test("a JPEG is white where the photo is transparent, and the preview for a JPEG shows it", async () => {
    const { page } = await openPage(browser);
    const result = await page.evaluate(async () => {
      const { draw, initialState, open, readBack, savePhoto } = window.luma;
      const photo = await open("logo");
      const corner = (pixels: ImageData) => [...pixels.data.slice(0, 4)];
      return {
        plain: corner(draw(photo, initialState())),
        preview: corner(draw(photo, initialState(), { format: "image/jpeg" })),
        saved: corner(await readBack((await savePhoto(photo, initialState(), { format: "image/jpeg" })).blob)),
      };
    });
    expect(result).toEqual({ plain: [0, 0, 0, 0], preview: [255, 255, 255, 255], saved: [255, 255, 255, 255] });
    await page.close();
  });

  test("the picture has every pixel of the crop unless the caller asks for a smaller one, and never more", async () => {
    const { page } = await openPage(browser);
    const result = await page.evaluate(async () => {
      const { initialState, open, readBack, savePhoto } = window.luma;
      const photo = await open("photo");
      const half = { ...initialState(), crop: { x: 0.25, y: 0, width: 0.5, height: 1 } };
      const sizes = [];
      for (const maxEdge of [undefined, 400, 9000]) {
        const { blob, width, height } = await savePhoto(photo, half, { maxEdge });
        const back = await readBack(blob);
        sizes.push([width, height, back.width, back.height]);
      }
      return sizes;
    });
    expect(result).toEqual([
      [800, 1067, 800, 1067],
      [300, 400, 300, 400],
      [800, 1067, 800, 1067],
    ]);
    await page.close();
  });

  test("a WebP that would be too long is refused with a size that works", async () => {
    const { page } = await openPage(browser, { wide: png(20_000, 20, (x) => [x % 256, 0, 0, 255]) });
    const result = await page.evaluate(async () => {
      const { errorOf, initialState, LumaError, open, readBack, savePhoto } = window.luma;
      const photo = await open("wide");
      let offered: number | undefined;
      const code = await errorOf(() =>
        savePhoto(photo, initialState(), { format: "image/webp" }).catch((error) => {
          if (error instanceof LumaError) offered = error.maxEdge;
          throw error;
        }),
      );
      const { blob } = await savePhoto(photo, initialState(), { format: "image/webp", maxEdge: offered });
      return { code, offered, width: (await readBack(blob)).width };
    });
    expect(result).toEqual({ code: "too-large", offered: 16_383, width: 16_383 });
    await page.close();
  });

  test("too little memory at any step is a named error with a smaller size, keeps the edits and leaves nothing behind", async () => {
    const { page } = await openPage(browser);
    const results = await page.evaluate(async () => {
      const { initialState, LumaError, open, savePhoto, supportedFormats } = window.luma;
      await supportedFormats();
      const photo = await open("photo");
      const state = {
        ...initialState(),
        look: "vintage" as const,
        marks: [
          { id: 1, tool: "text" as const, font: "plain" as const, text: "kept", color: "red", width: 40, points: [{ x: 0.1, y: 0.1 }] },
        ],
      };
      const before = JSON.stringify(state);

      const canvases: HTMLCanvasElement[] = [];
      const bitmaps: ImageBitmap[] = [];
      const urls: string[] = [];
      const createElement = document.createElement.bind(document);
      document.createElement = ((name: string) => {
        const element = createElement(name);
        if (element instanceof HTMLCanvasElement) canvases.push(element);
        return element;
      }) as typeof document.createElement;
      const decode = window.createImageBitmap;
      const track = async (file: ImageBitmapSource) => {
        const bitmap = await decode(file);
        bitmaps.push(bitmap);
        return bitmap;
      };
      window.createImageBitmap = track as typeof window.createImageBitmap;
      const createUrl = URL.createObjectURL;
      URL.createObjectURL = (file: Blob) => {
        urls.push("made");
        return createUrl(file);
      };

      const canvas = HTMLCanvasElement.prototype;
      const context = CanvasRenderingContext2D.prototype;
      const { toBlob, getContext } = canvas;
      const { getImageData, fillRect, drawImage } = context;
      const isLarge = ({ width, height }: { width: number; height: number }) => width * height > 1_000_000;
      const failures: Record<string, () => void> = {
        "the encoder gives nothing": () => {
          canvas.toBlob = function (callback, type, quality) {
            if (isLarge(this)) callback(null);
            else toBlob.call(this, callback, type, quality);
          };
        },
        "there is no canvas of this size": () => {
          canvas.getContext = function (this: HTMLCanvasElement, ...rest: Parameters<typeof getContext>) {
            return isLarge(this) ? null : getContext.apply(this, rest);
          } as typeof getContext;
        },
        "the canvas ignores all drawing": () => {
          context.fillRect = function (...rest) {
            if (!isLarge(this.canvas)) fillRect.apply(this, rest);
          };
        },
        "the canvas ignores the photo": () => {
          context.drawImage = function (this: CanvasRenderingContext2D, ...rest: Parameters<typeof drawImage>) {
            if (!isLarge(this.canvas)) drawImage.apply(this, rest);
          } as typeof drawImage;
        },
        "the pixels cannot be read": () => {
          context.getImageData = function (x: number, y: number, width: number, height: number) {
            if (isLarge({ width, height })) throw new RangeError("Out of memory");
            return getImageData.call(this, x, y, width, height);
          };
        },
      };
      const results = [];
      for (const [title, fail] of Object.entries(failures)) {
        fail();
        const error = await savePhoto(photo, state).catch((error) => error);
        // The next try with the offered size succeeds while the device is still as short of memory as before.
        const offered = error instanceof LumaError ? error.maxEdge : undefined;
        const next = await savePhoto(photo, state, { maxEdge: offered }).catch((error) => error);
        results.push({
          title,
          code: error instanceof LumaError ? error.code : String(error),
          offered,
          next: [next.width, next.height],
          sameEdits: JSON.stringify(state) === before,
        });
        Object.assign(canvas, { toBlob, getContext });
        Object.assign(context, { getImageData, fillRect, drawImage });
      }
      window.createImageBitmap = async () => {
        throw new DOMException("no memory", "InvalidStateError");
      };
      const error = await savePhoto(photo, state).catch((error) => error);
      results.push({ title: "the photo cannot be decoded", code: error.code, offered: error.maxEdge });
      window.createImageBitmap = () => track(new ImageData(photo.width, photo.height));
      for (const format of ["image/jpeg", "image/png"] as const) {
        const error = await savePhoto(photo, state, { format }).catch((error) => error);
        // A smaller size is no way around the check: it fails again as long as there is no picture.
        const next = await savePhoto(photo, state, { format, maxEdge: error.maxEdge }).catch((error) => error);
        results.push({
          title: `the decoder gives an empty picture for ${format}`,
          code: error.code,
          offered: error.maxEdge,
          next: next.code,
        });
      }
      return {
        results,
        canvases: canvases.length,
        leftCanvases: canvases.filter(({ width, height }) => width > 0 || height > 0).length,
        bitmaps: bitmaps.length,
        leftBitmaps: bitmaps.filter(({ width }) => width > 0).length,
        urls: urls.length,
        preview: photo.preview.image.width,
      };
    });
    const next = { code: "too-large", offered: 1131, next: [1131, 754], sameEdits: true };
    expect(results).toEqual({
      results: [
        { title: "the encoder gives nothing", ...next },
        { title: "there is no canvas of this size", ...next },
        { title: "the canvas ignores all drawing", ...next },
        { title: "the canvas ignores the photo", ...next },
        { title: "the pixels cannot be read", ...next },
        { title: "the photo cannot be decoded", code: "too-large", offered: 1131 },
        { title: "the decoder gives an empty picture for image/jpeg", code: "too-large", offered: 1131, next: "too-large" },
        { title: "the decoder gives an empty picture for image/png", code: "too-large", offered: 1131, next: "too-large" },
      ],
      // Seven of them are for text: of the five smaller pictures, and of the two in full size that fail only after their marks.
      canvases: 22,
      leftCanvases: 0,
      bitmaps: 14,
      leftBitmaps: 0,
      urls: 0,
      preview: 1600,
    });
    await page.close();
  });

  test("a file that is gone, a format without an encoder and a cancelled save each say so and leave nothing behind", async () => {
    const { page } = await openPage(browser);
    const result = await page.evaluate(async () => {
      const { errorOf, initialState, open, savePhoto, supportedFormats } = window.luma;
      const photo = await open("photo");
      await supportedFormats();
      const codes: Record<string, string> = {};
      const gone = new Blob();
      gone.arrayBuffer = async () => {
        throw new DOMException("gone", "NotReadableError");
      };
      gone.slice = () => gone;
      codes.gone = await errorOf(() => savePhoto({ ...photo, file: gone }, initialState()));
      codes.format = await errorOf(() => savePhoto(photo, initialState(), { format: "image/avif" as "image/webp" }));

      const canvases: HTMLCanvasElement[] = [];
      const createElement = document.createElement.bind(document);
      document.createElement = ((name: string) => {
        const element = createElement(name);
        if (element instanceof HTMLCanvasElement) canvases.push(element);
        return element;
      }) as typeof document.createElement;
      const { toBlob } = HTMLCanvasElement.prototype;
      const before = new AbortController();
      before.abort(new Error("cancelled before"));
      codes.before = await errorOf(() => savePhoto(photo, initialState(), { signal: before.signal }));
      const during = new AbortController();
      const saving = savePhoto(photo, { ...initialState(), look: "vintage" }, { signal: during.signal });
      during.abort(new Error("cancelled while decoding"));
      codes.during = await errorOf(() => saving);
      const encoding = new AbortController();
      // An encoder that never answers must not keep a cancelled save waiting.
      HTMLCanvasElement.prototype.toBlob = () => encoding.abort(new Error("cancelled while encoding"));
      codes.encoding = await errorOf(() => savePhoto(photo, initialState(), { signal: encoding.signal }));
      HTMLCanvasElement.prototype.toBlob = toBlob;
      return { codes, left: canvases.filter(({ width }) => width > 0).length };
    });
    expect(result).toEqual({
      codes: {
        gone: "unreadable",
        format: "cannot-encode",
        before: "Error: cancelled before",
        during: "Error: cancelled while decoding",
        encoding: "Error: cancelled while encoding",
      },
      left: 0,
    });
    await page.close();
  });

  test("opening, drawing and saving send no request", async () => {
    const { page, requests } = await openPage(browser);
    await page.evaluate(async () => {
      const { load } = window.luma;
      Object.assign(window, { file: await load("photo") });
    });
    const before = requests.length;
    await page.evaluate(async () => {
      const { draw, initialState, openPhoto, savePhoto, suggestAdjustments } = window.luma;
      const photo = await openPhoto((window as unknown as { file: Blob }).file);
      const state = { ...initialState(), adjustments: { ...initialState().adjustments, ...suggestAdjustments(photo, initialState()) } };
      draw(photo, state);
      await savePhoto(photo, state);
    });
    expect(requests.slice(before)).toEqual([]);
    await page.close();
  });
});
