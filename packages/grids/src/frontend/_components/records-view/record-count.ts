import { recordCountLabel } from "../../../record-count-cap";
import { recordsViewMessages } from "./messages";

/**
 * How many records or groups the list shows. With the table's own count (`total`, from the base catalog) a narrowed
 * list says how many of all it shows ("22 von 128 Datensätzen", "100+ von 4.812 Datensätzen" while more pages follow);
 * a list that shows the whole table says only its count.
 */
export const recordCountText = (count: number, kind: "record" | "group", hasMore: boolean, locale = "en", total?: number): string => {
  const { t } = recordsViewMessages.resolve([locale]);
  if (kind === "record" && total !== undefined && count > 0 && (hasMore || count !== total)) {
    const number = new Intl.NumberFormat(locale);
    const totalLabel = recordCountLabel(total, locale);
    return t.recordsOfTotal({
      count: hasMore ? `${number.format(count)}+` : number.format(count),
      total: typeof totalLabel === "number" ? number.format(totalLabel) : totalLabel,
    });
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
          ? t.recordsCount({ count })
          : t.groupsCount({ count });
  return hasMore && count > 0 ? `${countText} ${t.loaded}` : countText;
};
