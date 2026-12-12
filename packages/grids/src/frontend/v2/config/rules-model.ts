import type { Condition, Formula, Operand } from "../../../engine/model";
import type { Field } from "../model";

/**
 * The rules of a table as the tab "Regeln" shows and edits them. A rule is a condition every record must meet; the
 * tab words any rule as a sentence and edits the common shape itself: one clause, or "Wenn A, dann B" (stored as
 * "nicht A oder B"). A clause is a field, an operator and a value or another field. Rules of another shape (written
 * through the API or Code) keep their sentence and can be removed, not edited here. Plain data, also on the server.
 */

export type ClauseOp = "empty" | "filled" | "eq" | "ne" | "lt" | "lte" | "gt" | "gte";
/** One side of a rule: a field and what it is; `value` a constant as typed (numbers with a point), `other` a field. */
export type Clause = { field: string; op: ClauseOp; value?: string; other?: string };
export type RuleDraft = { when?: Clause; then: Clause; message: string };

/** The words a sentence is made of, from the tab's catalog. */
export type RuleWords = {
  empty: string;
  filled: string;
  is: string;
  isNot: string;
  and: string;
  or: string;
  not: string;
  draft: string;
  when: string;
  then: string;
  locale: string;
};

const COMPARE = new Set(["eq", "ne", "lt", "lte", "gt", "gte"]);
const SYMBOL: Record<string, string> = { lt: "<", lte: "≤", gt: ">", gte: "≥" };

/** Fields a rule can name: one value per record that compares. */
export const ruleFields = (fields: readonly Field[]) =>
  fields.filter((field) =>
    ["text", "select", "integer", "decimal", "money", "date", "boolean", "sequence", "formula", "sum", "reference"].includes(field.type),
  );
/** Fields whose value is a number: their constants are decimal numbers, their order is the numbers' order. */
export const numberField = (field: Field | undefined) =>
  field !== undefined && ["integer", "decimal", "money", "formula", "sum"].includes(field.type);
/** The operators a field offers: order only for numbers and days; a reference or a yes/no is set or not, or is. */
export const opsOf = (field: Field | undefined): ClauseOp[] =>
  field === undefined
    ? []
    : field.type === "reference"
      ? ["empty", "filled"]
      : numberField(field) || field.type === "date"
        ? ["empty", "filled", "eq", "ne", "lt", "lte", "gt", "gte"]
        : ["empty", "filled", "eq", "ne"];

const label = (fields: readonly Field[], name: string) => fields.find((field) => field.id === name)?.name ?? name;

/** A number of a rule as a person reads it: "12,5" in German. */
const numberText = (value: string, locale: string) => {
  const [whole = "0", part] = value.replace(/^-/, "").split(".");
  const grouped = BigInt(whole).toLocaleString(locale);
  const decimal = (1.5).toLocaleString(locale).charAt(1);
  return `${value.startsWith("-") ? "−" : ""}${grouped}${part ? `${decimal}${part}` : ""}`;
};

const formulaText = (formula: Formula, fields: readonly Field[], words: RuleWords, nested = false): string => {
  if ("ref" in formula) return label(fields, formula.ref);
  if ("const" in formula) return numberText(formula.const, words.locale);
  if (formula.op === "if")
    return `${words.when} ${formulaText(formula.cond, fields, words)}, ${formulaText(formula.then, fields, words)}, ${formulaText(formula.else, fields, words)}`;
  if (formula.op === "min" || formula.op === "max")
    return `${formula.op}(${formula.args.map((arg) => formulaText(arg, fields, words)).join(", ")})`;
  const sign = { add: " + ", sub: " − ", mul: " × ", div: " ÷ ", gt: " > ", eq: " = " }[formula.op];
  const text = formula.args.map((arg) => formulaText(arg, fields, words, true)).join(sign);
  return nested ? `(${text})` : text;
};

const operandText = (operand: Operand, fields: readonly Field[], words: RuleWords) =>
  "text" in operand ? `„${operand.text}“` : formulaText(operand, fields, words);

/** Any rule as a sentence: "Brutto ist leer oder Brutto = Netto + USt", "Wenn Bestellnummer ist leer, dann …". */
export const sentence = (condition: Condition, fields: readonly Field[], words: RuleWords): string => {
  const shape = draftOf(condition);
  if (shape?.when) return `${words.when} ${clauseText(shape.when, fields, words)}, ${words.then} ${clauseText(shape.then, fields, words)}`;
  return conditionText(condition, fields, words, false);
};

