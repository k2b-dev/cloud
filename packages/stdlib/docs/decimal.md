# Exact decimals and formula intermediates

Import `decimal` and the `Decimal` type from `@k2b/stdlib`, alongside `money`.
Use it for quantities, unit prices, scaled database fields, and formulas that
must stay exact until their target field is rounded.

```ts
import { decimal, type Decimal } from "@k2b/stdlib";

const quantity = decimal.fromScaled(30000n, 4); // 3.0000
const unitPrice = decimal.fromDecimal("0.3333");
const net = decimal.multiply(quantity, unitPrice);
decimal.toMoney(net, { currency: "EUR", rounding: "half-up" }); // 100 cents
decimal.toScaled(net, { scale: 4 }); // 9999n
decimal.format(net, { locale: "de-DE", scale: 2, rounding: "half-up" }); // "1,00"
```

All amount arithmetic uses `bigint`. A `Decimal` is a plain readonly-typed
`{ numerator: bigint, denominator: bigint }` value; constructors and operations
reduce it and keep its denominator positive. It carries no currency or field
configuration. Store the target's scale and rounding policy in the field settings.
Operations validate inputs, return new values, and never change global precision.
There are no Cloud, UI, DOM, or optional finance-peer dependencies.

## Keep formulas exact until the target

`add`, `subtract`, `multiply`, `quotient`, `sum`, and `compare` are exact.
`quotient` preserves even nonterminating divisions, so intermediate rounding
cannot change a later result:

```ts
const one = decimal.fromDecimal("1");
const three = decimal.fromDecimal("3");
const third = decimal.quotient(one, three);
decimal.toScaled(decimal.multiply(third, three), { scale: 2 }); // 100n
decimal.toScaled(decimal.sum([third, third, third]), { scale: 2 }); // 100n
```

Use `divide(a, b, { scale, rounding })` when the quotient itself is the target.
Use `quotient(a, b)` inside a larger formula, then `round`, `toScaled`, or
`toMoney` once at the final boundary. `round` and `divide` always require both
scale and rounding. Neither formula parsing nor SQL compilation belongs to this
kernel.

| Policy | Meaning | 2.5 | -2.5 | 3.5 | -3.5 |
| --- | --- | ---: | ---: | ---: | ---: |
| `half-up` | Nearest, ties away from zero (commercial rounding) | 3 | -3 | 4 | -4 |
| `half-even` | Nearest, ties to an even integer | 2 | -2 | 4 | -4 |
| `toward-zero` | Discard the fraction | 2 | -2 | 3 | -3 |

`DecimalRounding` aliases `MoneyRounding`. Negative values use the same rule as
positive values with the sign reversed. Zero has no negative sign.

## Read, store, and display values

| API | Result or requirement |
| --- | --- |
| `fromScaled(bigintOrSafeInteger, scale)` | Stored integer × 10^-scale |
| `fromDecimal(string)` | Canonical decimal, without exponent, grouping, whitespace or `+` |
| `toScaled(value, { scale, rounding? })` | Exact scaled `bigint`; precision loss needs an explicit rule |
| `toSafeScaled(value, { scale, rounding? })` | Same, but returns a safe integer `number` or throws on overflow |
| `toDecimal(value, { scale, rounding? })` | Fixed decimal string with exactly `scale` fraction digits |
| `parse(string, { locale })` | Localized numeric input with strict optional grouping |
| `format(value, { locale, scale, rounding? })` | Exact localized numeric display, without a currency symbol |
| `fromMoney(money)` | Validate and read currency minor units |
| `toMoney(value, { currency, rounding? })` | Use the currency's precision and Money's safe-integer bound |
| `sum(values)` | Exact total; an empty array is zero |
| `compare(a, b)` | `-1`, `0`, or `1` |

Every namespace method also has a named root export, such as
`decimalFromScaled`, `decimalQuotient`, or `decimalToMoney`.

Boundary scales range from 0 to `DECIMAL_MAX_SCALE` (100), matching
`Intl.NumberFormat` fraction precision. `fromDecimal` and `parse` accept at most
100 fraction digits, including trailing zeros. Intermediate numerators and
denominators have no fixed integer limit; available memory limits their size.
Applications remain responsible for bounding user-controlled formula work and
input lengths.

`Decimal` and `bigint` are not JSON-safe. Persist a fixed decimal string, a
scaled integer string plus scale, or a checked `toSafeScaled` result. A safe
scaled result lies between `-Number.MAX_SAFE_INTEGER` and
`Number.MAX_SAFE_INTEGER`; larger values throw instead of losing precision.
For database drivers that support `bigint`, check the database's own integer
range before writing; `toScaled` does not impose a signed 64-bit bound.

`parse` and `format` reuse Money's locale rules and require a supported explicit
locale. Grouping, decimal separators, spaces, and digit scripts must match Intl;
currency symbols are rejected. For example, `"1.234"` means 1234 in `de-DE`
and 1.234 in `en-US`. Formatting uses the runtime's Intl data and preserves
every fraction digit without a floating-point amount conversion.

Converting from Money drops the currency; converting back never performs an
exchange. Keep currency identity in the owning application. For ordinary money
calculations that must reject mixed currencies, use [money](./money.md).

Invalid syntax or value types throw `TypeError`. Invalid scale, denominator,
rounding, unsupported locale or currency, division by zero, implicit precision
loss, and unsafe integer output throw `RangeError`. Catch them at the input or
storage boundary; no partial result is returned.

## Round VAT on the rate subtotal

For EN 16931-style calculations, round each line's net amount to currency
precision, sum net amounts by VAT category and rate, and round VAT on each
rate subtotal. Ten lines of EUR 0.03 at 19% produce EUR 0.06 VAT; summing VAT
rounded on each line would produce EUR 0.10.

```ts
const net = decimal.sum(Array.from({ length: 10 }, () => decimal.fromDecimal("0.03")));
const tax = decimal.divide(
  decimal.multiply(net, decimal.fromDecimal("19")),
  decimal.fromDecimal("100"),
  { scale: 2, rounding: "half-up" },
);
decimal.toMoney(tax, { currency: "EUR" }); // { amount: 6, currency: "EUR" }
```

The kernel supplies arithmetic, not invoice conformance validation. For full
invoice calculation and validation, use [E-Invoices](./einvoice.md). The
[runnable example](../examples/decimal.ts) also checks quantity multiplication
and recovery of an exact third in Bun and a browser-target worker bundle.
