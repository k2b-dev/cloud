import { describe, expect, test } from "bun:test";
import { recordCountText } from "./record-count";

describe("recordCountText", () => {
  test("reports exact terminal counts", () => {
    expect(recordCountText(0, "record", false)).toBe("No records");
    expect(recordCountText(1, "record", false)).toBe("1 record");
    expect(recordCountText(3, "group", false)).toBe("3 groups");
  });

  test("nothing narrows the list: the table's count, never the size of a loaded page", () => {
    expect(recordCountText(100, "record", true, "de", 128)).toBe("128 Datensätze");
    expect(recordCountText(128, "record", false, "de", 128, { narrowed: false })).toBe("128 Datensätze");
    expect(recordCountText(100, "record", true, "de", 4812)).toBe("4.812 Datensätze");
    // the catalog stops counting one past its cap
    expect(recordCountText(100, "record", true, "de", 10_001)).toBe("10.000+ Datensätze");
    expect(recordCountText(0, "record", false, "de", 0)).toBe("Keine Datensätze");
  });

  test("a narrowed list says how many of all match, from the read's count while more pages follow", () => {
    expect(recordCountText(22, "record", false, "de", 128, { narrowed: true })).toBe("22 von 128 Datensätzen");
    expect(recordCountText(100, "record", true, "de", 4812, { narrowed: true, matches: 2310 })).toBe("2.310 von 4.812 Datensätzen");
    expect(recordCountText(100, "record", true, "de", 10_001, { narrowed: true, matches: 10_001 })).toBe("10.000+ von 10.000+ Datensätzen");
    expect(recordCountText(0, "record", false, "de", 128, { narrowed: true })).toBe("Keine Datensätze");
    // a saved view the read did not count says what its pages hold, never "100+"
    expect(recordCountText(100, "record", true, "de", 128, { narrowed: true })).toBe("100 Datensätze geladen");
  });

  test("marks partial pages as loaded counts", () => {
    expect(recordCountText(1, "group", true)).toBe("1 group loaded");
    expect(recordCountText(100, "record", true)).toBe("100 records loaded");
  });
});
