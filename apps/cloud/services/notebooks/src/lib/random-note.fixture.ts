/** Notes made at random from the blocks people really write, whole and half-written, for tests of what a text draws. */

/** A fixed row of random numbers: a run that fails is the same one the next time. */
export const randomFrom = (seed: number) => {
  let state = (seed * 7919 + 1) % 2147483647;
  return (below: number): number => {
    state = (state * 48271) % 2147483647;
    return state % below;
  };
};

const WORDS = ["Harbour", "stage", "lanterns", "Who's", "3 boats", "and", "the plan", "#fair", "a_b", "2 * 3", "Größe", "€ 5"];
const indent = (by: string, text: string) =>
  text
    .split("\n")
    .map((line) => (line ? by + line : by.trimEnd()))
    .join("\n");

/**
 * `same` leaves out the texts that the editor and Book draw differently, which the guide names: a task in a quote or a
 * notice, a notice without its end, a formula block in a quote or a list, and indented code below a list in a notice.
 */
export const randomNote = (seed: number, same = false): string => {
  const random = randomFrom(seed);
  const pick = <T>(from: readonly T[]): T => from[random(from.length)]!;
  let ids = 0;
  const id = (kind: "N" | "F") => `${kind}${String(++ids).padStart(5, "0")}`;
  const note = () => `note://${id("N")}${random(5) === 0 ? "#site" : ""}`;
  const file = () => `attach://${id("F")}`;
  const word = () => pick(WORDS);
  const words = () => Array.from({ length: 1 + random(3) }, word).join(" ");

  const link = (): string =>
    pick([
      () => `[${words()}](${note()})`,
      () => `[${words()}](${note()})`,
      () => `[list.pdf](${file()})`,
      () => `![${word()}](${file()})`,
      () => `[Plan](${note()} "All of it")`,
      () => `[Plan [2026]](${note()})`,
      () => `[Plan \\[2026\\]](${note()})`,
      () => `[**Plan**](${note()})`,
      () => `[${same ? "Fair" : "Who`s"} there](${note()})`,
      () => `[](${note()})`,
      () => `<${note()}>`,
      () => `[Plan](<${note()}>)`,
      () => `![site](${file()} =120x80)`,
      () => `![site](${file()} =120x "The site")`,
      () => "[site](https://example.test/a)",
      () => `[![site](${file()})](${note()})`,
    ])();
  const example = (): string =>
    pick([
      () => `\`${link()}\``,
      () => `\`\`${link()} \` \`\``,
      () => `\`\`\`${link()}\`\`\``,
      () => `<!-- ${link()} -->`,
      () => `$${link()}$`,
      () => (same ? note() : `\\[Plan](${note()})`),
      () => note(),
      () => `<a href="${note()}">Plan</a>`,
      () => `[Plan] (${note()})`,
      () => `[Plan](${note()} and more)`,
    ])();
  /** What stands there while somebody types. */
  const half = (): string =>
    pick([
      () => `[Plan](${note()}`,
      () => "[Plan",
      () => "![site](",
      () => "`",
      () => "``",
      () => "Who`s",
      () => "**",
      () => "$",
      () => (same ? "[x" : "[ ]"),
      () => "[]",
      () => "==",
      () => (same ? "^" : "~"),
      () => "\\ ",
      () => "[Plan](note://N0",
      () => "]",
    ])();
  const part = (): string => pick([word, word, link, link, link, example, half])();
  const line = (): string => {
    const text = Array.from({ length: 1 + random(5) }, part).join(pick([" ", " ", " ", ""]));
    // "~~~" would begin a block of code.
    const struck = text.replace(/^~+/, "");
    return pick([text, text, text, `**${text}**`, `==${text}==`, `*${text}*`, `~~${struck}~~`]);
  };
  const lines = (): string => Array.from({ length: 1 + random(3) }, line).join("\n");
  const cell = (): string => {
    const text = line().replace(/\|/g, "\\|");
    // Marked words without their end are a formula with a mistake, which is worked out only in a table that is drawn.
    return same && /^==/.test(text) && !/^==.+==$/.test(text) ? `${word()} ${text}` : text;
  };

  /** `boxes`: the list may hold tasks. */
  const list = (depth: number, boxes = true): string => {
    const sign = pick(["-", "-", "*", "+", "1"]);
    return Array.from({ length: 1 + random(3) }, (_, index) => {
      const marker = sign === "1" ? `${index + 1}.` : sign;
      const box = random(2) && boxes ? `[${pick([" ", "x", "X"])}]${pick([" ", " ", " ", "\t", "  "])}${word()} ` : "";
      const item = `${marker} ${box}${line()}`;
      const below = random(3) === 0 && depth < 2 ? `\n${indent(" ".repeat(marker.length + 1), block(depth + 1, boxes))}` : "";
      return item + (below && random(2) ? below.replace("\n", "\n\n") : below);
    }).join(random(5) === 0 ? "\n\n" : "\n");
  };
  const table = (): string => {
    const columns = 1 + random(3);
    const row = () => `| ${Array.from({ length: columns }, cell).join(" | ")} |`;
    const rows = [row(), `|${" --- |".repeat(columns)}`, ...Array.from({ length: 1 + random(3) }, row)].join("\n");
    return same ? `${rows}\n` : rows;
  };
  const fence = (): string => {
    const mark = pick(["```", "~~~", "````"]);
    return `${mark}${pick(["", "md", "js", "math", "mermaid"])}\n${lines()}\n- [ ] ${line()}${random(8) === 0 ? "" : `\n${mark}`}`;
  };
  const notice = (): string => {
    const head = `\n:::${pick(["info", "warning", "note", "success"])}${pick(["", ` ${word()}`])}`;
    return `${head}\n${pick([lines, () => list(1, !same), table, fence])()}${same || random(6) ? "\n:::" : ""}${same ? "\n" : ""}`;
  };
  const block = (depth = 0, boxes = true): string => {
    const box = boxes ? "- [ ] " : "- ";
    // Without an empty line around them, a table, a formula block and a `:::` block run into what stands beside them.
    const gap = same ? "\n" : "";
    // Below a `:::` block that ends with a list, the editor reads indented lines as part of the list.
    const above = same ? `\n${word()}\n` : "";
    return pick([
      lines,
      lines,
      () => list(depth, boxes),
      () => list(depth, boxes),
      table,
      () => `${"#".repeat(1 + random(3))} ${line()}`,
      fence,
      () => indent("> ", depth < 2 ? block(depth + 1, !same) : lines()),
      () => `${above}\n${indent("    ", `${line()}\n${box}${line()}`)}`,
      notice,
      () => `\n:::query\nsource: notes\n${line()}\n:::${gap}`,
      () => `\n:::${pick(["toc", "chart", "map"])}\n${line()}\n${box}${line()}\n:::${gap}`,
      () => `\n@Plan\n:::data\nplan: ${link()}\n:::${gap}`,
      () => (same && depth > 0 ? line() : `\n$$\n${words()} ${link()}\n$$${gap}`),
      () => `<!--\n${line()}\n${box}${line()}\n-->`,
      () => `<div>\n${line()}\n${box}${line()}\n</div>`,
      () => (same && depth > 0 ? line() : `\n[Address]: ${note()}\n\nSee [Address] or [the plan][address] or [none][x].`),
      () => `${gap}---`,
    ])();
  };
  return `${random(4) ? "# Fair\n\n" : ""}${Array.from({ length: 1 + random(5) }, () => block()).join(random(4) ? "\n\n" : "\n")}`;
};
