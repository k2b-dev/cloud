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

/** Every instruction of a page with its values. Pictures and fonts count with their content, because their names differ per file. */
const instructionsOf = async (page: PDFPageProxy, annotations: boolean): Promise<{ operator: number; values: unknown[] }[]> => {
  const { AnnotationMode } = await pdfjs();
  const { fnArray, argsArray } = await page.getOperatorList({
    annotationMode: annotations ? AnnotationMode.ENABLE : AnnotationMode.DISABLE,
  });
  const found = new Map<string, unknown>();
  let values: unknown[] = [];
  const describe = async (value: unknown): Promise<void> => {
    if (typeof value === "string") {
      // Names that pdf.js gives to pictures, fonts and patterns, and object numbers of comments.
      if (/^(\d+R|annot_)/.test(value)) return;
      if (!/^(img|pattern|mask)_|^g_/.test(value)) return void values.push(value);
      if (!found.has(value)) {
        const objects = value.startsWith("g_") ? page.commonObjs : page.objs;
        found.set(value, await new Promise((resolve) => objects.get(value, resolve)));
      }
      const object = found.get(value) as { name?: string; data?: unknown; width?: number; height?: number } | null;
      if (object?.name) values.push(object.name.replace(/^[A-Z]{6}\+/, ""));
      else await describe(object && typeof object === "object" && "data" in object ? [object.width, object.height, object.data] : object);
    } else if (ArrayBuffer.isView(value))
      values.push(Bun.hash(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)).toString(16));
    else if (Array.isArray(value)) for (const item of value) await describe(item);
    else if (value && typeof value === "object") for (const item of Object.values(value)) await describe(item);
    else values.push(value ?? null);
  };
  const list: { operator: number; values: unknown[] }[] = [];
  for (const [index, operator] of fnArray.entries()) {
    values = [];
    await describe(argsArray[index]);
    list.push({ operator, values });
  }
  return list;
};
/** What pdf.js would draw for a page, as one number. */
const drawing = async (page: PDFPageProxy): Promise<string> =>
  Bun.hash(JSON.stringify((await instructionsOf(page, true)).map(({ operator, values }) => [operator, ...values]))).toString(16);

/** The instructions of each page as pdf.js reads them, without comments and form fields. */
export const readInstructions = async (bytes: Uint8Array): Promise<string[][]> => {
  const { OPS } = await pdfjs();
  const names = new Map(Object.entries(OPS).map(([name, number]) => [number, name]));
  const pdf = await openPdfjs(bytes);
  try {
    const pages: string[][] = [];
    for (let number = 1; number <= pdf.numPages; number++) {
      const list = await instructionsOf(await pdf.getPage(number), false);
      // pdf.js adds these itself, to say which pictures and fonts it needs next.
      pages.push(
        list
          .filter(({ operator }) => operator !== OPS.dependency)
          .map((item) => `${names.get(item.operator)} ${JSON.stringify(item.values.filter((value) => value !== null))}`),
      );
    }
    return pages;
  } finally {
    await pdf.loadingTask.destroy();
  }
};

/** A picture, without and with transparency. */
const PICTURES = [
  ["save", "transform", "paintImageXObject", "restore"],
  ["save", "transform", "save", "setGState", "paintImageXObject", "restore", "restore"],
];
/**
 * What is wrong with the instructions of a page that got pictures. They must be the old ones, with a saved state in front,
 * then whatever ends what the old ones leave open, and then only the pictures. pdf.js itself ends open states and marks at
 * the end of a page, so both lists have these.
 */
export const wrongInstructions = (before: readonly string[], after: readonly string[], pictures = 1): string[] => {
  const kind = (instruction: string) => instruction.slice(0, instruction.indexOf(" "));
  const added = PICTURES.map((picture) => ["restore", ...Array.from({ length: pictures }, () => picture).flat()]).find(
    (list) => after.slice(-list.length).map(kind).join() === list.join(),
  );
  if (kind(after[0] ?? " ") !== "save" || !added) return [`the picture is missing: ${after.slice(-8).map(kind).join()}`];
  const old = after.slice(1, -added.length);
  const first = old.findIndex((instruction, index) => instruction !== before[index]);
  if (old.length === before.length + 1 && kind(old[first] ?? " ") === "endText") old.splice(first, 1);
  if (old.length !== before.length || old.some((instruction, index) => instruction !== before[index])) {
    const at = Math.max(0, first);
    return [
      `instruction ${at + 1} of ${before.length} was ${before.slice(at, at + 3).join()} and is ${after.slice(at + 1, at + 4).join()}`,
    ];
  }
  // What the page began must be over in front of the picture.
  const open = { states: 0, marks: 0, text: false };
  for (const name of after.slice(1, -added.length).map(kind)) {
    if (name === "save") open.states++;
    else if (name === "restore" && --open.states < 0) return ["the page restores the state that was saved in front of it"];
    else if (name.startsWith("beginMarkedContent")) open.marks++;
    else if (name === "endMarkedContent") open.marks--;
    else if (name === "beginText") open.text = true;
    else if (name === "endText") open.text = false;
  }
  return open.states || open.marks > 0 || open.text ? [`the page leaves something open: ${JSON.stringify(open)}`] : [];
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