const conditionText = (condition: Condition, fields: readonly Field[], words: RuleWords, nested: boolean): string => {
  switch (condition.op) {
    case "and":
    case "or": {
      const text = condition.args
        .map((arg) => conditionText(arg, fields, words, true))
        .join(` ${condition.op === "and" ? words.and : words.or} `);
      return nested && condition.args.length > 1 ? `(${text})` : text;
    }
    case "not":
      if (condition.arg.op === "empty") return `${label(fields, condition.arg.ref)} ${words.filled}`;
      return `${words.not} (${conditionText(condition.arg, fields, words, false)})`;
    case "empty":
      return `${label(fields, condition.ref)} ${words.empty}`;
    case "draft":
      return words.draft;
    default: {
      const [left, right] = condition.args;
      // numbers compare with signs ("Brutto = Netto + USt"), texts and choices in words ("Kunde ist nicht …")
      const numeric = [left, right].some(
        (side) => "const" in side || "op" in side || ("ref" in side && numberField(fields.find((field) => field.id === side.ref))),
      );
      const word =
        condition.op === "eq" ? (numeric ? "=" : words.is) : condition.op === "ne" ? (numeric ? "≠" : words.isNot) : SYMBOL[condition.op];
      return `${operandText(left, fields, words)} ${word} ${operandText(right, fields, words)}`;
    }
  }
};

export const clauseText = (clause: Clause, fields: readonly Field[], words: RuleWords) =>
  conditionText(conditionOf(clause, fields), fields, words, false);

/** A clause as the engine's condition. */
export const conditionOf = (clause: Clause, fields: readonly Field[]): Condition => {
  if (clause.op === "empty") return { op: "empty", ref: clause.field };
  if (clause.op === "filled") return { op: "not", arg: { op: "empty", ref: clause.field } };
  const field = fields.find((entry) => entry.id === clause.field);
  const right: Operand =
    clause.other !== undefined ? { ref: clause.other } : numberField(field) ? { const: clause.value ?? "0" } : { text: clause.value ?? "" };
  return { op: clause.op, args: [{ ref: clause.field }, right] };
};

/** A rule drafted in the tab as the engine stores it: "Wenn A, dann B" is "nicht A oder B". */
export const ruleCondition = (draft: RuleDraft, fields: readonly Field[]): Condition =>
  draft.when
    ? { op: "or", args: [{ op: "not", arg: conditionOf(draft.when, fields) }, conditionOf(draft.then, fields)] }
    : conditionOf(draft.then, fields);

/** A clause of a stored condition, when it has a clause's shape. */
const clauseOf = (condition: Condition): Clause | undefined => {
  if (condition.op === "empty") return { field: condition.ref, op: "empty" };
  if (condition.op === "not" && condition.arg.op === "empty") return { field: condition.arg.ref, op: "filled" };
  if (!COMPARE.has(condition.op) || !("args" in condition)) return undefined;
  const [left, right] = condition.args as [Operand, Operand];
  if (!("ref" in left)) return undefined;
  const op = condition.op as ClauseOp;
  if ("ref" in right) return { field: left.ref, op, other: right.ref };
  if ("const" in right) return { field: left.ref, op, value: right.const };
  if ("text" in right) return { field: left.ref, op, value: right.text };
  return undefined;
};

/** The tab's shape of a stored rule: one clause, or "Wenn A, dann B"; undefined for any other rule. */
export const draftOf = (condition: Condition): Omit<RuleDraft, "message"> | undefined => {
  const single = clauseOf(condition);
  if (single) return { then: single };
  if (condition.op !== "or" || condition.args.length !== 2) return undefined;
  const [first, second] = condition.args as [Condition, Condition];
  if (first.op !== "not") return undefined;
  const when = clauseOf(first.arg);
  const then = clauseOf(second);
  return when && then ? { when, then } : undefined;
};

/** A complete clause: a field, an operator, and for a comparison a value or another field. */
export const complete = (clause: Clause | undefined) =>
  clause !== undefined &&
  clause.field !== "" &&
  (clause.op === "empty" || clause.op === "filled" || clause.other !== undefined || (clause.value ?? "").trim() !== "");

/** As the engine (`engine/schema.ts`): a typed text has at most this many characters. */
export const VALUE_TEXT_MAX = 500;
/** As the engine: a typed number has at most 15 digits before its point and 12 after it. */
const DECIMAL = /^-?\d{1,15}(\.\d{1,12})?$/;
/** What is wrong with a clause's typed value before the base is asked: too long a text, or a number the engine refuses. */
export const valueProblem = (clause: Clause | undefined, fields: readonly Field[]): "valueTooLong" | "valueNumber" | undefined => {
  const value = clause?.value ?? "";
  if (!clause || !COMPARE.has(clause.op) || clause.other !== undefined || value === "") return undefined;
  if (numberField(fields.find((entry) => entry.id === clause.field))) return DECIMAL.test(value) ? undefined : "valueNumber";
  return value.length > VALUE_TEXT_MAX ? "valueTooLong" : undefined;
};

/** A free name for a new rule: `regel_1`, `regel_2`, … (the engine keeps rules by name). */
export const freeRuleName = (taken: readonly string[]) => {
  let n = 1;
  while (taken.includes(`regel_${n}`)) n++;
  return `regel_${n}`;
};
