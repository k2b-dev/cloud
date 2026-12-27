import { fail, ok, type Result } from "../result";
import type {
  PdfAppendError,
  PdfAppendErrorCode,
  PdfAppendedFile,
  PdfAppendNotice,
  PdfAppendResult,
  PdfErrorCode,
  PdfFile,
  PdfInfo,
  PdfNotice,
  PdfOptions,
  PdfResult,
} from "./contracts";
import type { Limits, Opened } from "./engine";

export type {
  PdfAppendError,
  PdfAppendErrorCode,
  PdfAppendedFile,
  PdfAppendNotice,
  PdfAppendResult,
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

const STATUS: Record<PdfAppendErrorCode, PdfAppendError["status"]> = {
  DAMAGED: 422,
  PASSWORD_REQUIRED: 422,
  RESTRICTED: 422,
  UNSUPPORTED: 422,
  TOO_LARGE: 413,
  TOO_MANY_PAGES: 413,
  FORM_NOT_FIRST: 422,
  SEVERAL_FORMS: 422,
  INVALID_INPUT: 400,
  ABORTED: 408,
  UNAVAILABLE: 503,
};
const refuse = (code: PdfAppendErrorCode, message: string, document?: number) =>
  fail<PdfAppendError>({ code, status: STATUS[code], message, ...(document === undefined ? {} : { document }) });
const invalid = (message: string) => refuse("INVALID_INPUT", message);

/** A call with one file has no position to name, and no reason or notice that needs a second file. */
const oneFile = (code: PdfAppendErrorCode): PdfErrorCode => {
  if (code === "FORM_NOT_FIRST" || code === "SEVERAL_FORMS") throw new Error(`One file cannot lead to ${code}.`);
  return code;
};
const aboutOneFile = ({ document: _, ...notice }: PdfAppendNotice): PdfNotice => {
  switch (notice.code) {
    case "comment_look_changed":
    case "tags_removed":
    case "metadata_removed":
    case "document_entry_shared":
    case "standard_unverified":
    case "multiple_invoices":
      throw new Error(`One file cannot lead to ${notice.code}.`);
    default:
      return notice;
  }
};
const changed = ({ bytes, notices }: PdfAppendedFile): PdfFile => ({ bytes, notices: notices.map(aboutOneFile) });

type Engine = typeof import("./engine");
type Work<T> = (engine: Engine, limits: Limits) => Promise<T | ReturnType<typeof invalid>>;
/** Loads the PDF library with the first call and turns every refusal into a result. */
const run = async <T>(options: PdfOptions, work: Work<T>): Promise<Result<T, PdfAppendError>> => {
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
/** The same for a function that takes one file. */
const runOne = async <T>(options: PdfOptions, work: Work<T>): Promise<PdfResult<T>> => {
  const result = await run(options, work);
  return result.ok ? result : fail({ code: oneFile(result.error.code), status: result.error.status, message: result.error.message });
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

/** Tells what a PDF contains, before anything changes it. */
const inspect = (file: Uint8Array, options: PdfOptions = {}): Promise<PdfResult<PdfInfo>> =>
  runOne(options, (engine, limits) => engine.inspect(file, limits));

/**
 * Puts files one after the other. The first one is the base: its title, settings, scripts and form fields stay. Pages,
 * attached files, bookmarks, layers and page numbers come from all files. No other file can have form fields.
 */
const append = (files: readonly Uint8Array[], options: PdfOptions = {}): Promise<PdfAppendResult> =>
  run(options, async (engine, limits) => {
    if (files.length === 0) return invalid("Name at least one file.");
    const opened = await engine.open(files, limits);
    return engine.assemble(
      opened,
      opened.flatMap(({ pages }, document) => pages.map((_, index) => ({ document, index, turn: 0 }))),
      limits,
    );
  });

/** Puts all pages in another order. `order` names every page once. */
const reorderPages = (file: Uint8Array, order: readonly number[], options: PdfOptions = {}): Promise<PdfResult<PdfFile>> =>
  runOne(options, async (engine, limits) => {
    const opened = await engine.open([file], limits);
    const list = indexes(order, opened[0]!);
    if (typeof list === "string") return invalid(list);
    if (list.length !== opened[0]!.pages.length) return invalid(`Name all ${opened[0]!.pages.length} pages.`);
    return changed(
      await engine.assemble(
        opened,
        list.map((index) => ({ document: 0, index, turn: 0 })),
        limits,
      ),
    );
  });

/** Turns pages clockwise from how they lie now. Without `pages` it turns all of them. */
const rotatePages = (
  file: Uint8Array,
  rotation: { degrees: 90 | 180 | 270; pages?: readonly number[] },
  options: PdfOptions = {},
): Promise<PdfResult<PdfFile>> =>
  runOne(options, async (engine, limits) => {
    if (![90, 180, 270].includes(rotation.degrees)) return invalid("Pages turn by 90, 180 or 270 degrees.");
    const opened = await engine.open([file], limits);
    const all = opened[0]!.pages.map((_, index) => index);
    const list = rotation.pages ? indexes(rotation.pages, opened[0]!) : all;
    if (typeof list === "string") return invalid(list);
    const turned = new Set(list);
    return changed(
      await engine.assemble(
        opened,
        all.map((index) => ({ document: 0, index, turn: turned.has(index) ? rotation.degrees : 0 })),
        limits,
      ),
    );
  });

/** Changes PDF files from bytes to bytes, in a browser and on a server. The files that go in are never changed. */
export const pdf = { inspect, append, reorderPages, rotatePages };
