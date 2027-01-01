import { describe, expect, test } from "bun:test";
import { calculateIpaProfileFromGroupNames, endOfAccountDay, isAccountExpired, parseIpaAccountTransitionPolicy } from "./model";

describe("IPA account model helpers", () => {
  test("classifies full IPA users from effective base realm groups", () => {
    expect(calculateIpaProfileFromGroupNames(["base-sync", "base-realm"], ["base-realm"])).toBe("user");
  });

  test("classifies in-scope IPA users without base realm as guests", () => {
    expect(calculateIpaProfileFromGroupNames(["base-sync"], ["base-realm"])).toBe("guest");
  });

  test("parses all transition policy settings with safe guest demotion fallback", () => {
    expect(parseIpaAccountTransitionPolicy("delete")).toBe("delete");
    expect(parseIpaAccountTransitionPolicy("demote_to_local")).toBe("demote_to_local");
    expect(parseIpaAccountTransitionPolicy("demote_to_local_user")).toBe("demote_to_local_user");
    expect(parseIpaAccountTransitionPolicy("demote_to_local_guest")).toBe("demote_to_local_guest");
    expect(parseIpaAccountTransitionPolicy("unexpected")).toBe("demote_to_local_guest");
    expect(parseIpaAccountTransitionPolicy(null)).toBe("demote_to_local_guest");
  });

  test("ends a day at 23:59:59 UTC, whatever the time zone and the clock change of the server", () => {
    const before = process.env.TZ;
    try {
      for (const zone of ["UTC", "Europe/Berlin", "Pacific/Auckland", "America/Los_Angeles"]) {
        process.env.TZ = zone;
        // the first and the last minute of a day, a leap day, the end of a month and both clock changes in Berlin
        for (const day of ["2026-12-27", "2028-02-29", "2027-01-31", "2027-03-28", "2027-10-31"])
          for (const time of ["00:30:00.000", "23:59:00.000", "23:59:59.999"])
            expect(endOfAccountDay(new Date(`${day}T${time}Z`)).toISOString(), `${zone} ${time}`).toBe(`${day}T23:59:59.000Z`);
      }
    } finally {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    }
  });

  test("treats expired and malformed account expiry as fail-closed", () => {
    const now = Date.parse("2026-07-29T12:00:00.000Z");
    expect(isAccountExpired(null, now)).toBe(false);
    expect(isAccountExpired("2026-07-29T12:00:00.001Z", now)).toBe(false);
    expect(isAccountExpired("2026-07-29T12:00:00.000Z", now)).toBe(true);
    expect(isAccountExpired("not-a-date", now)).toBe(true);
  });
});
