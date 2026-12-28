const DAY_MS = 86_400_000;

/** Days until the last day of an account: 0 on that day, less once it is over. Both days count in UTC, whatever the zone of the reader. */
export const daysToLastDay = (expiresAt: string, now: string | number): number =>
  Math.floor(Date.parse(expiresAt) / DAY_MS) - Math.floor(new Date(now).getTime() / DAY_MS);
