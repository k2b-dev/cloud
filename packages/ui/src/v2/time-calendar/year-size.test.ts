import { describe, expect, test } from "bun:test";
import { looseMonth, yearSize } from "./year-size";

describe("yearSize", () => {
  test("a year fills the height with the largest days there is room for", () => {
    // width and height of the picture, without the head
    const shown = (width: number, height: number) => {
      const { columns, rowHeight, page, loose } = yearSize(width, height, false);
      return { columns, rowHeight, page, loose };
    };
    expect(shown(1126, 764)).toEqual({ columns: 4, rowHeight: 32, page: 764, loose: false });
    expect(shown(1440, 844)).toEqual({ columns: 4, rowHeight: 37, page: 844, loose: false });
    // wide and low: six beside each other; narrow and high: three
    expect(shown(1900, 420).columns).toBe(6);
    expect(shown(800, 1100).columns).toBe(3);
  });

  test("whatever the size, twelve months fit into a page, days are large enough and marks have a middle", () => {
    for (let width = 560; width <= 2600; width += 37) {
      for (let height = 200; height <= 1500; height += 31) {
        const size = yearSize(width, height, false);
        const rows = 12 / size.columns;
        const month = 44 + 6 * size.rowHeight;
        const seen = { width, height, ...size };
        expect(size.mark % 2).toBe(0);
        if (size.loose) {
          expect({ ...seen, end: looseMonth(size, 11).bottom + 22 }).toEqual({ ...seen, end: size.page });
          continue;
        }
        expect({ ...seen, fits: 20 + rows * month + (rows - 1) * 12 <= height, page: size.page }).toEqual({
          ...seen,
          fits: true,
          page: height,
        });
        expect(size.rowHeight).toBeGreaterThanOrEqual(19);
        expect((width - 40 - (size.columns - 1) * 32) / size.columns / 7).toBeGreaterThanOrEqual(23);
      }
    }
  });

  test("where the days would be too small it rolls instead, on a phone always", () => {
    expect(yearSize(760, 400, false)).toMatchObject({ loose: true, columns: 3, page: 940 });
    expect(yearSize(390, 700, true)).toMatchObject({ loose: true, columns: 2, page: 1408, rowHeight: 28 });
    expect(yearSize(320, 700, true)).toMatchObject({ loose: true, columns: 1, page: 2812 });
    expect(looseMonth(yearSize(390, 700, true), 9)).toEqual({ top: 940, bottom: 1152 });
  });
});
