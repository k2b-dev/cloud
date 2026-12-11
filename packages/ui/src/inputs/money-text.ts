import { money } from "@k2b/stdlib";

/** Canonical major units, or undefined for text the currency cannot represent exactly. */
export const parseMoneyInput = (text: string, currency: string, locale: string): string | undefined => {
  if (!text.trim()) return "";
  try {
    return money.toDecimal(money.parse(text, { currency, locale }));
  } catch {
    return undefined;
  }
};

/** Locale digits, grouping and currency precision; the field's label/end owns the unit. */
export const formatMoneyInput = (value: string, currency: string, locale: string): string | undefined => {
  if (!value) return "";
  try {
    const canonical = money.toDecimal(money.fromDecimal(value, { currency }));
    const [integer, fraction = ""] = canonical.replace(/^-/, "").split(".");
    // Decimal formatting matches money.parse, including grouping and directional marks. Format the integer exactly,
    // then insert localized fraction digits: a Number conversion can lose a cent near the safe minor-unit limit.
    const digits = new Intl.NumberFormat(locale, { useGrouping: false });
    const localizedFraction = fraction.replace(/\d/g, (digit) => digits.format(Number(digit)));
    const major = BigInt(integer!);
    const signed = canonical.startsWith("-") ? (major === 0n ? -0 : -major) : major;
    return new Intl.NumberFormat(locale, { minimumFractionDigits: fraction.length, maximumFractionDigits: fraction.length })
      .formatToParts(signed)
      .map((part) => (part.type === "fraction" ? localizedFraction : part.value))
      .join("");
  } catch {
    // Keep canonical failure separate from localized editing; reparsing the original can guess a different amount.
    return undefined;
  }
};
