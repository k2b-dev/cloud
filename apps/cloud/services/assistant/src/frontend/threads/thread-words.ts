import type { AgentThread, AgentThreadsOverview } from "@k2b/cloud/contracts/agent-threads";
import type { ThreadWords } from "./thread-messages";

/** What the words of the list depend on beside the thread. `today` is the day of the reader when the list was read. */
export type ThreadClock = { locale: string; timeZone: string; today: string };

const dayBefore = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/** A day such as "Di., 01.12.", with its year when that is not the one of today. */
export const dayWords = (day: string, { locale, today }: ThreadClock, weekday = true): string =>
  new Intl.DateTimeFormat(locale, {
    timeZone: "UTC",
    day: "2-digit",
    month: "2-digit",
    ...(weekday ? { weekday: "short" } : {}),
    ...(day.slice(0, 4) === today.slice(0, 4) ? {} : { year: "numeric" }),
  }).format(new Date(`${day}T00:00:00Z`));

/** The name of a thread's group. "More today" stands below open threads, "Today" where nothing is open. */
export const groupWords = (
  { group, day }: Pick<AgentThread, "group" | "day">,
  t: ThreadWords,
  clock: ThreadClock,
  { personal, anyOpen }: { personal: boolean; anyOpen: boolean },
): string => {
  if (group === "pinned") return t.groupPinned;
  if (group === "waiting") return personal ? t.groupWaitingYou : t.groupWaitingTeam;
  if (group === "running") return t.groupRunning;
  if (group === "queued") return t.groupQueued;
  if (day === clock.today) return anyOpen ? t.groupMoreToday : t.groupToday;
  return day === dayBefore(clock.today) ? t.groupYesterday : dayWords(day, clock);
};

/** The time at the end of a row. Below the head of a day it is the clock, and in every other group an older one is its day. */
export const timeWords = ({ group, day, changedAt }: AgentThread, t: ThreadWords, clock: ThreadClock): string => {
  if (group === "ended" || day === clock.today)
    return new Intl.DateTimeFormat(clock.locale, { timeZone: clock.timeZone, hour: "2-digit", minute: "2-digit" }).format(
      new Date(changedAt),
    );
  return day === dayBefore(clock.today) ? t.yesterday : dayWords(day, clock, false);
};

/** The title above the list and the line below it. */
export const headWords = (overview: AgentThreadsOverview, t: ThreadWords, clock: ThreadClock): { title: string; line: string } => {
  const { changedToday, doneToday, costToday, lastDay, counts } = overview;
  if (changedToday > 0) {
    const done = doneToday > 0 ? t.done({ count: doneToday }) : t.noneDone;
    const cost =
      costToday && new Intl.NumberFormat(clock.locale, { style: "currency", currency: costToday.currency }).format(costToday.amount);
    return { title: t.todayTitle({ count: changedToday }), line: cost ? `${done} · ${t.cost({ amount: cost })}` : done };
  }
  if (counts.all === 0)
    return counts.archived > 0 ? { title: t.title({ count: 0 }), line: t.allArchived } : { title: t.emptyTitle, line: t.empty };
  const day = lastDay ?? clock.today;
  return {
    title: t.title({ count: counts.all }),
    line: day === dayBefore(clock.today) ? t.lastYesterday : t.last({ day: dayWords(day, clock, false) }),
  };
};
