---
title: Exact quantities and money
navTitle: Exact numbers
section: Data
order: 480
description: Compute quantities and money without floating-point amounts and round once at the target field.
tags: [data, stdlib, money, decimal, finance]
updated: 2026-11-30
---

# Exact quantities and money

Use `decimal` from `@k2b/stdlib` for quantities, unit prices, scaled integer
fields, and exact formula intermediates. Use `money` from the same entry for
currency-aware calculations on JSON-safe integer minor units. Both are headless
and work without Cloud services or UI dependencies.

```ts
import { decimal, money } from "@k2b/stdlib";

const quantity = decimal.fromScaled(30000n, 4); // 3.0000
const unitPrice = decimal.parse("0,3333", { locale: "de-DE" });
const lineNet = decimal.multiply(quantity, unitPrice);
const amount = decimal.toMoney(lineNet, { currency: "EUR", rounding: "half-up" });
money.toDecimal(amount); // "1.00"
```

Keep scale and rounding in the target field's settings. The kernel supports
`half-up` (ties away from zero), `half-even` (ties to an even integer), and
`toward-zero`. Negative amounts follow the same signed rule, including credits.

`add`, `subtract`, `multiply`, `quotient`, `sum`, and `compare` stay exact.
`quotient` preserves nonterminating divisions: multiplying an exact third by
three yields exactly one. Use it inside formulas, then round once at the target.
`divide(a, b, { scale, rounding })` instead returns a quotient rounded directly
to the supplied scale. `round` also requires explicit scale and rounding.

`toScaled(value, { scale, rounding? })` returns a `bigint`.
`toSafeScaled` returns a safe integer number and throws on overflow.
`toDecimal` returns a fixed decimal string. These exports reject precision loss
unless a rounding policy is supplied. `toMoney` uses the chosen currency's
precision and safe-integer bound; it never performs currency conversion.

Boundary scales and parsed fraction lengths range from zero to
`DECIMAL_MAX_SCALE` (100), matching Intl's fraction precision. Intermediate
bigint arithmetic has no fixed integer bound. The application must bound
user-controlled formula work and enforce its database's integer range.

`Decimal` contains bigint numerator and denominator values and cannot be
serialized directly as JSON. Store decimal strings, scaled integer strings with
scale, or checked safe integers. Parse and format with an explicit request
locale; the helpers reuse Money's strict grouping and digit rules.

For EN 16931-style VAT, round line net amounts, sum net by category and rate,
then round tax on each rate subtotal. Ten EUR 0.03 lines at 19% give EUR 0.06
VAT; summing independently rounded line tax gives EUR 0.10. Use the stdlib
E-Invoice API for complete invoice calculation and validation.

The package guides cover the full
[decimal API](https://github.com/k2b-dev/cloud/blob/main/packages/stdlib/docs/decimal.md)
and [Money API](https://github.com/k2b-dev/cloud/blob/main/packages/stdlib/docs/money.md).
