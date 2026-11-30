/**
 * A venue clock time as people type it into a text field (k2b-ui gap: v2 has no time field yet, so a time is an
 * `Input` with a placeholder such as "09:00"). `9` and `09` are 09:00, `930` and `0930` 09:30, `9:5` 09:05; `.`, `h`
 * and a space separate like `:`. `24:00` is the midnight that ends a day, so only an end may be it.
 */
export type ClockTimeRead = { kind: "empty" } | { kind: "time"; value: string } | { kind: "unreadable" } | { kind: "dayEnd" };

const DAY_END = 24 * 60;
const pad = (value: number) => String(value).padStart(2, "0");

/** What a typed time means: an `HH:mm` value, empty, no time, or 24:00 where only an end may be it. */
export const readClockTime = (text: string, options: { end?: boolean } = {}): ClockTimeRead => {
  const value = text.trim();
  if (!value) return { kind: "empty" };
  const parts = /^(\d{1,2})(?:[:.h\s](\d{1,2})?)?$/i.exec(value) ?? /^(\d{1,2})(\d{2})$/.exec(value);
  if (!parts) return { kind: "unreadable" };
  const minutes = Number(parts[1]) * 60 + Number(parts[2] ?? 0);
  if (Number(parts[2] ?? 0) > 59 || minutes > DAY_END) return { kind: "unreadable" };
  if (minutes === DAY_END && !options.end) return { kind: "dayEnd" };
  return { kind: "time", value: `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}` };
};
