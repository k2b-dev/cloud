import type { PdfLeftOutNotice, PdfPart, PdfResult } from "../../src/pdf";
import { pdf } from "../../src/pdf";
import { type ReadPage, type ReadPdf, withoutIds } from "./readers";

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
export const remainingFiles = (files: readonly string[], notices: readonly PdfLeftOutNotice[], found: readonly string[]) => {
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
export const expected = ({ source, picks }: Change, notices: readonly PdfLeftOutNotice[], found: ReadPdf): ReadPdf => {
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
    bookmarks: remainingBookmarks(source.bookmarks, move),
    labels: source.labels ? picks.map(([index]) => source.labels![index]!) : null,
    layers: Object.fromEntries(Object.entries(source.layers).filter(([layer]) => !layers.has(layer))),
    fields: Object.fromEntries(fields),
  });
};
