import { type DateContext, dates } from "@k2b/stdlib";

/** The occupied part of a calendar day. The instant at midnight belongs to the next day. */
export function agendaTime(
  start: string,
  end: string,
  day: string,
  words: { allDay: string; agendaFrom: (v: { time: string }) => string; agendaUntil: (v: { time: string }) => string },
  context?: DateContext,
) {
  const first = dates.formatDateKey(start, context) === day;
  const last = dates.formatDateKey(end, context) === day;
  if (first && last) return { time: dates.formatTime(start, context), end: dates.formatTime(end, context) };
  if (first && Date.parse(start) !== dates.startOfDay(start, context).getTime())
    return { time: words.agendaFrom({ time: dates.formatTime(start, context) }), end: null };
  if (last) return { time: words.agendaUntil({ time: dates.formatTime(end, context) }), end: null };
  return { time: words.allDay, end: null };
}
