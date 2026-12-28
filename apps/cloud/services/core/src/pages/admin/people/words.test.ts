import { describe, expect, test } from "bun:test";
import type { PeopleEntry } from "@k2b/cloud/contracts";
import { peopleMessages } from "./messages";
import { dayIn, extendedDay, needNotice, stateWords } from "./words";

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

// Every last day that Cloud stores now lasts until the day is over. An account from before that keeps the end it has until
// someone extends or changes it, and that end may lie in the middle of its last day. The sentences stand in the dialogs for
// both, so they say that an account ends on its last day, but not that it lasts until the day is over.
test("no sentence promises that an account lasts until its last day is over", () => {
  for (const locale of ["en", "de"]) {
    const { t } = peopleMessages.resolve([locale]);
    for (const sentence of [t.personEffect, t.guestEffect, t.lastDayHint])
      expect(sentence).not.toMatch(/\b(after|over|until (the end|its)|nach|vorbei|bis (zum ende|sein))\b/i);
  }
});

test("the list and the record say when an account ends, and name its deletion only after the last day", () => {
  const at = "2026-12-27T23:59:59.000Z";
  const need = { reason: "ends", at } as const;
  const said = (now: string) => {
    const clock = { now, locale: "en", timeZone: "UTC" };
    const { t } = peopleMessages.resolve(["en"]);
    return [stateWords({ need } as PeopleEntry, t, clock)?.text, needNotice({ need }, t, clock)?.title];
  };
  expect(said("2026-12-17T00:30:00Z")).toEqual(["ends 12/27", "This account ends in 10 days"]);
  expect(said("2026-12-26T23:59:00Z")).toEqual(["ends tomorrow", "This account ends tomorrow"]);
  expect(said("2026-12-27T04:00:00Z")).toEqual(["ends today", "This account ends today"]);
  expect(said("2026-12-28T00:00:00Z")).toEqual(["being deleted", "Cloud is deleting this account"]);
});
