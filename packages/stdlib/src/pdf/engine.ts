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
import { checkAccount, removed } from "./account";
import type { PdfAppendedFile, PdfAppendNotice, PdfAttachmentInfo, PdfInfo, PdfPageInfo } from "./contracts";
import { altered, Copier } from "./copy";
import { addedEntries, countsForAll, decisionOf, entriesOf, LEVEL_ENTRIES, PAGE_ENTRIES, sameValue } from "./entries";
import { type Files, findFiles, listedFiles } from "./files";
import { checkFrame, frameOf, hasOnlyShownFiles } from "./frame";
import { hasOpenComments, listFields, nameFiles, writeBookmarks, writeForm, writeLabels, writeLayers, writeNames } from "./parts";
import { isText, name, Pace, partsOf, Refusal, Source, type SourcePage } from "./source";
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
      const read = await Source.read(file, pace);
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
/** What a page of an appended file loses, with the entry of the catalog that lists it. The catalog does not always do so. */
const PAGE_PARTS = new Map([
  [name("B"), "Threads"],
  [name("DPart"), "DPartRoot"],
]);
const [TABS, TAGS, MARKS] = [name("Tabs"), name("StructTreeRoot"), name("MarkInfo")];
/** What the mark for tags can say. The notice about the tags of a file speaks for it. */
const MARK_ENTRIES = new Set(["Marked", "UserProperties", "Suspects"]);
const isEmpty = (value: PDFObject | undefined) =>
  !value || ((value instanceof PDFArray || value instanceof PDFDict) && partsOf(value).length === 0);
const INVOICES = new Set(["factur-x.xml", "zugferd-invoice.xml", "xrechnung.xml"]);

