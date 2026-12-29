import { expect, test } from "bun:test";
import { readImageSize } from "./image-size";

const bytes = (...parts: (string | number[])[]) => {
  const all = parts.flatMap((part) => (typeof part === "string" ? [...Buffer.from(part, "latin1")] : part));
  return Uint8Array.from([...all, ...Array.from({ length: Math.max(0, 40 - all.length) }, () => 0)]);
};
const orientation = (value: number) => [
  ...[0xff, 0xe1, 0, 34],
  ...Buffer.from("Exif\0\0MM\0*", "latin1"),
  ...[0, 0, 0, 8, 0, 1],
  ...[0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, value, 0, 0],
  ...[0, 0, 0, 0],
];
const frame = [0xff, 0xc0, 0, 17, 8, 1, 44, 2, 88, 3];

test("the size of each kind of picture as a browser shows it", () => {
  expect(readImageSize(bytes([0x89], "PNG\r\n\x1a\n", [0, 0, 0, 13], "IHDR", [0, 0, 2, 88, 0, 0, 1, 44]))).toEqual({
    width: 600,
    height: 300,
  });
  expect(readImageSize(bytes("GIF89a", [88, 2, 44, 1]))).toEqual({ width: 600, height: 300 });
  expect(readImageSize(bytes("RIFF", [0, 0, 0, 0], "WEBPVP8X", [10, 0, 0, 0, 0, 0, 0, 0], [87, 2, 0, 43, 1, 0]))).toEqual({
    width: 600,
    height: 300,
  });
  expect(readImageSize(bytes("RIFF", [0, 0, 0, 0], "WEBPVP8 ", [0, 0, 0, 0, 0, 0, 0, 0x9d, 1, 0x2a], [88, 2, 44, 1]))).toEqual({
    width: 600,
    height: 300,
  });
  // 14 bits for each side less one: 599 and 299.
  const packed = 599 | (299 << 14);
  expect(
    readImageSize(
      bytes(
        "RIFF",
        [0, 0, 0, 0],
        "WEBPVP8L",
        [0, 0, 0, 0, 0x2f],
        [packed & 255, (packed >> 8) & 255, (packed >> 16) & 255, (packed >> 24) & 255],
      ),
    ),
  ).toEqual({ width: 600, height: 300 });
  expect(readImageSize(bytes([0xff, 0xd8], [0xff, 0xe0, 0, 4, 0, 0], frame))).toEqual({ width: 600, height: 300 });
});

test("a photo that is shown turned by a quarter swaps its sides", () => {
  expect(readImageSize(bytes([0xff, 0xd8], orientation(6), frame))).toEqual({ width: 300, height: 600 });
  expect(readImageSize(bytes([0xff, 0xd8], orientation(3), frame))).toEqual({ width: 600, height: 300 });
});

test("a broken or unknown file has no size", () => {
  expect(readImageSize(new Uint8Array())).toBeNull();
  expect(readImageSize(bytes("<svg width='600' height='300'>"))).toBeNull();
  expect(readImageSize(bytes([0x89], "PNG"))).toBeNull();
  expect(readImageSize(bytes([0xff, 0xd8, 0xff, 0xe1, 0, 0]))).toBeNull();
  expect(readImageSize(bytes([0xff, 0xd8, 0xff, 0xc0, 0]))).toBeNull();
  expect(
    readImageSize(
      Uint8Array.from([
        0xff,
        0xd8,
        0xff,
        0xe1,
        0xff,
        0xff,
        ...Buffer.from("Exif\0\0II*\0\xff\xff\xff\xff", "latin1"),
        ...Array(20).fill(1),
      ]),
    ),
  ).toBeNull();
});
