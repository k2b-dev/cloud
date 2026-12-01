import { describe, expect, test } from "bun:test";
import Big from "big.js";
import { DECIMAL_MAX_SCALE, type DecimalRounding, decimal, decimalFromScaled, money } from "../index";

const d = decimal.fromDecimal;
const modes: DecimalRounding[] = ["half-up", "half-even", "toward-zero"];
const referenceModes = { "half-up": 1, "half-even": 2, "toward-zero": 0 } as const;
const Reference = Big();
Reference.DP = 120;
Reference.RM = 0;

// Reproducible LCG; randomness is confined to safe integer test fixture generation.
function random(seed: number) {
  return (limit: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed % limit;
  };
}

describe("exact decimal boundaries", () => {
  test("scaled integers, strings, canonical zero and immutable plain values", () => {
    expect(decimalFromScaled(123456n, 2)).toEqual(d("1234.56"));
    expect(decimal.fromScaled(123456, 2)).toEqual(d("1234.56"));
    expect(decimal.fromScaled(-0, 100)).toEqual({ numerator: 0n, denominator: 1n });
    expect(d("-0.00")).toEqual(d("0"));
    expect(d("0001.200")).toEqual(d("1.2"));
    const input = Object.freeze(d("1.25"));
    expect(decimal.toDecimal(decimal.add(input, input), { scale: 3 })).toBe("2.500");
    expect(input).toEqual(d("1.25"));
    expect(decimal.toSafeScaled(input, { scale: 2 })).toBe(125);
    expect(decimal.toScaled(input, { scale: 2 })).toBe(125n);
  });

  test.each(["", " ", "1\n", "1\r", " 1", "1 ", "+1", ".5", "1.", "1e2", "NaN", "Infinity", "0x10", "1,5"])(
    "rejects noncanonical input %j",
    (value) => expect(() => d(value)).toThrow(TypeError),
  );

  test("max scale is exact; invalid scales, inputs and precision loss fail", () => {
    const smallest = `0.${"0".repeat(DECIMAL_MAX_SCALE - 1)}1`;
    expect(decimal.toScaled(d(smallest), { scale: DECIMAL_MAX_SCALE })).toBe(1n);
    expect(decimal.toDecimal(decimal.fromScaled(-1n, DECIMAL_MAX_SCALE), { scale: DECIMAL_MAX_SCALE })).toBe(`-${smallest}`);
    expect(() => d(`0.${"0".repeat(DECIMAL_MAX_SCALE)}1`)).toThrow(RangeError);
    for (const scale of [-1, 0.5, DECIMAL_MAX_SCALE + 1, NaN, Infinity]) {
      expect(() => decimal.fromScaled(0n, scale)).toThrow(RangeError);
      expect(() => decimal.toScaled(d("0"), { scale })).toThrow(RangeError);
    }
    for (const amount of [NaN, Infinity, -Infinity, 0.1, 2 ** 53, -(2 ** 53)]) {
      expect(() => decimal.fromScaled(amount, 0)).toThrow(RangeError);
    }
    expect(() => decimal.toDecimal(d("1.005"), { scale: 2 })).toThrow(RangeError);
    expect(() => decimal.toScaled(decimal.quotient(d("1"), d("3")), { scale: 100 })).toThrow(RangeError);
    expect(() => decimal.add(d("1"), { numerator: 1n, denominator: 0n })).toThrow(RangeError);
    expect(() => decimal.compare(d("1"), { numerator: 1n, denominator: -1n })).toThrow(RangeError);
    // @ts-expect-error Runtime callers must use a string.
    expect(() => d(1.25)).toThrow(TypeError);
    // @ts-expect-error Scaled inputs must already be integers, not coerced strings.
    expect(() => decimal.fromScaled("1", 0)).toThrow(TypeError);
    // @ts-expect-error Unvalidated JSON is not an exact decimal.
    expect(() => decimal.multiply(d("1"), { numerator: 1, denominator: 1 })).toThrow(TypeError);
    // @ts-expect-error Unknown policies fail even when no digits would be lost.
    expect(() => decimal.toScaled(d("1"), { scale: 0, rounding: "up" })).toThrow(RangeError);
    // @ts-expect-error A division policy is mandatory.
    expect(() => decimal.divide(d("1"), d("2"), { scale: 2 })).toThrow(RangeError);
    // @ts-expect-error Rounding is mandatory for the round operation too.
    expect(() => decimal.round(d("1"), { scale: 0 })).toThrow(RangeError);
    // @ts-expect-error Runtime callers also receive the module's error for missing options.
    expect(() => decimal.toScaled(d("1"))).toThrow(new TypeError("Decimal scale options are required"));
    // @ts-expect-error Null options must not leak an engine property-access error.
    expect(() => decimal.toScaled(d("1"), null)).toThrow(new TypeError("Decimal scale options are required"));
    // @ts-expect-error Missing round options use the existing explicit rounding error too.
    expect(() => decimal.round(d("1"))).toThrow(new RangeError("Decimal rounding mode is required"));
  });

  test("bigint intermediates and sums are unbounded; safe-number and Money boundaries check overflow", () => {
    const max = BigInt(Number.MAX_SAFE_INTEGER);
    for (const sign of [1n, -1n]) {
      const boundary = decimal.fromScaled(sign * max, 2);
      expect(decimal.toSafeScaled(boundary, { scale: 2 })).toBe(Number(sign * max));
      expect(decimal.toMoney(boundary, { currency: "EUR" }).amount).toBe(Number(sign * max));
      const overflow = decimal.fromScaled(sign * (max + 1n), 2);
      expect(decimal.toScaled(overflow, { scale: 2 })).toBe(sign * (max + 1n));
      expect(() => decimal.toSafeScaled(overflow, { scale: 2 })).toThrow(RangeError);
      expect(() => decimal.toMoney(overflow, { currency: "EUR" })).toThrow(RangeError);
      const roundedOverflow = d(`${sign < 0 ? "-" : ""}90071992547409.915`);
      expect(() => decimal.toMoney(roundedOverflow, { currency: "EUR", rounding: "half-up" })).toThrow(RangeError);
    }
    const large = d("90071992547409910000000000000000000000000000000000");
    expect(decimal.sum([large, d("0.1"), d("0.2"), decimal.multiply(large, d("-1"))])).toEqual(d("0.3"));
    expect(decimal.sum([])).toEqual(d("0"));
    expect(decimal.toDecimal(decimal.multiply(large, large), { scale: 0 })).toBe(
      new Reference("90071992547409910000000000000000000000000000000000").pow(2).toFixed(0),
    );
  });
});

