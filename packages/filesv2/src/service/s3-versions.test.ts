import { expect, test } from "bun:test";
import { VERSION_KEEP, versionsToPrune } from "./s3-root";

const at = (iso: string, id = iso) => ({ id, at: new Date(iso) });

test("the newest `last` versions stay; each tier keeps the newest version of its newest UTC buckets", () => {
  const versions = [
    at("2026-12-01T10:00:00Z"),
    at("2026-12-01T09:00:00Z"),
    at("2026-12-01T08:00:00Z"),
    at("2026-11-30T12:00:00Z"),
    at("2026-11-29T23:59:00Z"),
    at("2026-11-02T00:00:00Z"),
  ];
  expect(versionsToPrune(versions, { last: 1, hourly: 0, daily: 2, weekly: 0, monthly: 0 }).sort()).toEqual(
    ["2026-12-01T09:00:00Z", "2026-12-01T08:00:00Z", "2026-11-29T23:59:00Z", "2026-11-02T00:00:00Z"].sort(),
  );
  // Months keep the newest version of December and of November.
  expect(versionsToPrune(versions, { last: 0, hourly: 0, daily: 0, weekly: 0, monthly: 2 }).sort()).toEqual(
    ["2026-12-01T09:00:00Z", "2026-12-01T08:00:00Z", "2026-11-29T23:59:00Z", "2026-11-02T00:00:00Z"].sort(),
  );
  // Weeks start on Monday: Monday 30 November opens the newest week, Sunday 29 November ends the one before.
  expect(versionsToPrune(versions, { last: 0, hourly: 0, daily: 0, weekly: 2, monthly: 0 }).sort()).toEqual(
    ["2026-12-01T09:00:00Z", "2026-12-01T08:00:00Z", "2026-11-30T12:00:00Z", "2026-11-02T00:00:00Z"].sort(),
  );
  expect(versionsToPrune(versions, { last: 0, hourly: 2, daily: 0, weekly: 0, monthly: 0 })).toHaveLength(4);
  // An empty policy keeps nothing; pins never reach this function.
  expect(versionsToPrune(versions, { last: 0, hourly: 0, daily: 0, weekly: 0, monthly: 0 })).toHaveLength(versions.length);
});

test("Filegate's default policy keeps ten, thirty days and twelve months", () => {
  expect(VERSION_KEEP).toEqual({ last: 10, hourly: 0, daily: 30, weekly: 0, monthly: 12 });
  // One version a day for 90 days: the newest 30 days and the newest version of each of the last months stay.
  const daily = Array.from({ length: 90 }, (_, index) => at(new Date(Date.UTC(2026, 11, 1) - index * 86_400_000).toISOString()));
  const dropped = new Set(versionsToPrune(daily, VERSION_KEEP));
  const kept = daily.filter((version) => !dropped.has(version.id)).map((version) => version.id.slice(0, 10));
  expect(kept.slice(0, 30)).toEqual(daily.slice(0, 30).map((version) => version.id.slice(0, 10)));
  expect(kept.slice(30)).toEqual(["2026-10-31", "2026-09-30"]);
});
