import { expect, test } from "bun:test";
import { RECORD_COUNT_CAP, recordCountLabel } from "./record-count-cap";

test("a count up to the cap stays a number; past it the page says the cap with a plus", () => {
  expect(recordCountLabel(128, "de")).toBe(128);
  expect(recordCountLabel(RECORD_COUNT_CAP, "de")).toBe(RECORD_COUNT_CAP);
  expect(recordCountLabel(RECORD_COUNT_CAP + 1, "de")).toBe("10.000+");
  expect(recordCountLabel(RECORD_COUNT_CAP + 1, "en")).toBe("10,000+");
});
