import {
  PDFArray,
  PDFContext,
  PDFDict,
  PDFHeader,
  PDFHexString,
  PDFNull,
  PDFNumber,
  type PDFObject,
  PDFRawStream,
  type PDFRef,
} from "@cantoo/pdf-lib";
import type { PdfAttachmentInfo, PdfFile, PdfInfo, PdfNotice, PdfPageInfo } from "./contracts";
import { altered, Copier } from "./copy";
import { addedEntries, decisionOf, entriesOf, LEVEL_ENTRIES, PAGE_ENTRIES } from "./entries";
import { type Files, findFiles } from "./files";
import { checkFrame, frameOf, hasOnlyShownFiles } from "./frame";
import { listFields, nameFiles, writeBookmarks, writeForm, writeLabels, writeLayers, writeNames } from "./parts";
import { isText, MAX_DECODED, name, Pace, Refusal, Source, type SourcePage } from "./source";
import { writeFile } from "./write";

export const isRefusal = (error: unknown): error is Refusal => error instanceof Refusal;
export type Limits = { maxBytes: number; maxPages: number; signal?: AbortSignal };
export type Opened = { source: Source; pages: SourcePage[]; files: Files };
/** A page of the result: which page of the file (zero-based), and how far it turns clockwise. */
export type Pick = { index: number; turn: number };
/**
 * Something new on the finished pages. `key` stands for all of it in the ID of the file. `draw` gives the size of what does
 * not come from the file.
 */
export type Drawing = { key: string; draw: (out: PDFContext, pages: readonly PDFRef[], pace: Pace) => Promise<number> };

export const turnOf = (source: Source, page: SourcePage): PdfPageInfo["rotation"] => {
  const value = source.number(page.dict.get(name("Rotate"))) ?? source.number(page.inherited.get(name("Rotate"))) ?? 0;
  const turn = ((value % 360) + 360) % 360;
  return turn === 90 || turn === 180 || turn === 270 ? turn : 0;
};

/**
 * The visible part of a page before its rotation. `unit` is the length of 1 in points. Broken or missing boxes fall back
 * as readers do it.
 */
export const visibleBox = (source: Source, page: SourcePage) => {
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
  return { ...shown, unit: unit > 0 ? unit : 1 };
};
/** Width and height in points as a person sees the page. */
export const visibleSize = (source: Source, page: SourcePage) => {
  const { left, bottom, right, top, unit } = visibleBox(source, page);
  const round = (value: number) => Math.round(value * unit * 1000) / 1000;
  const [width, height] = [round(right - left), round(top - bottom)];
  return turnOf(source, page) % 180 === 0 ? { width, height } : { width: height, height: width };
};

const isDynamicForm = (source: Source) =>
  String(source.get(source.catalog.get(name("NeedsRendering")))) === "true" &&
  source.dict(source.catalog.get(name("AcroForm")))?.has(name("XFA")) === true;

/** No error of the library leaves this function. */
const guarded = async <T>(run: () => Promise<T>): Promise<T> => {
  try {
    return await run();
  } catch (error) {
    throw error instanceof Refusal ? error : new Refusal("DAMAGED", "The file is damaged.");
  }
};

export const checkSize = (file: Uint8Array, { maxBytes }: Limits, picture?: Uint8Array) => {
  if (file.byteLength + (picture?.byteLength ?? 0) > maxBytes) throw new Refusal("TOO_LARGE", `The file is larger than ${maxBytes} bytes.`);
};

export const open = async (file: Uint8Array, limits: Limits): Promise<Opened> => {
  checkSize(file, limits);
  const pace = new Pace(limits.signal);
  await pace.pause();
  return guarded(async () => {
    const read = await Source.read(file, pace);
    if (!read.source) {
      throw (await read.unlock(limits.signal))
        ? new Refusal("RESTRICTED", "The file is protected with an owner password.")
        : new Refusal("PASSWORD_REQUIRED", "The file opens only with a password.");
    }
    const { source } = read;
    if (isDynamicForm(source)) throw new Refusal("UNSUPPORTED", "The pages of this form are built by a program.");
    await source.load(pace);
    const pages = source.pages(limits.maxPages);
    return { source, pages, files: await findFiles(source, pages, pace) };
  });
};

export const inspect = async (file: Uint8Array, limits: Limits): Promise<PdfInfo> => {
  checkSize(file, limits);
  const pace = new Pace(limits.signal);
  await pace.pause();
  return guarded(async () => {
    const read = await Source.read(file, pace);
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
      attachments: [],
      dynamicForm: isDynamicForm(source),
    };
    /** Thousands of pages can share one list of files, and each entry gets a place in the answer. */
    const attach = (file: PdfAttachmentInfo) => {
      source.grow(64 + file.name.length);
      info.attachments.push(file);
    };
    for (const name of files.document.values()) attach({ name });
    for (const [index, page] of pages.entries()) {
      info.pages.push({ number: index + 1, ...visibleSize(source, page), rotation: turnOf(source, page) });
      for (const [file, name] of files.pages.get(page.ref) ?? []) if (!files.document.has(file)) attach({ name, page: index + 1 });
      if (pace.due) await pace.pause();
    }
    return info;
  });
};

