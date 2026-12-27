import type { PdfAppendError, PdfAppendErrorCode, PdfAppendedFile, PdfAppendNotice, PdfFile } from "../../src/pdf";
import { pdf } from "../../src/pdf";
import type { Result } from "../../src/result";
import type { ReadPage, ReadPdf } from "./readers";

/** One change with the pages that the result must have, as `[file, page, clockwise turn]`, all counted from 0. */
export type Change = {
  name: string;
  files: Uint8Array[];
  sources: ReadPdf[];
  picks: [file: number, page: number, turn: number][];
  run: () => Promise<PdfAppendedFile>;
  /** The reason why there is no result. */
  refusal?: PdfAppendErrorCode;
};

/** The result of a function for one file, with the position that `append` gives to its first file. */
export const asAppended = ({ bytes, notices }: PdfFile): PdfAppendedFile => ({
  bytes,
  notices: notices.map((notice) => ({ ...notice, document: 0 })),
});
const unwrap = async <T>(result: Promise<Result<T, PdfAppendError>>) => {
  const settled = await result;
  if (!settled.ok) throw new Error(`${settled.error.code}: ${settled.error.message}`);
  return settled.data;
};

/** Only the first file can have fields. */
const hasFields = ({ fields, pages }: ReadPdf) =>
  Object.keys(fields).length > 0 || pages.some(({ annotations }) => annotations.some(({ kind }) => kind === "Widget"));
type Entry = { bytes: Uint8Array; read: ReadPdf };
export const appending = (name: string, ...entries: [Entry, Entry]): Change => ({
  name,
  files: entries.map(({ bytes }) => bytes),
  sources: entries.map(({ read }) => read),
  picks: entries.flatMap(({ read }, document) => read.pages.map((_, index): [number, number, number] => [document, index, 0])),
  run: () => unwrap(pdf.append(entries.map(({ bytes }) => bytes))),
  ...(hasFields(entries[1].read) ? { refusal: hasFields(entries[0].read) ? "SEVERAL_FORMS" : "FORM_NOT_FIRST" } : {}),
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
      run: async () =>
        asAppended(
          await unwrap(
            pdf.reorderPages(
              bytes,
              back.map((i) => i + 1),
            ),
          ),
        ),
    },
    {
      name: "rotate all by 90",
      ...alone,
      picks: one(all, () => 90),
      run: async () => asAppended(await unwrap(pdf.rotatePages(bytes, { degrees: 90 }))),
    },
    {
      name: "rotate the first by 270",
      ...alone,
      picks: one(all, (i) => (i === 0 ? 270 : 0)),
      run: async () => asAppended(await unwrap(pdf.rotatePages(bytes, { degrees: 270, pages: [1] }))),
    },
  ];
};

/**
 * The attached files that must be in the result. A notice names those that are gone, but another file with the same name
 * may still be there.
 */
export const remainingFiles = (files: readonly string[], notices: readonly PdfAppendNotice[], found: readonly string[]) => {
  const named = notices.flatMap((notice) => (notice.code === "attachments_removed" ? notice.files : []));
  const left = [...found];
  return files.filter((file) => {
    const at = left.indexOf(file);
    if (at >= 0) left.splice(at, 1);
    return at >= 0 || !named.some((name) => file === name || file.startsWith(`${name}: `));
  });
};

/** True when the page has text comments of a file for which a notice says that they may look different. */
export const mayLookDifferent = ({ sources, picks }: Change, notices: readonly PdfAppendNotice[], position: number) => {
  const [file, index] = picks[position]!;
  return (
    notices.some((notice) => notice.code === "comment_look_changed" && notice.document === file) &&
    sources[file]!.pages[index]!.annotations.some(({ kind }) => ["FreeText", "Redact"].includes(kind))
  );
};

/** What a reader must find in the result, worked out from what it finds in the files that went in. */
export const expected = (change: Change, notices: readonly PdfAppendNotice[], found: ReadPdf): ReadPdf => {
  const { sources, picks } = change;
  const positions = new Map<string, number>();
  for (const [position, [file, page]] of picks.entries())
    if (!positions.has(`${file}:${page}`)) positions.set(`${file}:${page}`, position + 1);
  const move = (file: number, target: number) => positions.get(`${file}:${target - 1}`)!;
  /** pdf.js does not follow a target that names a tag. In the result it names a page, which the walk through the file compares. */
  const untagged = (file: number) => notices.some((notice) => notice.code === "tags_removed" && notice.document === file);
  const pages = picks.map(([file, index, turn], position): ReadPage => {
    const page = sources[file]!.pages[index]!;
    const sideways = turn % 180 !== 0;
    return {
      ...page,
      drawn: mayLookDifferent(change, notices, position) ? (found.pages[position]?.drawn ?? "") : page.drawn,
      rotation: (page.rotation + turn) % 360,
      width: sideways ? page.height : page.width,
      height: sideways ? page.width : page.height,
      annotations: page.annotations.map(({ target, ...rest }, at) => {
        const moved = typeof target === "number" ? move(file, target) : target;
        const now = moved ?? (rest.kind === "Link" && untagged(file) ? found.pages[position]?.annotations[at]?.target : undefined);
        return { ...rest, ...(now === undefined ? {} : { target: now }) };
      }),
    };
  });
  return {
    pages,
    attachments: remainingFiles(sources.flatMap((source) => source.attachments).sort(), notices, found.attachments),
    bookmarks: sources.flatMap((source, file) =>
      source.bookmarks.map((line) => line.replace(/ -> (\d+)$/, (_, target) => ` -> ${move(file, Number(target))}`)),
    ),
    // pdf.js shows no label at all when a value in the list is wrong. The result leaves this value out.
    labels:
      sources.some((source) => source.labels) || notices.some((notice) => "entry" in notice && notice.entry.startsWith("PageLabels."))
        ? picks.map(([file, index]) => sources[file]!.labels?.[index] ?? String(index + 1))
        : null,
    // Of a file that does not say which layers are on, pdf.js shows all and lists none. In the result it can list them.
    layers: Object.assign(
      Object.fromEntries(Object.entries(found.layers).filter(([, shown]) => shown)),
      ...sources.map((source) => source.layers),
    ),
    fields: sources[0]!.fields,
  };
};
