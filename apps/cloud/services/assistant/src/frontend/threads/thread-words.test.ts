import { describe, expect, test } from "bun:test";
import type { AgentThread, AgentThreadsOverview } from "@k2b/cloud/contracts/agent-threads";
import { threadMessages } from "./thread-messages";
import { dayWords, groupWords, headWords, timeWords } from "./thread-words";

const words = (locale: "en" | "de") => threadMessages.resolve([locale]).t;
const clock = (locale: string, today = "2026-10-14") => ({ locale, timeZone: "Europe/Berlin", today });

test("both languages have every text", () => {
  expect(threadMessages.check()).toEqual([]);
});

describe("the group of a thread", () => {
  const nameOf = (thread: Pick<AgentThread, "group" | "day">, list = { personal: false, anyOpen: true }) =>
    groupWords(thread, words("en"), clock("en"), list);

  test("a team is asked as a team, and a person as a person", () => {
    const waiting = { group: "waiting", day: "2026-10-14" } as const;
    expect(nameOf(waiting)).toBe("Waits for your team");
    expect(nameOf(waiting, { personal: true, anyOpen: true })).toBe("Waits for you");
  });

  test("below open threads the threads of today are more of them", () => {
    const ended = { group: "ended", day: "2026-10-14" } as const;
    expect(nameOf(ended)).toBe("More today");
    expect(nameOf(ended, { personal: false, anyOpen: false })).toBe("Today");
  });

  test("the day before is yesterday, also at the start of a month and on the day when the clock changes", () => {
    for (const [today, yesterday] of [
      ["2026-10-14", "2026-10-13"],
      ["2026-11-01", "2026-10-31"],
      ["2026-10-26", "2026-10-25"],
      ["2027-01-01", "2026-12-31"],
    ] as const)
      expect(groupWords({ group: "ended", day: yesterday }, words("de"), clock("de", today), { personal: false, anyOpen: false })).toBe(
        "Gestern",
      );
  });

  test("an older day has its weekday, and its year when that is another one", () => {
    expect(dayWords("2026-10-09", clock("de"))).toBe("Fr., 09.10.");
    expect(dayWords("2025-12-30", clock("de"))).toBe("Di., 30.12.2025");
    expect(dayWords("2026-10-09", clock("en"))).toBe("Fri, 10/09");
  });
});

test("the end of a row is the clock of the reader, and above the days an older thread has its day", () => {
  const at = (group: AgentThread["group"], day: string) =>
    timeWords({ group, day, changedAt: `${day}T22:30:00.000000Z` } as AgentThread, words("de"), clock("de", "2026-10-15"));
  expect(at("ended", "2026-10-13")).toBe("00:30");
  expect(at("waiting", "2026-10-15")).toBe("00:30");
  expect(at("waiting", "2026-10-14")).toBe("gestern");
  expect(at("pinned", "2026-10-09")).toBe("09.10.");
});

describe("the head of the list", () => {
  const overview = (now: Partial<AgentThreadsOverview> = {}): AgentThreadsOverview => ({
    personal: false,
    counts: { all: 12, open: 1, running: 1, failed: 0, archived: 2 },
    today: "2026-10-14",
    changedToday: 3,
    doneToday: 2,
    costToday: { amount: 4.13, currency: "EUR" },
    days: [],
    lastDay: "2026-10-14",
    ...now,
  });
  const headOf = (now?: Partial<AgentThreadsOverview>, locale: "en" | "de" = "en") =>
    headWords(overview(now), words(locale), clock(locale));

  test("says what happened today", () => {
    expect(headOf()).toEqual({ title: "3 threads today", line: "2 done · €4.13 AI costs" });
    expect(headOf(undefined, "de")).toEqual({ title: "3 Vorgänge heute", line: "2 erledigt · 4,13\u00a0€ KI-Kosten" });
    expect(headOf({ changedToday: 1, doneToday: 0, costToday: null })).toEqual({ title: "1 thread today", line: "None done yet" });
  });

  test("on a quiet day says when something changed last", () => {
    const quiet = { changedToday: 0, doneToday: 0, costToday: null };
    expect(headOf({ ...quiet, lastDay: "2026-10-13" })).toEqual({ title: "12 threads", line: "Last change yesterday" });
    expect(headOf({ ...quiet, lastDay: "2026-10-09" }, "de")).toEqual({ title: "12 Vorgänge", line: "Zuletzt am 09.10." });
  });

  test("without a thread says what will stand in the list, and when all of them are archived, that", () => {
    const none = { changedToday: 0, doneToday: 0, costToday: null, lastDay: null };
    const counts = { all: 0, open: 0, running: 0, failed: 0, archived: 0 };
    expect(headOf({ ...none, counts }).title).toBe("No threads yet");
    expect(headOf({ ...none, counts: { ...counts, archived: 2 } })).toEqual({ title: "0 threads", line: "All threads are archived." });
  });
});
