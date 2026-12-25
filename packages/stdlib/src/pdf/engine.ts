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
  type PDFRef,
} from "@cantoo/pdf-lib";
import type { PdfFile, PdfInfo, PdfNotice, PdfPageInfo } from "./contracts";
import { altered, Copier } from "./copy";
import { type Files, findFiles, listedFiles, reachedFrom } from "./files";
import { checkFrame, frameOf, hasOnlyShownFiles } from "./frame";
import {
  annotationsOf,
  isAnnotation,
  levelsOf,
  listFields,
  nameFiles,
  writeBookmarks,
  writeForms,
  writeLabels,
  writeLayers,
  writeNames,
} from "./parts";
import { Resources } from "./resources";
import { isText, name, Pace, perSource, Refusal, Source, type SourcePage } from "./source";
import { writeTags } from "./tags";
import { writeFile } from "./write";

export const isRefusal = (error: unknown): error is Refusal => error instanceof Refusal;
export type Limits = { maxBytes: number; maxPages: number; signal?: AbortSignal };
export type Opened = { source: Source; pages: SourcePage[]; files: Files };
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
    const pace = new Pace(limits.signal);
    await pace.pause();
    const entry = await step(document, async () => {
      const read = Source.read(file);
      if (!read.source) {
        throw (await read.unlock(limits.signal))
          ? new Refusal("RESTRICTED", "The file is protected with an owner password.")
          : new Refusal("PASSWORD_REQUIRED", "The file opens only with a password.");
      }
      if (isDynamicForm(read.source)) throw new Refusal("UNSUPPORTED", "The pages of this form are built by a program.");
      read.source.document = document;
      await read.source.load(pace);
      const pages = read.source.pages(left);
      return { source: read.source, pages, files: await findFiles(read.source, pages, pace) };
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
    const source = read.source ?? (await read.unlock(limits.signal));
    if (!source) return { protection: "password" };
    await source.load(pace);
    const pages = source.pages(limits.maxPages);
    const fields = await listFields(source, pages, pace);
    const files = await findFiles(source, pages, pace);
    const info: PdfInfo = {
      protection: read.source ? "none" : "restricted",
      pages: [],
      fields: fields.map(({ name, kind }) => ({ name, kind })),
      signatures: fields.filter((field) => field.signed).map((field) => field.name),
      attachments: [...files.document.values()].map((name) => ({ name })),
      dynamicForm: isDynamicForm(source),
    };
    for (const [index, page] of pages.entries()) {
      const rotation = turnOf(source, page);
      const { width, height } = visibleSize(source, page);
      const sideways = rotation === 90 || rotation === 270;
      info.pages.push({ number: index + 1, width: sideways ? height : width, height: sideways ? width : height, rotation });
      for (const [file, name] of files.pages.get(page.ref) ?? [])
        if (!files.document.has(file)) info.attachments.push({ name, page: index + 1 });
      if (pace.due) await pace.pause();
    }
    return info;
  });
};

const frames = perSource((_: Source) => new Map<string, Copier["frame"]>());
/** Comments and fields on all pages, and the videos among them by title. */
const onPages = perSource((source: Source, pages: readonly SourcePage[]) => {
  const places = new Set(annotationsOf(source, pages).filter((value) => isAnnotation(source, value)));
  const videos = new Map<string, PDFObject[]>();
  for (const value of places) {
    const dict = source.dict(value);
    const title = source.get(dict?.get(name("Subtype"))) === name("Movie") ? source.text(dict?.get(name("T"))) : undefined;
    if (title === undefined) continue;
    const list = videos.get(title);
    if (list) list.push(value);
    else videos.set(title, [value]);
  }
  return { places, videos };
});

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
/** They describe all pages, for example with the data of every letter in a mailing. Nobody can tell what belongs to which page. */
const ABOUT_PAGES = ["DPartRoot", "SpiderInfo"];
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
export const assemble = (opened: readonly Opened[], picks: readonly Pick[], limits: Limits): Promise<PdfFile> =>
  step(opened.length === 1 ? 0 : undefined, () => build(opened, picks, limits));

