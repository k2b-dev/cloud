import { expect, spyOn, test } from "bun:test";
import { decimal, money } from "../index";

test("money and decimal hot loops reuse currency precision, formatters and locale metadata", () => {
  const Original = Intl.NumberFormat;
  let constructions = 0;
  const supported = spyOn(Original, "supportedLocalesOf");
  const parts = spyOn(Original.prototype, "formatToParts");
  Intl.NumberFormat = new Proxy(Original, {
    construct(target, args) {
      constructions++;
      return Reflect.construct(target, args);
    },
  });
  try {
    const value = decimal.fromDecimal("12345.6789");
    const locale = "de-DE-u-nu-latn";
    const amount = decimal.toMoney(value, { currency: "BHD", rounding: "half-up" });
    expect(amount.amount).toBe(12345679);
    expect(constructions).toBe(1); // Both toMoney currency lookups share one entry.
    expect(money.currencyDigits("CLP")).toBe(0);
    expect(constructions).toBe(2); // Zero digits are a cache hit too.
    expect(decimal.format(value, { locale, scale: 2, rounding: "half-up" })).toBe("12.345,68");
    expect(constructions).toBe(5); // One parsing formatter, digit formatter and display formatter.
    expect(decimal.format(value, { locale, scale: 4 })).toBe("12.345,6789");
    expect(constructions).toBe(6); // A different precision needs its own display formatter.
    const formattedMoney = money.format(amount, { locale });
    expect(constructions).toBe(7); // Currency display is separate from decimal display.
    for (let index = 0; index < 100; index++) {
      expect(decimal.toMoney(value, { currency: "BHD", rounding: "half-up" })).toEqual(amount);
      expect(money.currencyDigits("CLP")).toBe(0);
      expect(decimal.format(value, { locale, scale: 2, rounding: "half-up" })).toBe("12.345,68");
      expect(decimal.format(value, { locale, scale: 4 })).toBe("12.345,6789");
      expect(decimal.parse("12.345,6789", { locale })).toEqual(value);
      expect(money.parse("12.345,679", { locale, currency: "BHD" })).toEqual(amount);
      expect(money.format(amount, { locale })).toBe(formattedMoney);
    }
    expect(constructions).toBe(7);
    expect(supported).toHaveBeenCalledTimes(1);
    expect(parts.mock.calls.filter(([value]) => value === 1234567.8)).toHaveLength(1);
    expect(parts.mock.calls.filter(([value]) => value === -1)).toHaveLength(1);
    expect(decimal.format(value, { locale: "en-US-u-nu-latn", scale: 4 })).toBe("12,345.6789");
    expect(constructions).toBe(10);
    expect(supported).toHaveBeenCalledTimes(2);
  } finally {
    Intl.NumberFormat = Original;
    supported.mockRestore();
    parts.mockRestore();
  }
});

test("display formatter variants are bounded and regenerate correctly after eviction", () => {
  const Original = Intl.NumberFormat;
  let constructions = 0;
  Intl.NumberFormat = new Proxy(Original, {
    construct(target, args) {
      constructions++;
      return Reflect.construct(target, args);
    },
  });
  try {
    const locale = "en-GB-u-nu-latn";
    const value = decimal.fromDecimal("1");
    for (let scale = 0; scale <= 100; scale++) {
      expect(decimal.format(value, { locale, scale })).toBe(scale ? `1.${"0".repeat(scale)}` : "1");
    }
    const warm = constructions;
    expect(decimal.format(value, { locale, scale: 100 })).toBe(`1.${"0".repeat(100)}`);
    expect(constructions).toBe(warm);
    expect(decimal.format(value, { locale, scale: 0 })).toBe("1");
    expect(constructions).toBe(warm + 1);
  } finally {
    Intl.NumberFormat = Original;
  }
});
