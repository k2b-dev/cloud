import type { Rounding } from "./model";

/**
 * Exact products for the example of a formula column ("2,500 × 84,0336 € = 210,084 € → 210,08 €"): the values are
 * scaled integers, as Grids stores them, so the example shows what the engine computes and never a float's rounding.
 * Slice 5b replaces this with the decimal kernel of `@k2b/stdlib` (slice 2).
 */
type Scaled = { units: bigint; scale: number };

const parse = (value: string): Scaled => {
  const [whole = "0", fraction = ""] = value.trim().split(".");
  const negative = whole.startsWith("-");
  const units = BigInt(`${whole.replace("-", "")}${fraction}`) * (negative ? -1n : 1n);
  return { units, scale: fraction.length };
};

const abs = (value: bigint) => (value < 0n ? -value : value);

/** Rounds scaled units to fewer digits with the field's rounding. */
const roundTo = (value: Scaled, scale: number, mode: Rounding): Scaled => {
  if (value.scale <= scale) return { units: value.units * 10n ** BigInt(scale - value.scale), scale };
  const divisor = 10n ** BigInt(value.scale - scale);
  const quotient = value.units / divisor;
  const rest = abs(value.units % divisor);
  const sign = value.units < 0n ? -1n : 1n;
  if (mode === "toward-zero" || rest === 0n) return { units: quotient, scale };
  const twice = rest * 2n;
  const up = twice > divisor || (twice === divisor && (mode === "half-up" || abs(quotient) % 2n === 1n));
  return { units: up ? quotient + sign : quotient, scale };
};

/** The digits of scaled units as a plain decimal string ("210.084"). */
const text = (value: Scaled) => {
  const digits = abs(value.units)
    .toString()
    .padStart(value.scale + 1, "0");
  const whole = digits.slice(0, digits.length - value.scale);
  const fraction = digits.slice(digits.length - value.scale);
  return `${value.units < 0n ? "-" : ""}${whole}${value.scale > 0 ? `.${fraction}` : ""}`;
};

/** `a × b` exactly and rounded to `scale` digits; both as plain decimal strings. */
export const product = (a: string, b: string, scale: number, mode: Rounding) => {
  const left = parse(a);
  const right = parse(b);
  let exact: Scaled = { units: left.units * right.units, scale: left.scale + right.scale };
  // the exact product without trailing zeros, but with at least the target's digits, as a person writes it
  while (exact.scale > scale && exact.units % 10n === 0n) exact = { units: exact.units / 10n, scale: exact.scale - 1 };
  return { exact: text(exact), rounded: text(roundTo(exact, scale, mode)) };
};

/** A plain decimal string in the page's language with exactly its own digits ("2,500"), as a number of the example. */
export const decimalText = (value: string, locale: string, currency?: string) => {
  const negative = value.startsWith("-");
  const [whole = "0", fraction = ""] = value.replace("-", "").split(".");
  const format = new Intl.NumberFormat(locale, {
    minimumFractionDigits: fraction.length,
    maximumFractionDigits: fraction.length,
    ...(currency ? { style: "currency", currency } : {}),
  });
  // the locale's pattern (sign, separators, currency) around the exact digits, never through a float
  const separator = format.formatToParts(0.5).find((part) => part.type === "decimal")?.value ?? ".";
  const digits = `${BigInt(whole).toLocaleString(locale)}${fraction ? `${separator}${fraction}` : ""}`;
  let placed = false;
  const out = format
    .formatToParts(negative ? -1 : 1)
    .map((part) => {
      if (part.type === "integer" && !placed) {
        placed = true;
        return digits;
      }
      return ["integer", "group", "decimal", "fraction"].includes(part.type) ? "" : part.value;
    })
    .join("");
  return out;
};
