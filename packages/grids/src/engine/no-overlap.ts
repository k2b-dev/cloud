import { conditionRefs, conditionSql } from "./formula";
import type { Table, TableRules } from "./model";

type NoOverlapRule = NonNullable<TableRules["noOverlap"]>[number];
const q = (name: string) => `"${name.replaceAll('"', '""')}"`;
const col = (row: string, name: string) => `${row ? `${row}.` : ""}${q(name)}`;
const applies = (table: Table, rule: NoOverlapRule, row: string) =>
  rule.when ? conditionSql(rule.when, table.fields, (name) => col(row, name)) : "1";
const timed = (table: Table, rule: NoOverlapRule) => {
  const field = table.fields.find((field) => field.name === rule.start);
  return field?.type === "date" && !!field.time;
};
export const noOverlapCode = (rule: NoOverlapRule) =>
  `overlap:rule_${rule.name}:fields_${rule.reference}:fields_${rule.start}:fields_${rule.end}`;

/** Existing matching intervals cannot overlap: the latest preceding start is the only possible conflict. */
export function overlapViolation(table: Table, rule: NoOverlapRule, row: string): string {
  const time = timed(table, rule);
  const previous = `SELECT o.${q(rule.end)} FROM ${q(table.name)} o WHERE o.${q(rule.start)} IS NOT NULL AND o.${q(rule.end)} IS NOT NULL AND ${applies(table, rule, "o")} AND o.${q(rule.reference)} = ${col(row, rule.reference)} AND o.${q(rule.start)} ${time ? "<" : "<="} ${col(row, rule.end)} AND o.id IS NOT ${row}.id ORDER BY o.${q(rule.start)} DESC, o.${q(rule.end)} DESC LIMIT 1`;
  return `${applies(table, rule, row)} AND (${col(row, rule.start)} ${time ? ">=" : ">"} ${col(row, rule.end)} OR (${previous}) ${time ? ">" : ">="} ${col(row, rule.start)})`;
}

/** One ordered pass, including arbitrary invalid imported rows. A running maximum also catches nested intervals. */
export function overlapInvalidIds(table: Table, rule: NoOverlapRule): string {
  const time = timed(table, rule);
  const order = `PARTITION BY ${q(rule.reference)} ORDER BY ${q(rule.start)}, ${q(rule.end)}, id`;
  return `SELECT id FROM (SELECT id, ${q(rule.reference)} AS resource, ${q(rule.start)} AS start, ${q(rule.end)} AS finish, max(${q(rule.end)}) OVER (${order} ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS previous_end, lead(${q(rule.start)}) OVER (${order}) AS next_start FROM ${q(table.name)} WHERE ${applies(table, rule, "")} AND ${q(rule.start)} IS NOT NULL AND ${q(rule.end)} IS NOT NULL AND ${q(rule.start)} ${time ? "<" : "<="} ${q(rule.end)}) WHERE resource IS NOT NULL AND (previous_end ${time ? ">" : ">="} start OR next_start ${time ? "<" : "<="} finish) UNION ALL SELECT id FROM ${q(table.name)} WHERE ${applies(table, rule, "")} AND ${q(rule.start)} ${time ? ">=" : ">"} ${q(rule.end)}`;
}

export const noOverlapIndexes = (table: Table): string[] =>
  (table.rules.noOverlap ?? []).map(
    (rule) =>
      `CREATE INDEX ${q(`grids_overlap_index_${table.name}_${rule.name}`)} ON ${q(table.name)} (${q(rule.reference)}, ${q(rule.start)}, ${q(rule.end)}) WHERE ${q(rule.start)} IS NOT NULL AND ${q(rule.end)} IS NOT NULL${rule.when ? ` AND ${applies(table, rule, "")}` : ""}`,
  );

/** Flat trigger bodies bound schema-change statements and expression depth independently of the rule count. */
export function noOverlapTriggers(table: Table): { name: string; sql: string }[] {
  const rules = table.rules.noOverlap ?? [];
  if (!rules.length) return [];
  const fields = [
    ...new Set(rules.flatMap((rule) => [rule.reference, rule.start, rule.end, ...(rule.when ? conditionRefs(rule.when) : [])])),
  ];
  return ["INSERT", "UPDATE"].map((operation) => {
    const name = `grids_overlap_trigger_${table.name}_${operation.toLowerCase()}`;
    const body = rules
      .map((rule) => `SELECT RAISE(ABORT, 'grids:${noOverlapCode(rule)}') WHERE ${overlapViolation(table, rule, "NEW")};`)
      .join(" ");
    return {
      name,
      sql: `CREATE TRIGGER ${q(name)} BEFORE ${operation}${operation === "UPDATE" ? ` OF ${fields.map(q).join(", ")}` : ""} ON ${q(table.name)} BEGIN ${body} END`,
    };
  });
}
