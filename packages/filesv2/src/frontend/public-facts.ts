import type { DateContext } from "@k2b/stdlib";
import { text } from "@k2b/stdlib";
import type { PublicShare } from "../contracts";
import { publicMessages } from "./public-messages";

/** One fact of a share's head, in words the server formatted: its label, its value, and a time left beside it. */
export type PublicFact = { label: string; value: string; left?: string; endsToday?: boolean; wideOnly?: boolean };

/** The calendar day of an instant in a zone, as `YYYY-MM-DD`, to count whole days between two instants. */
const dayKey = (instant: Date, timeZone: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(instant);
const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/**
 * The facts of a share's head, in the visitor's locale and zone. A download link says what it holds (when its first
 * page is all of it) and until when it lasts; an inbox says its limits and until when it lasts. The time left reads
 * "noch 4 Tage", and on its last day the hour, "noch bis 18:00".
 */
export const publicShareFacts = (share: PublicShare, input: { dateConfig: DateContext; now: Date }): PublicFact[] => {
  const locale = input.dateConfig.locale ?? "en";
  const timeZone = input.dateConfig.timeZone ?? "UTC";
  const { t } = publicMessages.resolve([locale]);
  const bytes = (value: number) => text.pprintBytes(value, { locale });
  const facts: PublicFact[] = [];
  if (share.kind === "inbox") {
    facts.push(
      { label: t.perFile, value: bytes(share.maxFileSize) },
      { label: t.inTotal, value: bytes(share.maxTotalSize), wideOnly: true },
    );
  } else if (!share.next) {
    const folders = share.items.filter((item) => item.directory).length;
    facts.push({ label: t.contents, value: t.contentsValue({ folders, files: share.items.length - folders }), wideOnly: true });
  }
  if (!share.expiresAt) return [...facts, { label: t.validUntil, value: t.noEnd }];
  const expires = new Date(share.expiresAt);
  const days = daysBetween(dayKey(input.now, timeZone), dayKey(expires, timeZone));
  const time = new Intl.DateTimeFormat(locale, { timeZone, hour: "2-digit", minute: "2-digit" }).format(expires);
  return [
    ...facts,
    {
      label: t.validUntil,
      value: new Intl.DateTimeFormat(locale, { timeZone, weekday: "short", day: "2-digit", month: "2-digit" }).format(expires),
      left: days <= 0 ? t.untilToday({ time }) : t.daysLeft({ count: days }),
      endsToday: days <= 0,
    },
  ];
};
