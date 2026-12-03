/** Rewrite retired ranges; alarms also canonicalize Sunday ranges whose legacy meaning differed. */
export const expandLegacyCronWeekdayRanges = (cron: string, options: { alarmSemantics?: "legacy" | "current" } = {}): string => {
  const fields = cron.trim().split(/\s+/u);
  if (fields.length !== 5) return cron;
  let changed = false;
  fields[4] = fields[4]!
    .split(",")
    .map((item) => {
      const match = /^(\d+)-(\d+)(?:\/(\d+))?$/u.exec(item);
      if (!match) return item;
      const start = Number(match[1]),
        end = Number(match[2]),
        step = Number(match[3] ?? 1);
      if (start > 7 || end > 7 || (start <= end && !(options.alarmSemantics && end === 7)) || !Number.isSafeInteger(step) || step < 1)
        return item;
      const first = options.alarmSemantics === "current" ? start : start === 7 ? 0 : start;
      const last = options.alarmSemantics === "legacy" && end === 7 ? 0 : end;
      const values = new Set<number>();
      const append = (from: number, to: number) => {
        for (let value = from; value <= to; value += step) values.add(value === 7 ? 0 : value);
      };
      if (first > last) {
        append(first, 7);
        append(0, last);
      } else append(first, last);
      changed = true;
      return [...values].join(",");
    })
    .join(",");
  return changed ? fields.join(" ") : cron;
};
