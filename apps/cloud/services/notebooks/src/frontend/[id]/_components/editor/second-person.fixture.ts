/** What a second person makes of a note while it is still loading, once in chosen cases and once at random. */

/** The same numbers in every run. */
export const chance = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
  return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
};

/** Of everything a note can hold, with lines that are alike, almost alike, or alike apart from blanks. */
export const EVERYTHING = `# kasse 2026

miete halle januar 2026
miete halle mai 2026
dazu ein satz mit 👩‍👧 und cafe\u0301.

gleiche zeile.

ein absatz mit **fettem** wort.

gleiche zeile.

- miete halle januar 2026
- miete halle mai 2026
- miete halle juni 2026
    - innen erster punkt
    - innen zweiter punkt
- strom

1. nummer eins
2. nummer zwei

- [ ] miete halle januar 2026
- [ ] miete halle mai 2026
- [x] strom bezahlen
- [ ] strom bezahlen

| posten | betrag |
| --- | --- |
| miete halle januar 2026 | 800 |
| miete halle mai 2026 | 800 |
| miete halle juni 2026 | 820 |
| strom | 90 |
| strom | 90 |

unter der tabelle.

> ein zitat steht hier.
> und noch eins.

:::info
im kasten steht etwas.
:::
:::data
budget: 5000

limit: 3
:::

\`\`\`js
let a = 1;

let b = 2;
\`\`\`

$$
a + b

+ c
$$

| kurz | lang |
| --- | --- |
| strom | 90 |
| wasser |   |

## danach

letzte zeile.`.split("\n");

export const [JANUARY, MAY] = ["Miete Halle Januar 2026", "Miete Halle Mai 2026"];
const rows = (...lines: string[]) => ["| Posten | Betrag |", "| --- | --- |", ...lines].join("\n");
const ALIGNED = "| Posten                  | Betrag |\n| ----------------------- | ------ |";
/**
 * What another person makes of the lines around the place before "2026" in `JANUARY`. The letters typed there stand below
 * all of these lines, or as `apart` says.
 */
export const NEIGHBOURS: { what: string; given: string; saved: string; apart?: string; inBrowser?: true }[] = [
  {
    what: "a row is deleted, and the columns are lined up anew",
    given: `${ALIGNED}\n| ${JANUARY} | 800    |\n| ${MAY}    | 800    |`,
    saved: rows(`| ${MAY} | 800    |`),
    inBrowser: true,
  },
  {
    what: "a row is deleted, and the next one gets another amount",
    given: rows(`| ${JANUARY} | 800 |`, `| ${MAY} | 800 |`),
    saved: rows(`| ${MAY} | 820 |`),
  },
  {
    what: "two rows change places, and a longer one comes",
    given: rows(`| ${JANUARY} | 800 |`, `| ${MAY} | 800 |`),
    saved: rows(`| ${MAY}    | 800 |`, `| ${JANUARY} | 800 |`, "| Reinigung der grossen Halle | 90 |"),
  },
  { what: "a task is deleted, and the next one ticked", given: `- [ ] ${JANUARY}\n- [ ] ${MAY}`, saved: `- [x] ${MAY}` },
  { what: "the task itself is ticked", given: `- [ ] ${JANUARY}\n- [ ] ${MAY}`, saved: `- [x] ${JANUARY}\n- [ ] ${MAY}` },
  {
    what: "a neighbour is ticked",
    given: `- [ ] ${JANUARY}\n- [ ] ${MAY}`,
    saved: `- [ ] ${JANUARY}\n- [x] ${MAY}`,
  },
  {
    what: "a list entry is deleted, and the next one written on",
    given: `- ${JANUARY}\n- ${MAY}`,
    saved: `- ${MAY} bezahlt`,
    inBrowser: true,
  },
  { what: "a list entry goes one step further in", given: `- ${MAY}\n- ${JANUARY}`, saved: `- ${MAY}\n    - ${JANUARY}` },
  { what: "a line is deleted, and the next one written on", given: `${JANUARY}\n\n${MAY}`, saved: `${MAY} bezahlt` },
  {
    what: "a line is there twice",
    given: `${JANUARY}\n\n${MAY}`,
    saved: `${JANUARY}\n\n${JANUARY}\n\n${MAY}`,
    apart: `${JANUARY}\n\nQQ\n\n${JANUARY}\n\n${MAY}`,
    inBrowser: true,
  },
  {
    what: "a line only moves",
    given: `${JANUARY}\n\n${MAY}`,
    saved: `${MAY}\n\n${JANUARY}`,
    apart: `${MAY}\n\nQQ\n\n${JANUARY}`,
  },
];

