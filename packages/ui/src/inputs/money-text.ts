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
export const formatMoneyInput = (value: string, currency: string, locale: string): string => {
  if (!value) return "";
  try {
    const unit = new Intl.NumberFormat(locale, { style: "currency", currency })
      .formatToParts(0)
      .find((part) => part.type === "currency")!.value;
    return money
      .format(money.fromDecimal(value, { currency }), { locale })
      .replace(unit, "")
      .replace(/[\u061c\u200e\u200f]/g, "")
      .trim();
  } catch {
    // Invalid controlled values stay visible and fail native validation; never turn them into a guessed amount.
    return value;
  }
};
