import { type Money, type MoneyRounding, moneyCurrencyDigits, moneyFromMinor } from "../money";
import { formatDecimal, parseDecimal } from "./number-locale";

/** Exact value, including nonterminating quotients. Not JSON-safe; use scaled/string boundaries. */
export type Decimal = { readonly numerator: bigint; readonly denominator: bigint };
export type DecimalRounding = MoneyRounding;
export type DecimalScaleOptions = { scale: number; rounding?: DecimalRounding };
export type DecimalRoundingOptions = { scale: number; rounding: DecimalRounding };
export type DecimalFormatOptions = DecimalScaleOptions & { locale: string };

/** Matches Intl.NumberFormat's maximum fraction precision. Intermediate rationals are unrestricted. */
export const DECIMAL_MAX_SCALE = 100;

function power(scale: number): bigint {
  if (!Number.isInteger(scale) || scale < 0 || scale > DECIMAL_MAX_SCALE) {
    throw new RangeError(`Decimal scale must be an integer from 0 to ${DECIMAL_MAX_SCALE}`);
  }
  return 10n ** BigInt(scale);
}

function validate(value: Decimal): void {
  if (!value || typeof value.numerator !== "bigint" || typeof value.denominator !== "bigint") {
    throw new TypeError("Expected an exact decimal value");
  }
  if (value.denominator <= 0n) throw new RangeError("Decimal denominator must be positive");
}

function ratio(numerator: bigint, denominator: bigint): Decimal {
  if (denominator === 0n) throw new RangeError("Cannot divide decimal by zero");
  if (denominator < 0n) {
    numerator = -numerator;
    denominator = -denominator;
  }
  let a = numerator < 0n ? -numerator : numerator;
  let b = denominator;
  while (b !== 0n) [a, b] = [b, a % b];
  return { numerator: numerator / a, denominator: denominator / a };
}

/** Stored integer × 10^-scale. Number inputs must already be safe integers. */
export function decimalFromScaled(amount: bigint | number, scale: number): Decimal {
  const denominator = power(scale);
  if (typeof amount !== "bigint" && typeof amount !== "number") throw new TypeError("Expected a bigint or safe integer decimal amount");
  if (typeof amount === "number" && !Number.isSafeInteger(amount)) throw new RangeError("Decimal amount must be a safe integer");
  return ratio(BigInt(amount), denominator);
}

/** Canonical decimal syntax, like Money: no whitespace, exponent, grouping or leading plus. */
export function decimalFromDecimal(value: string): Decimal {
  if (typeof value !== "string" || value.trim() !== value || !/^-?\d+(?:\.\d+)?$/.test(value)) {
    throw new TypeError("Expected a decimal string without grouping, whitespace or exponent");
  }
  const [integer, fraction = ""] = value.split(".");
  const denominator = power(fraction.length);
  return ratio(BigInt(`${integer}${fraction}`), denominator);
}

export function decimalAdd(a: Decimal, b: Decimal): Decimal {
  validate(a);
  validate(b);
  return ratio(a.numerator * b.denominator + b.numerator * a.denominator, a.denominator * b.denominator);
}

export function decimalSubtract(a: Decimal, b: Decimal): Decimal {
  validate(a);
  validate(b);
  return ratio(a.numerator * b.denominator - b.numerator * a.denominator, a.denominator * b.denominator);
}

export function decimalMultiply(a: Decimal, b: Decimal): Decimal {
  validate(a);
  validate(b);
  return ratio(a.numerator * b.numerator, a.denominator * b.denominator);
}

/** Exact division for formula intermediates; round only when writing the target field. */
export function decimalQuotient(a: Decimal, b: Decimal): Decimal {
  validate(a);
  validate(b);
  return ratio(a.numerator * b.denominator, a.denominator * b.numerator);
}

/** Empty sums are exactly zero. No intermediate rounding or safe-integer limit. */
export function decimalSum(values: readonly Decimal[]): Decimal {
  return values.reduce(decimalAdd, decimalFromScaled(0n, 0));
}

export function decimalCompare(a: Decimal, b: Decimal): -1 | 0 | 1 {
  validate(a);
  validate(b);
  const difference = a.numerator * b.denominator - b.numerator * a.denominator;
  return difference < 0n ? -1 : difference > 0n ? 1 : 0;
}

