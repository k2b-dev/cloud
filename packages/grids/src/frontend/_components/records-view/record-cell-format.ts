import type { Status } from "@k2b/ui/v2";

// How a v2 table shows a value at a glance when its field sets no format of its own (taste rules 3, 6, 9): amounts
// grouped and in a currency's sign, dates short with their weekday, a choice as its state. An explicit field format
// still decides (`formatCell`); exports and forms keep their own text.

/** A three-letter currency code as a field's unit, such as "EUR": the amount takes the currency's sign ("12.400,00 €"). */
const CURRENCY = /^[A-Z]{3}$/;

// A table of 1,000 rows formats thousands of cells: each locale and set of options builds its formatter once (building
// one costs far more than using it).
const numberFormats = new Map<string, Intl.NumberFormat>();
const dateFormats = new Map<string, Intl.DateTimeFormat>();
const numberFormat = (locale: string, options: Intl.NumberFormatOptions) => {
  const key = `${locale}|${JSON.stringify(options)}`;
  let format = numberFormats.get(key);
  if (!format) {
    format = new Intl.NumberFormat(locale, options);
    numberFormats.set(key, format);
  }
  return format;
};
const dateFormat = (locale: string, options: Intl.DateTimeFormatOptions) => {
  const key = `${locale}|${JSON.stringify(options)}`;
  let format = dateFormats.get(key);
  if (!format) {
    format = new Intl.DateTimeFormat(locale, options);
    dateFormats.set(key, format);
  }
  return format;
};

/**
 * An amount as a table shows it: grouped, with the field's decimal places, a currency code as its sign, another unit
 * after (or before) the number. Not a number: `null`, so the cell shows the stored text.
 */
export const compactNumber = (
  value: unknown,
  config: { unit?: unknown; unitPosition?: unknown; decimalPlaces?: unknown; integerOnly?: unknown },
  locale: string,
): string | null => {
  const raw = typeof value === "object" && value !== null && "amount" in value ? (value as { amount?: unknown }).amount : value;
  const amount = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : Number.NaN;
  if (!Number.isFinite(amount)) return null;
  // beyond 15 digits a number loses its last ones: such an amount keeps its exact stored text
  if (typeof raw === "string" && raw.replace(/[^0-9]/g, "").replace(/^0+/, "").length > 15) return null;
  const digits = config.integerOnly === true ? 0 : typeof config.decimalPlaces === "number" ? config.decimalPlaces : undefined;
  const fraction = digits === undefined ? {} : { minimumFractionDigits: digits, maximumFractionDigits: digits };
  const unit = typeof config.unit === "string" ? config.unit.trim() : "";
  if (CURRENCY.test(unit)) {
    try {
      return numberFormat(locale, { style: "currency", currency: unit, ...fraction }).format(amount);
    } catch {
      // an unknown code stays a unit
    }
  }
  const number = numberFormat(locale, fraction).format(amount);
  if (!unit) return number;
  return config.unitPosition === "prefix" ? `${unit} ${number}` : `${number} ${unit}`;
};

/**
 * A day as a table shows it: weekday and day ("Mo., 30.11."), the year only when it is not this year
 * ("Mi., 14.11.2025"). A day with a time keeps its time. Not a date: `null`.
 */
export const compactDate = (
  value: unknown,
  options: { includeTime?: boolean; timeZone?: string },
  locale: string,
  now: Date,
): string | null => {
  if (typeof value !== "string" || value.length < 10) return null;
  const withTime = options.includeTime === true && value.length > 10;
  const date = new Date(withTime ? value : `${value.slice(0, 10)}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) return null;
  const timeZone = withTime ? options.timeZone : "UTC";
  const yearOf = dateFormat("en", { year: "numeric", ...(timeZone ? { timeZone } : {}) });
  const year = (at: Date) => yearOf.format(at);
  return dateFormat(locale, {
    weekday: "short",
    day: "2-digit",
    month: "2-digit",
    ...(year(date) === year(now) ? {} : { year: "numeric" }),
    ...(withTime ? { hour: "2-digit", minute: "2-digit" } : {}),
    ...(timeZone ? { timeZone } : {}),
  }).format(date);
};

/**
 * A choice's colour as its state, so a colour says something (taste rule 7): red is a problem, orange and yellow wait,
 * green is done; every other colour, or none, is a quiet state without a colour of its own.
 */
export const choiceStatus = (color: string | undefined): Status | undefined => {
  const hex = color?.trim().replace(/^#/, "");
  if (!hex || !/^(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(hex)) return undefined;
  const full = hex.length === 3 ? [...hex].map((digit) => digit + digit).join("") : hex;
  const [r, g, b] = [0, 2, 4].map((at) => Number.parseInt(full.slice(at, at + 2), 16) / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  // grey has no state
  if (max - min < 0.15) return undefined;
  const hue =
    max === r
      ? (60 * ((g - b) / (max - min)) + 360) % 360
      : max === g
        ? 60 * ((b - r) / (max - min)) + 120
        : 60 * ((r - g) / (max - min)) + 240;
  if (hue < 15 || hue >= 330) return "bad";
  if (hue < 70) return "warn";
  if (hue < 170) return "ok";
  return undefined;
};

/** The tone of a choice's dot: red a problem, orange and yellow wait, green done, blue in work; any other colour none. */
export type ChoiceTone = Status | "info" | undefined;
export const choiceTone = (color: string | undefined): ChoiceTone => {
  const status = choiceStatus(color);
  if (status) return status;
  const hex = color?.trim().replace(/^#/, "");
  if (!hex || !/^[0-9a-f]{6}$/i.test(hex)) return undefined;
  const [r, g, b] = [0, 2, 4].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)) as [number, number, number];
  return b > r + 40 && b > g ? "info" : undefined;
};
