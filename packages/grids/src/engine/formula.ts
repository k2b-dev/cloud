import { type Condition, type Field, type Formula, type ListField, type Rounding, scaleOf } from "./model";
import { allSql, either } from "./schema-sql";

/** Typed tree walks: text literals that resemble JSON references are never field dependencies. */
export function formulaRefs(f: Formula, out: string[] = []): string[] {
  if ("ref" in f) out.push(f.ref);
  else if ("op" in f) {
    if (f.op === "if") for (const x of [f.cond, f.then, f.else]) formulaRefs(x, out);
    else for (const x of f.args) formulaRefs(x, out);
  }
  return out;
}

export function conditionRefs(c: Condition): string[] {
  switch (c.op) {
    case "draft":
      return ["state"];
    case "empty":
      return [c.ref];
    case "not":
      return conditionRefs(c.arg);
    case "and":
    case "or":
      return c.args.flatMap(conditionRefs);
    default:
      return c.args.flatMap((operand) => ("text" in operand ? [] : formulaRefs(operand)));
  }
}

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

// ---------- Compile to SQLite: the same formula as an exact integer expression ----------

/** value = n / d, where n is an integer SQL expression and d a positive constant. */
type SqlQ = { n: string; d: bigint };
const gcd = (a: bigint, b: bigint): bigint => (b === 0n ? a : gcd(b, a % b));
const lcm = (a: bigint, b: bigint): bigint => (a / gcd(a, b)) * b;

/**
 * Compile a formula to integer SQL. refs resolve a field name to its stored
 * scaled-integer SQL (a column, or json_extract over a list row). Returns null
 * for parts SQL cannot express exactly (division by a field, min/max/if); those
 * formulas are then computed and checked only by Grids.
 */
export function compileSql(f: Formula, fields: (Field | ListField)[], ref: (name: string) => string): SqlQ | null {
  if ("ref" in f) {
    const field = fields.find((x) => x.name === f.ref);
    return field ? { n: ref(f.ref), d: pow10(scaleOf(field)) } : null;
  }
  if ("const" in f) {
    const v = parseConst(f.const);
    return { n: String(v.n), d: v.d };
  }
  const parts = ("args" in f ? f.args : []).map((x) => compileSql(x, fields, ref));
  if (parts.some((p) => p === null)) return null;
  const ps = parts as SqlQ[];
  switch (f.op) {
    case "add":
    case "sub": {
      // A division by a constant leaves a denominator that is not a power of ten, so align on the least common multiple.
      const d = ps.reduce((m, p) => lcm(m, p.d), 1n);
      const terms = ps.map((p) => (d === p.d ? `(${p.n})` : `(${p.n}) * ${d / p.d}`));
      // sql-chain-bounded: formula ASTs have at most 64 nodes and 32 operands per operator; preserve arithmetic order.
      return { n: terms.join(f.op === "add" ? " + " : " - "), d };
    }
    case "mul":
      return { n: ps.map((p) => `(${p.n})`).join(" * "), d: ps.reduce((m, p) => m * p.d, 1n) };
    case "div": {
      const [a, b] = ps as [SqlQ, SqlQ];
      if (!/^-?\d+$/.test(b.n) || BigInt(b.n) === 0n) return null; // only constant divisors
      const bn = BigInt(b.n);
      const sign = bn < 0n ? "-" : "";
      return { n: `${sign}(${a.n}) * ${b.d}`, d: a.d * (bn < 0n ? -bn : bn) };
    }
    default:
      return null;
  }
}

/**
 * Round an exact SqlQ into a target scale, in integers only. An int64 overflow
 * makes SQLite switch to REAL; the typeof guard turns that into NULL, so the
 * stored value no longer matches and the write is refused instead of corrupted.
 */
