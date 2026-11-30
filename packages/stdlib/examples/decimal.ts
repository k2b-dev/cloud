import { decimal } from "../src";

export function decimalExample() {
  const quantity = decimal.parse("3,0000", { locale: "de-DE" });
  const unitPrice = decimal.fromDecimal("0.3333");
  const net = decimal.multiply(quantity, unitPrice);
  const third = decimal.quotient(decimal.fromDecimal("1"), decimal.fromDecimal("3"));
  return {
    lineNet: decimal.toMoney(net, { currency: "EUR", rounding: "half-up" }).amount,
    recovered: decimal.toSafeScaled(decimal.multiply(third, quantity), { scale: 2 }),
    formatted: decimal.format(net, { locale: "de-DE", scale: 2, rounding: "half-up" }),
    scaled: decimal.toScaled(net, { scale: 4 }).toString(),
  };
}