const isRow = (text: string) => text.startsWith("|");
/** What is drawn as one thing or stands in signs of its own: nothing is put between its lines. */
const FENCES = /^(:::.*|```.*|\$\$)$/;
export const fenced = (lines: readonly string[]): boolean[] => {
  let open = false;
  return lines.map((text) => {
    if (!FENCES.test(text)) return open;
    open = !open;
    return true;
  });
};

export const secondPerson = (first: readonly string[], random: () => number) => {
  let lines = [...first];
  const steps: string[] = [];
  const below = (count: number) => Math.floor(random() * count);
  /** Any line with text that is no sign of a block. */
  const some = (allowed = (_text: string) => true) => {
    const inside = fenced(lines);
    const all = lines.flatMap((text, index) =>
      text && !inside[index] && !/^\| (---|posten|kurz)/.test(text) && allowed(text) ? [index] : [],
    );
    return all.length ? all[below(all.length)]! : null;
  };
  /** Where a line can go: a row into a table, everything else between two lines that are no rows. */
  const place = (text: string) => {
    const inside = fenced(lines);
    const all = lines.flatMap((here, index) => {
      const above = lines[index - 1] ?? "";
      if (index === 0 || (inside[index] && inside[index - 1])) return [];
      return (isRow(text) ? isRow(here) && !/^\| (---|posten|kurz)/.test(here) : !isRow(here) && !isRow(above)) ? [index] : [];
    });
    return all.length ? all[below(all.length)]! : lines.length;
  };
  /** The rows of the table around a line. */
  const table = (index: number) => {
    let [from, to] = [index, index];
    while (isRow(lines[from - 1] ?? "")) from--;
    while (isRow(lines[to + 1] ?? "")) to++;
    return [from, to] as const;
  };
  const changes: Record<string, () => void> = {
    delete: () => {
      const at = some();
      if (at !== null) lines.splice(at, 1);
    },
    move: () => {
      const at = some();
      if (at === null) return;
      const [line] = lines.splice(at, 1);
      lines.splice(place(line!), 0, line!);
    },
    swap: () => {
      const at = some();
      const other = at === null ? undefined : lines[at + 1];
      if (at === null || !other || isRow(other) !== isRow(lines[at]!) || FENCES.test(other)) return;
      lines.splice(at, 2, other, lines[at]!);
    },
    double: () => {
      const at = some();
      if (at === null) return;
      const copy = lines[at]!;
      // Also right above: then the second one is the line that was there.
      lines.splice(random() < 0.5 ? at + below(2) : place(copy), 0, copy);
    },
    tick: () => {
      const at = some((text) => /^- \[/.test(text));
      if (at === null) return;
      const text = lines[at]!;
      lines[at] = text.includes("[ ]") ? text.replace("[ ]", "[x]") : text.replace("[x]", "[ ]");
    },
    word: () => {
      const at = some();
      if (at === null) return;
      const text = lines[at]!;
      lines[at] = isRow(text) ? text.replace(/ \|/, " bezahlt |") : `${text} bezahlt`;
    },
    amount: () => {
      const at = some((text) => /\d/.test(text));
      if (at !== null) lines[at] = lines[at]!.replace(/\d(?=\D*$)/, (digit) => `${(Number(digit) + 1) % 10}`);
    },
    quote: () => {
      const at = some((text) => !isRow(text));
      if (at !== null) lines[at] = `${["> ", "- ", "    "][below(3)]}${lines[at]!}`;
    },
    blanks: () => {
      const at = some((text) => / /.test(text.trim()));
      if (at === null) return;
      const line = lines[at]!;
      const [indent] = /^ */.exec(line)!;
      lines[at] = indent + line.slice(indent.length).replaceAll(" ", () => " ".repeat(1 + below(3))) + " ".repeat(below(3));
    },
    align: () => {
      const at = some(isRow);
      if (at === null) return;
      const [from, to] = table(at);
      for (let index = from; index <= to; index++) {
        const cells = lines[index]!.split("|").slice(1, -1);
        const text = `| ${cells.map((cell) => (/^ *-+ *$/.test(cell) ? "-".repeat(28) : cell.trim().padEnd(28))).join(" | ")} |`;
        lines[index] = text;
      }
    },
    row: () => {
      const at = some(isRow);
      if (at !== null) lines.splice(at, 0, `| ${["ganz neu und viel laenger", "miete halle mai 2026"][below(2)]} | ${below(3)}0 |`);
    },
    column: () => {
      const at = some(isRow);
      if (at === null) return;
      const [from, to] = table(at);
      const left = random() < 0.5;
      for (let index = from; index <= to; index++) {
        const text = lines[index]!;
        const cell = index === from ? "neu" : index === from + 1 ? "---" : "7";
        lines[index] = left ? `| ${cell} ${text}` : `${text} ${cell} |`;
      }
    },
    paragraph: () => {
      lines.splice(place(""), 0, "", ["ganz neuer satz.", "gleiche zeile."][below(2)]!, "");
    },
  };
  const names = Object.keys(changes);
  for (let left = 1 + below(3); left > 0; left--) {
    const name = names[below(names.length)]!;
    changes[name]!();
    steps.push(name);
  }
  if (random() < 0.1) lines = lines.map((text) => (isRow(text) ? text : `${text}  `));
  return { lines, steps };
};

const QQ = "QQ";
/** Whether the typed letters stand in a paragraph of their own, and everything else says what the second person saved. */
const alone = (now: string, saved: string): boolean => {
  const at = now.indexOf(QQ);
  const [before, after] = [now.slice(0, at), now.slice(at + QQ.length)];
  if (!/(^|\n)[ \t]*\n$|^$/.test(before) || !/^\n[ \t]*(\n|$)|^$/.test(after)) return false;
  for (let above = 0; above <= 2; above++)
    for (let below = 0; below <= 2; below++) {
      const [head, tail] = [before.slice(0, before.length - above), after.slice(below)];
      if (!/^\n*$/.test(before.slice(head.length) + after.slice(0, below)) || head + tail !== saved) continue;
      const rows = [head.split("\n").at(-1)!, tail.split("\n")[0]!];
      const lines = saved.split("\n");
      const line = head.split("\n").length - 1;
      // Never between two rows, and never inside a block.
      if (head.length && tail.length && !(rows.every(isRow) || (fenced(lines)[line] && fenced(lines)[line + 1] && !tail.startsWith("\n"))))
        return true;
      if (!head.length || !tail.length) return true;
    }
  return false;
};

/**
 * What is wrong with a note after somebody pressed before the letter `offset` of line `line` and typed "QQ". It has to
 * stand there if the second person changed nothing, and else in a paragraph of its own. Beside a drawn block (`apart`) it
 * does so in any case. Without any letter, the click did not count.
 */
export const wrongPlace = (
  first: readonly string[],
  saved: readonly string[],
  { line, offset, apart }: { line: number; offset: number; apart: boolean },
  now: string,
): string | null => {
  const text = saved.join("\n");
  const changed = text !== first.join("\n");
  if (now === text) return changed ? null : "the note is unchanged, and the letters are lost";
  if (now.split(QQ).length !== 2) return "the letters are not there once";
  if (changed || apart)
    return alone(now, text) ? null : "the letters stand in no paragraph of their own, or the text beside them is not the same";
  const there = first.with(line, first[line]!.slice(0, offset) + QQ + first[line]!.slice(offset)).join("\n");
  return now === there ? null : "the letters do not stand at the pressed place";
};
