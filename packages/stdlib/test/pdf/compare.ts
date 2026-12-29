import type { PdfAppendNotice, PdfPart, PdfResult } from "../../src/pdf";
import { pdf } from "../../src/pdf";
import { type ReadPage, type ReadPdf, readPdfjs, withoutIds } from "./readers";

/** One change with the pages that the result must have, as `[page, clockwise turn]`, counted from 0. */
export type Change = { name: string; source: ReadPdf; picks: [page: number, turn: number][]; run: () => Promise<PdfPart> };

const unwrap = async <T>(result: Promise<PdfResult<T>>): Promise<T> => {
  const settled = await result;
  if (!settled.ok) throw new Error(`${settled.error.code}: ${settled.error.message}`);
  return settled.data;
};

/** Every function that writes a file. */
export const changes = (bytes: Uint8Array, source: ReadPdf): Change[] => {
  const all = source.pages.map((_, index) => index);
  const back = all.toReversed();
  const people = (list: readonly number[]) => list.map((index) => index + 1);
  const still = (list: readonly number[]) => list.map((index): [number, number] => [index, 0]);
  const extract = (name: string, list: readonly number[]): Change => ({
    name,
    source,
    picks: still(list),
    run: () => unwrap(pdf.extractPages(bytes, people(list))),
  });
  const list: Change[] = [
    { name: "reverse the order", source, picks: still(back), run: () => unwrap(pdf.reorderPages(bytes, people(back))) },
    {
      name: "rotate all by 90",
      source,
      picks: all.map((index) => [index, 90]),
      run: () => unwrap(pdf.rotatePages(bytes, { degrees: 90 })),
    },
    {
      name: "rotate the first by 270",
      source,
      picks: all.map((index) => [index, index === 0 ? 270 : 0]),
      run: () => unwrap(pdf.rotatePages(bytes, { degrees: 270, pages: [1] })),
    },
    // Each page alone. Of a long file only the last one.
    ...(all.length > 12 ? all.slice(-1) : all).map((index) => extract(`extract page ${index + 1}`, [index])),
    extract(
      "extract every second page",
      all.filter((index) => index % 2 === 0),
    ),
  ];
  if (all.length < 2) return list;
  // The second part has its pages in another order.
  const middle = Math.ceil(all.length / 2);
  const parts = [all.slice(0, middle), back.slice(0, all.length - middle)];
  const results = () => unwrap(pdf.split(bytes, parts.map(people)));
  for (const [part, pages] of parts.entries())
    list.push({ name: `split, part ${part + 1}`, source, picks: still(pages), run: async () => (await results())[part]! });
  return list;
};

/** The attached files that must be in the result. A notice names those that are gone. */
export const remainingFiles = (files: readonly string[], notices: readonly PdfAppendNotice[], found: readonly string[]) => {
  const named = notices.flatMap((notice) => (notice.code === "attachments_removed" ? notice.files : []));
  const left = [...found];
  return files.filter((file) => {
    const at = left.indexOf(file);
    if (at >= 0) left.splice(at, 1);
    return at >= 0 || !named.some((name) => file === name || file.startsWith(`${name}: `));
  });
};

/** Bookmarks of pages that are left out go. One above a bookmark that stays keeps its title and leads nowhere. */
const remainingBookmarks = (lines: readonly string[], move: (target: number) => number | undefined) => {
  const kept: string[] = [];
  let needed = -1;
  for (const line of lines.toReversed()) {
    const [, depthText, title, target] = /^(\d+) (.*) -> (.*)$/s.exec(line)!;
    const depth = Number(depthText);
    const moved = /^\d+$/.test(target!) ? move(Number(target)) : target;
    if (moved === undefined && needed !== depth + 1) continue;
    kept.unshift(`${depth} ${title} -> ${moved}`);
    needed = depth;
  }
  return kept;
};