const build = async (opened: readonly Opened[], picks: readonly Pick[], limits: Limits): Promise<PdfFile> => {
  const pace = new Pace(limits.signal);
  await pace.pause();
  for (const { source } of opened) source.begin();
  const out = PDFContext.create();
  const notices: PdfNotice[] = [];
  const notify = (notice: PdfNotice) => notices.push(notice);

  const refs = picks.map(() => out.nextRef());
  const kept = opened.map(() => new Map<PDFRef, number>());
  for (const [position, pick] of picks.entries()) {
    const { ref } = opened[pick.document]!.pages[pick.index]!;
    if (!kept[pick.document]!.has(ref)) kept[pick.document]!.set(ref, position);
  }
  const base = opened[0]!.source;
  const incomplete = opened[0]!.pages.some((page) => !kept[0]!.has(page.ref));
  const root = out.nextRef();
  const parts = new Map<string, PDFRef>([["Catalog", root]]);
  /** Where a part of the new frame stands. A reference may ask for it before the part is written. */
  const placeOf = (part: string) => {
    const ref = parts.get(part) ?? out.nextRef();
    parts.set(part, ref);
    return ref;
  };
  const copiers: Copier[] = [];
  for (const [document, { source, pages, files }] of opened.entries())
    copiers.push(
      await step(document, async () => {
        const copier = new Copier(source, out, pages, kept[document]!, refs, placeOf, files);
        const partial = document > 0 || incomplete;
        const dropNames = (key: string) => document > 0 || (incomplete ? key !== "JavaScript" : key === "Dests" || key === "EmbeddedFiles");
        const known = frames(source);
        const kind = `${document > 0} ${incomplete}`;
        copier.frame = known.get(kind) ?? (await frameOf(source, pages, { partial, dropTags: document > 0, dropNames }, pace));
        known.set(kind, copier.frame);
        copier.dropTags = document > 0;
        copier.resolveNames = document > 0;
        copier.shared = opened.length > 1;
        copier.dropThreads = partial;
        const { places, videos } = onPages(source, pages);
        copier.onPages = places;
        copier.lostVideo = (title) => videos.get(title)?.every((video) => copier.isGone(video)) === true;
        // What lies on a page goes with it, unless it lies on a page of the result as well.
        // A field stays with all levels above it, even if one of them is also a place on a page that is left out.
        const inside = new Set(
          annotationsOf(
            source,
            pages.filter((page) => kept[document]!.has(page.ref)),
          ),
        );
        const levels = (await levelsOf(source, inside, pace)).keys();
        copier.shown = new Set([...inside, ...levels]);
        for (const value of copier.shown) {
          if (pace.due) await pace.pause();
          const dict = source.dict(value);
          if (dict?.has(name("Rect")) && !inside.has(value))
            copier.replaced.set(
              dict,
              altered(
                dict,
                ["Type", "Subtype", "Rect", "AP", "AS", "P"].map((key) => [name(key), undefined]),
              ),
            );
        }
        if (document === 0 && incomplete) {
          copier.resources = new Resources(copier, out);
          await copier.resources.form(copier.shown, [...inside], pages, pace);
        }
        return copier;
      }),
    );
  const first = copiers[0]!;

  const { catalog, set } = await step(undefined, async () => {
    // Files, forms and tags come first: they decide what gets another name and which further objects stay out.
    await nameFiles(copiers, pace);
    const form = await writeForms(copiers, out, notify, pace);
    const tags = await writeTags(first, out, pace);
    const written = new Set<PDFName>([
      ...[...HANDLED, ...(incomplete ? ABOUT_PAGES : [])].map(name),
      ...first.unknown(base.catalog, "Catalog"),
    ]);
    const catalog = first.dictionary(base.catalog, written);
    const set = (key: string, value: PDFObject | undefined) => {
      if (!value || value === PDFNull) return;
      if (value instanceof PDFDict) out.assign(placeOf(key), value);
      catalog.set(name(key), value instanceof PDFDict ? placeOf(key) : value);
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
      const place = base.get(start) instanceof PDFArray ? first.place(start) : first.action(start);
      if (place) set("OpenAction", first.copy(place));
      else if (base.get(start) instanceof PDFArray) first.lostLinks++;
    }
    set("Outlines", await writeBookmarks(copiers, out, notify, pace, () => placeOf("Outlines")));
    set(
      "PageLabels",
      writeLabels(
        picks.map((pick) => ({ copier: copiers[pick.document]!, index: pick.index })),
        out,
      ),
    );
    const threads = base.catalog.get(name("Threads"));
    if (threads && !incomplete) set("Threads", first.copy(threads));
    return { catalog, set };
  });

  const tree = out.nextRef();
  for (const [position, pick] of picks.entries()) {
    await step(pick.document, async () => {
      const { source, pages } = opened[pick.document]!;
      const page = pages[pick.index]!;
      const copier = copiers[pick.document]!;
      const partial = pick.document > 0 || incomplete;
      const resources = await copier.resources?.page(page, pace);
      const byTags = source.get(page.dict.get(name("Tabs"))) === name("S");
      const dict = copier.dictionary(
        page.dict,
        new Set([
          ...["Parent", "Annots", ...(partial ? ["B", "DPart"] : []), ...(pick.document > 0 && byTags ? ["Tabs"] : [])].map(name),
          ...copier.unknown(page.dict, "Page"),
        ]),
      );
      for (const [key, value] of page.inherited) if (!source.get(page.dict.get(key))) dict.set(key, copier.inherited(value));
      if (resources) dict.set(name("Resources"), resources);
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
  const top = PDFDict.withContext(out);
  const levels = new Set([tree]);
  const level = (list: readonly PDFRef[], dict: PDFDict, count: number) => {
    const kids = PDFArray.withContext(out);
    for (const ref of list) kids.push(ref);
    dict.set(name("Type"), name("Pages"));
    dict.set(name("Kids"), kids);
    dict.set(name("Count"), PDFNumber.of(count));
  };
  if (refs.length <= 50) level(refs, top, refs.length);
  else {
    const groups: PDFRef[] = [];
    for (let from = 0; from < refs.length; from += 50) {
      const group = PDFDict.withContext(out);
      const ref = out.register(group);
      levels.add(ref);
      const members = refs.slice(from, from + 50);
      level(members, group, members.length);
      group.set(name("Parent"), tree);
      for (const member of members) out.lookup(member, PDFDict).set(name("Parent"), ref);
      groups.push(ref);
    }
    level(groups, top, refs.length);
  }
  out.assign(tree, top);
  catalog.set(name("Pages"), tree);

  await step(0, () => {
    const info = base.trailer.get(name("Info"));
    if (info) {
      const copy = first.copy(info);
      out.trailerInfo.Info = copy instanceof PDFDict ? out.register(copy) : copy === PDFNull ? undefined : copy;
    }
  });
  const drain = async () => {
    for (const [document, copier] of copiers.entries()) await step(document, () => copier.drain(pace));
  };
  await drain();
  // A list of the document may name a file of a picture that the pages share but only one draws. Now it is clear which.
  if (first.resources && opened[0]!.files.pages.size > 0) first.placed = await reachedFrom(out, refs, parts.get("StructTreeRoot"), pace);
  await step(undefined, async () => {
    const { names, places, files } = await writeNames(copiers, out, notify, pace);
    set("Names", names);
    set("Dests", places);
    set("AF", files);
  });
  const layers = await step(undefined, () => writeLayers(copiers, out, notify, pace));
  if (layers) {
    out.assign(placeOf("OCProperties"), layers);
    catalog.set(name("OCProperties"), placeOf("OCProperties"));
  }
  await drain();
  for (const copier of copiers) copier.dropLostFiles();
  out.assign(root, catalog);
  out.trailerInfo.Root = root;
  const written = await checkFrame(out, { root, info: out.trailerInfo.Info, pages: refs, levels }, pace);
  // The copy leaves such files out. This looks at the result itself, in case one found another way.
  const seen = copiers.flatMap((copier) =>
    [...copier.files].filter(([copy]) => written.has(copy)).map(([, file]) => copier.isLostFile(file)),
  );
  if (seen.includes(true) || !hasOnlyShownFiles(out, written)) throw new Refusal("DAMAGED", "The file hides an attached file.");

  for (const [document, { source }] of opened.entries())
    await step(document, () => {
      const copier = copiers[document]!;
      if (copier.lostLinks > 0) notify({ code: "links_removed", document, count: copier.lostLinks });
      const { files } = opened[document]!;
      const kept = new Set([...copier.files].flatMap(([copy, file]) => (written.has(copy) ? [file] : [])));
      const lost = [...[...files.all].flatMap(([file, name]) => (kept.has(file) ? [] : [name])), ...copier.strayFiles];
      if (lost.length > 0) notify({ code: "attachments_removed", document, files: lost });
      if (copier.resources?.unread) notify({ code: "unused_content_kept", document });
      const said = new Set<string>();
      const dropped = (entry: string) => {
        if (!said.has(entry)) notify({ code: "document_entry_removed", document, entry });
        said.add(entry);
      };
      if (source.catalog.has(name("Perms"))) dropped("Perms");
      if (source.catalog.has(name("Threads")) && (document > 0 || incomplete)) dropped("Threads");
      for (const entry of copier.lostEntries) dropped(entry);
      if (incomplete) for (const key of ABOUT_PAGES) if (document === 0 && source.catalog.has(name(key))) dropped(key);
      if (document === 0) return;
      if (source.catalog.has(name("StructTreeRoot"))) notify({ code: "tags_removed", document });
      if (source.catalog.has(name("Metadata")) || (source.dict(source.trailer.get(name("Info")))?.keys().length ?? 0) > 0)
        notify({ code: "metadata_removed", document });
      const handled = new Set(HANDLED.filter((key) => key !== "OpenAction"));
      for (const key of source.catalog.keys()) if (source.catalog.has(key) && !handled.has(key.decodeText())) dropped(key.decodeText());
      const names = source.dict(source.catalog.get(name("Names")));
      for (const key of names?.keys() ?? [])
        if (!["Dests", "EmbeddedFiles"].includes(key.decodeText())) dropped(`Names.${key.decodeText()}`);
    });
  await step(undefined, () => {
    const order = picks.filter((pick) => pick.document === 0).map((pick) => pick.index);
    if (catalog.has(name("StructTreeRoot")) && order.some((index, i) => i > 0 && index < order[i - 1]!))
      notify({ code: "reading_order_unchanged", document: 0 });
    if (opened.length > 1) {
      const xmp = readText(base, base.catalog.get(name("Metadata")));
      const value = (key: string) => new RegExp(`${key}(?:>|\\s*=\\s*["'])\\s*([^<"'\\s]+)`).exec(xmp)?.[1];
      const [archive, access] = [value("pdfaid:part"), value("pdfuaid:part")];
      if (archive) notify({ code: "standard_unverified", document: 0, standard: `PDF/A-${archive}${value("pdfaid:conformance") ?? ""}` });
      if (access) notify({ code: "standard_unverified", document: 0, standard: `PDF/UA-${access}` });
      const invoices = opened.flatMap(({ source }) => [...listedFiles(source).values()].filter((file) => INVOICES.has(file.toLowerCase())));
      if (invoices.length > 1)
        notify({
          code: "multiple_invoices",
          document: opened.findIndex(({ source }) => [...listedFiles(source).values()].some((file) => INVOICES.has(file.toLowerCase()))),
          files: invoices,
        });
    }
  });

  const packed = base.packed;
  const [major, minor] = opened.map(({ source }) => source.version).reduce((a, b) => (b[0] * 10 + b[1] > a[0] * 10 + a[1] ? b : a));
  const header = PDFHeader.forVersion(major, major === 1 && packed ? Math.max(5, minor) : minor);
  out.trailerInfo.ID = await step(0, () => fileId(base, picks, out.largestObjectNumber, out));
  return { bytes: await writeFile(out, header, packed, pace), notices };
};
