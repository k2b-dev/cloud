import { expect, test } from "bun:test";
import { columnsIn, tileCorner, tilesInSight } from "./stripWindow";

test("a strip has the tiles in sight and four beside each end, whatever its length", () => {
  const row = { tile: 32, gap: 4, length: 360 };
  expect(tilesInSight(2000, { ...row, from: 0 })).toEqual({ first: 0, end: 14 });
  expect(tilesInSight(2000, { ...row, from: 36 * 1000 })).toEqual({ first: 996, end: 1014 });
  expect(tilesInSight(2000, { ...row, from: 36 * 1990 })).toEqual({ first: 1986, end: 2000 });
  expect(tilesInSight(3, { ...row, from: 0 })).toEqual({ first: 0, end: 3 });
  // Before anything was measured, and after most photos went away.
  expect(tilesInSight(2000, { ...row, tile: 0, from: 0 })).toEqual({ first: 0, end: 0 });
  expect(tilesInSight(5, { ...row, from: 36 * 1000 })).toEqual({ first: 5, end: 5 });
});

test("a panel has whole rows, two more at each end, and none while it is out of sight", () => {
  const rows = { tile: 44, gap: 8, columns: 6, length: 520 };
  expect(tilesInSight(2000, { ...rows, from: 0 })).toEqual({ first: 0, end: 72 });
  expect(tilesInSight(2000, { ...rows, from: 5200 })).toEqual({ first: 588, end: 672 });
  expect(tilesInSight(2000, { ...rows, from: -2000 })).toEqual({ first: 0, end: 0 });
  expect(tileCorner(13, rows)).toEqual({ left: 52, top: 104 });
  expect(tileCorner(13, { tile: 32, gap: 4 })).toEqual({ left: 468, top: 0 });
  expect([columnsIn(304, 44, 8), columnsIn(303, 44, 8), columnsIn(0, 44, 8)]).toEqual([6, 5, 1]);
});
