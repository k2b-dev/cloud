import { fail, ok } from "../result";
import type { PdfError, PdfErrorCode, PdfFile, PdfInfo, PdfOptions, PdfResult } from "./contracts";
import type { Limits, Opened } from "./engine";

export type {
  PdfAttachmentInfo,
  PdfError,
  PdfErrorCode,
  PdfFieldInfo,
  PdfFile,
  PdfInfo,
  PdfNotice,
  PdfOptions,
  PdfPageInfo,
  PdfResult,
} from "./contracts";

const STATUS: Record<PdfErrorCode, PdfError["status"]> = {
  DAMAGED: 422,
  PASSWORD_REQUIRED: 422,
  RESTRICTED: 422,
  UNSUPPORTED: 422,
  TOO_LARGE: 413,
  TOO_MANY_PAGES: 413,
  INVALID_INPUT: 400,
  ABORTED: 408,
  UNAVAILABLE: 503,
};
const refuse = (code: PdfErrorCode, message: string, document?: number) =>
  fail<PdfError>({ code, status: STATUS[code], message, ...(document === undefined ? {} : { document }) });
const invalid = (message: string) => refuse("INVALID_INPUT", message);

type Engine = typeof import("./engine");
/** Loads the PDF library with the first call and turns every refusal into a result. */
const run = async <T>(
  options: PdfOptions,
  work: (engine: Engine, limits: Limits) => Promise<T | ReturnType<typeof invalid>>,
): Promise<PdfResult<T>> => {
  const limits: Limits = { maxBytes: options.maxBytes ?? 100 * 1024 * 1024, maxPages: options.maxPages ?? 5000, signal: options.signal };
  for (const key of ["maxBytes", "maxPages"] as const)
    if (!Number.isSafeInteger(limits[key]) || limits[key] < 1) return invalid(`${key} must be a positive whole number.`);
  let engine: Engine;
  try {
    engine = await import("./engine");
  } catch {
    return refuse("UNAVAILABLE", "Install @cantoo/pdf-lib to work with PDF files.");
  }
  try {
    const result = await work(engine, limits);
    return isRefused(result) ? result : ok(result);
  } catch (error) {
    if (engine.isRefusal(error)) return refuse(error.code, error.message, error.document);
    throw error;
  }
};
const isRefused = (value: unknown): value is ReturnType<typeof invalid> =>
  typeof value === "object" && value !== null && "ok" in value && value.ok === false;

/** Page numbers as people count them, checked against the file. */
const indexes = (pages: readonly number[], file: Opened): number[] | string => {
  if (pages.length === 0) return "Name at least one page.";
  const seen = new Set<number>();
  for (const page of pages) {
    if (!Number.isInteger(page) || page < 1 || page > file.pages.length)
      return `There is no page ${page}. The file has ${file.pages.length}.`;
    if (seen.has(page)) return `Page ${page} is named twice.`;
    seen.add(page);
  }
  return pages.map((page) => page - 1);
};
const picks = (list: readonly number[], turn = 0) => list.map((index) => ({ document: 0, index, turn }));

/** Tells what a PDF contains, before anything changes it. */
const inspect = (file: Uint8Array, options: PdfOptions = {}): Promise<PdfResult<PdfInfo>> =>
  run(options, (engine, limits) => engine.inspect(file, limits));

/**
 * Puts files one after the other. The first one is the base: its title, settings and scripts stay. Pages, form fields,
 * attached files, bookmarks, layers and page numbers come from all files.
 */
const append = (files: readonly Uint8Array[], options: PdfOptions = {}): Promise<PdfResult<PdfFile>> =>
  run(options, async (engine, limits) => {
    if (files.length === 0) return invalid("Name at least one file.");
    const opened = await engine.open(files, limits);
    return engine.assemble(
      opened,
      opened.flatMap(({ pages }, document) => pages.map((_, index) => ({ document, index, turn: 0 }))),
      limits,
    );
  });

/** Makes a file with only these pages, in this order. To remove pages, name the others. */
const extractPages = (file: Uint8Array, pages: readonly number[], options: PdfOptions = {}): Promise<PdfResult<PdfFile>> =>
  run(options, async (engine, limits) => {
    const opened = await engine.open([file], limits);
    const list = indexes(pages, opened[0]!);
    return typeof list === "string" ? invalid(list) : engine.assemble(opened, picks(list), limits);
  });

/** Puts all pages in another order. `order` names every page once. */
const reorderPages = (file: Uint8Array, order: readonly number[], options: PdfOptions = {}): Promise<PdfResult<PdfFile>> =>
  run(options, async (engine, limits) => {
    const opened = await engine.open([file], limits);
    const list = indexes(order, opened[0]!);
    if (typeof list === "string") return invalid(list);
    if (list.length !== opened[0]!.pages.length) return invalid(`Name all ${opened[0]!.pages.length} pages.`);
    return engine.assemble(opened, picks(list), limits);
  });

/** Turns pages clockwise from how they lie now. Without `pages` it turns all of them. */
const rotatePages = (
  file: Uint8Array,
  rotation: { degrees: 90 | 180 | 270; pages?: readonly number[] },
  options: PdfOptions = {},
): Promise<PdfResult<PdfFile>> =>
  run(options, async (engine, limits) => {
    if (![90, 180, 270].includes(rotation.degrees)) return invalid("Pages turn by 90, 180 or 270 degrees.");
    const opened = await engine.open([file], limits);
    const all = opened[0]!.pages.map((_, index) => index);
    const list = rotation.pages ? indexes(rotation.pages, opened[0]!) : all;
    if (typeof list === "string") return invalid(list);
    const turned = new Set(list);
    return engine.assemble(
      opened,
      all.map((index) => ({ document: 0, index, turn: turned.has(index) ? rotation.degrees : 0 })),
      limits,
    );
  });

/** Every part names what it lost. With many fields and many parts, these lists need more memory than the parts. */
const MAX_NAMES = 100_000_000;
/**
 * Makes one file for each list of pages. Every part keeps the files attached to the document. All parts together may
 * have four times `maxBytes`.
 */
const split = (file: Uint8Array, parts: readonly (readonly number[])[], options: PdfOptions = {}): Promise<PdfResult<PdfFile[]>> =>
  run(options, async (engine, limits) => {
    if (parts.length === 0) return invalid("Name at least one part.");
    const opened = await engine.open([file], limits);
    const lists: number[][] = [];
    for (const part of parts) {
      const list = indexes(part, opened[0]!);
      if (typeof list === "string") return invalid(list);
      lists.push(list);
    }
    const results: PdfFile[] = [];
    let size = 0;
    let names = 0;
    for (const list of lists) {
      const result = await engine.assemble(opened, picks(list), limits);
      size += result.bytes.length;
      for (const notice of result.notices) for (const list of Object.values(notice)) if (Array.isArray(list)) names += list.length;
      if (size > limits.maxBytes * 4) return refuse("TOO_LARGE", `The parts are larger than ${limits.maxBytes * 4} bytes.`);
      if (names > MAX_NAMES) return refuse("TOO_LARGE", "The parts lose more fields, files and layers than one result can name.");
      results.push(result);
    }
    return results;
  });

/** Changes PDF files from bytes to bytes, in a browser and on a server. The files that go in are never changed. */
export const pdf = { inspect, append, extractPages, reorderPages, rotatePages, split };
