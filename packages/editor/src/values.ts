/**
 * How a value of each kind is read and shown. A property of a note and a cell of a table use the same two functions, so
 * the same text means the same in both: `1.234,50`, `12 %`, `15.1.2027`.
 */
import { dates, text as textFormat } from "@k2b/stdlib";
import { parseNoteLink } from "./markdown/lib/heading-anchors";
import { membersOf, sameMember } from "./markdown/lib/property-block";
import { isTagName, normalizeTag } from "./markdown/lib/tags";
import { readNumber } from "./table-number";

/** A value of these kinds has one or more members: accounts, tags, or notes and web addresses. */
export const MEMBER_KINDS = ["person", "tags", "link"] as const;
export type MemberKind = (typeof MEMBER_KINDS)[number];
/** What a note knows about itself. Such a value is never written: whoever shows it reads it from the note. */
export const FACT_KINDS = ["created", "updated", "backlinks", "links", "files", "tasks"] as const;
export type FactKind = (typeof FACT_KINDS)[number];

export const VALUE_KINDS = ["text", "number", "euro", "percent", "date", "checkbox", ...MEMBER_KINDS, ...FACT_KINDS] as const;
export type ValueKind = (typeof VALUE_KINDS)[number];

export const isMemberKind = (kind: ValueKind): kind is MemberKind => MEMBER_KINDS.some((other) => other === kind);
export const isFactKind = (kind: ValueKind): kind is FactKind => FACT_KINDS.some((other) => other === kind);

/**
 * A date is `2027-01-15`, a percentage its number of hundredths: 12 is 12 %. The members of a value stand one after the
 * other: `user:<account id>`, `#garden, #harvest`, `note://abc123, https://example.com`.
 */
export type Value = string | number | boolean;

export type ValueContext = {
  locale: string;
  /** The day of the person who types, as `2027-01-15`: `tomorrow`, `+14` and `15.1.` count from it. Without it they are no dates. */
  today?: string;
  /** What a member is called today, such as the name behind an account; without an answer it shows as it is stored. */
  nameOf?: (member: string) => string | undefined;
};

const DAY_MS = 86_400_000;
const isGerman = (locale: string) => /^de\b/i.test(locale);

const dayOf = (year: number, month: number, day: number): string | null => {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  const exists = year >= 1 && date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  return exists ? date.toISOString().slice(0, 10) : null;
};

