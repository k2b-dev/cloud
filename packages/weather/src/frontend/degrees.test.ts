import { describe, expect, test } from "bun:test";
import { formatDegrees } from "./degrees";

describe("a temperature in the reader's words", () => {
  test("a negative degree takes the minus sign U+2212, in German and English", () => {
    expect(formatDegrees("de", -2.1)).toBe("−2,1°");
    expect(formatDegrees("en", -2.1)).toBe("−2.1°");
    expect(formatDegrees("de", -27.8)).not.toContain("-");
  });

  test("zero and positive degrees stay as they were, and a value that rounds to zero carries no sign", () => {
    expect(formatDegrees("de", 0)).toBe("0°");
    expect(formatDegrees("de", -0.04)).toBe("0°");
    expect(formatDegrees("de", 8.4)).toBe("8,4°");
    expect(formatDegrees("en", 8.4)).toBe("8.4°");
    expect(formatDegrees("de", 9.1, 0)).toBe("9°");
  });
});
