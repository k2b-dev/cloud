import {
  decodePDFRawStream,
  PDFArray,
  PDFContext,
  PDFDict,
  PDFHeader,
  PDFHexString,
  type PDFName,
  PDFNull,
  PDFNumber,
  type PDFObject,
  PDFRawStream,
  PDFRef,
  PDFStreamWriter,
  PDFWriter,
} from "@cantoo/pdf-lib";
import type { PdfFile, PdfInfo, PdfNotice, PdfPageInfo } from "./contracts";
import { Copier } from "./copy";
import {
  above,
  altered,
  documentFiles,
  listFields,
  listFiles,
  pageFiles,
  writeBookmarks,
  writeForms,
  writeLabels,
  writeLayers,
  writeNames,
  writeTags,
} from "./parts";
import { isText, name, Pace, Refusal, Source, type SourcePage } from "./source";

export const isRefusal = (error: unknown): error is Refusal => error instanceof Refusal;
export type Limits = { maxBytes: number; maxPages: number; signal?: AbortSignal };
export type Opened = { source: Source; pages: SourcePage[] };
/** A page of the result: which file, which page of it (zero-based), and how far it turns clockwise. */
export type Pick = { document: number; index: number; turn: number };

const turnOf = (source: Source, page: SourcePage): PdfPageInfo["rotation"] => {
  const value = source.number(page.dict.get(name("Rotate"))) ?? source.number(page.inherited.get(name("Rotate"))) ?? 0;
  const turn = ((value % 360) + 360) % 360;
  return turn === 90 || turn === 180 || turn === 270 ? turn : 0;
};

/** The visible part of a page. Broken or missing boxes fall back as readers do it. */
const visibleSize = (source: Source, page: SourcePage) => {
  const box = (key: string) => {
    const own = page.dict.get(name(key));
    const values = source.array(source.get(own) ? own : page.inherited.get(name(key))).map((value) => source.number(value) ?? Number.NaN);
    if (values.length !== 4 || values.some(Number.isNaN)) return undefined;
    const [a, b, c, d] = values as [number, number, number, number];
    const [left, bottom, right, top] = [Math.min(a, c), Math.min(b, d), Math.max(a, c), Math.max(b, d)];
    return right > left && top > bottom ? { left, bottom, right, top } : undefined;
  };
  const media = box("MediaBox") ?? { left: 0, bottom: 0, right: 612, top: 792 };
  const crop = box("CropBox") ?? media;
  const cut = {
    left: Math.max(media.left, crop.left),
    bottom: Math.max(media.bottom, crop.bottom),
    right: Math.min(media.right, crop.right),
    top: Math.min(media.top, crop.top),
  };
  const shown = cut.right > cut.left && cut.top > cut.bottom ? cut : media;
  const unit = source.number(page.dict.get(name("UserUnit"))) ?? 1;
  const scale = unit > 0 ? unit : 1;
  const round = (value: number) => Math.round(value * scale * 1000) / 1000;
  return { width: round(shown.right - shown.left), height: round(shown.top - shown.bottom) };
};

const isDynamicForm = (source: Source) =>
  String(source.get(source.catalog.get(name("NeedsRendering")))) === "true" &&
  source.dict(source.catalog.get(name("AcroForm")))?.has(name("XFA")) === true;

/** Runs one step for the file at `document`. No error of the library leaves this function. */
const step = async <T>(document: number | undefined, run: () => T | Promise<T>): Promise<T> => {
  try {
    return await run();
  } catch (error) {
    if (error instanceof Refusal)
      throw error.document === undefined && error.code !== "ABORTED" ? new Refusal(error.code, error.message, document) : error;
    throw new Refusal("DAMAGED", "The file is damaged.", document);
  }
};

const checkSize = (files: readonly Uint8Array[], { maxBytes }: Limits) => {
  let total = 0;
  for (const file of files) total += file.byteLength;
  if (total > maxBytes) throw new Refusal("TOO_LARGE", `The files are larger than ${maxBytes} bytes.`);
};

export const open = async (files: readonly Uint8Array[], limits: Limits): Promise<Opened[]> => {
  checkSize(files, limits);
  const opened: Opened[] = [];
  let left = limits.maxPages;
  for (const [document, file] of files.entries()) {
    await new Pace(limits.signal).pause();
    const entry = await step(document, async () => {
      const read = Source.read(file);
      if (read.encrypted) {
        const readableWithout = await Source.unlock(file);
        throw readableWithout
          ? new Refusal("RESTRICTED", "The file is protected against changes.")
          : new Refusal("PASSWORD_REQUIRED", "The file opens only with a password.");
      }
      if (isDynamicForm(read.source)) throw new Refusal("UNSUPPORTED", "The pages of this form are built by a program.");
      return { source: read.source, pages: read.source.pages(left) };
    });
    left -= entry.pages.length;
    opened.push(entry);
  }
  return opened;
};

