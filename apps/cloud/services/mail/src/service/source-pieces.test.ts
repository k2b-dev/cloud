import { expect, test } from "bun:test";
import { nextPieceBytes } from "./source-pieces";

const KB = 1024;
const MB = 1024 * KB;

test("a piece takes about a second at the speed of the last one, between 256 KB and 4 MB", () => {
  expect(nextPieceBytes(1 * MB, 500)).toBe(2 * MB);
  expect(nextPieceBytes(1 * MB, 2_000)).toBe(512 * KB);
  expect(nextPieceBytes(1 * MB, 60_000)).toBe(256 * KB);
  expect(nextPieceBytes(4 * MB, 10)).toBe(4 * MB);
  expect(nextPieceBytes(1 * MB, 0)).toBe(4 * MB);
});
