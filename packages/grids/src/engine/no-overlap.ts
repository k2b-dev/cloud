import type { Table, TableRules } from "./model";

type NoOverlapRule = NonNullable<TableRules["noOverlap"]>[number];
const q = (name: string) => `"${name.replaceAll('"', '""')}"`;
export const noOverlapCode = (rule: NoOverlapRule) =>
  `overlap:rule_${rule.name}:fields_${rule.reference}:fields_${rule.start}:fields_${rule.end}`;

/** NULL is incomplete input, like a CHECK; declared required fields can refuse it separately. Adjacency is allowed. */
export function overlapViolation(table: Table, rule: NoOverlapRule, row: string): string {
  return `(${row}.${q(rule.start)} >= ${row}.${q(rule.end)} OR EXISTS (SELECT 1 FROM ${q(table.name)} o WHERE o.${q(rule.reference)} = ${row}.${q(rule.reference)} AND o.${q(rule.start)} < ${row}.${q(rule.end)} AND o.${q(rule.end)} > ${row}.${q(rule.start)} AND o.id IS NOT ${row}.id))`;
}

/** Resource equality and the start bound are one indexed range, never a scan across unrelated resources. */
export const noOverlapIndexes = (table: Table): string[] =>
  (table.rules.noOverlap ?? []).map(
    (rule) => `CREATE INDEX ${q(`grids_${table.name}_overlap_${rule.name}`)} ON ${q(table.name)} (${q(rule.reference)}, ${q(rule.start)})`,
  );

/** One indexed trigger pair per rule keeps cross-record SQL out of the ordinary field-validation trigger. */
export const noOverlapTriggers = (table: Table): { name: string; sql: string }[] =>
  (table.rules.noOverlap ?? []).flatMap((rule) =>
    ["INSERT", "UPDATE"].map((operation) => {
      const name = `grids_${table.name}_overlap_${rule.name}_${operation.toLowerCase()}`;
      return {
        name,
        sql: `CREATE TRIGGER ${q(name)} BEFORE ${operation} ON ${q(table.name)} WHEN ${overlapViolation(table, rule, "NEW")} BEGIN SELECT RAISE(ABORT, 'grids:${noOverlapCode(rule)}'); END`,
      };
    }),
  );