describe("exact decimal arithmetic", () => {
  test.each([
    ["half-up", "3", "-3", "4", "-4"],
    ["half-even", "2", "-2", "4", "-4"],
    ["toward-zero", "2", "-2", "3", "-3"],
  ] as const)("%s rounds signed ties", (rounding, expectedA, expectedB, expectedC, expectedD) => {
    const results = [expectedA, expectedB, expectedC, expectedD];
    for (const [index, input] of ["2.5", "-2.5", "3.5", "-3.5"].entries()) {
      expect(decimal.toDecimal(decimal.round(d(input), { scale: 0, rounding }), { scale: 0 })).toBe(results[index]!);
    }
    expect(decimal.toDecimal(d("-0.001"), { scale: 2, rounding })).toBe("0.00");
    expect(decimal.toDecimal(d("0.499999999999999999999999999999"), { scale: 0, rounding })).toBe("0");
  });

  test("quotients stay exact until the target; rounding occurs once", () => {
    const third = decimal.quotient(d("1"), d("3"));
    expect(decimal.multiply(third, d("3"))).toEqual(d("1"));
    expect(decimal.sum([third, third, third])).toEqual(d("1"));
    expect(decimal.compare(third, d("0.33333333333333333333"))).toBe(1);
    expect(decimal.compare(d("-2"), d("1"))).toBe(-1);
    expect(decimal.compare(d("0.10"), d("0.1"))).toBe(0);
    expect(decimal.quotient(d("-1"), d("-3"))).toEqual(third);
    expect(decimal.toScaled(decimal.divide(d("5"), d("-2"), { scale: 0, rounding: "half-up" }), { scale: 0 })).toBe(-3n);
    const nearHalf = decimal.quotient(d("1"), d("2.000000000000000000000000000001"));
    expect(decimal.toScaled(nearHalf, { scale: 0, rounding: "half-up" })).toBe(0n);
    for (const zero of [d("0"), d("-0.0")]) {
      expect(() => decimal.quotient(d("1"), zero)).toThrow(RangeError);
      expect(() => decimal.divide(d("1"), zero, { scale: 2, rounding: "half-up" })).toThrow(RangeError);
    }
  });

  test.each([0, 1, 2, 3, 4])("1,000 seeded cases per mode against reference and Money, batch %i", (batch) => {
    const rng = random(20261130 + batch);
    for (let index = 0; index < 1000; index++) {
      const amount = rng(2000001) - 1000000;
      const divisor = (rng(9999) + 1) * (rng(2) ? -1 : 1);
      const scaleA = rng(5);
      const scaleB = rng(5);
      const targetScale = rng(9);
      const textA = new Reference(amount).div(new Reference(10).pow(scaleA)).toFixed(scaleA);
      const textB = new Reference(divisor).div(new Reference(10).pow(scaleB)).toFixed(scaleB);
      const a = d(textA);
      const b = d(textB);
      const refA = new Reference(textA);
      const refB = new Reference(textB);
      expect(decimal.toDecimal(decimal.add(a, b), { scale: Math.max(scaleA, scaleB) })).toBe(
        refA.plus(refB).toFixed(Math.max(scaleA, scaleB)),
      );
      expect(decimal.toDecimal(decimal.subtract(a, b), { scale: Math.max(scaleA, scaleB) })).toBe(
        refA.minus(refB).toFixed(Math.max(scaleA, scaleB)),
      );
      expect(decimal.toDecimal(decimal.multiply(a, b), { scale: scaleA + scaleB })).toBe(refA.times(refB).toFixed(scaleA + scaleB));
      expect(decimal.compare(a, b)).toBe(refA.cmp(refB));
      for (const rounding of modes) {
        const options = { scale: targetScale, rounding };
        const mode = referenceModes[rounding];
        expect(decimal.toDecimal(decimal.divide(a, b, options), { scale: targetScale })).toBe(
          refA.div(refB).round(targetScale, mode).toFixed(targetScale),
        );
        expect(decimal.toDecimal(decimal.round(a, options), { scale: targetScale })).toBe(
          refA.round(targetScale, mode).toFixed(targetScale),
        );
        const asMoney = money.fromMinor(amount, "EUR");
        const result = decimal.divide(decimal.fromMoney(asMoney), d(String(divisor)), { scale: 2, rounding });
        expect(decimal.toMoney(result, { currency: "EUR" })).toEqual(money.divide(asMoney, String(divisor), { rounding }));
      }
    }
  });
});

