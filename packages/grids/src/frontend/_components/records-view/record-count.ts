import { recordCountLabel } from "../../../record-count-cap";
import { recordsViewMessages } from "./messages";

/** What narrows a list and how many records match it, for its count line. */
export type RecordCountNarrowing = {
  /** A filter, a search or record metadata narrows the list. */
  narrowed: boolean;
  /** How many records match, counted by the read up to the cap; absent while only the loaded pages are known. */
  matches?: number;
};

/**
 * How many records or groups the list shows. With the table's own count (`total`, from the base catalog):
 * - the whole table says the table's count ("128 Datensätze", "10.000+ Datensätze"), never the size of a page;
 * - a narrowed list says how many of all match ("22 von 128 Datensätzen"), from the read's count while more pages
 *   follow; without that count it says what its pages hold ("100 Datensätze geladen").
 */
export const recordCountText = (
  count: number,
  kind: "record" | "group",
  hasMore: boolean,
  locale = "en",
  total?: number,
  narrowing?: RecordCountNarrowing,
): string => {
  const { t } = recordsViewMessages.resolve([locale]);
  const number = new Intl.NumberFormat(locale);
  const label = (value: number) => {
    const capped = recordCountLabel(value, locale);
    return typeof capped === "number" ? number.format(capped) : capped;
  };
  const records = (value: number) => (value === 0 ? t.noRecords : value === 1 ? t.oneRecord : t.recordsCount({ count: label(value) }));
  if (kind === "record" && total !== undefined) {
    if (!narrowing?.narrowed) return records(total);
    const matches = hasMore ? narrowing.matches : count;
    if (matches !== undefined) return matches === 0 ? t.noRecords : t.recordsOfTotal({ count: label(matches), total: label(total) });
  }
  const countText =
    count === 0
      ? kind === "record"
        ? t.noRecords
        : t.noGroups
      : count === 1
        ? kind === "record"
          ? t.oneRecord
          : t.oneGroup
        : kind === "record"
          ? t.recordsCount({ count: number.format(count) })
          : t.groupsCount({ count });
  return hasMore && count > 0 ? `${countText} ${t.loaded}` : countText;
};
