import { type Formula, type ListField, type Field, type Rounding, scaleOf } from "./model";

/** An exact rational. Every formula stays exact until it is rounded once into its target field. */
type Q = { n: bigint; d: bigint };
const q = (n: bigint, d = 1n): Q => (d < 0n ? { n: -n, d: -d } : { n, d });
const pow10 = (k: number) => 10n ** BigInt(k);

export class FormulaError extends Error {}

/** Stored scaled integer -> exact value. */
function stored(value: unknown, field: Field | ListField): Q {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) throw new FormulaError(`${field.name}: expected a scaled integer`);
  return q(BigInt(value), pow10(scaleOf(field)));
}

function parseConst(text: string): Q {
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text);
  if (!m) throw new FormulaError(`bad constant ${text}`);
  const frac = m[3] ?? "";
  return q(BigInt(`${m[1] ?? ""}${m[2] ?? ""}${frac}`), pow10(frac.length));
}

export function evaluate(f: Formula, row: Record<string, unknown>, fields: (Field | ListField)[]): Q {
  if ("ref" in f) {
    const field = fields.find((x) => x.name === f.ref);
    if (!field) throw new FormulaError(`unknown field ${f.ref}`);
    return stored(row[f.ref], field);
  }
  if ("const" in f) return parseConst(f.const);
  const ev = (x: Formula) => evaluate(x, row, fields);
  switch (f.op) {
    case "add":
    case "sub":
      return f.args.map(ev).reduce((a, b) => q(a.n * b.d + (f.op === "add" ? 1n : -1n) * b.n * a.d, a.d * b.d));
    case "mul":
      return f.args.map(ev).reduce((a, b) => q(a.n * b.n, a.d * b.d));
    case "div": {
      const [a, b] = f.args.map(ev) as [Q, Q];
      if (b.n === 0n) throw new FormulaError("division by zero");
      return q(a.n * b.d, a.d * b.n);
    }
    case "min":
    case "max":
      return f.args.map(ev).reduce((a, b) => (a.n * b.d < b.n * a.d === (f.op === "min") ? a : b));
    case "gt":
    case "eq": {
      const [a, b] = f.args.map(ev) as [Q, Q];
      const c = a.n * b.d - b.n * a.d;
      return q(f.op === "gt" ? (c > 0n ? 1n : 0n) : c === 0n ? 1n : 0n);
    }
    case "if":
      return ev(f.cond).n !== 0n ? ev(f.then) : ev(f.else);
  }
}

/** Round once into a target scale with the field's rounding (half-up = half away from zero, like @k2b/stdlib). */
export function roundTo(value: Q, scale: number, rounding: Rounding = "half-up"): number {
  const num = value.n * pow10(scale);
  const den = value.d;
  const neg = num < 0n;
  const a = neg ? -num : num;
  let int = a / den;
  const rem = a % den;
  if (rem !== 0n) {
    const twice = rem * 2n;
    if (rounding === "half-up" ? twice >= den : rounding === "half-even" ? twice > den || (twice === den && int % 2n === 1n) : false)
      int += 1n;
  }
  const out = neg ? -int : int;
  if (out > BigInt(Number.MAX_SAFE_INTEGER) || out < -BigInt(Number.MAX_SAFE_INTEGER))
    throw new FormulaError("value exceeds safe integer range");
  return Number(out);
}

export function compute(field: Field | ListField, row: Record<string, unknown>, fields: (Field | ListField)[]): number {
  if (!("formula" in field) || !field.formula) throw new FormulaError(`${field.name} has no formula`);
  const rounding = "rounding" in field ? field.rounding : undefined;
  return roundTo(evaluate(field.formula, row, fields), scaleOf(field), rounding);
}
