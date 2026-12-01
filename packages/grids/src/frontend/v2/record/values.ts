import { decimalText, product } from "../exact";

/** The decimal and group separators of a locale ("," and "." in German). */
const separators = (locale: string) => {
  const parts = new Intl.NumberFormat(locale).formatToParts(12_345.6);
  return {
    decimal: parts.find((part) => part.type === "decimal")?.value ?? ".",
    group: parts.find((part) => part.type === "group")?.value ?? ",",
  };
};

/**
 * What a person typed as a decimal with `scale` digits, as the plain string Grids stores ("2,5" → "2.500"), rounded
 * half up past the scale; undefined when it is no number. A currency sign, a percent sign and the group separator of
 * the locale may stand in it.
 */
export const parseDecimal = (text: string, locale: string, scale: number): string | undefined => {
  const { decimal, group } = separators(locale);
  const plain = text
    .replace(/[€%$£\s  ]/g, "")
    .replaceAll(group, "")
    .replace(decimal, ".");
  if (!/^-?\d+(?:\.\d+)?$/.test(plain)) return undefined;
  return product(plain, "1", scale, "half-up").rounded;
};

/** A stored decimal as the page writes it, with its unit or currency ("19,00 %", "84,0336 €"). */
export const showDecimal = (value: string, locale: string, options: { currency?: string; unit?: string } = {}) =>
  value === "" ? "" : `${decimalText(value, locale, options.currency)}${options.unit ? ` ${options.unit}` : ""}`;

/** Cents as money in the page's language. */
export const showCents = (cents: number | undefined, locale: string) =>
  cents === undefined ? "–" : new Intl.NumberFormat(locale, { style: "currency", currency: "EUR" }).format(cents / 100);

/** An ISO day as the page writes it ("30.11.2026"). */
export const showDay = (iso: string | undefined, locale: string) =>
  iso
    ? new Intl.DateTimeFormat(locale, { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" }).format(
        new Date(`${iso}T00:00:00Z`),
      )
    : "";

/** A typed day ("30.11.2026", "2026-11-30", "11/30/2026" in English) as an ISO day; undefined when it is none. */
export const parseDay = (text: string, locale: string): string | undefined => {
  const trimmed = text.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const parts = new Intl.DateTimeFormat(locale, { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" }).formatToParts(
    new Date(Date.UTC(2026, 10, 30)),
  );
  const order = parts.filter((part) => part.type === "day" || part.type === "month" || part.type === "year").map((part) => part.type);
  const numbers = trimmed.split(/\D+/).filter(Boolean);
  if (numbers.length !== 3) return undefined;
  const value = Object.fromEntries(order.map((type, index) => [type, Number(numbers[index])]));
  const year = value.year ?? 0;
  const date = new Date(Date.UTC(year < 100 ? 2000 + year : year, (value.month ?? 0) - 1, value.day));
  if (date.getUTCDate() !== value.day) return undefined;
  return date.toISOString().slice(0, 10);
};

/** Cents of a stored money string with two or more digits ("210.08" → 21008). */
export const centsOf = (value: string) => Number(product(value, "100", 0, "half-up").rounded);
