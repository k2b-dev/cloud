import type { Formula } from "../engine/model";

/**
 * Formulas in the words a person reads in the field editor ("Brutto − Bezahlt", "Menge × Einzelpreis") and the
 * engine's formula tree, which names fields by identifier. Names are the fields' labels; numbers are written the
 * German way ("0,19"). Besides + − × ÷ and brackets there are `min(…; …)`, `max(…; …)` and
 * `wenn(Bedingung; dann; sonst)` with `>` or `=` in the condition: exactly what the engine computes.
 */

export class FormulaWordsError extends Error {
  constructor(
    readonly code: "expression" | "name",
    message: string,
  ) {
    super(message);
  }
}

type Token =
  | { kind: "num"; value: string }
  | { kind: "ref"; name: string }
  | { kind: "fn"; name: "min" | "max" | "if" }
  | { kind: "op"; value: "+" | "-" | "*" | "/" | ">" | "=" | "(" | ")" | ";" };

const OPS: Record<string, Extract<Token, { kind: "op" }>["value"]> = {
  "+": "+",
  "-": "-",
  "−": "-",
  "–": "-",
  "*": "*",
  "×": "*",
  "·": "*",
  "/": "/",
  "÷": "/",
  ">": ">",
  "=": "=",
  "(": "(",
  ")": ")",
  ";": ";",
};
const FUNCTIONS: [string, "min" | "max" | "if"][] = [
  ["wenn", "if"],
  ["min", "min"],
  ["max", "max"],
];
const letter = /[\p{L}\p{N}_]/u;

