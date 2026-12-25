import type { PDFDocumentProxy } from "pdfjs-dist/types/src/display/api";

/** What `pdfjs-dist` finds in a file. It shares no code with the library that `@k2b/stdlib/pdf` uses. */

export type ReadPage = {
  text: string;
  /** Visible size in points after the crop and the rotation. */
  width: number;
  height: number;
  rotation: number;
  /** Kind, place, field, value and target of everything that lies on the page. */
  annotations: {
    /** Object number in this file, only to find the same annotation again. */ id?: string;
    kind: string;
    rect: number[];
    field?: string;
    value?: unknown;
    target?: number | string;
    contents?: string;
    /** Name of the file that is attached here. */
    file?: string;
  }[];
};
export type ReadPdf = {
  pages: ReadPage[];
  /** Attached files of the document as `name: content`. */
  attachments: string[];
  /** Bookmarks as `depth title -> page`. */
  bookmarks: string[];
  labels: string[] | null;
  layers: Record<string, boolean>;
  fields: Record<string, { id?: string; value: unknown }[]>;
};

const pdfjs = () => import("pdfjs-dist/legacy/build/pdf.mjs");
const round = (value: number) => Math.round(value * 100) / 100;

export const openPdfjs = async (bytes: Uint8Array, password?: string): Promise<PDFDocumentProxy> => {
  const { getDocument, VerbosityLevel } = await pdfjs();
  // pdf.js takes the buffer over, so it gets a copy.
  return getDocument({ data: bytes.slice(), password, verbosity: VerbosityLevel.ERRORS, useSystemFonts: false }).promise;
};

export const readPdfjs = async (bytes: Uint8Array, password?: string): Promise<ReadPdf> => {
  const pdf = await openPdfjs(bytes, password);
  try {
    const target = async (dest: unknown): Promise<number | string | undefined> => {
      const found = typeof dest === "string" ? await pdf.getDestination(dest) : dest;
      if (!Array.isArray(found)) return undefined;
      const [page] = found as [unknown];
      if (typeof page === "number") return page + 1;
      return page
        ? pdf.getPageIndex(page as { num: number; gen: number }).then(
            (index) => index + 1,
            () => undefined,
          )
        : undefined;
    };
    const pages: ReadPage[] = [];
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number);
      const { width, height } = page.getViewport({ scale: 1 });
      const { items } = await page.getTextContent();
      const annotations = await page.getAnnotations();
      pages.push({
        text: items
          .map((item) => ("str" in item ? item.str : ""))
          .join(" ")
          .replace(/\s+/g, " ")
          .trim(),
        width: round(width),
        height: round(height),
        rotation: page.rotate,
        annotations: await Promise.all(
          annotations.map(async (item) => {
            const place = item.url ?? (item.dest ? await target(item.dest) : undefined);
            return {
              id: item.id,
              kind: item.subtype,
              rect: (item.rect ?? []).map(round),
              ...(item.fieldName === undefined || item.fieldName === null ? {} : { field: item.fieldName, value: item.fieldValue }),
              ...(place === undefined ? {} : { target: place }),
              ...(item.file ? { file: item.file.filename } : {}),
              ...(item.contentsObj?.str ? { contents: item.contentsObj.str } : {}),
            };
          }),
        ),
      });
    }
    const attachments: string[] = [];
    for (const [id, file] of (await pdf.getAttachments()) ?? []) {
      const content = await pdf.getAttachmentContent(id);
      attachments.push(`${file.filename}: ${content ? Bun.hash(content).toString(16) : "empty"}`);
    }
    const bookmarks: string[] = [];
    type Item = { title: string; dest: unknown; url: string | null; items: Item[] };
    const walk = async (items: Item[], depth: number) => {
      for (const item of items) {
        bookmarks.push(`${depth} ${item.title} -> ${item.url ?? (await target(item.dest))}`);
        await walk(item.items, depth + 1);
      }
    };
    await walk(((await pdf.getOutline()) ?? []) as Item[], 0);
    const config = await pdf.getOptionalContentConfig();
    const layers: Record<string, boolean> = {};
    for (const [, group] of config) layers[group.name ?? ""] = group.visible;
    const fields: ReadPdf["fields"] = {};
    for (const [name, list] of ((await pdf.getFieldObjects()) ?? []) as Iterable<
      [string, { id: string; value: unknown; type: string }[]]
    >) {
      // Levels that only group other fields have no value.
      const values = list.filter((item) => item.type).map(({ id, value }) => ({ id, value }));
      if (values.length > 0) fields[name] = values;
    }
    return { pages, attachments: attachments.sort(), bookmarks, labels: await pdf.getPageLabels(), layers, fields };
  } finally {
    await pdf.loadingTask.destroy();
  }
};

/** The same without object numbers, which are different in every file. */
export const withoutIds = (read: ReadPdf): ReadPdf => ({
  ...read,
  pages: read.pages.map((page) => ({ ...page, annotations: page.annotations.map(({ id: _, ...annotation }) => annotation) })),
  fields: Object.fromEntries(Object.entries(read.fields).map(([name, list]) => [name, list.map(({ value }) => ({ value }))])),
});