export const inspect = async (file: Uint8Array, limits: Limits): Promise<PdfInfo> => {
  checkSize([file], limits);
  const pace = new Pace(limits.signal);
  await pace.pause();
  return step(undefined, async () => {
    const read = Source.read(file);
    const source = read.encrypted ? await Source.unlock(file) : read.source;
    if (!source) return { protection: "password" };
    const pages = source.pages(limits.maxPages);
    const fields = listFields(source);
    const info: PdfInfo = {
      protection: read.encrypted ? "restricted" : "none",
      pages: [],
      fields: fields.map(({ name, kind }) => ({ name, kind })),
      signatures: fields.filter((field) => field.signed).map((field) => field.name),
      attachments: listFiles(source).map((name) => ({ name })),
      dynamicForm: isDynamicForm(source),
    };
    for (const [index, page] of pages.entries()) {
      const rotation = turnOf(source, page);
      const { width, height } = visibleSize(source, page);
      const sideways = rotation === 90 || rotation === 270;
      info.pages.push({ number: index + 1, width: sideways ? height : width, height: sideways ? width : height, rotation });
      for (const { name } of pageFiles(source, page)) info.attachments.push({ name, page: index + 1 });
      if (pace.due) await pace.pause();
    }
    return info;
  });
};

/** What `writeCatalog` builds itself or reports in another way. */
const HANDLED = [
  "Type",
  "Pages",
  "Version",
  "AcroForm",
  "Outlines",
  "Names",
  "Dests",
  "AF",
  "OCProperties",
  "PageLabels",
  "StructTreeRoot",
  "MarkInfo",
  "Metadata",
  "Threads",
  "Perms",
  "OpenAction",
];
const INVOICES = new Set(["factur-x.xml", "zugferd-invoice.xml", "xrechnung.xml"]);

const readText = (source: Source, value: PDFObject | undefined) => {
  const stream = source.get(value);
  if (!(stream instanceof PDFRawStream)) return "";
  try {
    return new TextDecoder().decode(decodePDFRawStream(stream).getBytes(1024 * 1024));
  } catch {
    return "";
  }
};

/** The second half of the file ID changes with the content. It is made from the input, so the same call gives the same file. */
const fileId = (source: Source, picks: readonly Pick[], objects: number, context: PDFContext) => {
  const first = source.get(source.array(source.trailer.get(name("ID")))[0]);
  if (!isText(first)) return undefined;
  const id = new Uint8Array(16);
  const text = `${[...first.asBytes()].join()} ${objects} ${picks.map((pick) => `${pick.document}:${pick.index}:${pick.turn}`).join()}`;
  for (let part = 0; part < 4; part++) {
    let hash = 0x811c9dc5 ^ part;
    for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
    new DataView(id.buffer).setUint32(part * 4, hash >>> 0);
  }
  const list = PDFArray.withContext(context);
  list.push(PDFHexString.fromBytes(first.asBytes()));
  list.push(PDFHexString.fromBytes(id));
  return list;
};

/**
 * Writes a new file with the picked pages. The first file is the base: its settings, metadata and scripts stay. Of the
 * other files come pages, fields, attached files, bookmarks, named places, layers and page numbers.
 */
