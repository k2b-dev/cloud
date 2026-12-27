import type { PdfFile, PdfNotice, PdfResult } from "../../src/pdf";
import { pdf } from "../../src/pdf";
import type { ReadPage, ReadPdf } from "./readers";

/** One change with the pages that the result must have, as `[page, clockwise turn]`, counted from 0. */
export type Change = { name: string; source: ReadPdf; picks: [page: number, turn: number][]; run: () => Promise<PdfFile> };

const unwrap = async (result: Promise<PdfResult<PdfFile>>) => {
  const settled = await result;
  if (!settled.ok) throw new Error(`${settled.error.code}: ${settled.error.message}`);
  return settled.data;
};

/** Every function that writes a file. */
export const changes = (bytes: Uint8Array, source: ReadPdf): Change[] => {
  const all = source.pages.map((_, index) => index);
  const back = all.toReversed();
  return [
    {
      name: "reverse the order",
      source,
      picks: back.map((index) => [index, 0]),
      run: () =>
        unwrap(
          pdf.reorderPages(
            bytes,
            back.map((i) => i + 1),
          ),
        ),
    },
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
  ];
};

/** The attached files that must be in the result. A notice names those that are gone. */
export const remainingFiles = (files: readonly string[], notices: readonly PdfNotice[], found: readonly string[]) => {
  const named = notices.flatMap((notice) => (notice.code === "attachments_removed" ? notice.files : []));
  const left = [...found];
  return files.filter((file) => {
    const at = left.indexOf(file);
    if (at >= 0) left.splice(at, 1);
    return at >= 0 || !named.some((name) => file === name || file.startsWith(`${name}: `));
  });
};

/** What a reader must find in the result, worked out from what it finds in the file that went in. */
export const expected = ({ source, picks }: Change, notices: readonly PdfNotice[], found: ReadPdf): ReadPdf => {
  const move = (target: number) => picks.findIndex(([page]) => page === target - 1) + 1;
  const pages = picks.map(([index, turn]): ReadPage => {
    const page = source.pages[index]!;
    const sideways = turn % 180 !== 0;
    return {
      ...page,
      rotation: (page.rotation + turn) % 360,
      width: sideways ? page.height : page.width,
      height: sideways ? page.width : page.height,
      annotations: page.annotations.map(({ target, ...rest }) => ({
        ...rest,
        ...(target === undefined ? {} : { target: typeof target === "number" ? move(target) : target }),
      })),
    };
  });
  return {
    pages,
    attachments: remainingFiles(source.attachments, notices, found.attachments),
    bookmarks: source.bookmarks.map((line) => line.replace(/ -> (\d+)$/, (_, target) => ` -> ${move(Number(target))}`)),
    labels: source.labels ? picks.map(([index]) => source.labels![index]!) : null,
    layers: source.layers,
    fields: source.fields,
  };
};
