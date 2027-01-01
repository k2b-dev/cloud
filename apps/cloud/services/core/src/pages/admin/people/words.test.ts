import { describe, expect, test } from "bun:test";
import type { PeopleEntry } from "@k2b/cloud/contracts";
import { peopleMessages } from "./messages";
import { accountToday, extendedDay, needNotice, stateWords, stripEnd } from "./words";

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

  test("today is the day in UTC, like the last day it is compared with", () => {
    expect(extendedDay("2026-12-01", accountToday("2026-12-31T23:30:00.000Z"), 3)).toBe("2027-03-31");
    expect(extendedDay("2026-12-01", accountToday("2027-01-01T00:00:00.000Z"), 3)).toBe("2027-04-01");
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
  const said = (now: string, timeZone = "UTC") => {
    const clock = { now, locale: "en", timeZone };
    const { t } = peopleMessages.resolve(["en"]);
    return [stateWords({ need } as PeopleEntry, t, clock)?.text, needNotice({ need }, t, clock)?.title];
  };
  expect(said("2026-12-17T00:30:00Z")).toEqual(["ends 12/27", "This account ends in 10 days"]);
  expect(said("2026-12-26T23:59:00Z")).toEqual(["ends tomorrow", "This account ends tomorrow"]);
  expect(said("2026-12-27T04:00:00Z")).toEqual(["ends today", "This account ends today"]);
  expect(said("2026-12-28T00:00:00Z")).toEqual(["being deleted", "Cloud is deleting this account"]);
  // for the reader the next day has begun, or the last day still runs; the account ends in UTC
  expect(said("2026-12-27T23:30:00Z", "Europe/Berlin")).toEqual(["ends today", "This account ends today"]);
  expect(said("2026-12-27T12:00:00Z", "Pacific/Auckland")).toEqual(["ends today", "This account ends today"]);
  expect(said("2026-12-28T00:30:00Z", "America/Los_Angeles")).toEqual(["being deleted", "Cloud is deleting this account"]);
});

test("the title of a record never says that Cloud deletes the account while the sentence below still names a day to come", () => {
  const need = { reason: "ends", at: "2026-12-27T23:59:59.000Z" } as const;
  const { t } = peopleMessages.resolve(["en"]);
  for (const timeZone of ["Europe/Berlin", "Pacific/Auckland", "America/Los_Angeles"])
    for (const [now, title] of [
      ["2026-12-26T23:59:59Z", "This account ends tomorrow"],
      ["2026-12-27T00:00:00Z", "This account ends today"],
      ["2026-12-27T23:59:59Z", "This account ends today"],
      ["2026-12-28T00:00:00Z", "Cloud is deleting this account"],
    ] as const) {
      const notice = needNotice({ need }, t, { now, locale: "en", timeZone });
      expect({ timeZone, now, title: notice?.title }).toEqual({ timeZone, now, title });
      expect(notice?.text).toContain("Its last day is 12/27/2026. After that day, Cloud deletes it");
    }
});

test("the strip of the ending accounts starts with the day in UTC", () => {
  for (const timeZone of ["UTC", "Pacific/Auckland", "America/Los_Angeles"])
    expect(stripEnd({ now: "2026-12-27T12:00:00Z", locale: "de", timeZone }, 30)).toBe("25.01.");
  expect(accountToday("2026-12-27T23:59:59Z")).toBe("2026-12-27");
});