const DPARTS = name("DPartRoot");

/** The standards that the file says it meets, for example `PDF/A-3B`. */
const standardsOf = async (source: Source, pace: Pace): Promise<string[]> => {
  const stream = source.get(source.catalog.get(name("Metadata")));
  if (!(stream instanceof PDFRawStream)) return [];
  let text: string;
  try {
    text = new TextDecoder().decode(await source.unpack(stream, { left: MAX_DECODED }, pace));
  } catch (error) {
    if (error instanceof Refusal && (error.code === "TOO_LARGE" || error.code === "ABORTED")) throw error;
    // No program can read it, so it says nothing.
    return [];
  }
  const value = (key: string) => new RegExp(`${key}(?:>|\\s*=\\s*["'])\\s*([^<"'\\s]+)`).exec(text)?.[1];
  const [archive, access] = [value("pdfaid:part"), value("pdfuaid:part")];
  return [...(archive ? [`PDF/A-${archive}${value("pdfaid:conformance") ?? ""}`] : []), ...(access ? [`PDF/UA-${access}`] : [])];
};

/** The second half of the file ID changes with the content. It is made from the input, so the same call gives the same file. */
const fileId = (source: Source, picks: readonly Pick[], objects: number, context: PDFContext, key = "") => {
  const first = source.get(source.array(source.trailer.get(name("ID")))[0]);
  if (!isText(first)) return undefined;
  const id = new Uint8Array(16);
  const text = `${[...first.asBytes()].join()} ${objects} ${picks.map((pick) => `${pick.index}:${pick.turn}`).join()}${key}`;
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

/** Writes a new file with the picked pages. Everything else of the file stays, or a notice names it. */
export const assemble = (opened: Opened, picks: readonly Pick[], limits: Limits, drawing?: Drawing): Promise<PdfFile> =>
  guarded(() => build(opened, picks, limits, drawing));

const build = async (
  { source, pages, files }: Opened,
  picks: readonly Pick[],
  limits: Limits,
  drawing: Drawing | undefined,
): Promise<PdfFile> => {
  const pace = new Pace(limits.signal);
  await pace.pause();
  source.begin();
  const out = PDFContext.create();
  const notices: PdfNotice[] = [];
  const notify = (notice: PdfNotice) => notices.push(notice);

  const refs = picks.map(() => out.nextRef());
  const kept = new Map<PDFRef, number>();
  for (const [position, pick] of picks.entries()) {
    const { ref } = pages[pick.index]!;
    if (!kept.has(ref)) kept.set(ref, position);
  }
  const moved = picks.some((pick, position) => pick.index !== position);
  const root = out.nextRef();
  const parts = new Map<string, PDFRef>([["Catalog", root]]);
  /** Where a part of the new frame stands. A reference may ask for it before the part is written. */
  const placeOf = (part: string) => {
    const ref = parts.get(part) ?? out.nextRef();
    parts.set(part, ref);
    return ref;
  };
  const copier = new Copier(source, out, pages, kept, refs, placeOf, files);
  copier.frame = await frameOf(source, pages, moved, pace);
  copier.strict = moved;

  // Attached files come first, because links name them by the keys that they get here.
  await nameFiles(copier, pace);
  const form = await writeForm(copier, out, notify, pace);
  const tagTree = source.dict(source.catalog.get(name("StructTreeRoot")));
  const tags = tagTree && copier.dictionary(tagTree);
  // What is written anew follows below.
  const skipped = source.entries(source.catalog).flatMap(([key]) => (decisionOf(source.nameOf(key), moved) === "kept" ? [] : [key]));
  // The pages that a person prints are stored as positions, which now mean other pages.
  const settings = source.dict(source.catalog.get(name("ViewerPreferences")));
  const range = name("PrintPageRange");
  if (settings?.has(range) && moved) {
    copier.replaced.set(settings, altered(source, settings, [[range, undefined]]));
    copier.lostEntries.add("ViewerPreferences.PrintPageRange");
  }
  // Each part of a mailing says only at which page it starts and ends. Other pages could now stand in between.
  if (moved && (source.catalog.has(DPARTS) || pages.some((page) => page.dict.has(name("DPart"))))) {
    copier.lostEntries.add("DPartRoot");
    skipped.push(DPARTS);
  }
  const catalog = copier.dictionary(source.catalog, new Set(skipped));
  const set = (key: string, value: PDFObject | undefined) => {
    if (!value || value === PDFNull) return;
    if (value instanceof PDFDict) out.assign(placeOf(key), value);
    catalog.set(name(key), value instanceof PDFDict ? placeOf(key) : value);
  };
  catalog.set(name("Type"), name("Catalog"));
  set("AcroForm", form);
  set("StructTreeRoot", tags);
  const start = source.catalog.get(name("OpenAction"));
  if (start) {
    const place = source.get(start) instanceof PDFArray ? copier.place(start) : copier.action(start);
    if (place) set("OpenAction", copier.copy(place));
    else if (source.get(start) instanceof PDFArray) copier.lostLinks++;
  }
  set("Outlines", await writeBookmarks(copier, out, notify, pace, () => placeOf("Outlines")));
  set(
    "PageLabels",
    writeLabels(
      copier,
      picks.map(({ index }) => index),
      out,
    ),
  );

  const tree = out.nextRef();
  for (const [position, pick] of picks.entries()) {
    const page = pages[pick.index]!;
    // Nobody knows whether another entry fits the page in its new place.
    const unknown = source.entries(moved ? page.dict : undefined).flatMap(([key]) => (PAGE_ENTRIES.has(source.nameOf(key)) ? [] : [key]));
    for (const key of unknown) copier.lostEntries.add(`Page.${source.nameOf(key)}`);
    const dict = copier.dictionary(page.dict, new Set([...unknown, ...["Parent", "Annots"].map(name), ...(moved ? [name("DPart")] : [])]));
    for (const [key, value] of page.inherited) if (!source.get(page.dict.get(key))) dict.set(key, copier.inherited(value));
    if (page.dict.has(name("Annots"))) dict.set(name("Annots"), copier.list(source.array(page.dict.get(name("Annots"))), true));
    const turn = (turnOf(source, page) + pick.turn) % 360;
    if (turn !== 0 || dict.has(name("Rotate"))) dict.set(name("Rotate"), PDFNumber.of(turn));
    dict.set(name("Type"), name("Page"));
    dict.set(name("Parent"), tree);
    out.assign(refs[position]!, dict);
    if (pace.due) await pace.pause();
  }
  // Groups of 50 pages, so that readers find a page of a long file quickly.
  // Some programs write their name or old entries here. As in a page, they stay if no page moves.
  const oldTop = moved ? undefined : source.dict(source.catalog.get(name("Pages")));
  const top = oldTop ? copier.dictionary(oldTop, LEVEL_ENTRIES) : PDFDict.withContext(out);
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

  const info = source.trailer.get(name("Info"));
  if (info) {
    const copy = copier.copy(info);
    out.trailerInfo.Info = copy instanceof PDFDict ? out.register(copy) : copy === PDFNull ? undefined : copy;
  }
  await copier.drain(pace);
  const { names, places, files: associated } = await writeNames(copier, out, notify, pace);
  set("Names", names);
  set("Dests", places);
  set("AF", associated);
  set("OCProperties", await writeLayers(copier, out, pace));
  await copier.drain(pace);
  const drawn = (await drawing?.draw(out, refs, pace)) ?? 0;
  out.assign(root, catalog);
  out.trailerInfo.Root = root;
  const written = await checkFrame(out, { root, info: out.trailerInfo.Info, pages: refs, levels }, pace);
  // The copy leaves such files out. This looks at the result itself, in case one found another way.
  const seen = [...copier.files].filter(([copy]) => written.has(copy)).map(([, file]) => file);
  if (seen.some((file) => copier.isLostFile(file)) || !hasOnlyShownFiles(out, written))
    throw new Refusal("DAMAGED", "The file hides an attached file.");

  if (copier.lostLinks > 0) notify({ code: "links_removed", count: copier.lostLinks });
  const shown = new Set(seen);
  const lost = [...[...files.all].flatMap(([file, name]) => (shown.has(file) ? [] : [name])), ...copier.strayFiles];
  for (const file of lost) source.grow(file.length);
  if (lost.length > 0) notify({ code: "attachments_removed", files: lost });
  const added = await addedEntries(source, { bookmarks: catalog.has(name("Outlines")), top: !moved }, pace);
  const gone = entriesOf(source).filter((entry) => decisionOf(entry, moved) === "gone");
  for (const entry of new Set([...copier.lostEntries, ...added, ...gone]))
    notify(entry === "AcroForm.XFA" ? { code: "xfa_removed" } : { code: "document_entry_removed", entry });
  const order = picks.map(({ index }) => index);
  if (catalog.has(name("StructTreeRoot")) && order.some((index, i) => i > 0 && index < order[i - 1]!))
    notify({ code: "reading_order_unchanged" });
  if (drawing) for (const standard of await standardsOf(source, pace)) notify({ code: "standard_unverified", standard });

  const { packed, version } = source;
  const [major, minor] = version;
  // A picture with transparency needs 1.4, and one with 16 bits for each color 1.5.
  const header = PDFHeader.forVersion(major, major === 1 && (packed || drawing) ? Math.max(5, minor) : minor);
  out.trailerInfo.ID = fileId(source, picks, out.largestObjectNumber, out, drawing?.key);
  return { bytes: await writeFile(out, header, packed, source.room + drawn, pace), notices };
};
