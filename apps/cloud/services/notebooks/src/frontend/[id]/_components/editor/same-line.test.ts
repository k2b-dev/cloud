import { expect, test } from "bun:test";
import { sameLine } from "./same-line";

const orders = ["| Item | State |", "| --- | --- |", "| Chair | #open |", "| Desk | #open |", "| Lamp | #open |", "| Shelf | #open |"];
const twins = ["| Item | State |", "| --- | --- |", "| Lamp | #open |", "| Lamp | #open |", "| Lamp | #open |", ""];
const weeks = ["# Monday", "- [ ] Milk", "- [ ] Bread", "# Tuesday", "- [ ] Milk", "- [ ] Eggs"];
const without = (lines: string[], index: number) => lines.toSpliced(index, 1);
const withLine = (lines: string[], index: number, line: string) => lines.toSpliced(index, 0, line);

test.each<[string, string[], number, string[], number | null]>([
  ["nothing changed", twins, 4, twins, 4],
  ["a row above it", orders, 5, withLine(orders, 2, "| Sofa | #open |"), 6],
  ["a row above it is gone", orders, 5, without(orders, 2), 4],
  [
    "a longer row lines the table up anew",
    orders,
    5,
    withLine(orders, 2, "| Wardrobe | #open |").map((row) => row.replace(" |", "    |")),
    6,
  ],
  ["the row itself is gone", orders, 5, without(orders, 4), null],
  ["the row itself says something else", orders, 5, orders.with(4, "| Lamp | #done |"), null],
  ["its own row is there twice by now", orders, 5, [...orders, "| Lamp | #open |"], null],
  ["one of three equal rows is gone", twins, 4, without(twins, 2), null],
  ["there is one more equal row", twins, 4, withLine(twins, 2, "| Lamp | #open |"), null],
  ["another row above three equal ones", twins, 4, withLine(twins, 2, "| Sofa | #open |"), 5],
  ["the same task on two days, a line at the top", weeks, 5, ["Note", ...weeks], 6],
  ["the same task on two days, one above the second is new", weeks, 5, withLine(weeks, 4, "- [ ] Tea"), 6],
  ["the same task on two days, the first is gone", weeks, 5, without(weeks, 1), 4],
  ["the same task on two days, the pressed one is gone", weeks, 5, without(weeks, 4), null],
  ["the same task on two days, the second day is gone", weeks, 5, weeks.slice(0, 3), null],
  ["an empty line", twins, 6, ["", ...twins], null],
])("%s", (_name, before, line, after, place) => {
  expect(sameLine(before.join("\n"), after.join("\n"), line)).toBe(place);
});