/** What a reader must find in the result, worked out from what it finds in the file that went in. */
export const expected = ({ source, picks }: Change, notices: readonly PdfAppendNotice[], found: ReadPdf): ReadPdf => {
  const move = (target: number) => picks.findIndex(([page]) => page === target - 1) + 1 || undefined;
  const pages = picks.map(([index, turn]): ReadPage => {
    const page = source.pages[index]!;
    const sideways = turn % 180 !== 0;
    return {
      ...page,
      rotation: (page.rotation + turn) % 360,
      width: sideways ? page.height : page.width,
      height: sideways ? page.width : page.height,
      annotations: page.annotations.map(({ target, ...rest }) => {
        const moved = typeof target === "number" ? move(target) : target;
        return { ...rest, ...(moved === undefined ? {} : { target: moved }) };
      }),
    };
  });
  const on = (list: readonly ReadPage[]) => new Set(list.flatMap((page) => page.annotations.map(({ id }) => id)));
  const [shown, known] = [on(picks.map(([index]) => source.pages[index]!)), on(source.pages)];
  // A field that is on no page at all belongs to the document and stays.
  const fields = Object.entries(source.fields)
    .map(([field, list]) => [field, list.filter(({ id }) => shown.has(id) || !known.has(id))] as const)
    .filter(([, list]) => list.length > 0);
  const layers = new Set(notices.flatMap((notice) => (notice.code === "layers_removed" ? notice.layers : [])));
  return withoutIds({
    pages,
    attachments: remainingFiles(source.attachments, notices, found.attachments),
    start: typeof source.start === "number" ? move(source.start) : source.start,
    bookmarks: remainingBookmarks(source.bookmarks, move),
    labels: source.labels ? picks.map(([index]) => source.labels![index]!) : null,
    layers: Object.fromEntries(Object.entries(source.layers).filter(([layer]) => !layers.has(layer))),
    fields: Object.fromEntries(fields),
  });
};

/** Bookmarks that led nowhere before could lead to a page of another file now. Only one above others stays. */
const withoutIdle = (lines: readonly string[]) => {
  const kept: string[] = [];
  const depthOf = (line: string | undefined) => (line === undefined ? -1 : Number(line.split(" ", 1)[0]));
  for (const line of lines.toReversed()) if (!line.endsWith(" -> undefined") || depthOf(kept[0]) === depthOf(line) + 1) kept.unshift(line);
  return kept;
};
/** pdf.js does not read a start that is a name. The result names the page itself, and that is this one. */
const STARTS: Readonly<Record<string, number>> = { "start-name": 2 };
/** What pdf.js finds in a file of the collection before it is put together with others. */
export const readToJoin = async (name: string, bytes: Uint8Array): Promise<ReadPdf> => {
  const read = await readPdfjs(bytes);
  return { ...read, start: STARTS[name] ?? read.start };
};
/** What a reader must find when files are put together, worked out from what it finds in each of them. */
export const expectedJoined = (sources: readonly ReadPdf[], notices: readonly PdfAppendNotice[], found: ReadPdf): ReadPdf => {
  let before = 0;
  const parts = sources.map((source, document) => {
    const own = notices.filter((notice) => notice.document === document);
    const picks = source.pages.map((_, index): [number, number] => [index, 0]);
    const part = expected({ name: "append", source, picks, run: () => Promise.reject(new Error("not used")) }, own, found);
    const at = before;
    before += source.pages.length;
    const names = (entry: string) => own.some((notice) => notice.code === "document_entry_removed" && notice.entry === entry);
    // Relative links have their whole address now, and pdf.js shows only whole addresses. Pictures and fonts that only pdf.js finds go.
    const [hasAddresses, lacksFonts] = [names("URI"), names("Page.Resources")];
    const seen = (index: number) => found.pages[at + index];
    return {
      ...part,
      from: at,
      // A notice names labels that nobody can read. Readers do different things with the pages behind them.
      hasWrongLabels: names("PageLabels.Nums"),
      pages: part.pages.map((page, index) => ({
        ...page,
        drawn: lacksFonts ? (seen(index)?.drawn ?? "") : page.drawn,
        annotations: page.annotations.map(({ target, ...item }, position) => {
          const now = hasAddresses && typeof target !== "number" ? seen(index)?.annotations[position]?.target : target;
          return { ...item, ...(now === undefined ? {} : { target: typeof target === "number" ? target + at : now }) };
        }),
      })),
      bookmarks: (own.some(({ code }) => code === "bookmarks_removed") ? withoutIdle(part.bookmarks) : part.bookmarks).map((line) =>
        line.replace(/ -> (\d+)$/, (_, target) => ` -> ${Number(target) + at}`),
      ),
    };
  });
  return {
    pages: parts.flatMap(({ pages }) => pages),
    attachments: parts.flatMap(({ attachments }) => attachments).sort(),
    start: parts[0]!.start,
    bookmarks: parts.flatMap(({ bookmarks }) => bookmarks),
    // Viewers count the pages of a file without labels as 1, 2, 3.
    labels:
      found.labels || parts.some(({ labels }) => labels)
        ? parts.flatMap(({ labels, pages, from, hasWrongLabels }) =>
            hasWrongLabels ? (found.labels ?? []).slice(from, from + pages.length) : (labels ?? pages.map((_, index) => String(index + 1))),
          )
        : null,
    // A layer of a file that never hid one is listed only for the other files, and it is on.
    layers: Object.assign(
      Object.fromEntries(Object.entries(found.layers).filter(([, isOn]) => isOn)),
      ...parts.map(({ layers }) => layers),
    ),
    fields: parts[0]!.fields,
  };
};
