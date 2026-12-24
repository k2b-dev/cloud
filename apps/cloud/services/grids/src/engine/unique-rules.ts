import { conditionRefs, conditionSql } from "./formula";
import type { Table, TableRules } from "./model";

type UniqueRule = NonNullable<TableRules["unique"]>[number];
const q = (name: string) => `"${name.replaceAll('"', '""')}"`;
const lit = (text: string) => `'${text.replaceAll("'", "''")}'`;
const col = (row: string, name: string) => `${row ? `${row}.` : ""}${q(name)}`;
const applies = (table: Table, rule: UniqueRule, row: string) =>
  rule.when ? conditionSql(rule.when, table.fields, (name) => col(row, name)) : "1";

export const uniqueRuleIndexes = (table: Table): string[] =>
  (table.rules.unique ?? []).map(
    (rule) =>
      `CREATE UNIQUE INDEX ${q(`grids_unique_index_${table.name}_${rule.name}`)} ON ${q(table.name)} (${rule.fields.map(q).join(", ")})${rule.when ? ` WHERE ${applies(table, rule, "")}` : ""}`,
  );

/** Row-value comparison avoids an AND chain growing with a compound key's width. NULL follows SQLite UNIQUE semantics. */
export function uniqueRuleTriggers(table: Table): { name: string; sql: string }[] {
  const rules = table.rules.unique ?? [];
  if (!rules.length) return [];
  const fields = [...new Set([...rules.flatMap((rule) => [...rule.fields, ...(rule.when ? conditionRefs(rule.when) : [])]), "state"])];
  // Flat statements keep expression depth and schema-change statement count independent of the number of rules.
  return ["INSERT", "UPDATE"].map((op) => {
    const name = `grids_unique_trigger_${table.name}_${op.toLowerCase()}`;
    const body = rules
      .map((rule) => {
        const refusal = lit(`grids:unique:rule_${rule.name}${rule.fields.map((field) => `:fields_${field}`).join("")}`);
        return `SELECT RAISE(ABORT, ${refusal}) WHERE ${uniqueRuleConflict(table, rule, "NEW", op === "UPDATE" ? "OLD.id" : undefined)};`;
      })
      .join(" ");
    return {
      name,
      sql: `CREATE TRIGGER ${q(name)} BEFORE ${op}${op === "UPDATE" ? ` OF ${fields.map(q).join(", ")}` : ""} ON ${q(table.name)} BEGIN ${body} END`,
    };
  });
}

/** Shared with the plan pin: the exact tuple probe used in the write trigger. */
export function uniqueRuleConflict(table: Table, rule: UniqueRule, row: string, exclude?: string): string {
  const tuple = (alias: string) => `(${rule.fields.map((name) => col(alias, name)).join(", ")})`;
  return `${applies(table, rule, row)} AND EXISTS (SELECT 1 FROM ${q(table.name)} o WHERE ${applies(table, rule, "o")} AND ${tuple("o")} = ${tuple(row)}${exclude ? ` AND o.id IS NOT ${exclude}` : ""})`;
}

/** Excess matching rows, excluding tuples with an empty value, as for the existing single-field preview. */
export function uniqueRuleDuplicates(table: Table, rule: UniqueRule): string {
  const keys = rule.fields.map(q).join(", ");
  // Tuple equality with itself excludes NULL without a width-dependent predicate chain.
  return `SELECT coalesce(sum(n - 1), 0) AS n FROM (SELECT count(*) AS n FROM ${q(table.name)} WHERE ${applies(table, rule, "")} AND (${keys}) = (${keys}) GROUP BY ${keys} HAVING count(*) > 1)`;
}
