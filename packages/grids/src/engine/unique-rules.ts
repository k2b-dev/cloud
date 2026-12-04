import { conditionSql } from "./formula";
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
      `CREATE UNIQUE INDEX ${q(`grids_${table.name}_unique_${rule.name}`)} ON ${q(table.name)} (${rule.fields.map(q).join(", ")}) WHERE ${applies(table, rule, "")}`,
  );

/** Row-value comparison avoids an AND chain growing with a compound key's width. NULL follows SQLite UNIQUE semantics. */
export function uniqueRuleTriggers(table: Table): { name: string; sql: string }[] {
  return (table.rules.unique ?? []).flatMap((rule) => {
    const tuple = (row: string) => `(${rule.fields.map((name) => col(row, name)).join(", ")})`;
    const refusal = lit(`grids:unique:rule_${rule.name}${rule.fields.map((name) => `:fields_${name}`).join("")}`);
    return ["INSERT", "UPDATE"].map((op) => {
      const name = `grids_${table.name}_unique_${rule.name}_${op.toLowerCase()}`;
      return {
        name,
        sql: `CREATE TRIGGER ${q(name)} BEFORE ${op} ON ${q(table.name)} WHEN ${applies(table, rule, "NEW")} AND EXISTS (SELECT 1 FROM ${q(table.name)} o WHERE ${applies(table, rule, "o")} AND ${tuple("o")} = ${tuple("NEW")}${op === "UPDATE" ? " AND o.id IS NOT OLD.id" : ""}) BEGIN SELECT RAISE(ABORT, ${refusal}); END`,
      };
    });
  });
}

/** Excess matching rows, excluding tuples with an empty value, as for the existing single-field preview. */
export function uniqueRuleDuplicates(table: Table, rule: UniqueRule): string {
  const keys = rule.fields.map(q).join(", ");
  // Tuple equality with itself excludes NULL without a width-dependent predicate chain.
  return `SELECT coalesce(sum(n - 1), 0) AS n FROM (SELECT count(*) AS n FROM ${q(table.name)} WHERE ${applies(table, rule, "")} AND (${keys}) = (${keys}) GROUP BY ${keys} HAVING count(*) > 1)`;
}