export function roundSql(c: SqlQ, scale: number, rounding: Rounding = "half-up"): string | null {
  const g = gcd(pow10(scale), c.d);
  const mul = pow10(scale) / g;
  const D = c.d / g;
  const N = mul === 1n ? `(${c.n})` : `((${c.n}) * ${mul})`;
  let body: string;
  if (D === 1n) body = N;
  else if (rounding === "toward-zero") body = `(${N} / ${D})`;
  else if (rounding === "half-up")
    body =
      D % 2n === 0n
        ? `(CASE WHEN ${N} >= 0 THEN (${N} + ${D / 2n}) / ${D} ELSE -((-${N} + ${D / 2n}) / ${D}) END)`
        : `(CASE WHEN ${N} >= 0 THEN (2 * ${N} + ${D}) / ${2n * D} ELSE -((-2 * ${N} + ${D}) / ${2n * D}) END)`;
  else return null;
  return `(CASE WHEN typeof(${N}) = 'integer' THEN ${body} END)`;
}

/** SQL for a formula field, or null when only Grids can evaluate it. */
export function formulaSql(field: Field | ListField, fields: (Field | ListField)[], ref: (name: string) => string): string | null {
  if (!("formula" in field) || !field.formula) return null;
  const c = compileSql(field.formula, fields, ref);
  return c && roundSql(c, scaleOf(field), "rounding" in field ? field.rounding : undefined);
}

const numeric = (f: Field | ListField) => ["integer", "decimal", "money", "sum", "refsum"].includes(f.type);
const comparators = { eq: "=", ne: "<>", lt: "<", lte: "<=", gt: ">", gte: ">=" } as const;

/**
 * SQL for a table rule. Rules are stored as a condition tree, never as SQL, so an
 * imported base cannot bring its own SQL: Grids writes every CHECK itself from
 * quoted field names, escaped literals and a fixed set of operators. An unknown
 * field or a comparison SQL cannot express exactly is refused with FormulaError.
 * As in SQL, a comparison with an empty field does not fail the rule.
 */
export function conditionSql(c: Condition, fields: Field[], ref: (name: string) => string): string {
  const terms: string[] = [];
  const body = conditionBody(c, fields, ref, terms);
  if (!terms.length) return body;
  // One guard for the whole rule: every compared number is empty or an exact integer. An int64
  // overflow turns into REAL; the guard is then false, so the rule fails whatever NOT or OR say.
  const guard = allSql([...new Set(terms)].map((t) => `(${t} IS NULL OR typeof(${t}) = 'integer')`));
  return `(${guard} AND ${body})`;
}

function conditionBody(c: Condition, fields: Field[], ref: (name: string) => string, terms: string[]): string {
  const field = (name: string) => {
    const f = fields.find((x) => x.name === name);
    if (!f) throw new FormulaError(`unknown field ${name}`);
    return f;
  };
  switch (c.op) {
    case "and":
    case "or":
      if (!c.args.length) throw new FormulaError(`${c.op} needs conditions`);
      return (c.op === "and" ? allSql : either)(c.args.map((x) => conditionBody(x, fields, ref, terms)));
    case "not":
      return `(NOT ${conditionBody(c.arg, fields, ref, terms)})`;
    case "empty":
      return `(${ref(field(c.ref).name)} IS NULL)`;
    case "draft":
      return `(${ref("state")} = 'draft')`;
    default: {
      const [a, b] = c.args;
      const op = comparators[c.op];
      // Text, date and choice fields compare as stored (ISO dates sort as text).
      if ("text" in a || "text" in b || ("ref" in a && !numeric(field(a.ref))) || ("ref" in b && !numeric(field(b.ref)))) {
        const side = (x: (typeof c.args)[number]) => {
          if ("text" in x) return `'${x.text.replace(/'/g, "''")}'`;
          if ("ref" in x && !numeric(field(x.ref))) return ref(x.ref);
          throw new FormulaError("a text comparison needs a field or text on both sides");
        };
        return `(${side(a)} ${op} ${side(b)})`;
      }
      const left = compileSql(a as Formula, fields, ref);
      const right = compileSql(b as Formula, fields, ref);
      if (!left || !right) throw new FormulaError("this comparison cannot be checked by the database");
      const d = lcm(left.d, right.d);
      const scaled = (x: SqlQ) => (x.d === d ? `(${x.n})` : `(${x.n}) * ${d / x.d}`);
      const [l, r] = [scaled(left), scaled(right)];
      terms.push(l, r);
      return `(${l} ${op} ${r})`;
    }
  }
}
