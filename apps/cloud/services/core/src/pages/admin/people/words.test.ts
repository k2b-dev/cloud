import { describe, expect, test } from "bun:test";
import { peopleMessages } from "./messages";
import { dayIn, extendedDay } from "./words";

describe("the day an account is extended to", () => {
  test("counts from the later of today and the current last day", () => {
    expect(extendedDay("2026-12-03", "2026-12-02", 3)).toBe("2027-03-03");
    expect(extendedDay("2026-11-01", "2026-12-02", 3)).toBe("2027-03-02");
    expect(extendedDay("", "2026-12-02", 12)).toBe("2027-12-02");
  });

  test("a day the month does not have moves into the next month, as it always did", () => {
    expect(extendedDay("2027-11-30", "2026-12-02", 3)).toBe("2028-03-01");
    expect(extendedDay("2026-11-30", "2026-11-02", 3)).toBe("2027-03-02");
    expect(extendedDay("2028-02-29", "2026-12-02", 12)).toBe("2029-03-01");
  });

  test("today is the calendar day of the person's own zone", () => {
    const now = "2026-12-31T23:30:00.000Z";
    expect(extendedDay("2026-12-01", dayIn(now, "UTC"), 3)).toBe("2027-03-31");
    expect(extendedDay("2026-12-01", dayIn(now, "Pacific/Auckland"), 3)).toBe("2027-04-01");
  });
});

// A last day that the server gives ends at the time of day it was given, one that someone enters ends with the day. So the
// account ends on that day in both cases, but it need not last until the day is over.
test("no sentence promises that an account lasts until its last day is over", () => {
  for (const locale of ["en", "de"]) {
    const { t } = peopleMessages.resolve([locale]);
    for (const sentence of [t.personEffect, t.guestEffect, t.lastDayHint])
      expect(sentence).not.toMatch(/\b(after|over|until (the end|its)|nach|vorbei|bis (zum ende|sein))\b/i);
  }
});
