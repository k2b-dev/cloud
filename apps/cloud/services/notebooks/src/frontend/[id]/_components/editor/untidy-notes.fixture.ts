import { KIND_SAMPLES } from "./every-kind.fixture";

/** The same numbers for the same seed (mulberry32). */
const dice = (seed: number) => {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
};

/** Signs that a person has begun and not finished, or that stand where they mean nothing. */
const HALF_WRITTEN = [
  "**bold without an end",
  "`code without an end",
  "[a link without its address](",
  "![a picture without its address](",
  "$x^2 without an end",
  "==marked without an end",
  "~~old *and** more_",
  "- [",
  "- [ ]",
  "-",
  "1.",
  "#",
  "###",
  ">",
  "|",
  "| a",
  "@",
  "<div>",
  ":::",
  ":::info",
  "$$",
  "```",
  "\ta line that begins with a tab",
  "A line with two spaces at its end  \nand one with a tab\tin it",
  "A\u00a0word",
];

/**
 * A note as people leave it, always the same for the same seed: the real blocks in any order, tables whose rows have more
 * or fewer cells than the header, lists right beside them, tabs, empty lines, half-written signs and any line end.
 */
export const untidyNote = (seed: number): string => {
  const next = dice(seed);
  const upTo = (most: number) => Math.floor(next() * most);
  const pick = <T>(all: readonly T[]): T => all[upTo(all.length)]!;
  const words = () => Array.from({ length: 1 + upTo(14) }, () => pick(["plan", "week", "**team**", "of", "a", "`note`", "#tag"])).join(" ");
  const table = () => {
    const columns = 1 + upTo(4);
    const framed = next() < 0.8;
    const row = (cells: number, cell: () => string) => {
      const text = Array.from({ length: Math.max(1, cells) }, cell).join(" | ");
      return framed || cells < 2 ? `| ${text} |` : text;
    };
    const rows = Array.from({ length: 1 + upTo(3) }, () =>
      row(columns + pick([0, 0, 0, 1, 2, -1]), () => pick(["one", "two words", "", "**3**"])),
    );
    return [row(columns, () => "Head"), ...(next() < 0.85 ? [row(columns, () => pick(["---", ":--", "--:"]))] : []), ...rows].join("\n");
  };
  const list = () =>
    Array.from({ length: 1 + upTo(4) }, (_, index) => {
      const indent = index ? pick(["", "", "  ", "\t", "    "]) : "";
      return `${indent}${pick(["-", "*", "1.", "- [ ]", "- [x]"])} ${words()}`;
    }).join("\n");
  const block = () =>
    pick([words, table, table, list, list, () => pick(HALF_WRITTEN), () => pick(HALF_WRITTEN), () => pick(Object.values(KIND_SAMPLES))])();
  let note = block();
  for (let left = 2 + upTo(9); left > 0; left--) note += pick(["\n\n", "\n\n", "\n", "\n\n\n", "\n \n", "\n\t\n"]) + block();
  const lineEnd = pick(["\n", "\n", "\n", "\r\n", "\r"]);
  return note.replaceAll("\n", lineEnd);
};
