import { afterAll, expect, setSystemTime, test } from "bun:test";
import { accountExpiryNotice } from "./account-expiry";
import { accountMessages } from "./messages";

afterAll(() => setSystemTime());
const { t } = accountMessages.resolve(["en"]);

// An end with the day, and one of an older account in the middle of the same day.
test.each(["2026-12-27T23:59:59.000Z", "2026-12-27T10:15:00.000Z"])("the days until the last day count by the calendar: %s", (expires) => {
  for (const [now, title] of [
    ["2026-12-12T12:00:00Z", "Your account expires in 15 days."],
    ["2026-12-26T00:30:00Z", "Your account expires in 1 day."],
    ["2026-12-26T23:59:00Z", "Your account expires in 1 day."],
    ["2026-12-27T00:30:00Z", "Your account expires today."],
    ["2026-12-27T10:00:00Z", "Your account expires today."],
    ["2026-12-28T00:00:00Z", "Your account has expired."],
  ] as const) {
    setSystemTime(new Date(now));
    expect(accountExpiryNotice(expires, t).title, now).toBe(title);
  }
});
