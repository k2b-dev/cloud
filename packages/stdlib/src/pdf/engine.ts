import {
  PDFArray,
  PDFContext,
  PDFDict,
  PDFHeader,
  PDFHexString,
  PDFName,
  PDFNull,
  PDFNumber,
  type PDFObject,
  PDFRawStream,
  PDFRef,
  type PDFString,
} from "@cantoo/pdf-lib";
import type {
  PdfAppendErrorCode,
  PdfAppendNotice,
  PdfAttachmentInfo,
  PdfInfo,
  PdfLeftOutNotice,
  PdfNotice,
  PdfPageInfo,
} from "./contracts";
import { altered, Copier } from "./copy";
import { addedEntries, decisionOf, ENTRIES, entriesOf, LEVEL_ENTRIES, PAGE_ENTRIES } from "./entries";
import { type Files, findFiles, streamsOf } from "./files";
import { checkForms } from "./forms";
import { checkFrame, frameOf, hasOnlyShownFiles, REBUILT } from "./frame";
import { allRoles } from "./grammar";
import { type Built, Join, type Joining } from "./join";
import { LeaveOut } from "./leave-out";
import {
  firstNames,
  hasOpenComments,
  listFields,
  nameFiles,
  writeBookmarks,
  writeForm,
  writeLabels,
  writeLayers,
  writeNames,
} from "./parts";
import { Resources } from "./resources";
import { isText, name, Pace, partsOf, perSource, Refusal, Source, type SourcePage } from "./source";
import { writeFile } from "./write";

export const isRefusal = (error: unknown): error is Refusal => error instanceof Refusal;
export type Limits = { maxBytes: number; maxPages: number; signal?: AbortSignal };
export type Opened = { source: Source; pages: SourcePage[]; files: Files };
/** A page of the result: which page of the file (zero-based), and how far it turns clockwise. */
export type Pick = { index: number; turn: number };

const ROTATE = name("Rotate");
const RESOURCES = name("Resources");
const TAGS = name("StructTreeRoot");
/** What `MarkInfo` says about the tags. */
const MARKS = ["Marked", "Suspects", "UserProperties"].map(name);
const turnOf = (source: Source, page: SourcePage): PdfPageInfo["rotation"] => {
  // Viewers do different things with a text in place of the number.
  const value = (source.entry(page.dict, ROTATE, "number") ?? source.typed(page.inherited.get(ROTATE), ROTATE, "number"))?.asNumber() ?? 0;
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

/** No error of the library leaves this function. */
const guarded = async <T>(run: () => Promise<T>): Promise<T> => {
  try {
    return await run();
  } catch (error) {
    throw error instanceof Refusal ? error : new Refusal("DAMAGED", "The file is damaged.");
  }
};

const checkSize = (file: Uint8Array, { maxBytes }: Limits) => {
  if (file.byteLength > maxBytes) throw new Refusal("TOO_LARGE", `The file is larger than ${maxBytes} bytes.`);
};

export const open = async (file: Uint8Array, limits: Limits, pace = new Pace(limits.signal)): Promise<Opened> => {
  checkSize(file, limits);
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
      const rotation = turnOf(source, page);
      const { width, height } = visibleSize(source, page);
      const sideways = rotation === 90 || rotation === 270;
      info.pages.push({ number: index + 1, width: sideways ? height : width, height: sideways ? width : height, rotation });
      for (const [file, name] of files.pages.get(page.ref) ?? []) if (!files.document.has(file)) attach({ name, page: index + 1 });
      if (pace.due) await pace.pause();
    }
    return info;
  });
};

const DPARTS = name("DPartRoot");
/** Many pages share the same two lists. */
const comparedLists = perSource((_: Source) => new Map<PDFDict, Map<PDFObject, boolean>>());
/**
 * The page has a list of pictures and fonts, and a level above it has one with more in it. The standard reads only the nearest
 * list, but pdf.js joins all of them. The result keeps the nearest one.
 */
