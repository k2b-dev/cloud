import { expect, test } from "bun:test";
import { Text } from "@codemirror/state";
import { followPressed } from "./pressed-line";

/** The pressed place, or the ends of the selected text, are written as `^`. The answer is the text with its own `^`, or `null`. */
const follow = (first: string, after: string, shown = Number.POSITIVE_INFINITY) => {
  const [head, inside, tail] = first.split("^") as [string, string, string?];
  const text = head + inside + (tail ?? "");
  const [from, to] = [head.length, head.length + inside.length];
  const selected = tail === undefined ? undefined : { from, to, text: inside };
  const doc = Text.of(after.split("\n"));
  const place = followPressed(Text.of(text.split("\n")), doc, shown)({ pos: from, cell: false, selected }, 0);
  if (place.gone) return null;
  if (!selected) return `${after.slice(0, place.pos)}^${after.slice(place.pos)}`;
  if (!place.selected) return "nothing selected";
  expect(place.selected.text).toBe(after.slice(place.selected.from, place.selected.to));
  return `${after.slice(0, place.selected.from)}^${place.selected.text}^${after.slice(place.selected.to)}`;
};

test.each<[what: string, first: string, after: string, expected: string | null]>([
  ["nothing changed, and the line is there twice", "Milk\n^Milk", "Milk\nMilk", "Milk\n^Milk"],
  ["nothing changed, and the line is empty", "Milk\n^\n\nTea", "Milk\n\n\nTea", "Milk\n^\n\nTea"],
  ["a line above it", "Milk\nT^ea", "New\nMilk\nTea", "New\nMilk\nT^ea"],
  ["the line moved", "T^ea\nMilk\nBread", "Milk\nBread\nTea", "Milk\nBread\nT^ea"],
  ["the line is gone, and a similar one got a word", "Rent hall ^May\nRent hall June", "Rent hall June paid", null],
  ["it got a word", "Rent ^May", "Rent May paid", null],
  ["another amount", "Rent ^800", "Rent 820", null],
  ["a tick", "- [ ] R^ent", "- [x] Rent", null],
  ["there is a second one now", "R^ent\nMilk", "Rent\nMilk\nRent", null],
  ["there were two, and one is gone", "R^ent\nMilk\nRent", "Milk\nRent", null],
  ["two lines that differ in blanks only, and one is gone", "Rent ^May\nRent  May", "Rent  May", null],
  ["an empty line in a changed note", "Milk\n^\nTea", "Milk\n\nTea\nBread", null],
  ["more blanks between two words", "Rent ^May 2026", "Rent   May  2026", "Rent   ^May  2026"],
  ["more blanks before the place, behind a word", "Rent^ May", "Rent    May", "Rent^    May"],
  ["blanks at the end", "Rent May^", "Rent May  ", "Rent May^  "],
  ["a tab in place of a blank", "Rent ^May", "Rent\tMay", "Rent\t^May"],
  ["a blank within a word or an amount", "Rent 10^0", "Rent 10 0", null],
  ["one step further in", "- Milk\n- T^ea", "- Milk\n    - Tea", null],
  ["one step further out", "- Milk\n    - T^ea", "- Milk\n- Tea", null],
  ["a tab for the blanks of the indent", "- Milk\n    - T^ea", "- Milk\n\t- Tea", null],
  ["into a quote", "T^ea", "> Tea", null],
  ["the columns lined up anew", "| Rent ^May | 800 |", "| Rent May        | 800    |", "| Rent ^May        | 800    |"],
  ["the end of a cell", "| Rent May^ | 800 |", "| Rent May        | 800    |", "| Rent May^        | 800    |"],
  ["no blanks beside the bars", "| Rent May | ^800 |", "|Rent May|800|", "|Rent May|^800|"],
  ["a cell that is empty", "| Rent | ^ |", "| Rent     |      |", "| Rent     | ^     |"],
  [
    "two rows changed places, and a longer one came",
    "| A ^1 | 8 |\n| B 1 | 8 |",
    "| B 1  | 8 |\n| A 1  | 8 |\n| Long | 8 |",
    "| B 1  | 8 |\n| A ^1  | 8 |\n| Long | 8 |",
  ],
  ["a column more", "| Rent ^May | 800 |", "| Rent May | 800 | 7 |", null],
  ["emoji and combined letters", "a 👩‍👧 cafe\u0301 ^x", "a  👩‍👧  cafe\u0301   x", "a  👩‍👧  cafe\u0301   ^x"],
  ["a selected word, and a line above", "Milk\nRent ^May^ 2026", "New\nMilk\nRent May 2026", "New\nMilk\nRent ^May^ 2026"],
  ["a selected word in a line that says something else", "Rent ^May^ 2026", "Rent May 2027", null],
  ["selected lines in the same order", "R^ent\nMilk\nTe^a", "New\nRent\nMilk\nTea", "New\nR^ent\nMilk\nTe^a"],
  ["selected lines, and the second one got a word", "R^ent\nMi^lk\nTea", "Rent\nMilk paid\nTea", "nothing selected"],
  ["selected lines, and the second one is gone", "R^ent\nMi^lk\nTea", "Rent\nTea", "nothing selected"],
  ["selected lines, and one between them is new", "R^ent\nMi^lk", "Rent\nNew\nMilk", "nothing selected"],
  ["selected lines, and one between them is gone", "R^ent\nMilk\nTe^a", "Rent\nTea", "nothing selected"],
  ["selected lines in another order", "R^ent\nMi^lk", "Milk\nRent", "nothing selected"],
  ["selected lines, and the second one is there twice", "R^ent\nMi^lk\nTea\nMilk", "New\nRent\nMilk\nTea\nMilk", "nothing selected"],
  ["selected lines with an empty one between them", "R^ent\n\nMi^lk", "New\nRent\n\nMilk", "nothing selected"],
  ["a whole line with its line break, and another line comes below it", "^Rent\n^Tea", "Rent\nNew\nTea", "^Rent^\nNew\nTea"],
])("%s", (_what, first, after, expected) => {
  expect(follow(first, after)).toBe(expected);
});