/** Export a scaled bigint. Precision loss requires an explicit policy, even when truncating. */
export function decimalToScaled(value: Decimal, options: DecimalScaleOptions): bigint {
  validate(value);
  if (!options || typeof options !== "object") throw new TypeError("Decimal scale options are required");
  const numerator = value.numerator * power(options.scale);
  const mode = options.rounding;
  if (mode !== undefined && mode !== "half-up" && mode !== "half-even" && mode !== "toward-zero") {
    throw new RangeError("Invalid decimal rounding mode");
  }
  const absolute = numerator < 0n ? -numerator : numerator;
  let integer = absolute / value.denominator;
  const remainder = absolute % value.denominator;
  if (remainder !== 0n) {
    if (mode === undefined) throw new RangeError("Decimal precision loss requires explicit rounding");
    const twice = remainder * 2n;
    if (
      mode === "half-up"
        ? twice >= value.denominator
        : mode === "half-even" && (twice > value.denominator || (twice === value.denominator && integer % 2n !== 0n))
    ) {
      integer += 1n;
    }
  }
  return numerator < 0n ? -integer : integer;
}

/** JSON/SQLite-number boundary: fail instead of losing integer precision. */
export function decimalToSafeScaled(value: Decimal, options: DecimalScaleOptions): number {
  const amount = decimalToScaled(value, options);
  if (amount > BigInt(Number.MAX_SAFE_INTEGER) || amount < -BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError("Decimal amount exceeds safe integer range");
  }
  return Number(amount);
}

export function decimalRound(value: Decimal, options: DecimalRoundingOptions): Decimal {
  // Runtime JS callers must also supply a rounding mode, even for exact results.
  if (options?.rounding === undefined) throw new RangeError("Decimal rounding mode is required");
  return decimalFromScaled(decimalToScaled(value, options), options.scale);
}

/** Divide and round once, directly into an explicit target scale. */
export function decimalDivide(a: Decimal, b: Decimal, options: DecimalRoundingOptions): Decimal {
  return decimalRound(decimalQuotient(a, b), options);
}

/** Fixed decimal string for exports. Never converts the value to a floating-point number. */
export function decimalToDecimal(value: Decimal, options: DecimalScaleOptions): string {
  const amount = decimalToScaled(value, options);
  const absolute = (amount < 0n ? -amount : amount).toString().padStart(options.scale + 1, "0");
  const fixed = options.scale ? `${absolute.slice(0, -options.scale)}.${absolute.slice(-options.scale)}` : absolute;
  return amount < 0n ? `-${fixed}` : fixed;
}

/** Localized numeric input; locale digits and optional grouping must match Intl. */
export function decimalParse(value: string, options: { locale: string }): Decimal {
  return decimalFromDecimal(parseDecimal(value, options.locale));
}

export function decimalFormat(value: Decimal, options: DecimalFormatOptions): string {
  return formatDecimal(decimalToDecimal(value, options), options.locale);
}

export function decimalFromMoney(value: Money): Decimal {
  const validated = moneyFromMinor(value.amount, value.currency);
  return decimalFromScaled(validated.amount, moneyCurrencyDigits(validated.currency));
}

/** Currency metadata chooses the target scale; currency conversion is the caller's responsibility. */
export function decimalToMoney(value: Decimal, options: { currency: string; rounding?: DecimalRounding }): Money {
  const scale = moneyCurrencyDigits(options.currency);
  return moneyFromMinor(decimalToSafeScaled(value, { scale, rounding: options.rounding }), options.currency);
}

export const decimal = {
  fromScaled: decimalFromScaled,
  fromDecimal: decimalFromDecimal,
  toScaled: decimalToScaled,
  toSafeScaled: decimalToSafeScaled,
  toDecimal: decimalToDecimal,
  parse: decimalParse,
  format: decimalFormat,
  add: decimalAdd,
  subtract: decimalSubtract,
  multiply: decimalMultiply,
  quotient: decimalQuotient,
  divide: decimalDivide,
  round: decimalRound,
  sum: decimalSum,
  compare: decimalCompare,
  fromMoney: decimalFromMoney,
  toMoney: decimalToMoney,
};