/** A day so many days later; null outside the years 1 to 9999. */
export const daysLater = (day: string, count: number): string | null => {
  const time = Date.parse(`${day}T00:00:00Z`) + count * DAY_MS;
  const date = new Date(time);
  return Number.isNaN(time) || Number.isNaN(date.getTime())
    ? null
    : dayOf(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
};

const DAY_WORDS = new Map([
  ["heute", 0],
  ["today", 0],
  ["morgen", 1],
  ["tomorrow", 1],
  ["übermorgen", 2],
  ["gestern", -1],
  ["yesterday", -1],
]);

const yearOf = (written: string | undefined, today: string | undefined): number | null => {
  if (!written) return today ? Number(today.slice(0, 4)) : null;
  // `27` is 2027 and `85` is 1985.
  return written.length > 2 ? Number(written) : Number(written) + (Number(written) < 70 ? 2000 : 1900);
};

const readDate = (text: string, { locale, today }: ValueContext): string | null => {
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text);
  if (iso) return dayOf(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const dotted = /^(\d{1,2})\. ?(\d{1,2})(?:\. ?(\d{4}|\d{2})?)?$/.exec(text);
  const slashed = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?$/.exec(text);
  const parts = dotted ?? slashed;
  if (parts) {
    const year = yearOf(parts[3], today);
    if (year === null) return null;
    // `1/15/2027` has the month first where people write English, and never where they write German.
    const monthFirst = slashed !== null && !isGerman(locale);
    return dayOf(year, Number(parts[monthFirst ? 1 : 2]), Number(parts[monthFirst ? 2 : 1]));
  }
  if (!today) return null;
  const away = /^([+-])(\d{1,5})$/.exec(text);
  if (away) return daysLater(today, Number(`${away[1]}${away[2]}`));
  const word = text.toLowerCase();
  const days = DAY_WORDS.get(word);
  return days === undefined ? null : daysLater(today, days);
};

const EURO = /^(?:€|EUR\b|Euro\b) ?|(?:[.,][-–—]+)? ?(?:€|\bEUR|\bEuro)$/giu;
const PERCENT = / ?(?:%|Prozent|percent)$/iu;

const readAmount = (text: string, locale: string): number | null => {
  const reading = readNumber(text);
  if (reading.kind === "text" || reading.kind === "unreadable" || !reading.whole) return null;
  // `1.234` is a thousand and more in German, and little more than one in English.
  const value = reading.kind === "number" ? reading.value : isGerman(locale) ? reading.comma : reading.point;
  return Number.isFinite(value) ? (Object.is(value, -0) ? 0 : value) : null;
};

const CHECKED = /^(?:true|\[x\]|x|ja|yes)$/i;
const UNCHECKED = /^(?:false|\[ ?\]|nein|no)$/i;

const ACCOUNT = /^(?:user:)?([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;
/** The account behind a member of a person's property. */
export const accountOf = (member: string): string | null => ACCOUNT.exec(member)?.[1]?.toLowerCase() ?? null;

const readAddress = (text: string): string | null => {
  const whole = /^https?:\/\//i.test(text) ? text : /^[^\s/:@]+\.[a-z]{2,}(?::\d+)?(?:[/?#]|$)/i.test(text) ? `https://${text}` : "";
  return whole && !/[\s\\]/.test(whole) && URL.canParse(whole) ? whole : null;
};

/** One member as it is stored; null when it does not fit. `example.com` becomes an address, `Garden` a tag. */
export const readMember = (kind: MemberKind, source: string): string | null => {
  const text = source.trim();
  if (kind === "person") {
    const account = accountOf(text);
    return account && `user:${account}`;
  }
  if (kind === "tags") {
    const name = normalizeTag(text);
    return isTagName(name) ? `#${name}` : null;
  }
  return parseNoteLink(text) ? text : readAddress(text);
};

const readMembers = (kind: MemberKind, text: string): string | null => {
  const members = membersOf(text).map((member) => readMember(kind, member));
  const whole = members.filter((member) => member !== null);
  if (whole.length === 0 || whole.length < members.length) return null;
  return whole.filter((member, index) => whole.findIndex((other) => sameMember(other, member)) === index).join(", ");
};

/** A member as people read it: a tag with its sign, an address without its scheme, all others by their name. */
export const showMember = (member: string, { nameOf }: Pick<ValueContext, "nameOf">): string =>
  nameOf?.(member) ?? member.replace(/^https?:\/\/(?:www\.)?/i, "").replace(/^([^/?#]+)\/$/, "$1");

/**
 * The value that a text, or a value of another kind, has as this kind; null when it does not fit. A number stored as such
 * is never read as text, so 1.234 does not become a thousand in German.
 */
export const readValue = (kind: ValueKind, source: Value, context: ValueContext): Value | null => {
  if (kind === "text") return String(source);
  if (isFactKind(kind)) return null;
  if (isMemberKind(kind)) return typeof source === "string" ? readMembers(kind, source) : null;
  if (kind === "checkbox") {
    if (typeof source !== "string") return typeof source === "boolean" ? source : null;
    const word = source.trim();
    return CHECKED.test(word) ? true : UNCHECKED.test(word) ? false : null;
  }
  if (typeof source === "boolean") return null;
  if (kind === "date") return typeof source === "string" ? readDate(source.replace(/\s/g, " ").trim(), context) : null;
  if (typeof source === "number") return source;
  const text = source.replace(/\s/g, " ").trim();
  if (kind === "euro") return readAmount(text.replace(EURO, "").trim(), context.locale);
  if (kind === "percent") return readAmount(text.replace(PERCENT, ""), context.locale);
  return readAmount(text, context.locale);
};

const numberFormats = new Map<string, Intl.NumberFormat>();
const numberFormat = (locale: string, options: Intl.NumberFormatOptions): Intl.NumberFormat => {
  const key = `${locale}:${options.style}`;
  let format = numberFormats.get(key);
  if (!format) {
    format = new Intl.NumberFormat(locale, options);
    numberFormats.set(key, format);
  }
  return format;
};

/** A value that `readValue` gave, as people of this language write it. */
export const showValue = (kind: ValueKind, value: Value, { locale, nameOf }: ValueContext): string => {
  if (isMemberKind(kind))
    return membersOf(String(value))
      .map((member) => showMember(member, { nameOf }))
      .join(", ");
  if (typeof value === "boolean") return isGerman(locale) ? (value ? "Ja" : "Nein") : value ? "Yes" : "No";
  if (kind === "date") return dates.formatDate(`${value}T00:00:00Z`, { locale });
  if (typeof value === "string") return value;
  if (kind === "euro") return textFormat.pprintCurrency(value, "EUR", { locale });
  if (kind === "percent") return numberFormat(locale, { style: "unit", unit: "percent", maximumFractionDigits: 20 }).format(value);
  return numberFormat(locale, { style: "decimal", maximumFractionDigits: 20 }).format(value);
};

/** The value as a person types it again: a number without the signs of thousands and its unit, a date in its numbers. */
export const typedValue = (kind: ValueKind, value: Value, { locale }: ValueContext): string => {
  if (typeof value === "boolean") return showValue(kind, value, { locale });
  if (kind === "date") return dates.formatDate(`${value}T00:00:00Z`, { locale, style: "numeric" });
  if (typeof value === "string") return value;
  return isGerman(locale) ? String(value).replace(".", ",") : String(value);
};
