import { expect, test } from "bun:test";
import { sqlCsvLines } from "./sql-result-csv";

test("CSV keeps duplicate names, quotes both separators and shields formulas in labels and text", () => {
  const columns = ["=x", "name", "name", "text", "raw", "text2"].map((name) => ({ name, type: "String" }));
  const rows = [
    [-3, "  +7", "a;=1", 'a,"b"\r\n', null, { key: "a" }],
    ["\t=1", "-3", "@one", "one", 0, "ä"],
  ];
  expect([...sqlCsvLines({ columns, rows })]).toEqual([
    "'=x,name,name,text,raw,text2",
    '-3,\'  +7,"a;=1","a,""b""\r\n",,"{""key"":""a""}"',
    "'\t=1,'-3,'@one,one,0,ä",
  ]);
});
