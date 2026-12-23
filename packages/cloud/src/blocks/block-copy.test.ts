import { expect, test } from "bun:test";
import { tableCsv } from "./block-copy";

test("CSV keeps localized amounts intact and escapes formulas in labels and values", async () => {
  const csv = tableCsv({
    columns: ["=SUM(A1)", "Change"],
    rows: [
      [" @name", -12],
      ["+cmd", "+5.25"],
      ["other, team", "-1.234,56"],
      ["-1+2", "-12 %"],
      ["\tfoo", "-3,50 €"],
    ],
    footer: ["Total", "-"],
  });
  expect(await csv.text()).toBe(
    `'=SUM(A1),Change\r\n' @name,-12\r\n'+cmd,+5.25\r\n"other, team","-1.234,56"\r\n'-1+2,-12 %\r\n'\tfoo,"-3,50 €"\r\nTotal,-`,
  );
});