describe("decimal locale and Money interop", () => {
  test.each(["de-DE", "en-US", "en-IN", "fr-FR", "ar-EG", "fa-IR"])("exact roundtrip including large magnitudes in %s", (locale) => {
    for (const value of ["-0.01", "0", "1234567.8901", "-900719925474099100000000000.9999"]) {
      const input = d(value);
      const formatted = decimal.format(input, { locale, scale: 4 });
      expect(decimal.parse(formatted, { locale })).toEqual(input);
    }
    const smallest = decimal.fromScaled(1n, 100);
    expect(decimal.parse(decimal.format(smallest, { locale, scale: 100 }), { locale })).toEqual(smallest);
  });

  test("explicit locale, strict grouping and digits, no currency guessing", () => {
    expect(decimal.parse(" +0001,25 ", { locale: "de-DE" })).toEqual(d("1.25"));
    expect(decimal.parse("1.234", { locale: "de-DE" })).toEqual(d("1234"));
    expect(decimal.parse("1.234", { locale: "en-US" })).toEqual(d("1.234"));
    expect(decimal.format(d("-1234567.8901"), { scale: 4, locale: "de-DE" })).toBe("-1.234.567,8901");
    for (const input of ["", "12.34,56", "1,234.56", "1.234,56 €", "1e2", "1,", "1\u00a0234,00"]) {
      expect(() => decimal.parse(input, { locale: "de-DE" })).toThrow(TypeError);
    }
    for (const input of ["123.45", "١2٣٫٤٥"]) expect(() => decimal.parse(input, { locale: "ar-EG" })).toThrow(TypeError);
    for (const locale of ["", "zz-ZZ", "not_a_locale"]) {
      expect(() => decimal.parse("1", { locale })).toThrow(RangeError);
      expect(() => decimal.format(d("1"), { locale, scale: 2 })).toThrow(RangeError);
    }
  });

  test("Money uses currency scale and refuses implicit precision loss", () => {
    for (const currency of ["JPY", "EUR", "KWD"]) {
      for (const amount of [0, 1, -1, Number.MAX_SAFE_INTEGER, -Number.MAX_SAFE_INTEGER]) {
        const input = money.fromMinor(amount, currency);
        expect(decimal.toMoney(decimal.fromMoney(input), { currency })).toEqual(input);
      }
    }
    expect(() => decimal.toMoney(d("1.005"), { currency: "EUR" })).toThrow(RangeError);
    expect(decimal.toMoney(d("1.005"), { currency: "EUR", rounding: "half-up" }).amount).toBe(101);
    expect(decimal.toMoney(d("-1.005"), { currency: "EUR", rounding: "half-even" }).amount).toBe(-100);
    expect(() => decimal.toMoney(d("1"), { currency: "eur" })).toThrow(RangeError);
    expect(() => decimal.fromMoney({ amount: 0.1, currency: "EUR" })).toThrow(RangeError);
  });

  test("EN 16931-style line net and VAT by rate, including credits", () => {
    const rounding = "half-up";
    const line = decimal.round(decimal.multiply(d("3"), d("0.3333")), { scale: 2, rounding });
    expect(decimal.toMoney(line, { currency: "EUR" }).amount).toBe(100);
    for (const sign of ["1", "-1"]) {
      const lines = Array.from({ length: 10 }, () => decimal.multiply(d("0.03"), d(sign)));
      const net = decimal.sum(lines);
      const tax = decimal.divide(decimal.multiply(net, d("19")), d("100"), { scale: 2, rounding });
      const amounts = money.taxFromNet(decimal.toMoney(net, { currency: "EUR" }), { percent: "19", rounding });
      expect(decimal.toMoney(tax, { currency: "EUR" })).toEqual(amounts.tax);
      expect(amounts.tax.amount).toBe(sign === "1" ? 6 : -6);
      expect(decimal.toMoney(decimal.add(net, tax), { currency: "EUR" })).toEqual(amounts.gross);
      const perLine = decimal.sum(lines.map((value) => decimal.round(decimal.multiply(value, d("0.19")), { scale: 2, rounding })));
      expect(decimal.toMoney(perLine, { currency: "EUR" }).amount).toBe(sign === "1" ? 10 : -10);
    }
  });
});
