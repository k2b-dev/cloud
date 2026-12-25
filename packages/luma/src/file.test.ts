import { describe, expect, test } from "bun:test";
import { boxes, gif, huge, jpegWithExif, logo, photo, png } from "../test/files";
import { findPicture } from "./file";

const small = png(40, 30, (x, y) => [x, y, 9, 255], { exif: true, wide: true });

describe("what the bytes of a file say", () => {
  test("a complete picture is recognized by its content", () => {
    expect(findPicture(photo)).toEqual({ type: "image/jpeg", complete: true, pixels: 1600 * 1067 });
    expect(findPicture(jpegWithExif(photo, 6))).toEqual({ type: "image/jpeg", complete: true, pixels: 1600 * 1067 });
    expect(findPicture(logo)).toEqual({ type: "image/png", complete: true, pixels: 1600 * 1067 });
    expect(findPicture(small)).toEqual({ type: "image/png", complete: true, pixels: 1200 });
    expect(findPicture(huge())).toEqual({ type: "image/png", complete: true, pixels: 900_000_000 });
    expect(findPicture(gif)).toEqual({ type: "image/gif", complete: true });
    expect(findPicture(boxes("avif"))).toEqual({ type: "image/avif", complete: true });
    expect(findPicture(boxes("heic"))).toEqual({ type: "image/heic", complete: true });
  });

  test("a picture is incomplete wherever it is cut", () => {
    for (const [name, file] of Object.entries({ small, gif, avif: boxes("avif"), jpeg: jpegWithExif(photo.slice(0, 3000)) }))
      for (let length = 21; length < file.length - 1; length++) {
        const found = findPicture(file.subarray(0, length));
        expect(found?.complete ?? false, `${name}, ${length} bytes`).toBe(false);
      }
    for (let share = 1; share < 200; share++)
      expect(findPicture(photo.subarray(0, (photo.length * share) / 200))?.complete ?? false).toBe(false);
  });

  test("the small preview inside of a cut photo does not make it complete", () => {
    const inner = photo.slice(0, 60_000);
    const length = inner.length + 4;
    const segment = new Uint8Array([0xff, 0xe1, length >> 8, length & 255, ...inner, 0xff, 0xd9]);
    const nested = new Uint8Array([0xff, 0xd8, ...segment, ...photo.slice(2)]);
    expect(findPicture(nested)?.complete).toBe(true);
    expect(findPicture(nested.subarray(0, nested.length - 20_000))?.complete).toBe(false);
  });

  test("a broken extra part of a PNG does no harm, a broken part of the picture does", () => {
    const at = (name: string) => Buffer.from(small).indexOf(name);
    const broken = (name: string) => {
      const file = small.slice();
      file[at(name) + 6]! ^= 1;
      return findPicture(file)?.complete;
    };
    expect(broken("tEXt")).toBe(true);
    expect(broken("IDAT")).toBe(false);
  });

  test("other files are no picture, and no input ends in an endless loop", () => {
    for (const text of ["", "x", "%PDF-1.7", "<svg/>", "RIFF    WAVE", "\0\0\0\u0010ftypisom\0\0\0\0"])
      expect(findPicture(new TextEncoder().encode(text)), text).toBeUndefined();
    let seed = 7;
    for (const start of [photo.slice(0, 20), small.slice(0, 40), gif.slice(0, 20), boxes("avif").slice(0, 20)])
      for (let round = 0; round < 200; round++) {
        const tail = Uint8Array.from({ length: 300 }, () => {
          seed = (seed * 48271) % 2147483647;
          return seed & 255;
        });
        findPicture(new Uint8Array([...start, ...tail]));
      }
  });
});
