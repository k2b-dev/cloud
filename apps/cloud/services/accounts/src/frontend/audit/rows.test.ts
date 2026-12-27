import { expect, test } from "bun:test";
import { accountsMessages } from "../messages";
import { AUDIT_EVENTS } from "./render-fixture";
import { auditRows } from "./rows";

test("the day after a short Sunday, yesterday still names Sunday and the clock starts at 00", () => {
  const events = ["2026-03-29T22:00:00Z", "2026-03-29T01:15:00Z", "2026-03-28T22:55:00Z"].map((createdAt) => ({
    ...AUDIT_EVENTS[0]!,
    createdAt,
  }));
  const rows = auditRows(events, {
    t: accountsMessages.resolve(["en"]).t,
    locale: "en-US",
    timeZone: "Europe/Berlin",
    names: [],
    actors: new Map(),
    now: new Date("2026-03-29T22:30:00Z"),
    today: "Today",
    yesterday: "Yesterday",
  });
  expect(rows.map((row) => row.at)).toEqual(events.map((event) => event.createdAt));
  expect(rows.map(({ day, time }) => [day, time])).toEqual([
    ["Today", "00:00"],
    ["Yesterday", "03:15"],
    ["Mar 28, 2026", "23:55"],
  ]);
});
