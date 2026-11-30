// Match dates.ts's 64-entry Intl cache budget; caller-supplied locale/option variants must not grow forever.
const CACHE_SIZE = 64;
const formatters = new Map<string, Intl.NumberFormat>();
type LocaleNumber = {
  formatter: Intl.NumberFormat;
  digits: string[];
  negativePrefix: string;
  separator: string | undefined;
  group: string | undefined;
};
const locales = new Map<string, LocaleNumber>();

function remember<T>(cache: Map<string, T>, key: string, value: T): T {
  if (cache.size >= CACHE_SIZE) {
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
  cache.set(key, value);
  return value;
}

function numberFormat(locale: string, options: Intl.NumberFormatOptions): Intl.NumberFormat {
  const key = JSON.stringify([locale, options]);
  return formatters.get(key) ?? remember(formatters, key, new Intl.NumberFormat(locale, options));
}

function localeNumber(locale: string): LocaleNumber {
  if (typeof locale !== "string" || !locale) throw new RangeError("A supported explicit number locale is required");
  const cached = locales.get(locale);
  if (cached) return cached;
  if (Intl.NumberFormat.supportedLocalesOf([locale]).length === 0) {
    throw new RangeError("A supported explicit number locale is required");
  }
  const formatter = numberFormat(locale, { maximumFractionDigits: 20 });
  const digitFormatter = numberFormat(locale, { useGrouping: false });
  const digits = Array.from({ length: 10 }, (_, digit) => digitFormatter.format(digit));
  // Include locale literals such as the Arabic letter mark before the minus sign.
  const negative = formatter.formatToParts(-1);
  const firstInteger = negative.findIndex((part) => part.type === "integer");
  const negativePrefix = negative
    .slice(0, firstInteger)
    .map((part) => part.value)
    .join("");
  const parts = formatter.formatToParts(1234567.8);
  return remember(locales, locale, {
    formatter,
    digits,
    negativePrefix,
    separator: parts.find((part) => part.type === "decimal")?.value,
    group: parts.find((part) => part.type === "group")?.value,
  });
}

/** Parse a localized number (no currency symbol); grouped input must match Intl. */
export function parseDecimal(value: string, locale: string): string {
  const { formatter, digits, negativePrefix, separator, group } = localeNumber(locale);
  if (typeof value !== "string") throw new TypeError("Expected a localized number string");
  const toAscii = (text: string) =>
    Array.from(text, (char) => {
      const index = digits.indexOf(char);
      return index < 0 ? char : String(index);
    }).join("");
  let input = value.trim();
  let sign = "";
  if (input.startsWith(negativePrefix)) {
    sign = "-";
    input = input.slice(negativePrefix.length);
  } else if (input.startsWith("-") || input.startsWith("+")) {
    sign = input[0] === "-" ? "-" : "";
    input = input.slice(1);
  }
  const pieces = separator ? input.split(separator) : [input];
  if (pieces.length > 2) throw new TypeError("Invalid number decimal separators");
  const integer = pieces[0]!;
  const ungrouped = group ? integer.split(group).join("") : integer;
  const asciiInteger = toAscii(ungrouped);
  const fraction = pieces[1] === undefined ? undefined : toAscii(pieces[1]);
  if (!/^\d+$/.test(asciiInteger) || (fraction !== undefined && !/^\d+$/.test(fraction))) {
    throw new TypeError("Invalid localized number");
  }
  // Reject ASCII digits in locales using other digits, including mixed scripts.
  const localize = (text: string) => text.replace(/\d/g, (digit) => digits[Number(digit)]!);
  if (localize(asciiInteger) !== ungrouped || (fraction !== undefined && localize(fraction) !== pieces[1])) {
    throw new TypeError("Number digits do not match the locale");
  }
  if (group && integer.includes(group)) {
    const canonical = formatter
      .formatToParts(BigInt(asciiInteger))
      .filter((part) => part.type === "integer" || part.type === "group")
      .map((part) => part.value)
      .join("");
    if (canonical !== integer) throw new TypeError("Invalid number grouping");
  }
  return `${sign}${asciiInteger}${fraction === undefined ? "" : `.${fraction}`}`;
}

/** Format a canonical fixed decimal without a lossy Number conversion. */
export function formatDecimal(value: string, locale: string, currency?: string): string {
  const fixed = value.replace(/^-/, "");
  const digits = fixed.split(".")[1]?.length ?? 0;
  const [integer, fraction = ""] = fixed.split(".");
  const localizedDigits = localeNumber(locale).digits;
  const formatter = numberFormat(locale, {
    style: currency ? "currency" : "decimal",
    currency,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
  const localizedFraction = fraction.replace(/\d/g, (digit) => localizedDigits[Number(digit)]!);
  const major = BigInt(integer!);
  const signed = value.startsWith("-") ? (major === 0n ? -0 : -major) : major;
  return formatter
    .formatToParts(signed)
    .map((part) => (part.type === "fraction" ? localizedFraction : part.value))
    .join("");
}
