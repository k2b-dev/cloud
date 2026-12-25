import type { PdfFile, PdfNotice } from "../../src/pdf";
import { pdf } from "../../src/pdf";
import type { ReadPage, ReadPdf } from "./readers";

/** One change with the pages that the result must have, as `[file, page, clockwise turn]`, all counted from 0. */
export type Change = {
  name: string;
  files: Uint8Array[];
  sources: ReadPdf[];
  picks: [file: number, page: number, turn: number][];
  run: () => Promise<PdfFile>;
};

const unwrap = async (result: ReturnType<typeof pdf.append>) => {
  const settled = await result;
  if (!settled.ok) throw new Error(`${settled.error.code}: ${settled.error.message}`);
  return settled.data;
};

type Entry = { bytes: Uint8Array; read: ReadPdf };
export const appending = (name: string, ...entries: [Entry, Entry]): Change => ({
  name,
  files: entries.map(({ bytes }) => bytes),
  sources: entries.map(({ read }) => read),
  picks: entries.flatMap(({ read }, document) => read.pages.map((_, index): [number, number, number] => [document, index, 0])),
  run: () => unwrap(pdf.append(entries.map(({ bytes }) => bytes))),
});

/** Every function, applied to one file. `other` is appended behind it, and it is appended behind `other`. */
export const changes = (file: Entry, other: Entry): Change[] => {
  const { bytes, read } = file;
  const all = read.pages.map((_, index) => index);
  const alone = { files: [bytes], sources: [read] };
  const one = (list: number[], turn: (index: number) => number = () => 0) =>
    list.map((index): [number, number, number] => [0, index, turn(index)]);
  const back = all.toReversed();
  return [
    appending("append behind it", file, other),
    appending("append it", other, file),
    appending("append it to itself", file, file),
    {
      name: "reverse the order",
      ...alone,
      picks: one(back),
      run: () =>
        unwrap(
          pdf.reorderPages(
            bytes,
            back.map((i) => i + 1),
          ),
        ),
    },
    { name: "rotate all by 90", ...alone, picks: one(all, () => 90), run: () => unwrap(pdf.rotatePages(bytes, { degrees: 90 })) },
    {
      name: "rotate the first by 270",
      ...alone,
      picks: one(all, (i) => (i === 0 ? 270 : 0)),
      run: () => unwrap(pdf.rotatePages(bytes, { degrees: 270, pages: [1] })),
    },
  ];
};

const renamer = (notices: readonly PdfNotice[], document: number) => {
  const names = new Map(
    notices.flatMap((n) => (n.code === "form_field_renamed" && n.document === document ? [[n.field, n.renamedTo] as const] : [])),
  );
  return (field: string) => {
    for (const [from, to] of names) if (field === from || field.startsWith(`${from}.`)) return to + field.slice(from.length);
    return field;
  };
};

/**
 * The attached files that must be in the result. A notice names those that are gone, but another file with the same name
 * may still be there.
 */
export const remainingFiles = (files: readonly string[], notices: readonly PdfNotice[], found: readonly string[]) => {
  const named = notices.flatMap((notice) => (notice.code === "attachments_removed" ? notice.files : []));
  const left = [...found];
  return files.filter((file) => {
    const at = left.indexOf(file);
    if (at >= 0) left.splice(at, 1);
    return at >= 0 || !named.some((name) => file === name || file.startsWith(`${name}: `));
  });
};

/** True when the page has fields of a file for which a notice says that its fields may look different. */
export const mayLookDifferent = ({ sources, picks }: Change, notices: readonly PdfNotice[], position: number) => {
  const [file, index] = picks[position]!;
  return (
    notices.some((notice) => notice.code === "form_look_changed" && notice.document === file) &&
    sources[file]!.pages[index]!.annotations.some(({ kind }) => kind === "Widget")
  );
};

/** What a reader must find in the result, worked out from what it finds in the files that went in. */
export const expected = (change: Change, notices: readonly PdfNotice[], found: ReadPdf): ReadPdf => {
  const { sources, picks } = change;
  const positions = new Map<string, number>();
  for (const [position, [file, page]] of picks.entries())
    if (!positions.has(`${file}:${page}`)) positions.set(`${file}:${page}`, position + 1);
  const move = (file: number, target: number) => positions.get(`${file}:${target - 1}`)!;
  const pages = picks.map(([file, index, turn], position): ReadPage => {
    const page = sources[file]!.pages[index]!;
    const rename = renamer(notices, file);
    const sideways = turn % 180 !== 0;
    return {
      ...page,
      drawn: mayLookDifferent(change, notices, position) ? (found.pages[position]?.drawn ?? "") : page.drawn,
      rotation: (page.rotation + turn) % 360,
      width: sideways ? page.height : page.width,
      height: sideways ? page.width : page.height,
      annotations: page.annotations.map(({ target, field, ...rest }) => ({
        ...rest,
        ...(field === undefined ? {} : { field: rename(field) }),
        ...(target === undefined ? {} : { target: typeof target === "number" ? move(file, target) : target }),
      })),
    };
  });
  const fields: ReadPdf["fields"] = {};
  for (const [file, source] of sources.entries()) {
    const rename = renamer(notices, file);
    for (const [name, list] of Object.entries(source.fields)) fields[rename(name)] = [...(fields[rename(name)] ?? []), ...list];
  }
  return {
    pages,
    attachments: remainingFiles(sources.flatMap((source) => source.attachments).sort(), notices, found.attachments),
    bookmarks: sources.flatMap((source, file) =>
      source.bookmarks.map((line) => line.replace(/ -> (\d+)$/, (_, target) => ` -> ${move(file, Number(target))}`)),
    ),
    labels: sources.some((source) => source.labels)
      ? picks.map(([file, index]) => sources[file]!.labels?.[index] ?? String(index + 1))
      : null,
    layers: Object.assign({}, ...sources.map((source) => source.layers)),
    fields,
  };
};