export const assemble = async (opened: readonly Opened[], picks: readonly Pick[], limits: Limits): Promise<PdfFile> => {
  const pace = new Pace(limits.signal);
  await pace.pause();
  const out = PDFContext.create();
  const notices: PdfNotice[] = [];
  const notify = (notice: PdfNotice) => notices.push(notice);

  const refs = picks.map(() => out.nextRef());
  const kept = opened.map(() => new Map<PDFRef, PDFRef>());
  for (const [position, pick] of picks.entries()) {
    const { ref } = opened[pick.document]!.pages[pick.index]!;
    if (!kept[pick.document]!.has(ref)) kept[pick.document]!.set(ref, refs[position]!);
  }
  const copiers = await Promise.all(
    opened.map(({ source, pages }, document) =>
      step(document, () => {
        const copier = new Copier(source, out, pages, kept[document]!);
        copier.dropTags = document > 0;
        copier.resolveNames = document > 0;
        // What lies on a page goes with it, unless it lies on a page of the result as well.
        const annotations = (list: readonly SourcePage[]) => list.flatMap((page) => source.array(page.dict.get(name("Annots"))));
        // A field stays with all levels above it, even if one of them is also a place on a page that is left out.
        const inside = annotations(pages.filter((page) => kept[document]!.has(page.ref)));
        copier.shown = new Set(inside.flatMap((value) => [value, ...above(source, value)]));
        for (const value of copier.shown) {
          const dict = source.dict(value);
          if (dict?.has(name("Rect")) && !inside.includes(value))
            copier.replaced.set(
              dict,
              altered(
                dict,
                ["Type", "Subtype", "Rect", "AP", "AS", "P"].map((key) => [name(key), undefined]),
              ),
            );
        }
        for (const value of annotations(pages.filter((page) => !kept[document]!.has(page.ref))))
          if (value instanceof PDFRef && !copier.shown.has(value)) copier.removed.add(value);
        return copier;
      }),
    ),
  );
  const base = opened[0]!.source;
  const first = copiers[0]!;
  const incomplete = opened[0]!.pages.some((page) => !kept[0]!.has(page.ref));

  const catalog = await step(undefined, () => {
    // Forms and tags come first: they decide which further objects stay out of the result.
    const form = writeForms(copiers, out, notify);
    const tags = writeTags(first, out);
    const written = new Set<PDFName>(HANDLED.map(name));
    const catalog = first.dictionary(base.catalog, written);
    const set = (key: string, value: PDFObject | undefined) => {
      if (value && value !== PDFNull) catalog.set(name(key), value instanceof PDFDict ? out.register(value) : value);
    };
    catalog.set(name("Type"), name("Catalog"));
    set("AcroForm", form);
    set("StructTreeRoot", tags);
    for (const key of ["MarkInfo", "Metadata"]) {
      const value = base.catalog.get(name(key));
      if (value) set(key, first.copy(value));
    }
    const start = base.catalog.get(name("OpenAction"));
    if (start) {
      const place = base.get(start) instanceof PDFArray ? first.place(start) : first.isLostJump(start) ? undefined : start;
      if (place) set("OpenAction", first.copy(place));
      else first.lostLinks++;
    }
    set("Outlines", writeBookmarks(copiers, out, notify));
    const { names, places, files } = writeNames(copiers, out, notify);
    set("Names", names);
    set("Dests", places);
    set("AF", files);
    set("OCProperties", writeLayers(copiers, out, notify));
    set(
      "PageLabels",
      writeLabels(
        picks.map((pick) => ({ copier: copiers[pick.document]!, index: pick.index })),
        out,
      ),
    );
    const threads = base.catalog.get(name("Threads"));
    if (threads && !incomplete) set("Threads", first.copy(threads));
    return catalog;
  });

  const tree = out.nextRef();
  for (const [position, pick] of picks.entries()) {
    await step(pick.document, () => {
      const { source, pages } = opened[pick.document]!;
      const page = pages[pick.index]!;
      const copier = copiers[pick.document]!;
      const partial = pick.document > 0 || incomplete;
      const dict = copier.dictionary(
        page.dict,
        new Set(["Parent", "Annots", ...(partial ? ["B"] : []), ...(pick.document > 0 ? ["Tabs"] : [])].map(name)),
      );
      for (const [key, value] of page.inherited) if (!source.get(page.dict.get(key))) dict.set(key, copier.copy(value));
      if (page.dict.has(name("Annots"))) dict.set(name("Annots"), copier.list(source.array(page.dict.get(name("Annots"))), true));
      const turn = (turnOf(source, page) + pick.turn) % 360;
      if (turn !== 0 || dict.has(name("Rotate"))) dict.set(name("Rotate"), PDFNumber.of(turn));
      dict.set(name("Type"), name("Page"));
      dict.set(name("Parent"), tree);
      out.assign(refs[position]!, dict);
    });
    if (pace.due) await pace.pause();
  }
  // Groups of 50 pages, so that readers find a page of a long file quickly.
  const root = PDFDict.withContext(out);
  const level = (list: readonly PDFRef[], dict: PDFDict, count: number) => {
    const kids = PDFArray.withContext(out);
    for (const ref of list) kids.push(ref);
    dict.set(name("Type"), name("Pages"));
    dict.set(name("Kids"), kids);
    dict.set(name("Count"), PDFNumber.of(count));
  };
  if (refs.length <= 50) level(refs, root, refs.length);
  else {
    const groups: PDFRef[] = [];
    for (let from = 0; from < refs.length; from += 50) {
      const group = PDFDict.withContext(out);
      const ref = out.register(group);
      const members = refs.slice(from, from + 50);
      level(members, group, members.length);
      group.set(name("Parent"), tree);
      for (const member of members) out.lookup(member, PDFDict).set(name("Parent"), ref);
      groups.push(ref);
    }
    level(groups, root, refs.length);
  }
  out.assign(tree, root);
  catalog.set(name("Pages"), tree);

  const info = base.trailer.get(name("Info"));
  if (info) {
    const copy = first.copy(info);
    out.trailerInfo.Info = copy instanceof PDFDict ? out.register(copy) : copy === PDFNull ? undefined : copy;
  }
  for (const [document, copier] of copiers.entries()) await step(document, () => copier.drain(pace));

  await step(undefined, () => {
    for (const [document, { source }] of opened.entries()) {
      const copier = copiers[document]!;
      if (copier.lostLinks > 0) notify({ code: "links_removed", document, count: copier.lostLinks });
      const staying = new Set<PDFDict | undefined>(documentFiles(source).keys());
      const [inside, outside] = [true, false].map((state) =>
        opened[document]!.pages.filter((page) => kept[document]!.has(page.ref) === state).flatMap((page) => pageFiles(source, page)),
      ) as [ReturnType<typeof pageFiles>, ReturnType<typeof pageFiles>];
      for (const { file } of inside) staying.add(file);
      const files = outside.filter(({ file }) => !staying.has(file)).map((entry) => entry.name);
      if (files.length > 0) notify({ code: "attachments_removed", document, files });
      const dropped = (entry: string) => notify({ code: "document_entry_removed", document, entry });
      if (source.catalog.has(name("Perms"))) dropped("Perms");
      if (source.catalog.has(name("Threads")) && (document > 0 || incomplete)) dropped("Threads");
      if (document === 0) continue;
      if (source.catalog.has(name("StructTreeRoot"))) notify({ code: "tags_removed", document });
      if (source.catalog.has(name("Metadata")) || (source.dict(source.trailer.get(name("Info")))?.keys().length ?? 0) > 0)
        notify({ code: "metadata_removed", document });
      const handled = new Set(HANDLED.filter((key) => key !== "OpenAction"));
      for (const key of source.catalog.keys()) if (source.catalog.has(key) && !handled.has(key.decodeText())) dropped(key.decodeText());
      const names = source.dict(source.catalog.get(name("Names")));
      for (const key of names?.keys() ?? [])
        if (!["Dests", "EmbeddedFiles"].includes(key.decodeText())) dropped(`Names.${key.decodeText()}`);
    }
    const order = picks.filter((pick) => pick.document === 0).map((pick) => pick.index);
    if (catalog.has(name("StructTreeRoot")) && order.some((index, i) => i > 0 && index < order[i - 1]!))
      notify({ code: "reading_order_unchanged", document: 0 });
    if (opened.length > 1) {
      const xmp = readText(base, base.catalog.get(name("Metadata")));
      const value = (key: string) => new RegExp(`pdfaid:${key}(?:>|\\s*=\\s*["'])\\s*([^<"'\\s]+)`).exec(xmp)?.[1];
      const part = value("part");
      if (part) notify({ code: "standard_unverified", document: 0, standard: `PDF/A-${part}${value("conformance") ?? ""}` });
      const invoices = opened.flatMap(({ source }) => listFiles(source).filter((file) => INVOICES.has(file.toLowerCase())));
      if (invoices.length > 1)
        notify({
          code: "multiple_invoices",
          document: opened.findIndex(({ source }) => listFiles(source).some((file) => INVOICES.has(file.toLowerCase()))),
          files: invoices,
        });
    }
  });

  out.trailerInfo.Root = out.register(catalog);
  const packed = base.packed;
  const [major, minor] = opened.map(({ source }) => source.version).reduce((a, b) => (b[0] * 10 + b[1] > a[0] * 10 + a[1] ? b : a));
  out.header = PDFHeader.forVersion(major, major === 1 && packed ? Math.max(5, minor) : minor);
  out.trailerInfo.ID = fileId(base, picks, out.largestObjectNumber, out);
  const bytes = await step(undefined, () => write(out, packed, limits.signal));
  return { bytes, notices };
};

/** The library writes in steps but knows no signal, so a cancelled call stops waiting for it. */
const write = async (out: PDFContext, packed: boolean, signal: AbortSignal | undefined): Promise<Uint8Array<ArrayBuffer>> => {
  const writer = packed ? PDFStreamWriter.forContext(out, 200) : PDFWriter.forContext(out, 200);
  if (!signal) return new Uint8Array(await writer.serializeToBuffer());
  let stop = () => {};
  const aborted = new Promise<never>((_, reject) => {
    stop = () => reject(new Refusal("ABORTED", "The work was cancelled."));
    if (signal.aborted) stop();
    signal.addEventListener("abort", stop, { once: true });
  });
  try {
    return new Uint8Array(await Promise.race([writer.serializeToBuffer(), aborted]));
  } finally {
    signal.removeEventListener("abort", stop);
  }
};
