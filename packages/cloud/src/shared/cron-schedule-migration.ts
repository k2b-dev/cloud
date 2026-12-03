/** Expand only the retired numeric weekday ranges, preserving Cloud's old Sunday/step semantics. */
export const expandLegacyCronWeekdayRanges = (cron: string): string => {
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
      if (start > 7 || end > 7 || start <= end || !Number.isSafeInteger(step) || step < 1) return item;
      const first = start === 7 ? 0 : start;
      const values = new Set<number>();
      const append = (from: number, to: number) => {
        for (let value = from; value <= to; value += step) values.add(value === 7 ? 0 : value);
      };
      if (first > end) {
        append(first, 7);
        append(0, end);
      } else append(first, end);
      changed = true;
      return [...values].join(",");
    })
    .join(",");
  return changed ? fields.join(" ") : cron;
};
