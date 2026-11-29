import { describe, expect, test } from "bun:test";
import { recordCountText } from "./record-count";

describe("recordCountText", () => {
  test("reports exact terminal counts", () => {
    expect(recordCountText(0, "record", false)).toBe("No records");
    expect(recordCountText(1, "record", false)).toBe("1 record");
    expect(recordCountText(3, "group", false)).toBe("3 groups");
  });

  test("with the table's count, a narrowed list says how many of all it shows", () => {
    expect(recordCountText(22, "record", false, "de", 128)).toBe("22 von 128 Datensätzen");
    expect(recordCountText(100, "record", true, "de", 4812)).toBe("100+ von 4.812 Datensätzen");
    // the catalog stops counting one past its cap
    expect(recordCountText(100, "record", true, "de", 10_001)).toBe("100+ von 10.000+ Datensätzen");
    // the whole table: only its count
    expect(recordCountText(128, "record", false, "de", 128)).toBe("128 Datensätze");
    expect(recordCountText(0, "record", false, "de", 128)).toBe("Keine Datensätze");
  });

  test("marks partial pages as loaded counts", () => {
    expect(recordCountText(1, "group", true)).toBe("1 group loaded");
    expect(recordCountText(100, "record", true)).toBe("100 records loaded");
  });
});
