import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist/types/src/display/api";
import type { Picture } from "./poppler";

/** What `pdfjs-dist` finds in a file. It shares no code with the library that `@k2b/stdlib/pdf` uses. */

export type ReadPage = {
  text: string;
  /** Visible size in points after the crop and the rotation. */
  width: number;
  height: number;
  rotation: number;
  /** Everything that is drawn, with the dots of all pictures, as one number. */
  drawn: string;
  /** Kind, place, field, value and target of everything that lies on the page. */
  annotations: {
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
  /** The value of each place of a field. */
  fields: Record<string, unknown[]>;
};

const pdfjs = () => import("pdfjs-dist/legacy/build/pdf.mjs");
const round = (value: number) => Math.round(value * 100) / 100;

export const openPdfjs = async (bytes: Uint8Array, password?: string): Promise<PDFDocumentProxy> => {
  const { getDocument, VerbosityLevel } = await pdfjs();
  // pdf.js takes the buffer over, so it gets a copy.
  return getDocument({ data: bytes.slice(), password, verbosity: VerbosityLevel.ERRORS, useSystemFonts: false }).promise;
};

/** What pdf.js would draw for a page. Pictures and fonts count with their content, because their names differ per file. */
const drawing = async (page: PDFPageProxy): Promise<string> => {
  const { fnArray, argsArray } = await page.getOperatorList();
  const found = new Map<string, unknown>();
  const parts: unknown[] = [];
  const describe = async (value: unknown): Promise<void> => {
    if (typeof value === "string") {
      // Names that pdf.js gives to pictures, fonts and patterns, and object numbers of comments.
      if (/^(\d+R|annot_)/.test(value)) return;
      if (!/^(img|pattern|mask)_|^g_/.test(value)) return void parts.push(value);
      if (!found.has(value)) {
        const objects = value.startsWith("g_") ? page.commonObjs : page.objs;
        found.set(value, await new Promise((resolve) => objects.get(value, resolve)));
      }
      const object = found.get(value) as { name?: string; data?: unknown; width?: number; height?: number } | null;
      if (object?.name) parts.push(object.name.replace(/^[A-Z]{6}\+/, ""));
      else await describe(object && typeof object === "object" && "data" in object ? [object.width, object.height, object.data] : object);
    } else if (ArrayBuffer.isView(value))
      parts.push(Bun.hash(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)).toString(16));
    else if (Array.isArray(value)) for (const item of value) await describe(item);
    else if (value && typeof value === "object") for (const item of Object.values(value)) await describe(item);
    else parts.push(value ?? null);
  };
  for (const [index, operator] of fnArray.entries()) {
    parts.push(operator);
    await describe(argsArray[index]);
  }
  return Bun.hash(JSON.stringify(parts)).toString(16);
};

type Canvas = { canvas: HTMLCanvasElement; context: CanvasRenderingContext2D };
/** The pages as pdf.js draws them, at 96 dpi like those of Poppler. `annotations: false` leaves out comments and form fields. */
export const drawPdfjs = async (bytes: Uint8Array, { annotations = true } = {}): Promise<Picture[]> => {
  const { AnnotationMode } = await pdfjs();
  const pdf = await openPdfjs(bytes);
  try {
    const canvases = pdf.canvasFactory as { create(width: number, height: number): Canvas };
    const list: Picture[] = [];
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number);
      const viewport = page.getViewport({ scale: 96 / 72 });
      const [width, height] = [Math.ceil(viewport.width), Math.ceil(viewport.height)];
      const { canvas, context } = canvases.create(width, height);
      const annotationMode = annotations ? AnnotationMode.ENABLE : AnnotationMode.DISABLE;
      await page.render({ canvas, canvasContext: context, viewport, annotationMode }).promise;
      const { data } = context.getImageData(0, 0, width, height);
      const pixels = new Uint8Array(width * height * 3);
      for (let from = 0, to = 0; to < pixels.length; from++) if (from % 4 !== 3) pixels[to++] = data[from]!;
      list.push({ width, height, pixels });
      page.cleanup();
    }
    return list;
  } finally {
    await pdf.loadingTask.destroy();
  }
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
        drawn: await drawing(page),
        annotations: await Promise.all(
          annotations.map(async (item) => {
            const place = item.url ?? (item.dest ? await target(item.dest) : undefined);
            return {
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
    for (const [name, list] of ((await pdf.getFieldObjects()) ?? []) as Iterable<[string, { value: unknown; type: string }[]]>) {
      // Levels that only group other fields have no value.
      const values = list.filter((item) => item.type).map(({ value }) => value);
      if (values.length > 0) fields[name] = values;
    }
    return { pages, attachments: attachments.sort(), bookmarks, labels: await pdf.getPageLabels(), layers, fields };
  } finally {
    await pdf.loadingTask.destroy();
  }
};