const lacksResources = (source: Source, page: SourcePage): boolean => {
  const own = source.entry(page.dict, RESOURCES, "dictionary") ?? source.dict(page.lists.at(-1));
  return page.lists.some((list) => {
    const upper = source.dict(list);
    if (!own || !upper || upper === own) return false;
    const known = comparedLists(source).get(own) ?? new Map<PDFObject, boolean>();
    comparedLists(source).set(own, known);
    const lacks =
      known.get(upper) ??
      source.entries(upper).some(([group, value]) => {
        const [more, mine] = [source.get(value), source.get(own.get(group))];
        if (!(more instanceof PDFDict)) return more !== undefined && (!mine || mine instanceof PDFDict);
        return source.entries(more).some(([key, item]) => source.get(item) && !(mine instanceof PDFDict && source.get(mine.get(key))));
      });
    known.set(upper, lacks);
    return lacks;
  });
};

const firstId = (source: Source) => {
  const first = source.get(source.array(source.trailer.get(name("ID")))[0]);
  return isText(first) ? first : undefined;
};
/** The second half of the file ID changes with the content. It is made from the input, so the same call gives the same file. */
const fileId = (first: PDFString | PDFHexString | undefined, input: string, context: PDFContext) => {
  if (!first) return undefined;
  const id = new Uint8Array(16);
  const text = `${[...first.asBytes()].join()} ${input}`;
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

/** The new file. `leftOut` has the notices that only a result without some pages can have. */
type Assembled = { bytes: Uint8Array<ArrayBuffer>; notices: PdfNotice[]; leftOut: PdfLeftOutNotice[] };
/**
 * Writes a new file with the picked pages. Everything else of the file stays, or a notice names it. What belongs only to pages
 * that are not picked goes with them.
 */
export const assemble = (opened: Opened, picks: readonly Pick[]): Promise<Assembled> =>
  guarded(async () => {
    const { source } = opened;
    const { out, notices, leftOut, pace } = await build(opened, picks);
    const order = picks.map((pick) => `${pick.index}:${pick.turn}`).join();
    out.trailerInfo.ID = fileId(firstId(source), `${out.largestObjectNumber} ${order}`, out);
    return { bytes: await writeFile(out, headerOf([source]), source.packed, source.room, pace), notices, leftOut };
  });
/** The newest version of these files. Packed objects need at least 1.5. */
const headerOf = (files: readonly { version: Source["version"]; packed: boolean }[]) => {
  const [major, minor] = files.map(({ version }) => version).reduce((a, b) => (b[0] * 10 + b[1] > a[0] * 10 + a[1] ? b : a));
  return PDFHeader.forVersion(major, major === 1 && files.some(({ packed }) => packed) ? Math.max(5, minor) : minor);
};

type Appended = { bytes: Uint8Array<ArrayBuffer>; notices: PdfAppendNotice[] };
type Refused = { refused: { code: PdfAppendErrorCode; message: string; document?: number } };
/**
 * Puts all pages of all files into one file. Each file goes the way of a file whose pages are left out, with all its pages, so what
 * nobody knows goes there as well. Then its result becomes a part of the whole.
 */
export const append = async (files: readonly Uint8Array[], limits: Limits): Promise<Appended | Refused> => {
  const refused = (code: PdfAppendErrorCode, message: string, document?: number): Refused => ({ refused: { code, message, document } });
  const large = files.findIndex((file) => file.byteLength > limits.maxBytes);
  if (large < 0 && files.reduce((sum, file) => sum + file.byteLength, 0) > limits.maxBytes)
    return refused("TOO_LARGE", `The files together are larger than ${limits.maxBytes} bytes.`);
  /** The file that the work is at. */
  let document: number | undefined = Math.max(0, large);
  try {
    if (files.length === 1) {
      const opened = await open(files[0]!, limits);
      const { bytes, notices } = await assemble(
        opened,
        opened.pages.map((_, index) => ({ index, turn: 0 })),
      );
      return { bytes, notices: notices.map((notice) => ({ document: 0, ...notice })) };
    }
    const pace = new Pace(limits.signal);
    if (large >= 0) checkSize(files[large]!, limits);
    const notices: PdfAppendNotice[] = [];
    const named = new Set<string>();
    const isNew = (document: number, entry: string) => named.size < named.add(`${document} ${entry}`).size;
    const join = new Join((document, entry) => {
      if (isNew(document, entry)) notices.push({ document, code: "document_entry_removed", entry });
    });
    const first = new Map<string, string>();
    const read: { version: Source["version"]; packed: boolean; id: ReturnType<typeof firstId> }[] = [];
    let [hasTags, hasForm, hasFields] = [false, false, false];
    let last: Source | undefined;
    for (const [at, file] of files.entries()) {
      document = at;
      const before = join.pages.length;
      const opened = await open(file, { ...limits, maxPages: limits.maxPages - before }, pace).catch(async (error: unknown) => {
        if (!isRefusal(error) || error.code !== "TOO_MANY_PAGES" || before === 0) throw error;
        // Alone it may have few enough pages.
        await open(file, limits);
        document = undefined;
        throw new Refusal("TOO_MANY_PAGES", "The files together have more pages than allowed.");
      });
      const { source, pages } = opened;
      const fields = await guarded(() => listFields(source, pages, pace));
      if (at > 0 && fields.length > 0)
        return hasFields
          ? refused("SEVERAL_FORMS", "More than one file has form fields.", at)
          : refused("FORM_NOT_FIRST", "Only the first file can have form fields.", at);
      const form = source.part("AcroForm") !== undefined;
      if (at === 0) [hasForm, hasFields] = [form, fields.length > 0];
      const { parts, fileKeys } = join;
      const objects = join.out.largestObjectNumber;
      const built = await guarded(() =>
        build(
          opened,
          pages.map((_, index) => ({ index, turn: 0 })),
          { document: at, before, objects, parts, fileKeys, first },
        ),
      );
      for (const notice of [...built.notices, ...built.leftOut])
        if (notice.code === "document_entry_removed" && notice.entry === "StructTreeRoot") hasTags = true;
        else if (notice.code !== "document_entry_removed" || isNew(at, notice.entry)) notices.push({ document: at, ...notice });
      if (at > 0 && (hasForm || form) && hasOpenComments(source, pages)) notices.push({ document: at, code: "comment_look_changed" });
      join.add(at, built);
      read.push({ version: source.version, packed: source.packed, id: firstId(source) });
      last = source;
    }
    // What follows is about all files.
    document = undefined;
    const source = last!;
    const { out, pages, levels } = join;
    return await guarded(async () => {
      const root = join.finish();
      const dicts = await checkFrame(out, { root, info: out.trailerInfo.Info, pages, levels, isJoined: true }, source, pace);
      if (!hasOnlyShownFiles(out, dicts)) throw new Refusal("DAMAGED", "The files hide an attached file.");
      if (hasTags) notices.push({ code: "document_entry_removed", entry: "StructTreeRoot" });
      const ids = read.map(({ id }) => String(id ?? "")).join();
      out.trailerInfo.ID = fileId(read[0]!.id, `${out.largestObjectNumber} ${ids}`, out);
      const packed = read.some((file) => file.packed);
      return { bytes: await writeFile(out, headerOf(read), packed, source.room, pace), notices };
    });
  } catch (error) {
    if (!isRefusal(error)) throw error;
    return refused(error.code, error.message, error.code === "ABORTED" ? undefined : (error.document ?? document));
  }
};
const isScript = (source: Source, action: PDFDict) =>
  source.get(action.get(name("S"))) === name("JavaScript") && action.keys().every((key) => IN_SCRIPT.has(key));
const IN_SCRIPT = new Set(["Type", "S", "JS"].map(name));
/**
 * What a value says, if that means the same in every file. Undefined for one that is more than words and numbers, and for an action
 * that is more than a script: it can name something of its own file. `out` is set for a value of the result.
 */
const wordsOf = (copier: Copier, value: PDFObject, out?: PDFContext, seen = new Set<PDFObject>()): string | undefined => {
  const { source } = copier;
  const found = out ? out.lookup(value) : source.get(value);
  if (found instanceof PDFRawStream) return undefined;
  // Different bytes can look the same. With its own quotes escaped, a text cannot look like two entries.
  if (isText(found)) return JSON.stringify(source.bytes(found));
  if (!(found instanceof PDFDict || found instanceof PDFArray)) return String(found === PDFNull ? undefined : found);
  if (!out && found instanceof PDFDict && source.roles.has(found, "action") && !isScript(source, found)) return undefined;
  if (seen.has(found) || seen.size > 1000) return undefined;
  seen.add(found);
  const parts: string[] = [];
  for (const [key, item] of found instanceof PDFDict ? source.entries(found) : source.array(found).entries()) {
    const words = wordsOf(copier, item, out, seen);
    if (words === undefined) return undefined;
    parts.push(found instanceof PDFDict ? `${String(key)} ${words}` : words);
  }
  return found instanceof PDFDict ? `<<${parts.sort().join(" ")}>>` : `[${parts.join(" ")}]`;
};
/** Nothing is lost with the entry, or another notice says it. */
const isNoLoss = (copier: Copier, { document, first }: Joining, entry: string, value: PDFObject): boolean => {
  const { source } = copier;
  const dict = source.dict(value);
  const parts = source.entries(dict);
  if (ENTRIES.has(entry) && isHollow(source, value)) return true;
  if (entry === "MarkInfo") {
    // The notice about the tags says that they are gone.
    const covered = source.catalog.has(TAGS) ? ["true", "false"] : ["false"];
    return dict !== undefined && parts.every(([key, item]) => MARKS.includes(key) && covered.includes(String(source.get(item))));
  }
  if (document === 0) return false;
  // The file has no fields, or it would not be here. The list of them can still hold something else.
  if (entry === "AcroForm")
    return parts.every(([key, item]) => {
      const found = source.get(item);
      if (key === name("Fields")) return isHollow(source, item);
      return found === undefined || (key === name("SigFlags") && found instanceof PDFNumber) || key === name("XFA");
    });
  if (entry.startsWith("AcroForm.")) return entry !== "AcroForm.XFA";
  return first.get(entry) !== undefined && first.get(entry) === wordsOf(copier, value);
};
/**
 * Notes what the result has from the first file, for the entries of which each document has one. An entry counts only if the result
 * says the same as the file. Otherwise something in it was lost or means this file.
 */
const noteFirst = (copier: Copier, { first }: Joining, catalog: PDFDict, out: PDFContext) => {
  const { source } = copier;
  const note = (entry: string, value: PDFObject | undefined, copy: PDFObject | undefined) => {
    const words = value && copy && wordsOf(copier, value);
    if (words !== undefined && words === wordsOf(copier, copy!, out)) first.set(entry, words);
  };
  for (const [entry, value] of entriesOf(source)) {
    if (decisionOf(entry, copier) !== "kept") continue;
    const path = entry.startsWith("Names.") ? ["Names", entry.slice(6)] : [entry];
    const copy = path.reduce<PDFObject | undefined>((from, key) => {
      const dict = from && out.lookup(from);
      return dict instanceof PDFDict ? dict.get(name(key)) : undefined;
    }, catalog);
    note(entry, value, copy);
  }
  note("Trailer.Info", source.trailer.get(name("Info")), out.trailerInfo.Info);
};
/** Only lists with nothing in them, for example a list of names that a program wrote before it had any. */
const isHollow = (source: Source, value: PDFObject, seen = new Set<PDFObject>()): boolean => {
  const found = source.get(value);
  if (!(found instanceof PDFArray || found instanceof PDFDict)) return found === undefined;
  if (seen.has(found) || seen.size > 1000) return false;
  seen.add(found);
  return partsOf(found).every((part) => isHollow(source, part, seen));
};

/** The frame of a file is the same for all its parts. */
const frames = perSource((_: Source) => new Map<boolean, Copier["frame"]>());

/** Prepares what every step needs to know when the result does not have all pages. */
const leaveOut = async (copier: Copier, { source, pages, files }: Opened, out: PDFContext, pace: Pace) => {
  await checkForms(source, pages, pace);
  copier.untagged = copier.joining !== undefined || source.get(source.catalog.get(TAGS)) !== undefined;
  const lacks = (value: PDFObject) => copier.lacksPage(value);
  copier.partial = await LeaveOut.start(source, pages, await allRoles(source, pace), lacks, new Resources(copier, out), pace);
  const shown = copier.pages().flatMap((page) => [...(files.pages.get(page)?.keys() ?? [])]);
  copier.pageFiles = new Set<PDFObject>([...shown, ...shown.flatMap((file) => streamsOf(source, file))]);
};

type Result = Built & { notices: PdfNotice[]; leftOut: PdfLeftOutNotice[]; pace: Pace };
const build = async (opened: Opened, picks: readonly Pick[], joining?: Joining): Promise<Result> => {
  const { source, pages, files } = opened;
  const pace = source.begin(joining !== undefined && joining.document > 0);
  await pace.pause();
  const out = PDFContext.create();
  if (joining) out.largestObjectNumber = joining.objects;
  const notices: PdfNotice[] = [];
  const notify = (notice: PdfNotice) => notices.push(notice);
  const leftOut: PdfLeftOutNotice[] = [];
  const notifyLeftOut = (notice: PdfLeftOutNotice) => leftOut.push(notice);

  const refs = picks.map(() => out.nextRef());
  const kept = new Map<PDFRef, number>();
  for (const [position, pick] of picks.entries()) {
    const { ref } = pages[pick.index]!;
    if (!kept.has(ref)) kept.set(ref, position);
  }
  const moved = joining !== undefined || picks.length !== pages.length || picks.some((pick, position) => pick.index !== position);
  const parts = joining?.parts ?? new Map<string, PDFRef>();
  /**
   * Where a part of the new frame stands. A reference may ask for it before the part is written. Files that are joined share these
   * places, and only `Join` writes there.
   */
  const placeOf = (part: string) => {
    const ref = parts.get(part) ?? out.nextRef();
    parts.set(part, ref);
    return ref;
  };
  const root = placeOf("Catalog");
  const copier = new Copier(source, out, pages, kept, refs, placeOf, files);
  copier.frame = frames(source).get(moved) ?? (await frameOf(source, pages, moved, pace));
  frames(source).set(moved, copier.frame);
  copier.strict = moved;
  copier.joining = joining;
  if (joining || pages.some((page) => !kept.has(page.ref))) await leaveOut(copier, opened, out, pace);

  // Attached files come first, because links name them by the keys that they get here.
  await nameFiles(copier, pace);
  const { form, defaults } = copier.isLater ? {} : await writeForm(copier, out, notify, notifyLeftOut, pace);
  const tagTree = copier.partial ? undefined : source.part("StructTreeRoot");
  const tags = tagTree && copier.dictionary(tagTree);
  // A document without its tags no longer says that it has some.
  const mark = copier.untagged ? source.dict(source.catalog.get(name("MarkInfo"))) : undefined;
  if (mark) {
    const changes = MARKS.map((key): [PDFName, undefined] => [key, undefined]);
    copier.replaced.set(mark, altered(source, mark, changes));
  }
  // What is written anew follows below.
  const skipped = source.entries(source.catalog).flatMap(([key]) => (decisionOf(source.nameOf(key), copier) === "kept" ? [] : [key]));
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
    if (value instanceof PDFDict && REBUILT.has(key)) out.assign(placeOf(key), value);
    catalog.set(name(key), !(value instanceof PDFDict) ? value : REBUILT.has(key) ? placeOf(key) : out.register(value));
  };
  catalog.set(name("Type"), name("Catalog"));
  set("AcroForm", form);
  set("StructTreeRoot", tags);
  const first = copier.isLater ? undefined : source.catalog.get(name("OpenAction"));
  const start = first && (source.get(first) instanceof PDFArray ? first : copier.item(first, "action", "OpenAction"));
  if (start) {
    const place = source.get(start) instanceof PDFArray ? copier.place(start) : copier.action(start);
    if (place) set("OpenAction", copier.copy(place, "OpenAction"));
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
    if (lacksResources(source, page)) copier.lostEntries.add("Page.Resources");
    const unknown = source.entries(moved ? page.dict : undefined).flatMap(([key]) => (PAGE_ENTRIES.has(source.nameOf(key)) ? [] : [key]));
    for (const key of unknown) copier.lostEntries.add(`Page.${source.nameOf(key)}`);
    // Cut down to what this page uses.
    const resources = await copier.partial?.resources.page(page, pace);
    if (copier.partial && page.dict.has(name("B"))) copier.lostEntries.add("Threads");
    const elsewhere = ["Parent", "Annots", ...(moved ? ["DPart"] : []), ...(copier.partial ? ["B"] : [])].map(name);
    const dict = copier.dictionary(page.dict, new Set([...unknown, ...elsewhere]));
    for (const [key, value] of page.inherited)
      if (!source.get(page.dict.get(key)))
        dict.set(key, resources && key === RESOURCES ? resources : copier.inherited(value, `Page.${source.nameOf(key)}`));
    if (page.dict.has(name("Annots")))
      dict.set(
        name("Annots"),
        copier.list(
          source.items(page.dict, name("Annots")).map((value) => copier.item(value, "annotation", "Page.Annots")),
          "Page.Annots",
          true,
        ),
      );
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

  // The start of the result says the version, and its ID is made from the first text in the old one.
  const version = source.get(source.catalog.get(name("Version")));
  if (version && !(version instanceof PDFName && /^\d\.\d$/.test(source.nameOf(version)))) copier.lostEntries.add("Version");
  if (source.get(source.trailer.get(name("ID"))) && !firstId(source)) copier.lostEntries.add("Trailer.ID");
  const info = source.trailer.get(name("Info"));
  if (info && joining && copier.isLater) {
    if (!isHollow(source, info) && !isNoLoss(copier, joining, "Trailer.Info", info)) copier.lostEntries.add("Trailer.Info");
  } else if (info) {
    const copy = copier.copy(copier.item(info, "data", "Trailer.Info"), "Trailer.Info");
    out.trailerInfo.Info = copy instanceof PDFDict ? out.register(copy) : copy === PDFNull ? undefined : copy;
  }
  await copier.drain(pace);
  await defaults?.();
  const { names, places, files: associated } = await writeNames(copier, out, notify, pace);
  set("Names", names);
  set("Dests", places);
  set("AF", associated);
  set("OCProperties", await writeLayers(copier, out, notifyLeftOut, pace));
  await copier.drain(pace);
  out.assign(root, catalog);
  out.trailerInfo.Root = root;
  if (joining && !copier.isLater) noteFirst(copier, joining, catalog, out);
  const written = await checkFrame(out, { root, info: out.trailerInfo.Info, pages: refs, levels }, source, pace);
  // The copy leaves such files out. This looks at the result itself, in case one found another way.
  const seen = [...copier.files].filter(([copy]) => written.has(copy)).map(([, file]) => file);
  if (seen.some((file) => copier.isLostFile(file)) || !hasOnlyShownFiles(out, written))
    throw new Refusal("DAMAGED", "The file hides an attached file.");

  if (copier.lostLinks > 0) notify({ code: "links_removed", count: copier.lostLinks });
  const shown = new Set(seen);
  source.spend(files.all.size);
  const lost = [...[...files.all].flatMap(([file, name]) => (shown.has(file) ? [] : [name])), ...copier.strayFiles];
  const listed = copier.partial ? firstNames(source, lost, lost.length, (file) => file) : lost;
  for (const file of listed) source.grow(file.length);
  if (lost.length > 0) notify({ code: "attachments_removed", count: lost.length, files: listed });
  const added = await addedEntries(source, { bookmarks: catalog.has(name("Outlines")), top: !moved }, pace);
  const gone = [...entriesOf(source)].flatMap(([entry, value]) =>
    decisionOf(entry, copier) === "gone" && !(joining && isNoLoss(copier, joining, entry, value)) ? [entry] : [],
  );
  for (const entry of new Set([...copier.lostEntries, ...added, ...gone]))
    notify(entry === "AcroForm.XFA" ? { code: "xfa_removed" } : { code: "document_entry_removed", entry });
  const order = picks.map(({ index }) => index);
  if (catalog.has(TAGS) && order.some((index, i) => i > 0 && index < order[i - 1]!)) notify({ code: "reading_order_unchanged" });

  const hasLayers = joining !== undefined && [...copier.layers()].some((layer) => layer instanceof PDFRef);
  return { out, catalog, pages: refs, tree, levels, dicts: written, hasLayers, hasRules: copier.hasRules, notices, leftOut, pace };
};
