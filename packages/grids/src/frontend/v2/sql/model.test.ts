import { describe, expect, test } from "bun:test";
import { csvOf, offsetOfCaret, offsetOfPlace, withLineFeeds } from "./model";

describe("csvOf", () => {
  test("a text a spreadsheet would read as a formula gets a ' first, in a cell and in a header", () => {
    const csv = csvOf(
      [{ name: "=name" }, { name: "plain" }],
      [
        ["=SUM(A1:A2)", "+1", "-2", "@cmd", "\tlead", "\rlead", "ok"],
        ['=HYPERLINK("x")', "a;b", "  =1+1", "a=b"],
      ],
    );
    const [head, first, second] = csv.split("\r\n");
    expect(head).toBe("'=name,plain");
    expect(first).toBe("'=SUM(A1:A2),'+1,'-2,'@cmd,'\tlead,\"'\rlead\",ok");
    expect(second).toBe('"\'=HYPERLINK(""x"")","a;b",\'  =1+1,a=b');
  });

  test("a number stays a number, also a negative one; NULL is empty and JSON stays JSON", () => {
    expect(csvOf([{ name: "n" }], [[-5], [0], [12.5], [null], [{ a: 1 }]])).toBe('n\r\n-5\r\n0\r\n12.5\r\n\r\n"{""a"":1}"');
  });
});

describe("places in a query", () => {
  test("line ends become line feeds once, so a place counts the same in the editor and on the server", () => {
    const text = withLineFeeds("SELECT nr\r\nFROM rechnungen\rWHERE 1");
    expect(text).toBe("SELECT nr\nFROM rechnungen\nWHERE 1");
    expect(offsetOfPlace(text, 2, 6)).toBe(text.indexOf("rechnungen"));
    expect(offsetOfCaret(text, { line: 3, column: 7 })).toBe(text.indexOf("1"));
  });
});
