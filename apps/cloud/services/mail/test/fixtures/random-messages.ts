/** Generated messages that are divided in odd ways, the same ones for the same seed. */
import { type BuiltMimeMessage, buildMimeMessage, divideSource, type MimePart } from "./mime-message";
import { file, largeFile, multipart, text } from "./mime-structures";

const NAMES = ["m", "mi", "mix", "mix2", "=_1", "=_10"];

export const randomMessages = (seed: number) => {
  let state = seed;
  const below = (limit: number): number => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return Math.floor((state / 2147483648) * limit);
  };
  const pick = <T>(list: readonly T[]): T => list[below(list.length)]!;
  const words = (): string =>
    Array.from({ length: below(5) }, () => pick(["", "Line", "-- ", "Last: line", "Content-Type: text/html"])).join("\r\n");
  const large = ["a.pdf", "b.pdf"].map(largeFile);
  const leaf = (): MimePart =>
    pick([
      () => text(words()),
      () => text(words(), { type: "text/html" }),
      () => file(pick(["a.pdf", "s.pdf"])),
      () => pick(large),
      () => pick(large),
      () => text(`Note\r\n${words()}`, { disposition: "attachment", filename: "notes.txt" }),
    ])();
  /** Changes the lines of a message where its parts meet. */
  const damage = (source: Buffer, boundaries: string[]): Buffer => {
    const lines = source.toString("latin1").split("\r\n");
    const meetings = lines.flatMap((line, index) => (boundaries.some((name) => line.startsWith(`--${name}`)) ? [index] : []));
    const at = pick(meetings);
    const line = `--${pick(boundaries)}${pick(["", "", "--", "ture", "--x", " ", "-"])}`;
    pick([
      () => lines.splice(at, 0, line),
      () => lines.splice(at, 0, lines[at]!),
      () => lines.splice(at + 1, 0, line),
      () => lines.splice(at, 0, line, "", words()),
      () => lines.splice(at + 1, 0, "", lines[at]!),
      () => lines.splice(at, 1),
      () => lines.splice(at, 1, line),
      () => lines.splice(at + 1, 0, ""),
      () => lines.splice(at + 1 + below(4), 0, line),
      () => lines.splice(at + 1, 1),
    ])();
    return Buffer.from(lines.join("\r\n"), "latin1");
  };
  /** One message as two kinds of servers divide it. */
  return (malformed: boolean): BuiltMimeMessage[] => {
    const outer = pick(NAMES);
    const inner = pick(NAMES.filter((name) => name !== outer));
    const children = Array.from({ length: 1 + below(4) }, leaf);
    if (below(2)) {
      const nested = Array.from({ length: 1 + below(3) }, leaf);
      children.splice(below(children.length + 1), 0, multipart("related", nested, { parameters: { boundary: inner } }));
    }
    const { source } = buildMimeMessage(
      ["From: sender@example.test", "To: owner@example.test", "Subject: Random"],
      multipart("mixed", children, { parameters: { boundary: outer } }),
    );
    let sent = source;
    for (let changes = malformed ? 1 + below(2) : 0; changes > 0; changes -= 1) sent = damage(sent, [outer, inner]);
    return [divideSource(sent, "prefix"), divideSource(sent, "exact")];
  };
};
