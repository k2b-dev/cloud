import { expect, test } from "bun:test";
import { DEFAULT_VERSION_RETENTION, type VersionRetention } from "../contracts";
import { versionsToPrune } from "./version-retention";

const at = (iso: string, id = iso) => ({ id, at: new Date(iso) });
const none: VersionRetention = { last: 0, days: 0, weeks: 0, months: 0 };
const kept = (versions: readonly { id: string; at: Date }[], keep: Partial<VersionRetention>) => {
  const dropped = new Set(versionsToPrune(versions, { ...none, ...keep }));
  return versions.filter((version) => !dropped.has(version.id)).map((version) => version.id);
};

test("the last versions stay; days, weeks and months keep the newest version of their newest UTC buckets", () => {
  const versions = [
    at("2026-12-01T10:00:00Z"),
    at("2026-12-01T09:00:00Z"),
    at("2026-12-01T08:00:00Z"),
    at("2026-11-30T12:00:00Z"),
    at("2026-11-29T23:59:00Z"),
    at("2026-11-02T00:00:00Z"),
  ];
  expect(kept(versions, { last: 1, days: 2 })).toEqual(["2026-12-01T10:00:00Z", "2026-11-30T12:00:00Z"]);
  // Months keep the newest version of December and of November.
  expect(kept(versions, { months: 2 })).toEqual(["2026-12-01T10:00:00Z", "2026-11-30T12:00:00Z"]);
  // Weeks start on Monday: Monday 30 November opens the newest week, Sunday 29 November ends the one before.
  expect(kept(versions, { weeks: 2 })).toEqual(["2026-12-01T10:00:00Z", "2026-11-29T23:59:00Z"]);
  expect(kept(versions, {})).toEqual([]);
});

test("the numbers of an unchanged installation keep ten, thirty days and twelve months", () => {
  expect(DEFAULT_VERSION_RETENTION).toEqual({ last: 10, days: 30, weeks: 0, months: 12 });
  // One version a day for 90 days: the newest 30 days and the newest version of each of the last months stay.
  const daily = Array.from({ length: 90 }, (_, index) => at(new Date(Date.UTC(2026, 11, 1) - index * 86_400_000).toISOString()));
  const days = kept(daily, DEFAULT_VERSION_RETENTION).map((id) => id.slice(0, 10));
  expect(days.slice(0, 30)).toEqual(daily.slice(0, 30).map((version) => version.id.slice(0, 10)));
  expect(days.slice(30)).toEqual(["2026-10-31", "2026-09-30"]);
});

test("a new year starts a new day and month at midnight UTC, and the week across it stays one", () => {
  const versions = [
    at("2027-01-04T00:00:00Z"),
    at("2027-01-03T23:59:59Z"),
    at("2027-01-01T00:00:00Z"),
    at("2026-12-31T23:59:59.999Z"),
    at("2026-12-28T00:00:00Z"),
    at("2026-12-27T23:59:59Z"),
  ];
  expect(kept(versions, { months: 2 })).toEqual(["2027-01-04T00:00:00Z", "2026-12-31T23:59:59.999Z"]);
  expect(kept(versions, { days: 4 })).toEqual([
    "2027-01-04T00:00:00Z",
    "2027-01-03T23:59:59Z",
    "2027-01-01T00:00:00Z",
    "2026-12-31T23:59:59.999Z",
  ]);
  // Monday 28 December to Sunday 3 January is one week in both years.
  expect(kept(versions, { weeks: 3 })).toEqual(["2027-01-04T00:00:00Z", "2027-01-03T23:59:59Z", "2026-12-27T23:59:59Z"]);
});

test("a day, week or month without a version does not count", () => {
  const versions = [at("2026-12-24T12:00:00Z"), at("2026-08-03T12:00:00Z"), at("2024-02-29T12:00:00Z"), at("2021-05-05T12:00:00Z")];
  for (const tier of ["days", "weeks", "months"] as const)
    expect(kept(versions, { [tier]: 3 })).toEqual(["2026-12-24T12:00:00Z", "2026-08-03T12:00:00Z", "2024-02-29T12:00:00Z"]);
});

test("the four numbers add up", () => {
  const versions = [
    at("2026-12-16T12:00:00Z"),
    at("2026-12-16T11:00:00Z"),
    at("2026-12-15T12:00:00Z"),
    at("2026-12-14T12:00:00Z"),
    at("2026-12-13T12:00:00Z"),
    at("2026-12-06T12:00:00Z"),
    at("2026-11-30T12:00:00Z"),
    at("2026-11-29T12:00:00Z"),
    at("2026-10-31T12:00:00Z"),
    at("2026-09-30T12:00:00Z"),
  ];
  expect(kept(versions, { last: 2, days: 2, weeks: 3, months: 3 })).toEqual([
    "2026-12-16T12:00:00Z", // last, day, week, month
    "2026-12-16T11:00:00Z", // last
    "2026-12-15T12:00:00Z", // day
    "2026-12-13T12:00:00Z", // week
    "2026-12-06T12:00:00Z", // week
    "2026-11-30T12:00:00Z", // month
    "2026-10-31T12:00:00Z", // month
  ]);
});

test("of two versions in the same second the later one stays, whatever order they arrive in", () => {
  const earlier = at("2026-12-01T10:00:00.100Z", "b");
  const later = at("2026-12-01T10:00:00.900Z", "a");
  expect(kept([earlier, later], { last: 1 })).toEqual(["a"]);
  expect(kept([later, earlier], { last: 1 })).toEqual(["a"]);
  // At the very same moment the order of their ids decides, the order the version list shows them in.
  const first = at("2026-12-01T10:00:00Z", "a");
  const second = at("2026-12-01T10:00:00Z", "b");
  expect(kept([first, second], { last: 1, days: 1 })).toEqual(["b"]);
  expect(kept([second, first], { last: 1, days: 1 })).toEqual(["b"]);
});

test("the lowest numbers keep exactly the last version", () => {
  const versions = [at("2026-12-01T10:00:00Z"), at("2026-11-01T10:00:00Z"), at("2025-01-01T10:00:00Z")];
  expect(kept(versions, { last: 1 })).toEqual(["2026-12-01T10:00:00Z"]);
  expect(kept(versions.slice(0, 1), { last: 1 })).toEqual(["2026-12-01T10:00:00Z"]);
  expect(kept([], { last: 1 })).toEqual([]);
});

test("the newest part of a list gets the answer the whole list gets, and removing it changes no later answer", () => {
  // Irregular gaps from a fixed sequence, over about four years.
  let time = Date.UTC(2027, 0, 5, 12);
  const versions = Array.from({ length: 600 }, (_, index) => {
    time -= ((index * 7919) % 97) * 1_800_000;
    return at(new Date(time).toISOString(), String(index).padStart(3, "0"));
  });
  const keep = { last: 7, days: 20, weeks: 15, months: 30 };
  const dropped = versionsToPrune(versions, keep);
  for (const size of [73, 200, 599]) {
    const part = versions.slice(0, size);
    expect(versionsToPrune(part, keep)).toEqual(dropped.filter((id) => part.some((version) => version.id === id)));
    const removed = new Set(versionsToPrune(part, keep));
    const rest = versions.filter((version) => !removed.has(version.id));
    expect(versionsToPrune(rest, keep)).toEqual(dropped.filter((id) => !removed.has(id)));
  }
});
