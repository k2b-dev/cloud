import { deflateSync } from "node:zlib";
import { Draft, type Sample } from "./collection";
import { concat, latin1 } from "./raw-pdf";

/** Small files of the collection that were built to do harm. A call must end with a result or a named error. */

export const HEAD =
  "%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 9 9] >>\nendobj\n";
const STARTS = [1, 2, 3].map((number) => HEAD.indexOf(`${number} 0 obj`));
const times = (count: number, write: (index: number) => string) => Array.from({ length: count }, (_, index) => write(index)).join("");
const row = (start: number) => `${String(start).padStart(10, "0")} 00000 n \n`;
const table = (starts: readonly number[]) => `xref\n0 ${starts.length + 1}\n0000000000 65535 f \n${starts.map(row).join("")}`;
export const tableEnd = (start: number) => `\nstartxref\n${start}\n%%EOF\n`;

/** Old states of a file, each with the next older one behind it. */
export const states = (count: number, between: string, entry = (_: number) => "", front = "") => {
  const first = `${HEAD}${front}${table(STARTS)}trailer\n<< /Size 4 /Root 1 0 R >>\n${between}`;
  const state = (previous: number, index: number) =>
    `xref trailer<< /Root 1 0 R /Prev ${String(previous).padStart(9, "0")} ${entry(index)} >>${between}`;
  const length = state(0, 0).length;
  const start = (index: number) => (index === count ? HEAD.length + front.length : first.length + index * length);
  return latin1(`${first}${times(count, (index) => state(start(index + 1), index))}${tableEnd(start(0))}`);
};
export const objects = (count: number, write: (number: number) => string) => {
  let text = HEAD;
  const starts = [...STARTS];
  for (let index = 0; index < count; index++) {
    starts.push(text.length);
    text += write(index + 4);
  }
  text += "\n";
  return latin1(`${text}${table(starts)}trailer\n<< /Size ${starts.length + 1} /Root 1 0 R >>${tableEnd(text.length)}`);
};
/** One group with packed objects, which begin `step` letters behind each other. */
export const packed = (count: number, body: string, step: number, space = " ") => {
  const head = `${times(count, (index) => `${index + 6} ${index * step}${space}`)}\n`;
  const data = deflateSync(latin1(head + body));
  const stream = (dictionary: string, content: Uint8Array) =>
    concat([
      latin1(`<< ${dictionary} /Filter /FlateDecode /Length ${content.length} >>\nstream\n`),
      content,
      latin1("\nendstream\nendobj\n"),
    ]);
  const front = concat([latin1(`${HEAD}4 0 obj\n`), stream(`/Type /ObjStm /N ${count} /First ${head.length}`, data)]);
  const rows = Buffer.alloc((count + 6) * 8);
  const set = (number: number, kind: number, a: number, b: number) => {
    rows.writeUInt8(kind, number * 8);
    rows.writeUInt32BE(a, number * 8 + 1);
    rows.writeUIntBE(b, number * 8 + 5, 3);
  };
  for (const [index, start] of [...STARTS, HEAD.length, front.length].entries()) set(index + 1, 1, start, 0);
  for (let index = 0; index < count; index++) set(index + 6, 2, 4, index);
  const list = stream(`/Type /XRef /W [1 4 3] /Size ${count + 6} /Root 1 0 R`, deflateSync(rows));
  return concat([front, latin1("5 0 obj\n"), list, latin1(tableEnd(front.length))]);
};
/** A file with a password for its owner only, and with something in front of its table. */
const restricted = (inside: string, build: (draft: Draft) => void = () => {}) => {
  const draft = new Draft("restricted");
  draft.page();
  build(draft);
  const file = Buffer.from(draft.build("", { encryption: { method: "aes-128", user: "", owner: "owner" } })).toString("latin1");
  const start = file.lastIndexOf("\nxref\n") + 1;
  return latin1(
    `${file.slice(0, start)}${inside}\n${file.slice(start).replace(/startxref\n\d+/, `startxref\n${start + inside.length + 1}`)}`,
  );
};
export const naming = (value: string, options = { compressed: true }) => {
  const draft = new Draft("long");
  draft.page();
  return draft.build(`/Lang ${draft.pdf.add(value)} 0 R`, options);
};

/** Files in which one part holds all parts behind it, so a simple reader goes over the same bytes again for each of them. */
export const REREAD: Record<string, (count: number) => Uint8Array> = {
  "old states in one line": (count) => states(count, "%"),
  "objects in one line": (count) => objects(count, (number) => `${number} 0 obj 0 endobj %`),
  "objects without an end mark in one line": (count) => objects(count, (number) => `${number} 0 obj 0 %`),
  "numbers in one line": (count) => objects(1, () => `4 0 obj [${"1 %".repeat(count * 4)}\n] endobj `),
  "packed numbers in one line": (count) => packed(count * 4, "1 %".repeat(count * 4), 3),
  "packed references in one line": (count) => packed(count * 4, "1 0 %".repeat(count * 4), 5),
  "packed objects inside each other": (count) => packed(count * 4, `${"[".repeat(count * 4)}${"]".repeat(count * 4)}`, 1),
  "packed objects at one place": (count) => packed(count * 4, `[${"0 ".repeat(count)}]`, 0),
  "one damaged object in many places": (count) => {
    const draft = new Draft("damaged");
    draft.page();
    const wrong = draft.pdf.add(`[${"0 ".repeat(count * 4)}}]`);
    for (let index = 0; index < count * 4; index++) draft.pdf.add(`<< /Type ${wrong} 0 R >>`);
    return draft.build();
  },
  "a long number between the objects of a protected file": (count) => restricted("1".repeat(count * 10)),
  "numbers between the objects of a protected file": (count) => restricted("1 1 % ".repeat(count * 4)),
  "content without a direct length in a protected file": (count) =>
    restricted("", (draft) => {
      for (let index = 0; index < count; index++) {
        const length = draft.pdf.add("6");
        draft.pdf.add(`<< /Length ${length} 0 R >>\nstream\nstream\nendstream`);
      }
    }),
};

/** Values that are long by themselves. Packed, some million letters take a few KB. */
export const LONG_VALUES: Record<string, (length: number) => string> = {
  "a name": (length) => `/${"a".repeat(length)}`,
  "a text": (length) => `(${"a".repeat(length)})`,
  "a text in hexadecimal": (length) => `<${"61".repeat(length / 2)}>`,
  "a number": (length) => `0.${"0".repeat(length)}1`,
  "a word": (length) => "a".repeat(length),
  "a list of numbers": (length) => `[${"0 ".repeat(length / 2)}]`,
  "a list of references": (length) => `[${"1 0 R ".repeat(length / 6)}]`,
  "a list of lists": (length) => `[${"[]".repeat(length / 2)}]`,
  "a list of dictionaries": (length) => `[${"<<>>".repeat(length / 4)}]`,
  "a list of names": (length) => `[${"/a".repeat(length / 2)}]`,
  "a list of texts": (length) => `[${"()".repeat(length / 2)}]`,
  "a dictionary": (length) => `<< ${times(length / 9, (index) => `/${index.toString(36).padStart(6, "x")} 0`)} >>`,
};

/** Smaller versions for the browsers, which must end like Bun. One value is too long. */
export const harmful = (): Sample[] => [
  ...Object.entries(REREAD).map(([name, make]) => ({ name, bytes: make(300) })),
  ...Object.entries(LONG_VALUES).map(([name, write]) => ({ name, bytes: naming(write(100_000)) })),
  { name: "a list that is too long", bytes: naming(`[${"0 ".repeat(1_500_000)}]`) },
];
