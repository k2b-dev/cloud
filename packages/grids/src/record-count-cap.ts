/**
 * The most records the base catalog counts per table. The catalog comes with every page of a base, so its count may
 * not grow with a table: it stops one past the cap, and the page shows "10.000+".
 */
export const RECORD_COUNT_CAP = 10_000;

/** A table's count as a page shows it: the number, or the cap with "+" once the catalog stopped counting. */
export const recordCountLabel = (count: number, locale: string): number | string =>
  count > RECORD_COUNT_CAP ? `${new Intl.NumberFormat(locale).format(RECORD_COUNT_CAP)}+` : count;