/** Splits words into tokens; a name is the longest label that stands at this place as a whole word. */
function tokens(text: string, labels: Map<string, string>): Token[] {
  const byLength = [...labels.keys()].sort((a, b) => b.length - a.length);
  const out: Token[] = [];
  let i = 0;
  const wholeAt = (word: string, at: number, folded: boolean) => {
    const part = text.slice(at, at + word.length);
    if (folded ? part.toLocaleLowerCase("de") !== word.toLocaleLowerCase("de") : part !== word) return false;
    const after = text[at + word.length];
    return after === undefined || !letter.test(after) || !letter.test(word[word.length - 1] ?? "");
  };
  while (i < text.length) {
    const char = text[i]!;
    if (/\s/.test(char)) {
      i++;
      continue;
    }
    const name = byLength.find((label) => wholeAt(label, i, false)) ?? byLength.find((label) => wholeAt(label, i, true));
    if (name) {
      out.push({ kind: "ref", name: labels.get(name)! });
      i += name.length;
      continue;
    }
    const number = /^\d+(?:,\d+)?/.exec(text.slice(i));
    if (number && !(i > 0 && letter.test(text[i - 1]!))) {
      out.push({ kind: "num", value: number[0].replace(",", ".") });
      i += number[0].length;
      continue;
    }
    const fn = FUNCTIONS.find(([word]) => wholeAt(word, i, true) && /^\s*\(/.test(text.slice(i + word.length)));
    if (fn) {
      out.push({ kind: "fn", name: fn[1] });
      i += fn[0].length;
      continue;
    }
    const op = OPS[char];
    if (op) {
      out.push({ kind: "op", value: op });
      i++;
      continue;
    }
    const rest = /^[\p{L}\p{N}_.\-]+/u.exec(text.slice(i))?.[0] ?? char;
    throw new FormulaWordsError("name", `„${rest}“ ist kein Feld`);
  }
  return out;
}

/** The formula tree of `text`; `labels` maps each label a formula may name to its field identifier. */
export function parseFormulaWords(text: string, labels: Map<string, string>): Formula {
  const list = tokens(text, labels);
  if (list.length === 0) throw new FormulaWordsError("expression", "Die Formel ist leer");
  let at = 0;
  const peek = () => list[at];
  const isOp = (value: string) => {
    const token = peek();
    return token?.kind === "op" && token.value === value;
  };
  const expect = (value: string) => {
    if (!isOp(value)) throw new FormulaWordsError("expression", `„${value}“ fehlt`);
    at++;
  };
  /** Same operators in a row become one node: a + b + c is add(a, b, c). */
  const join = (op: "add" | "sub" | "mul", left: Formula, right: Formula): Formula =>
    "op" in left && left.op === op ? { op, args: [...left.args, right] } : { op, args: [left, right] };

  const primary = (): Formula => {
    const token = peek();
    if (!token) throw new FormulaWordsError("expression", "Die Formel endet zu früh");
    at++;
    if (token.kind === "num") return { const: token.value };
    if (token.kind === "ref") return { ref: token.name };
    if (token.kind === "fn") {
      expect("(");
      if (token.name === "if") {
        const cond = comparison();
        expect(";");
        const then = sum();
        expect(";");
        const otherwise = sum();
        expect(")");
        return { op: "if", cond, then, else: otherwise };
      }
      const args = [sum()];
      while (isOp(";")) {
        at++;
        args.push(sum());
      }
      expect(")");
      return { op: token.name, args };
    }
    if (token.value === "(") {
      const inner = sum();
      expect(")");
      return inner;
    }
    if (token.value === "-") return { op: "sub", args: [{ const: "0" }, primary()] };
    throw new FormulaWordsError("expression", `„${token.value}“ steht an falscher Stelle`);
  };
  const product = (): Formula => {
    let left = primary();
    while (isOp("*") || isOp("/")) {
      const op = (peek() as { value: string }).value;
      at++;
      const right = primary();
      left = op === "*" ? join("mul", left, right) : { op: "div", args: [left, right] };
    }
    return left;
  };
  const sum = (): Formula => {
    let left = product();
    while (isOp("+") || isOp("-")) {
      const op = (peek() as { value: string }).value === "+" ? "add" : "sub";
      at++;
      left = join(op, left, product());
    }
    return left;
  };
  const comparison = (): Formula => {
    const left = sum();
    if (!isOp(">") && !isOp("=")) throw new FormulaWordsError("expression", "Die Bedingung braucht > oder =");
    const op = isOp(">") ? "gt" : "eq";
    at++;
    return { op, args: [left, sum()] };
  };
  const formula = sum();
  if (at < list.length) {
    const token = list[at]!;
    throw new FormulaWordsError("expression", `„${token.kind === "op" ? token.value : "…"}“ steht an falscher Stelle`);
  }
  return formula;
}

const SIGNS = { add: " + ", sub: " − ", mul: " × " } as const;
const LEVEL = { add: 1, sub: 1, mul: 2, div: 2 } as const;

/** The words of a formula tree; `labels` maps field identifiers to labels. Parsing the words gives the tree back. */
export function formulaWords(formula: Formula, labels: Map<string, string>): string {
  const words = (node: Formula, parent: number, right: boolean): string => {
    if ("ref" in node) return labels.get(node.ref) ?? node.ref;
    if ("const" in node) return node.const.replace(".", ",");
    switch (node.op) {
      case "if":
        return `wenn(${words(node.cond, 0, false)}; ${words(node.then, 0, false)}; ${words(node.else, 0, false)})`;
      case "gt":
      case "eq":
        return `${words(node.args[0], 1, false)} ${node.op === "gt" ? ">" : "="} ${words(node.args[1], 1, false)}`;
      case "min":
      case "max":
        return `${node.op}(${node.args.map((x) => words(x, 0, false)).join("; ")})`;
      default: {
        const [first, second] = node.args;
        if (node.op === "sub" && node.args.length === 2 && first && "const" in first && first.const === "0" && second)
          return `−${words(second, 3, true)}`;
        const level = LEVEL[node.op];
        const sign = node.op === "div" ? " ÷ " : SIGNS[node.op];
        const text = node.args.map((x, i) => words(x, level, i > 0)).join(sign);
        // A bracket where the order would otherwise read differently: a − (b + c), a ÷ (b × c), (a + b) × c.
        return level < parent || (right && level === parent && parent > 0) ? `(${text})` : text;
      }
    }
  };
  return words(formula, 0, false);
}