test.each<[what: string, first: string, shown: number, after: string, expected: string | null]>([
  [
    "the end of a long note changed, below the first view",
    "Milk\nMi^lk\nTea\nBread\nEnd",
    3,
    "Milk\nMilk\nTea\nBread\nNew",
    "Milk\nMi^lk\nTea\nBread\nNew",
  ],
  ["the first view changed", "Milk\nMi^lk\nTea\nBread\nEnd", 3, "New\nMilk\nMilk\nTea\nBread\nEnd", null],
  // The first view ends within equal rows: whether the pressed one is gone cannot be told.
  ["an equal line moved up into the first view", "Tea\nMi^lk\nMilk\nMilk\nEnd", 2, "Tea\nMilk\nMilk\nEnd", null],
  ["a line below the first view", "Tea\nMilk\nMi^lk\nEnd", 1, "Tea\nMilk\nMilk\nNew", null],
])("a long note: %s", (_what, first, shown, after, expected) => {
  expect(follow(first, after, shown)).toBe(expected);
});

test("a drawn block counts while it stands there as it was", () => {
  const block = ":::info\nHint\n:::";
  const first = Text.of(`${block}\nTea\n:::data\na: 1\n:::`.split("\n"));
  const place = { pos: block.length, cell: false, apart: true, block: { from: 0, to: block.length } };
  const at = (after: string) => followPressed(first, Text.of(after.split("\n")), Number.POSITIVE_INFINITY)(place, 0);
  expect(at(`New\n${block}\nTea\n:::data\na: 1\n:::`)).toEqual({ pos: 4 + block.length, cell: false, apart: true });
  expect(at(`New\n${block.replace("Hint", "Hint now")}\nTea\n:::data\na: 1\n:::`).gone).toBe(true);
});
