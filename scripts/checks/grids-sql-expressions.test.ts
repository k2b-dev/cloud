import { expect, test } from "bun:test";
import { checkGridsSqlExpressions } from "./grids-sql-expressions";

test("the engine guard catches literal, conditional and prefixed linear operator chains", () => {
  for (const source of [
    'const sql = terms.join(" AND ");',
    'const sql = terms.join(" OR ");',
    'const sql = terms.join(" + ");',
    'const sql = terms.join(and ? " AND " : " OR ");',
    'const sql = terms.map(term => `AND ${term}`).join(" ");',
    'const sql = terms.map(term => ` OR ${term}`).join("");',
  ])
    expect(checkGridsSqlExpressions("engine.ts", source)).toHaveLength(1);
});

test("balanced calls, non-operator joins and explicitly bounded arithmetic retain their contract", () => {
  for (const source of [
    "const sql = allSql(terms); const or = either(terms); const sum = sumSql(terms);",
    'const sql = terms.join(", ");',
    'const sql = statements.map(s => `SELECT ${s}`).join(" ");',
    '// terms.join(" AND ") is not executable',
    "const example = 'terms.join(\" AND \")';",
    '// sql-chain-bounded: formula AST has at most 64 nodes; retain arithmetic order.\nreturn terms.join(add ? " + " : " - ");',
  ])
    expect(checkGridsSqlExpressions("engine.ts", source)).toEqual([]);
  expect(checkGridsSqlExpressions("engine.ts", '// sql-chain-bounded:\nreturn terms.join(" AND ");')).toHaveLength(1);
});