const readText = (source: Source, value: PDFObject | undefined) => {
  const stream = source.get(value);
  return stream instanceof PDFRawStream ? new TextDecoder().decode(source.unpack(stream)?.subarray(0, 1024 * 1024)) : "";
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
 * Writes a new file with the picked pages. The first file is the base: its settings, metadata, scripts and form stay. Of
 * the other files come pages, attached files, bookmarks, named places, layers and page numbers.
 */
export const assemble = (opened: readonly Opened[], picks: readonly Pick[], limits: Limits): Promise<PdfAppendedFile> =>
  step(opened.length === 1 ? 0 : undefined, () => build(opened, picks, limits));

/** Only the first file can have fields. Those of another file would share names, fonts and settings with them. */
const checkForms = async (opened: readonly Opened[], pace: Pace) => {
  const has = (document: number) =>
    step(document, async () => (await listFields(opened[document]!.source, opened[document]!.pages, pace)).length > 0);
  const found: number[] = [];
  for (let document = 1; document < opened.length; document++) if (await has(document)) found.push(document);
  if (found.length === 0) return;
  if (await has(0)) found.unshift(0);
  if (found.length > 1) throw new Refusal("SEVERAL_FORMS", "Only one of the files can have form fields.", found[1]);
  throw new Refusal("FORM_NOT_FIRST", "This file has form fields, so it must be the first one.", found[0]);
};

const build = async (opened: readonly Opened[], picks: readonly Pick[], limits: Limits): Promise<PdfAppendedFile> => {
  const pace = new Pace(limits.signal);
  await pace.pause();
  for (const { source } of opened) source.begin();
  await checkForms(opened, pace);
  const out = PDFContext.create();
  const notices: PdfAppendNotice[] = [];
  const notify = (notice: PdfAppendNotice) => notices.push(notice);

  const refs = picks.map(() => out.nextRef());
  const kept = opened.map(() => new Map<PDFRef, number>());
  for (const [position, pick] of picks.entries()) {
    const { ref } = opened[pick.document]!.pages[pick.index]!;
    if (!kept[pick.document]!.has(ref)) kept[pick.document]!.set(ref, position);
  }
  const base = opened[0]!.source;
  const several = opened.length > 1;
  /** Pages of the first file stand elsewhere now. */
  const moved = picks.some((pick, position) => pick.document === 0 && pick.index !== position);
  const strict = several || moved;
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
        copier.frame = await frameOf(source, pages, { appended: document > 0, unmailed: document > 0 || moved }, pace);
        copier.appended = document > 0;
        copier.shared = several;
        copier.strict = strict;
        return copier;
      }),
    );
  const first = copiers[0]!;

  const { catalog, set } = await step(undefined, async () => {
    // Attached files come first, because links name them by the keys that they get here.
    await nameFiles(copiers, pace);
    const form = await writeForm(first, out, notify, pace);
    const tagTree = base.dict(base.catalog.get(name("StructTreeRoot")));
    const tags = tagTree && first.dictionary(tagTree);
    // The rest of what is for each file follows below.
    const skipped = base.entries(base.catalog).flatMap(([key]) => {
      const entry = base.nameOf(key);
      const decision = decisionOf(entry, strict);
      const own = ["StructTreeRoot", "OpenAction"].includes(entry) || (entry === "URI" ? several : ["each", "gone"].includes(decision));
      return own ? [key] : [];
    });
    // The pages that a person prints are stored as positions, which now mean other pages.
    const settings = base.dict(base.catalog.get(name("ViewerPreferences")));
    const range = name("PrintPageRange");
    if (settings?.has(range) && moved) {
      first.replaced.set(settings, altered(base, settings, [[range, undefined]]));
      first.account.entry(settings, range, first.lose("ViewerPreferences.PrintPageRange"));
    }
    // Each part of a mailing says only at which page it starts and ends. Other pages could now stand in between.
    if (moved && (base.catalog.has(DPARTS) || opened[0]!.pages.some((page) => page.dict.has(name("DPart"))))) {
      first.account.entry(base.catalog, DPARTS, first.lose("DPartRoot"));
      skipped.push(DPARTS);
    }
    const catalog = first.dictionary(base.catalog, new Set(skipped));
    const set = (key: string, value: PDFObject | undefined) => {
      if (!value || value === PDFNull) return;
      if (value instanceof PDFDict) out.assign(placeOf(key), value);
      catalog.set(name(key), value instanceof PDFDict ? placeOf(key) : value);
    };
    catalog.set(name("Type"), name("Catalog"));
    set("AcroForm", form);
    set("StructTreeRoot", tags);
    const start = base.catalog.get(name("OpenAction"));
    if (start) {
      const place = base.get(start) instanceof PDFArray ? first.place(start) : first.action(start);
      if (place) set("OpenAction", first.copy(place));
      else {
        first.account.entry(base.catalog, name("OpenAction"), "links_removed");
        if (base.get(start) instanceof PDFArray) first.lostLinks++;
      }
    }
    set("Outlines", await writeBookmarks(copiers, out, notify, pace, () => placeOf("Outlines")));
    set(
      "PageLabels",
      writeLabels(
        picks.map((pick) => ({ copier: copiers[pick.document]!, index: pick.index })),
        out,
      ),
    );
    return { catalog, set };
  });

  const tree = out.nextRef();
  for (const [position, pick] of picks.entries()) {
    await step(pick.document, async () => {
      const { source, pages } = opened[pick.document]!;
      const page = pages[pick.index]!;
      const copier = copiers[pick.document]!;
      const appended = pick.document > 0;
      const byTags = source.get(page.dict.get(TABS)) === name("S");
      // Nobody knows whether another entry fits the page in its new place, or what it does next to pages of other files.
      const unknown = source
        .entries(strict ? page.dict : undefined)
        .flatMap(([key]) => (PAGE_ENTRIES.has(source.nameOf(key)) ? [] : [key]));
      for (const key of unknown) copier.account.entry(page.dict, key, copier.lose(`Page.${source.nameOf(key)}`));
      for (const [key, entry] of PAGE_PARTS)
        if (page.dict.has(key) && (appended || (moved && entry === "DPartRoot")))
          copier.account.entry(page.dict, key, isEmpty(source.get(page.dict.get(key))) ? "=empty" : copier.lose(entry));
      if (appended && byTags) copier.account.entry(page.dict, TABS, source.catalog.has(TAGS) ? copier.lose("StructTreeRoot") : "=numbers");
      const dict = copier.dictionary(
        page.dict,
        new Set([
          ...unknown,
          ...["Parent", "Annots"].map(name),
          ...(appended ? PAGE_PARTS.keys() : moved ? [name("DPart")] : []),
          ...(appended && byTags ? [TABS] : []),
        ]),
      );
      for (const [key, value] of page.inherited) if (!source.get(page.dict.get(key))) dict.set(key, copier.inherited(value));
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
  // Some programs write their name or old entries here. As in a page, they stay if no page moves.
  const oldTop = strict ? undefined : base.dict(base.catalog.get(name("Pages")));
  const top = oldTop ? first.dictionary(oldTop, LEVEL_ENTRIES) : PDFDict.withContext(out);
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
  await step(undefined, async () => {
    const { names, places, files } = await writeNames(copiers, out, notify, pace);
    set("Names", names);
    set("Dests", places);
    set("AF", files);
  });
  // Named pictures and attached files can use layers too.
  await drain();
  const layers = await step(undefined, () => writeLayers(copiers, out, pace));
  if (layers) {
    out.assign(placeOf("OCProperties"), layers);
    catalog.set(name("OCProperties"), placeOf("OCProperties"));
  }
  await drain();
  out.assign(root, catalog);
  for (const copier of copiers) copier.reportMissing();
  out.trailerInfo.Root = root;
  const written = await checkFrame(out, { root, info: out.trailerInfo.Info, pages: refs, levels }, pace);
  // The copy leaves such files out. This looks at the result itself, in case one found another way.
  const seen = copiers.flatMap((copier) =>
    [...copier.files].filter(([copy]) => written.has(copy)).map(([, file]) => copier.isLostFile(file)),
  );
  if (seen.includes(true) || !hasOnlyShownFiles(out, written)) throw new Refusal("DAMAGED", "The file hides an attached file.");

  const entries = opened.map(({ source }) => entriesOf(source));
  const values = entries.map((list) => new Map(list.map(({ entry, value }) => [entry, value])));
  const layered = opened.findIndex(({ source }) => source.dict(source.catalog.get(name("OCProperties"))));
  for (const [document, { source }] of opened.entries())
    await step(document, async () => {
      const copier = copiers[document]!;
      if (copier.lostLinks > 0) notify({ code: "links_removed", document, count: copier.lostLinks });
      const { files } = opened[document]!;
      const kept = new Set([...copier.files].flatMap(([copy, file]) => (written.has(copy) ? [file] : [])));
      const lost = [...[...files.all].flatMap(([file, name]) => (kept.has(file) ? [] : [name])), ...copier.strayFiles];
      for (const file of lost) source.grow(file.length);
      if (lost.length > 0) notify({ code: "attachments_removed", document, files: lost });
      const added = { bookmarks: document === 0 && catalog.has(name("Outlines")), layers: document === layered, top: !strict, several };
      for (const entry of await addedEntries(source, added, pace)) copier.lose(entry);
      if (document > 0 && source.entries(source.dict(source.trailer.get(name("Info")))).length > 0) copier.lose("Metadata");
      const marks = source.entries(source.dict(source.catalog.get(MARKS)));
      const plainMarks = marks.length > 0 && marks.every(([key]) => MARK_ENTRIES.has(source.nameOf(key)));
      for (const { entry, dict, key, value } of entries[document]!) {
        const decision = decisionOf(entry, strict);
        // The file has no fields, so the mark says nothing, and no field is in the order.
        if (entry === "AcroForm.SigFlags" && document > 0) copier.account.entry(dict, key, "=signing");
        if (entry === "AcroForm.CO" && document > 0) copier.account.entry(dict, key, isEmpty(value) ? "=empty" : copier.lose(entry));
        if (decision === "each") continue;
        if (document > 0 && entry === "MarkInfo" && plainMarks && source.catalog.has(TAGS))
          copier.account.entry(dict, key, copier.lose("StructTreeRoot"));
        else if (decision === "gone" || (document > 0 && !sameValue(entry, value, values[0]!.get(entry))))
          copier.account.entry(dict, key, copier.lose(entry));
        else if (document > 0) copier.account.entry(dict, key, "=same");
        else if (
          document === 0 &&
          decision === "all" &&
          values.slice(1).some((other) => !sameValue(entry, value, other.get(entry))) &&
          countsForAll(source, entry, value)
        )
          copier.widened.add(entry);
      }
      for (const entry of copier.lostEntries) {
        notify(removed(document, entry));
      }
      for (const entry of copier.widened) notify({ code: "document_entry_shared", document, entry });
    });
  await step(undefined, async () => {
    const forms = opened.map(({ source }) => source.catalog.has(name("AcroForm")));
    for (const [document, { source, pages }] of opened.entries())
      if (document > 0 && (forms[0] || forms[document]) && (await hasOpenComments(source, pages, pace)))
        notify({ code: "comment_look_changed", document });
    const order = picks.filter((pick) => pick.document === 0).map((pick) => pick.index);
    if (catalog.has(name("StructTreeRoot")) && order.some((index, i) => i > 0 && index < order[i - 1]!))
      notify({ code: "reading_order_unchanged", document: 0 });
    if (several) {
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

  const sides = copiers.map((copier, document) => ({
    source: copier.source,
    pages: copier.all,
    account: copier.account,
    attached: copier.attached,
    pageFor: (page: PDFObject) => refs[kept[document]!.get(page as PDFRef) ?? -1],
    pageOfTag: (tag: PDFObject) => copier.pageOfTag(tag),
  }));
  await step(undefined, () =>
    checkAccount(sides, { out, catalog, pages: picks.map((pick, at) => ({ ...pick, ref: refs[at]! })) }, notices, pace),
  );

  const packed = base.packed;
  const [major, minor] = opened.map(({ source }) => source.version).reduce((a, b) => (b[0] * 10 + b[1] > a[0] * 10 + a[1] ? b : a));
  const header = PDFHeader.forVersion(major, major === 1 && packed ? Math.max(5, minor) : minor);
  out.trailerInfo.ID = await step(0, () => fileId(base, picks, out.largestObjectNumber, out));
  const limit = opened.reduce((sum, { source }) => sum + source.room, 0);
  return { bytes: await writeFile(out, header, packed, limit, pace), notices };
};
