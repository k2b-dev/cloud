import { inflateSync } from "node:zlib";
import {
  PDFArray,
  PDFBool,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNull,
  PDFNumber,
  type PDFObject,
  PDFRawStream,
  PDFRef,
  PDFString,
} from "@cantoo/pdf-lib";
import type { PdfAppendNotice } from "../../src/pdf";

/**
 * Compares a result with the file that it was made from, object by object. It uses nothing of `src/pdf`, so it also finds what
 * the code there does not see:
 * - Every text and every stream of the result must belong to a page of the result or to the document as a whole.
 * - Everything that hangs on a page of the result must be there as it was, or a notice names it.
 * - When pages are left out, nothing of the tags is there, and a notice says so.
 * - A file with something that nobody can place on a page may have no result without some of its pages.
 */

const name = (text: string) => PDFName.of(text);
const keyOf = (key: PDFName) => key.decodeText();
const isText = (value: unknown): value is PDFString | PDFHexString => value instanceof PDFString || value instanceof PDFHexString;
/** Lead back, or say in another way what the lists in front of them say. */
const BACK = new Set(["Parent", "P", "Pg", "Prev", "Last", "First", "Next", "Count", "Type", "Limits"]);
const INHERITED = ["Resources", "MediaBox", "CropBox"];
/** What a file can have once and what only these functions decide. The pages lead to it as well. */
const OWN_RULES = new Set(
  "Type Version Pages PageLabels Outlines Dests AF OCProperties Threads StructTreeRoot DPartRoot Names AcroForm OpenAction SpiderInfo PieceInfo DSS Perms".split(
    " ",
  ),
);
/** What a field says that has no place on a page. */
const OF_FIELD = new Set("AA DA DR DS DV FT Ff I Kids Lock MaxLen Opt Parent Q RV SV T TI TM TU V".split(" "));
/** What a result may say that the file does not. */
const NEW = new Set(["Type", "Rotate", "Parent", "Length", ...["Resources", "MediaBox", "CropBox"]]);
/** What leads into the tags or says something about them, outside of the tree itself. */
const TO_TAGS = ["StructParents", "StructParent", "SE", "SD", "Marked", "Suspects", "UserProperties"];
const GROUPS = ["XObject", "Font", "Pattern", "ExtGState", "Shading", "Properties", "ColorSpace"];
const NAME_LISTS = ["AP", "Pages", "Templates", "Renditions", "IDS", "URLS", "AlternatePresentations"];

/** Looks like a tag, and like nothing else that has a kind (`S`). */
const isTag = (file: File, value: PDFObject) => {
  if (!(value instanceof PDFDict && file.at(value, "S") instanceof PDFName)) return false;
  const [above, inside] = [file.dict(value.get(name("P"))), file.at(value, "K")];
  const isBelow =
    above !== undefined && (file.at(above, "Type") === name("StructTreeRoot") || (above.has(name("K")) && above.has(name("S"))));
  return value.has(name("Pg")) || (inside !== undefined && !(inside instanceof PDFBool)) || isBelow;
};
/** One of the two files. */
class File {
  constructor(readonly document: PDFDocument) {}
  static async open(bytes: Uint8Array) {
    return new File(await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true }));
  }
  get(value: PDFObject | undefined): PDFObject | undefined {
    let found = value;
    for (let step = 0; found instanceof PDFRef && step < 32; step++) found = this.document.context.lookup(found);
    return found === PDFNull ? undefined : found;
  }
  dict(value: PDFObject | undefined): PDFDict | undefined {
    const found = this.get(value);
    return found instanceof PDFDict ? found : found instanceof PDFRawStream ? found.dict : undefined;
  }
  at(value: PDFObject | undefined, ...keys: string[]): PDFObject | undefined {
    return keys.reduce<PDFObject | undefined>((from, key) => this.get(this.dict(from)?.get(name(key))), this.get(value));
  }
  /** What a field says, or else the nearest level above it. */
  nearest(field: PDFDict, key: string): PDFObject | undefined {
    let found: PDFObject | undefined;
    let level: PDFDict | undefined = field;
    for (let step = 0; level && !found && step < 32; step++, level = this.dict(level.get(name("Parent")))) found = this.at(level, key);
    return found;
  }
  list(value: PDFObject | undefined): PDFObject[] {
    const found = this.get(value);
    return found instanceof PDFArray ? found.asArray() : found ? [found] : [];
  }
  get pages() {
    return this.document.getPages().map((page) => page.node as PDFDict);
  }
  /** The page that a view leads to, and how it shows it. A number and a name count in this file. */
  view(value: PDFObject | undefined): { page?: PDFObject; how: string } | undefined {
    let found = this.get(value);
    if (isText(found) || found instanceof PDFName) {
      const { catalog } = this.document;
      const text = isText(found) ? textOf(found) : keyOf(found);
      const texts = this.tree(this.at(catalog, "Names", "Dests")).find(([key]) => isText(key) && textOf(key) === text)?.[1];
      found = this.get(texts ?? this.at(catalog, "Dests", text));
    }
    if (found instanceof PDFDict) found = this.at(found, "D");
    if (!(found instanceof PDFArray)) return undefined;
    const [first, ...rest] = found.asArray().map((item) => this.get(item));
    return {
      page: first instanceof PDFNumber ? this.pages[first.asNumber()] : first,
      how: rest
        .slice(0, 5)
        .map((item) => String(item ?? "null"))
        .join(" "),
    };
  }
  /** All bookmarks in their order, and what is wrong with the way from one to the next. */
  bookmarks() {
    const [found, problems] = [[] as PDFDict[], [] as string[]];
    const seen = new Set<PDFDict>();
    /** Gives how many bookmarks a reader shows below this one when it is open. */
    const read = (parent: PDFDict | undefined) => {
      let before: PDFDict | undefined;
      let shown = 0;
      for (let item = this.dict(parent?.get(name("First"))); item && !seen.has(item); item = this.dict(item.get(name("Next")))) {
        seen.add(item);
        found.push(item);
        if (this.dict(item.get(name("Prev"))) !== before) problems.push("a bookmark names another one in front of it");
        if (this.dict(item.get(name("Parent"))) !== parent) problems.push("a bookmark names another one above it");
        const inside = read(item);
        shown += 1 + (this.isOpen(item) ? inside : 0);
        before = item;
      }
      if (this.dict(parent?.get(name("Last"))) !== before) problems.push("a list of bookmarks ends too early");
      const count = this.at(parent, "Count");
      if ((count instanceof PDFNumber ? Math.abs(count.asNumber()) : 0) !== shown) problems.push("a bookmark counts others below it wrong");
      return shown;
    };
    read(this.dict(this.document.catalog.get(name("Outlines"))));
    return { found, problems };
  }
  isOpen(bookmark: PDFDict) {
    const count = this.at(bookmark, "Count");
    return count instanceof PDFNumber && count.asNumber() > 0;
  }
  /** What is wrong with the levels above the pages. Readers find a page by the numbers there. */
  levels() {
    const problems: string[] = [];
    const read = (value: PDFObject | undefined, above: PDFDict | undefined, depth = 0): number => {
      const level = this.dict(value);
      if (!level || depth > 50) return 0;
      if (this.dict(level.get(name("Parent"))) !== above) problems.push("a page or a level of pages names another level above it");
      if (this.at(level, "Type") === name("Page")) return 1;
      if (this.at(level, "Type") !== name("Pages")) problems.push("something else stands among the pages");
      const pages = this.list(level.get(name("Kids"))).reduce<number>((sum, kid) => sum + read(kid, level, depth + 1), 0);
      if (String(this.at(level, "Count")) !== String(pages)) problems.push("a level counts its pages wrong");
      return pages;
    };
    read(this.document.catalog.get(name("Pages")), undefined);
    return problems;
  }
  /** The attached file that a key names. */
  attached(key: PDFObject | undefined): { key: string; content: string } | undefined {
    const text = isText(key) ? key.decodeText() : undefined;
    const files = this.tree(this.at(this.document.catalog, "Names", "EmbeddedFiles"));
    const spec = files.find(([other]) => isText(other) && other.decodeText() === text)?.[1];
    const stream = this.at(spec, "EF", "F") ?? this.at(spec, "EF", "UF");
    return text !== undefined && stream instanceof PDFRawStream ? { key: text, content: hashOf(stream) } : undefined;
  }
  /** The fields of the form with their whole names. */
  fields(value = this.at(this.document.catalog, "AcroForm", "Fields"), above = "", seen = new Set<PDFObject>()): [string, PDFDict][] {
    return this.list(value).flatMap((item): [string, PDFDict][] => {
      const field = this.dict(item);
      if (!field || seen.has(field)) return [];
      seen.add(field);
      const own = this.at(field, "T");
      const text = isText(own) ? `${above}${above && "."}${textOf(own)}` : above;
      return [[text, field], ...this.fields(field.get(name("Kids")), text, seen)];
    });
  }
  /**
   * What an action finds in its document by a name, by a number or because it is the only one: pages, attached files, comments, fields
   * and layers. Empty if it finds nothing. What it names by a reference is not here, and scripts can look for anything.
   */
  finds(action: PDFDict): (PDFObject | string)[] {
    const { catalog } = this.document;
    const [kind, d, t] = [this.at(action, "S"), action.get(name("D")), action.get(name("T"))];
    const isOutside = this.at(action, "F") !== undefined;
    const texts = (value: PDFObject | undefined) => this.list(value).flatMap((item) => (isText(this.get(item)) ? [this.get(item)!] : []));
    const named = (value: PDFObject | undefined) => {
      const names = new Set(texts(value).map((text) => textOf(text as PDFString)));
      return this.fields().flatMap(([text, field]) => (names.has(text) ? [field] : []));
    };
    const pageAt = (value: PDFObject | undefined) =>
      this.get(value) instanceof PDFNumber ? this.pages[(this.get(value) as PDFNumber).asNumber()] : this.view(value)?.page;
    switch (kind instanceof PDFName ? keyOf(kind) : "") {
      case "GoTo":
        return [this.view(d)?.page ?? []].flat();
      case "GoToR":
        return isOutside ? [] : [this.view(d)?.page ?? []].flat();
      case "Named": {
        const page = { FirstPage: this.pages[0], LastPage: this.pages.at(-1) }[String(this.at(action, "N")).slice(1)];
        return page ? [page] : [];
      }
      case "GoToE": {
        if (isOutside) return [];
        const [found, seen] = [[] as (PDFObject | string)[], new Set<PDFObject>()];
        let depth = 0;
        for (let step = this.dict(t); step && !seen.has(step); step = this.dict(step.get(name("T")))) {
          seen.add(step);
          const isUp = this.at(step, "R") === name("P");
          if (isUp && depth === 0) return found;
          if (!isUp && depth === 0) {
            const [key, page] = [this.at(step, "N"), this.dict(pageAt(step.get(name("P"))))];
            const place = this.at(step, "A");
            const comments = this.list(page?.get(name("Annots"))).flatMap((item) => this.dict(item) ?? []);
            const next = isText(key)
              ? this.attached(key)?.content
              : place instanceof PDFNumber
                ? comments[place.asNumber()]
                : comments.find((item) => isText(place) && String(this.at(item, "NM")) === String(place));
            if (!next) return found;
            found.push(next);
          }
          depth += isUp ? -1 : 1;
        }
        return depth === 0 ? [...found, this.dict(pageAt(d)) ?? []].flat() : found;
      }
      case "Thread": {
        if (isOutside) return [];
        const all = this.list(catalog.get(name("Threads"))).flatMap((item) => this.dict(item) ?? []);
        const goal = this.get(d);
        if (goal instanceof PDFNumber) return [all[goal.asNumber()] ?? []].flat();
        return all.filter((thread) => isText(goal) && String(this.at(thread, "I", "Title")) === String(goal));
      }
      case "URI": {
        const [start, link] = [this.at(catalog, "URI", "Base"), this.at(action, "URI")];
        if (!isText(link)) return [];
        const [text, base] = [textOf(link), isText(start) ? textOf(start) : ""];
        return [
          /^([a-z][a-z\d+.-]*:|www\.)/i.test(text) || !URL.canParse(text, base) ? `address ${text}` : `address ${new URL(text, base)}`,
        ];
      }
      case "Movie": {
        const [title, own] = [this.get(t), this.dict(action.get(name("Annotation")))];
        if (own) return [own];
        const all = this.pages.flatMap((page) => this.list(page.get(name("Annots"))).flatMap((item) => this.dict(item) ?? []));
        const isSame = (text: PDFObject | undefined) => isText(text) && isText(title) && textOf(text) === textOf(title);
        return all.filter((item) => this.at(item, "Subtype") === name("Movie") && isSame(this.at(item, "T")));
      }
      case "Hide":
        return named(t);
      case "SubmitForm":
      case "ResetForm":
        return this.at(action, "Fields") ? named(action.get(name("Fields"))) : this.fields().map(([, field]) => field);
      case "ImportData":
        return this.fields().map(([, field]) => field);
      case "SetOCGState": {
        const list = this.dict(this.at(catalog, "OCProperties", "D")) ? this.list(this.at(catalog, "OCProperties", "OCGs")) : [];
        const layers = new Set(list.map((item) => this.dict(item)));
        // Viewers do not agree about a list with anything else in it.
        if (layers.has(undefined)) return [];
        return this.list(action.get(name("State"))).flatMap((item) => (layers.has(this.dict(item)) && this.dict(item)) || []);
      }
      default:
        return [];
    }
  }
  /** Everything in a list of names or numbers, as pairs. */
  tree(value: PDFObject | undefined, seen = new Set<PDFObject>()): [PDFObject, PDFObject][] {
    const node = this.dict(value);
    if (!node || seen.has(node)) return [];
    seen.add(node);
    const items = this.list(node.get(name("Names")) ?? node.get(name("Nums")));
    const own = items.flatMap((key, index): [PDFObject, PDFObject][] =>
      index % 2 === 0 && items[index + 1] ? [[this.get(key) ?? PDFNull, items[index + 1]!]] : [],
    );
    return [...own, ...(node.has(name("Kids")) ? this.list(node.get(name("Kids"))).flatMap((kid) => this.tree(kid, seen)) : [])];
  }
}

const textOf = (value: PDFString | PDFHexString) => Buffer.from(value.asBytes()).toString("latin1");
/** The library that this reads with takes line ends away from the end of a stream. */
const hashOf = (stream: PDFRawStream) => {
  let end = stream.contents.length;
  while (end > 0 && (stream.contents[end - 1] === 10 || stream.contents[end - 1] === 13)) end--;
  return `stream ${end} ${Bun.hash(stream.contents.subarray(0, end))}`;
};
/** The content of a stream as text. Undefined when this test cannot unpack it. */
const unpacked = (file: File, value: PDFObject | undefined): string | undefined => {
  const stream = file.get(value);
  if (!(stream instanceof PDFRawStream)) return "";
  const filters = file.list(stream.dict.get(name("Filter")));
  if (filters.length > 0 && file.list(stream.dict.get(name("DecodeParms"))).some((item) => file.get(item))) return undefined;
  if (filters.length === 0) return Buffer.from(stream.contents).toString("latin1");
  if (filters.length > 1 || file.get(filters[0]) !== name("FlateDecode")) return undefined;
  try {
    return inflateSync(stream.contents, { finishFlush: 2 }).toString("latin1");
  } catch {
    return undefined;
  }
};

/** What of the file that went in has a place in the result. */
class Ownership {
  readonly pages: PDFDict[];
  readonly kept: ReadonlySet<PDFObject>;
  /** Objects that belong only to pages that are left out. */
  readonly gone = new Set<PDFObject>();
  /** The bookmarks of the document. */
  readonly marks = new Set<PDFObject>();
  /** What nobody can place on a page. */
  readonly odd = new Set<string>();
  /** What lies only on pages that are left out. A field can stay without its place, for those below it. */
  readonly unplaced = new Set<PDFObject>();
  /** The file has tags, and the result must have none of them. */
  readonly untagged: boolean;
  private readonly goneFields = new Set<string>();
  private readonly cuts = new Map<PDFDict, ReadonlySet<string> | undefined>();
  constructor(
    readonly file: File,
    picks: readonly number[],
    /** Position of the file if it was put together with others. Then nothing that nobody knows may stay, although all pages do. */
    readonly document?: number,
  ) {
    this.pages = file.pages;
    this.kept = new Set(picks.map((index) => this.pages[index]!));
    this.partial = document !== undefined || this.pages.some((page) => !this.kept.has(page));
    this.untagged = document !== undefined || (this.partial && file.at(file.document.catalog, "StructTreeRoot") !== undefined);
    this.bookmarks(file.at(file.document.catalog, "Outlines", "First"), new Set());
    if (this.partial) this.find();
  }
  readonly partial: boolean;

  private annotations(page: PDFDict) {
    return this.file.list(page.get(name("Annots"))).flatMap((value) => this.file.dict(value) ?? []);
  }
  /** Marks pages, comments, fields, tags, layers, articles and files that go. */
  private find() {
    const { file, gone } = this;
    const { catalog } = file.document;
    for (const [, value] of file.document.context.enumerateIndirectObjects()) {
      const dict = file.dict(value);
      if (!dict) continue;
      const kind = dict.get(name("Type"));
      if (kind === name("Page") && !this.kept.has(dict)) gone.add(dict);
      if (kind === name("Thread") || kind === name("Bead")) gone.add(dict);
    }
    for (const thread of file.list(catalog.get(name("Threads")))) {
      const first = file.dict(file.at(thread, "F"));
      for (let bead = first; bead && !gone.has(bead); bead = file.dict(bead.get(name("N")))) gone.add(bead);
      if (file.dict(thread)) gone.add(file.dict(thread)!);
    }
    for (const page of this.pages) if (!this.kept.has(page)) gone.add(page);
    const { refs } = this.outside(file.dict(file.at(catalog, "StructTreeRoot")));
    for (const [ref, value] of file.document.context.enumerateIndirectObjects())
      if (value instanceof PDFRef && refs.has(ref)) this.odd.add(`object ${ref.objectNumber} is only a reference`);
    const shown = new Set(this.pages.filter((page) => this.kept.has(page)).flatMap((page) => this.annotations(page)));
    const all = new Set(this.pages.flatMap((page) => this.annotations(page)));
    for (const annotation of all)
      if (!shown.has(annotation)) {
        gone.add(annotation);
        this.unplaced.add(annotation);
      }
    for (const annotation of all) if (!(file.at(annotation, "Subtype") instanceof PDFName)) this.odd.add("a comment has no kind");
    // No page lists such a comment, but it says where it belongs.
    for (const [, value] of file.document.context.enumerateIndirectObjects()) {
      const page = value instanceof PDFDict && value.has(name("Subtype")) && value.has(name("Rect")) && file.dict(value.get(name("P")));
      if (page && value instanceof PDFDict && gone.has(page) && !all.has(value)) gone.add(value);
    }
    this.fields(all);
    this.lists();
    this.tags();
    this.layers();
    this.files();
  }
  /** Lists of pictures and fonts, and lists of fields. */
  private lists() {
    const { file } = this;
    for (const [, value] of file.document.context.enumerateIndirectObjects()) {
      const dict = file.dict(value);
      const list = dict && (file.dict(dict.get(name("Resources"))) ?? file.dict(dict.get(name("DR"))));
      for (const key of GROUPS) {
        const group = file.at(list, key);
        if (group && !(group instanceof PDFDict)) this.odd.add(`${key} is no list of names`);
      }
      const kids = dict?.has(name("FT")) || dict?.has(name("T")) ? file.at(dict, "Kids") : undefined;
      if (kids && !(kids instanceof PDFArray)) this.odd.add("Kids of a field is no list");
    }
  }
  /** A field goes with its last place. */
  private fields(all: ReadonlySet<PDFDict>) {
    const { file, gone } = this;
    const visit = (value: PDFObject, above: string, path: ReadonlySet<PDFObject>): boolean => {
      const field = file.dict(value);
      if (!field || path.has(field)) return false;
      const own = file.get(field.get(name("T")));
      const full = isText(own) ? (above ? `${above}.${own.decodeText()}` : own.decodeText()) : above;
      const kids = field.has(name("Kids")) ? file.list(field.get(name("Kids"))) : [];
      const below = kids.map((kid) => visit(kid, full, new Set([...path, field])));
      const stays = kids.length > 0 ? below.includes(true) || (all.has(field) && !gone.has(field)) : !gone.has(field);
      if (!stays) {
        gone.add(field);
        if (isText(own)) this.goneFields.add(full);
      } else gone.delete(field);
      return stays;
    };
    for (const field of file.list(file.at(file.document.catalog, "AcroForm", "Fields"))) visit(field, "", new Set());
    // A place can name a field above it that does not list the place.
    for (const place of all)
      if (!gone.has(place))
        for (
          let field = file.dict(place.get(name("Parent")));
          field && gone.has(field) && !this.pages.includes(field);
          field = file.dict(field.get(name("Parent")))
        )
          gone.delete(field);
  }
  /** Tags go when pages are left out. A comment, a layer or an action can stand in the place of a tag, and stays what it is. */
  private tags() {
    const { file, gone } = this;
    const root = file.dict(file.at(file.document.catalog, "StructTreeRoot"));
    const { found: other } = this.outside(root);
    const seen = new Set<PDFObject>();
    const open = ["K", "ParentTree", "IDTree"].map((key) => root?.get(name(key)));
    while (open.length > 0) {
      const found = file.get(open.pop());
      if (!found || seen.has(found)) continue;
      seen.add(found);
      if (found instanceof PDFArray) open.push(...found.asArray());
      if (!(found instanceof PDFDict)) continue;
      if (isTag(file, found) || (file.at(found, "S") instanceof PDFName && !other.has(found))) gone.add(found);
      for (const key of ["K", "Kids", "Nums", "Names"]) open.push(found.get(name(key)));
    }
  }
  /** What the document leads to without its tags. */
  private outside(root: PDFDict | undefined) {
    const { file } = this;
    const { catalog, context } = file.document;
    const [found, refs] = [new Set<PDFObject>(), new Set<PDFRef>()];
    const open = [...catalog.entries()].flatMap(([key, value]) => (keyOf(key) === "StructTreeRoot" ? [] : [value]));
    if (context.trailerInfo.Info) open.push(context.trailerInfo.Info);
    for (let next = open.pop(); next; next = open.pop()) {
      const value = file.get(next);
      if (value && isTag(file, value)) continue;
      if (next instanceof PDFRef) refs.add(next);
      if (!value || found.has(value) || value === root || value === catalog) continue;
      // Names are the same object wherever they stand.
      if (!(value instanceof PDFName)) found.add(value);
      const holder = value instanceof PDFRawStream ? value.dict : value;
      open.push(...(holder instanceof PDFDict ? holder.values() : holder instanceof PDFArray ? holder.asArray() : []));
    }
    return { found, refs };
  }
  /** A layer goes when only pages that are left out use it. */
  private layers() {
    const { file } = this;
    const layers = file.list(file.at(file.document.catalog, "OCProperties", "OCGs")).flatMap((layer) => file.dict(layer) ?? []);
    if (layers.length === 0) return;
    const known = new Set<PDFObject>(layers);
    const seen = new Set<PDFObject>();
    const look = (value: PDFObject | undefined) => {
      const found = file.get(value);
      if (!found || seen.has(found)) return;
      seen.add(found);
      if (found instanceof PDFDict && !known.has(found)) this.odd.add("a view names a layer that the document does not list");
      if (found instanceof PDFArray) for (const item of found.asArray()) look(item);
    };
    for (const view of [
      file.at(file.document.catalog, "OCProperties", "D"),
      ...file.list(file.at(file.document.catalog, "OCProperties", "Configs")),
    ]) {
      for (const key of ["ON", "OFF", "Order", "Locked", "RBGroups"]) {
        const list = file.at(view, key);
        if (list && !(list instanceof PDFArray)) this.odd.add(`${key} is no list of layers`);
        look(list);
      }
      for (const use of file.list(file.at(view, "AS"))) look(file.at(use, "OCGs"));
    }
    const [here, elsewhere] = [new Set<PDFObject>(), new Set<PDFObject>()];
    for (const page of this.pages) this.reach(page, this.kept.has(page) ? here : elsewhere);
    // A bookmark that stays, or the action at the start, can switch a layer of any page.
    const { catalog } = file.document;
    this.bookmarks(file.at(catalog, "Outlines", "First"), here);
    this.reach(catalog.get(name("OpenAction")), here);
    this.reach(catalog.get(name("AA")), here);
    for (const layer of layers) if (!here.has(layer) && elsewhere.has(layer)) this.gone.add(layer);
  }
  /** A file that a page shows goes with its last page, also when the document lists it. */
  private files() {
    const { file } = this;
    const [here, elsewhere] = [new Set<PDFObject>(), new Set<PDFObject>()];
    for (const page of this.pages) this.reach(page, this.kept.has(page) ? here : elsewhere);
    for (const found of elsewhere) {
      if (!(found instanceof PDFDict) || !found.has(name("EF")) || here.has(found)) continue;
      const streams = [...(file.dict(found.get(name("EF")))?.values() ?? [])].map((value) => file.get(value));
      if (streams.some((stream) => stream && here.has(stream))) continue;
      this.gone.add(found);
      for (const stream of streams) if (stream) this.gone.add(stream);
    }
  }

  /** The names in the content of a page or a drawing for what its list has, or undefined when nobody can tell. */
  private usedNames(holder: PDFDict): ReadonlySet<string> | undefined {
    if (this.cuts.has(holder)) return this.cuts.get(holder);
    this.cuts.set(holder, undefined);
    const { file } = this;
    // Fields and the form have a list for the text that a person fills in.
    const own = holder.get(name("Resources")) ?? holder.get(name("DR"));
    const streams = this.pages.includes(holder) ? file.list(holder.get(name("Contents"))) : [this.streamOf(holder)];
    const parts = streams.map((value) => unpacked(file, value));
    if (this.type3(holder)) for (const value of file.dict(holder.get(name("CharProcs")))?.values() ?? []) parts.push(unpacked(file, value));
    for (const dict of this.styled(holder)) {
      const style = file.get(dict.get(name("DA")));
      if (isText(style)) parts.push(textOf(style));
      if (this.unplaced.has(dict)) continue;
      for (const state of file.dict(dict.get(name("AP")))?.values() ?? []) {
        const found = file.get(state);
        for (const look of found instanceof PDFDict ? found.values() : [found]) {
          // Also what a drawing inside of it looks for.
          const drawn = file.dict(look);
          const inside = drawn && this.usedNames(drawn);
          parts.push(inside ? [...inside].map((text) => `/${text}`).join(" ") : unpacked(file, look));
        }
      }
    }
    let names: Set<string> | undefined = new Set();
    for (const part of parts) {
      if (part === undefined || !names) names = undefined;
      else
        for (const [, found] of part.matchAll(/\/([^\s()<>[\]{}/%]*)/g))
          names.add(found!.replace(/#([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16))));
    }
    // The looks of comments and fields can look for something in the list of their page.
    if (this.pages.includes(holder))
      for (const place of this.annotations(holder))
        if (!this.gone.has(place) && !this.unplaced.has(place))
          for (const state of file.dict(place.get(name("AP")))?.values() ?? []) {
            const found = file.get(state);
            for (const look of found instanceof PDFDict ? found.values() : [found]) {
              const drawn = file.dict(look);
              const more = drawn ? this.usedNames(drawn) : new Set<string>();
              const near = [...(file.dict(drawn?.get(name("Resources")))?.values() ?? [])].map((group) => file.dict(group));
              if (!more) names = undefined;
              for (const text of more ?? []) if (!near.some((group) => file.get(group?.get(name(text))))) names?.add(text);
            }
          }
    // What stands in a drawing finds here what its own list lacks. A drawing counts when something that counts names it.
    const lists = [...(file.dict(own ?? this.inherited(holder, "Resources"))?.values() ?? [])];
    const items = lists.flatMap((group) => file.dict(group)?.entries() ?? []);
    const seen = new Set<PDFDict>();
    for (let before = -1; names && names.size !== before; ) {
      before = names.size;
      for (const [key, item] of items) {
        const inner: PDFDict | undefined = file.dict(item);
        if (!inner || !names?.has(keyOf(key)) || seen.has(inner)) continue;
        seen.add(inner);
        // A state can draw a mask and choose a font.
        const states = [inner, file.dict(inner.get(name("ExtGState")))];
        const inside = [
          inner,
          ...states.flatMap((state) => [file.dict(file.at(state, "SMask", "G")), file.dict(file.list(file.at(state, "Font"))[0])]),
        ];
        for (const drawn of inside) {
          if (!drawn || (drawn.get(name("Subtype")) !== name("Form") && !drawn.has(name("PatternType")) && !this.type3(drawn))) continue;
          const more = this.usedNames(drawn);
          const near = [...(file.dict(drawn.get(name("Resources")))?.values() ?? [])].map((group) => file.dict(group));
          if (more) for (const found of more) if (!near.some((group) => file.get(group?.get(name(found))))) names?.add(found);
          if (!more) names = undefined;
        }
      }
    }
    this.cuts.set(holder, names);
    return names;
  }
  /**
   * Everything that takes a font from the list (`DR`) of this holder: for the form, all fields and comments of the result, and for a
   * field, those below it. The text style can also stand above it.
   */
  private styled(holder: PDFDict): ReadonlySet<PDFDict> {
    const { file } = this;
    const form = file.dict(file.at(file.document.catalog, "AcroForm"));
    if (holder !== form && !holder.has(name("DR"))) return new Set([holder]);
    const above = (start: PDFDict) => {
      const path = new Set<PDFDict>();
      for (let level: PDFDict | undefined = start; level && !path.has(level); level = file.dict(level.get(name("Parent")))) path.add(level);
      return path;
    };
    const [all, inside] = [new Set<PDFDict>(), new Set<PDFDict>()];
    for (const page of this.kept) for (const place of this.annotations(page as PDFDict)) for (const level of above(place)) all.add(level);
    const below = (value: PDFObject | undefined, path: ReadonlySet<PDFDict>) => {
      const field = file.dict(value);
      if (!field || path.has(field) || this.gone.has(field)) return;
      if (holder === form || path.has(holder)) inside.add(field);
      for (const kid of field.has(name("Kids")) ? file.list(field.get(name("Kids"))) : []) below(kid, new Set([...path, field]));
    };
    for (const field of file.list(form?.get(name("Fields")))) below(field, new Set());
    const near = holder === form ? all : [...all].filter((level) => above(level).has(holder));
    return new Set([holder, ...above(holder), ...(form ? [form] : []), ...near, ...inside]);
  }
  /** Fonts and pictures that a page, a drawing or a font lists. */
  private get inLists(): ReadonlySet<PDFObject> {
    if (this.listed) return this.listed;
    const { file } = this;
    this.listed = new Set();
    const add = (list: PDFDict | undefined) => {
      for (const group of list?.values() ?? [])
        for (const item of file.dict(group)?.values() ?? []) {
          const found = file.get(item);
          if (found) this.listed!.add(found);
        }
    };
    const look = (value: PDFObject | undefined, depth = 0) => {
      const dict = value instanceof PDFRawStream ? value.dict : value;
      if (dict instanceof PDFDict) {
        if (dict.has(name("Resources"))) add(file.dict(dict.get(name("Resources"))));
        if (depth < 9) for (const item of dict.values()) if (item instanceof PDFDict || item instanceof PDFArray) look(item, depth + 1);
      } else if (dict instanceof PDFArray && depth < 9)
        for (const item of dict.asArray()) if (item instanceof PDFDict || item instanceof PDFArray) look(item, depth + 1);
    };
    for (const [, value] of file.document.context.enumerateIndirectObjects()) look(value);
    return this.listed;
  }
  private listed?: Set<PDFObject>;
  private readonly streams = new Map<PDFDict, PDFRawStream>();
  private streamOf(dict: PDFDict) {
    if (this.streams.size === 0)
      for (const [, value] of this.file.document.context.enumerateIndirectObjects())
        if (value instanceof PDFRawStream) this.streams.set(value.dict, value);
    return this.streams.get(dict);
  }
  private type3(dict: PDFDict) {
    return dict.get(name("Subtype")) === name("Type3");
  }
  inherited(page: PDFDict, key: string): PDFObject | undefined {
    const path = new Set<PDFDict>();
    for (let level: PDFDict | undefined = page; level && !path.has(level); level = this.file.dict(level.get(name("Parent")))) {
      path.add(level);
      if (this.file.get(level.get(name(key)))) return level.get(name(key));
      if (!this.pages.includes(page)) return undefined;
    }
    return undefined;
  }
  /** What the list of a page or a drawing has and its content does not name. */
  isUnused(holder: PDFDict, key: string): boolean {
    // These count without being named.
    if (["DefaultGray", "DefaultRGB", "DefaultCMYK"].includes(key)) return false;
    const names = this.usedNames(holder);
    return names !== undefined && !names.has(key);
  }
  /** Everything that an object leads to and that has a place in the result. */
  reach(start: PDFObject | undefined, into: Set<PDFObject>) {
    const { file } = this;
    const open: { value: PDFObject; holder?: PDFDict; group?: boolean }[] = start ? [{ value: start }] : [];
    const [root, page] = [file.document.catalog, file.get(start)];
    for (let next = open.pop(); next; next = open.pop()) {
      const found = file.get(next.value);
      if (!found || into.has(found)) continue;
      const dict = file.dict(found);
      if (found !== page && (found === root || this.pages.includes(found as PDFDict) || this.gone.has(found))) continue;
      if (dict && dict !== found && this.gone.has(dict)) continue;
      if (dict && [name("Pages"), name("StructTreeRoot")].some((kind) => dict.get(name("Type")) === kind)) continue;
      into.add(found);
      if (found instanceof PDFArray) for (const item of found.asArray()) open.push({ value: item });
      if (!dict) continue;
      into.add(dict);
      const isPage = this.pages.includes(dict);
      const buttons = this.buttonsOf(dict);
      for (const [key, value] of dict.entries()) {
        const shown = keyOf(key);
        if (shown === "Opt" && buttons) {
          for (const { text, stays } of buttons) if (text && stays) open.push({ value: text });
          continue;
        }
        if (this.unplaced.has(dict) && !OF_FIELD.has(shown)) continue;
        if (isPage && (INHERITED.includes(shown) || shown === "Parent" || shown === "B")) continue;
        if (shown === "Resources" || shown === "DR") this.reachList(value, dict, open, shown === "DR");
        // From a place of a field up to its field, but not down to its other places.
        else if (shown === "Kids" && dict.has(name("T")) && !isPage) continue;
        else if ((shown === "T" || shown === "Fields") && dict.has(name("S"))) {
          for (const item of file.list(value)) {
            const text = file.get(item);
            if (!(isText(text) && this.lost(text.decodeText()))) open.push({ value: item });
          }
        } else open.push({ value });
      }
      if (isPage) {
        for (const key of INHERITED) {
          const value = this.inherited(dict, key);
          if (value && key === "Resources") this.reachList(value, dict, open);
          else if (value) open.push({ value });
        }
      }
    }
  }
  /** The buttons of a field that has a text for each of them. `above`: the texts can also stand in a level above the field. */
  buttonsOf(field: PDFDict, above = false) {
    const { file } = this;
    const [texts, kids] = [above ? file.nearest(field, "Opt") : file.at(field, "Opt"), file.at(field, "Kids")];
    if (!(texts instanceof PDFArray && kids instanceof PDFArray && file.nearest(field, "FT") === name("Btn"))) return undefined;
    const isButton = (kid: PDFObject) => file.dict(kid) !== undefined && !this.gone.has(file.dict(kid)!);
    return kids.asArray().map((kid, index) => ({ kid, text: texts.asArray()[index], stays: isButton(kid) }));
  }
  private lost(field: string) {
    return this.goneFields.has(field);
  }
  /** `forTexts`: the list of a form, a field or a comment. It may also have a font that nothing else in the file lists. */
  private reachList(value: PDFObject, holder: PDFDict, open: { value: PDFObject }[], forTexts = false) {
    const { file } = this;
    if (!file.dict(value)) open.push({ value });
    for (const [kind, group] of file.dict(value)?.entries() ?? []) {
      const list = file.dict(group);
      if (!list) open.push({ value: group });
      for (const [key, item] of list?.entries() ?? []) {
        const found = file.get(item);
        const free = forTexts && kind === name("Font") && found !== undefined && !this.inLists.has(found);
        if (!this.partial || free || !GROUPS.includes(keyOf(kind)) || !this.isUnused(holder, keyOf(key))) open.push({ value: item });
      }
    }
  }
  /** Everything that may be in the result. */
  everything(): Set<PDFObject> {
    const { file } = this;
    const { catalog } = file.document;
    const all = new Set<PDFObject>();
    for (const page of this.kept) this.reach(page, all);
    const isLater = this.document !== undefined && this.document > 0;
    for (const [key, value] of catalog.entries()) if (!OWN_RULES.has(keyOf(key)) && !isLater) this.reach(value, all);
    const add = (value: PDFObject | undefined) => this.reach(value, all);
    if (!isLater) add(file.document.context.trailerInfo.Info);
    if (!isLater) add(file.document.context.trailerInfo.ID);
    add(catalog.get(name("PageLabels")));
    for (const [key, value] of file.dict(catalog.get(name("Outlines")))?.entries() ?? []) if (!BACK.has(keyOf(key))) add(value);
    // Rules with a layer in them stand in the content. The lists name the layers.
    add(catalog.get(name("OCProperties")));
    if (!isLater) add(catalog.get(name("OpenAction")));
    const names = file.dict(catalog.get(name("Names")));
    for (const [key, value] of names?.entries() ?? [])
      if (keyOf(key) !== "Dests" && !NAME_LISTS.includes(keyOf(key)) && !(isLater && keyOf(key) === "JavaScript"))
        this.reachTree(value, all);
    add(catalog.get(name("AF")));
    for (const [key, view] of file.tree(names?.get(name("Dests"))))
      if (!this.leadsAway(view)) {
        all.add(key);
        add(view);
      }
    // Joined files have one list, whose keys are texts. The old list has names.
    if (this.document !== undefined)
      for (const key of file.dict(catalog.get(name("Dests")))?.keys() ?? []) all.add(PDFString.of(keyOf(key)));
    for (const [key, value] of file.dict(catalog.get(name("AcroForm")))?.entries() ?? []) {
      if (keyOf(key) === "DR") {
        const open: { value: PDFObject }[] = [];
        this.reachList(value, file.dict(catalog.get(name("AcroForm")))!, open, true);
        for (const item of open) add(item.value);
      } else if (keyOf(key) !== "XFA") add(value);
      if (keyOf(key) === "Fields") this.below(value, "Kids", all);
    }
    this.bookmarks(file.at(catalog, "Outlines", "First"), all);
    return all;
  }
  /** What an action starts after its own work. It does not need the page that the action itself may have lost. */
  *followUps(all: ReadonlySet<PDFObject>): Generator<PDFObject> {
    const { file } = this;
    const seen = new Set<PDFObject>();
    const chain = function* (value: PDFObject | undefined): Generator<PDFObject> {
      for (const item of file.list(value)) {
        const action = file.dict(item);
        if (!action || seen.has(action)) continue;
        seen.add(action);
        const work = file.at(action, "S") === name("URI") ? file.at(action, "URI") : file.at(action, "JS");
        if (work) yield work;
        yield* chain(action.get(name("Next")));
      }
    };
    for (const found of all)
      if (found instanceof PDFDict && file.at(found, "S") instanceof PDFName && !found.has(name("Pg")) && !found.has(name("K")))
        yield* chain(found.get(name("Next")));
  }
  private reachTree(value: PDFObject, all: Set<PDFObject>) {
    if (!this.file.dict(value)) this.reach(value, all);
    for (const [key, item] of this.file.tree(value)) {
      const target = this.file.dict(item);
      if (target && this.gone.has(target)) continue;
      all.add(key);
      this.reach(item, all);
    }
  }
  private below(value: PDFObject, key: string, all: Set<PDFObject>, seen = new Set<PDFObject>()) {
    for (const item of this.file.list(value)) {
      const dict = this.file.dict(item);
      if (!dict || seen.has(dict) || this.gone.has(dict)) continue;
      seen.add(dict);
      this.reach(item, all);
      const kids = dict.get(name(key));
      if (kids) this.below(kids, key, all, seen);
    }
  }
  /** The page of a view is left out. */
  leadsAway(view: PDFObject | undefined): boolean {
    const page = this.file.view(view)?.page;
    return page !== undefined && this.gone.has(page);
  }
  /** All comments and fields that the action shows or hides are gone. */
  private isIdle(action: PDFObject | undefined) {
    const targets = this.file.at(action, "S") === name("Hide") ? this.file.list(this.file.at(action, "T")) : [];
    const isLost = (target: PDFObject) => {
      const found = this.file.get(target);
      return isText(found) ? this.lost(found.decodeText()) : this.gone.has(this.file.dict(target)!);
    };
    return targets.length > 0 && targets.every(isLost);
  }
  /** The page of a tag: its own, or that of the first tag inside it. */
  private pageOfTag(tag: PDFDict, path: readonly PDFDict[] = []): PDFDict | undefined {
    const { file } = this;
    if (path.includes(tag)) return undefined;
    if (tag.get(name("Pg")) instanceof PDFRef) return file.dict(tag.get(name("Pg")));
    for (const kid of file.list(tag.get(name("K")))) {
      const page = file.dict(kid) && this.pageOfTag(file.dict(kid)!, [...path, tag]);
      if (page) return page;
    }
    return undefined;
  }
  private bookmarks(first: PDFObject | undefined, all: Set<PDFObject>, seen = new Set<PDFObject>()): boolean {
    const { file } = this;
    let stays = false;
    for (let item = file.dict(first); item && !seen.has(item); item = file.dict(item.get(name("Next")))) {
      seen.add(item);
      this.marks.add(item);
      const below = this.bookmarks(item.get(name("First")), all, seen);
      const goal = item.get(name("Dest")) ?? file.at(item, "A", "D");
      const away = this.leadsAway(goal) || this.isIdle(file.at(item, "A"));
      const tag = item.has(name("Dest")) || item.has(name("A")) ? undefined : file.dict(item.get(name("SE")));
      if (!below && (away || (tag && this.gone.has(tag) && !this.kept.has(this.pageOfTag(tag)!)))) continue;
      stays = true;
      all.add(item);
      for (const [key, value] of item.entries())
        if (!BACK.has(keyOf(key)) && !(["Dest", "A"].includes(keyOf(key)) && away)) this.reach(value, all);
    }
    return stays;
  }
}

/** The texts and the streams that these objects are made of. Short texts can be the same by chance. */
const tokens = (objects: Iterable<PDFObject>) => {
  const found = new Set<string>();
  const inner = (value: PDFObject, depth = 0) => {
    if (value instanceof PDFRawStream) {
      if (value.contents.length > 4) found.add(hashOf(value));
      inner(value.dict, depth + 1);
    } else if (isText(value)) {
      if (textOf(value).length > 4) found.add(`(${textOf(value)})`);
    } else if (depth > 40) return;
    else if (value instanceof PDFArray) for (const item of value.asArray()) inner(item, depth + 1);
    else if (value instanceof PDFDict) for (const [, item] of value.entries()) inner(item, depth + 1);
  };
  for (const value of objects) inner(value);
  return found;
};
/** Like `tokens`, but a dictionary says only what stands in it directly and not what other objects of the set have. */
const flatTokens = (objects: Iterable<PDFObject>) => {
  const found = new Set<string>();
  for (const value of objects) {
    if (value instanceof PDFRawStream && value.contents.length > 4) found.add(hashOf(value));
    if (isText(value) && textOf(value).length > 4) found.add(`(${textOf(value)})`);
  }
  return found;
};

/** What the notices of a result can explain. */
class Notices {
  private readonly entries: ReadonlySet<string>;
  private readonly codes: ReadonlySet<string>;
  constructor(notices: readonly PdfAppendNotice[]) {
    this.codes = new Set(notices.map(({ code }) => code));
    this.entries = new Set(notices.flatMap((notice) => (notice.code === "document_entry_removed" ? [notice.entry] : [])));
    // One notice for all parts of a mailing.
    if (this.entries.has("DPartRoot")) this.entries = new Set([...this.entries, "Page.DPart"]);
  }
  has(code: string) {
    return this.codes.has(code);
  }
  /** A notice names the entry, or something above it. */
  names(path: readonly string[]) {
    // What stands in a list of streams with chosen names.
    if (this.entries.has("Stream") && path.some((key) => ["CharProcs", "RF", "EF", "SpectralData"].includes(key))) return true;
    return [...this.entries].some(
      (entry) => path.some((key) => entry === key || entry.endsWith(`.${key}`)) || (entry === "Private" && path.length > 0),
    );
  }
}

/** Every layer and every text in such a list, and how deep it stands there. */
const flat = (file: File, value: PDFObject | undefined, depth = 0): { item: PDFDict | string; depth: number }[] => {
  const found = file.get(value);
  if (found instanceof PDFArray) return depth > 20 ? [] : found.asArray().flatMap((item) => flat(file, item, depth + 1));
  if (!(found instanceof PDFDict)) return found ? [{ item: String(found), depth }] : [];
  if (!found.has(name("OCGs"))) return [{ item: found, depth }];
  const use = [String(file.at(found, "Event")), ...file.list(found.get(name("Category"))).map(String)].join(" ");
  return [{ item: use, depth }, ...flat(file, found.get(name("OCGs")), depth)];
};

/** Goes through both files side by side. */
class SideBySide {
  readonly problems: string[] = [];
  private readonly seen = new Map<PDFObject, PDFObject>();
  constructor(
    private readonly from: Ownership,
    private readonly result: File,
    private readonly notices: Notices,
    private readonly picks: readonly number[],
    /** Pages of the result in front of those of the file. */
    private readonly before = 0,
  ) {}
  private say(path: readonly string[], what: string) {
    if (this.problems.length < 20) this.problems.push(`${path.join(".")}: ${what}`);
  }
  pages() {
    const pages = this.result.pages.slice(this.before);
    for (const [position, index] of this.picks.entries()) {
      const [before, after] = [this.from.pages[index]!, pages[position]];
      if (!after) return this.say(["Page"], "is missing");
      this.seen.set(before, after);
    }
    for (const [position, index] of this.picks.entries()) {
      const [before, after] = [this.from.pages[index]!, pages[position]!];
      const path = [`Page ${index + 1}`];
      for (const [key, value] of before.entries())
        if (!["Parent", "Rotate", "Type", ...INHERITED].includes(keyOf(key))) this.entry(before, keyOf(key), value, after.get(key), path);
      for (const key of INHERITED) {
        const value = this.from.inherited(before, key);
        if (value) this.entry(before, key, value, after.get(name(key)), path);
      }
    }
  }
  document() {
    const [before, after] = [this.from.file.document.catalog, this.result.document.catalog];
    const isJoined = this.from.document !== undefined;
    for (const [key, value] of before.entries()) {
      const shown = keyOf(key);
      if (
        ["Type", "Version", "Pages", "PageLabels", "Outlines", "Dests", "Names", "AcroForm", "StructTreeRoot", "OCProperties"].includes(
          shown,
        )
      )
        continue;
      // The result has that of the first file, and one list for the attached files of all.
      if (isJoined && (shown === "AF" || (this.from.document! > 0 && this.notices.names([shown])))) continue;
      if (isJoined && this.saysNothing(value)) continue;
      if (shown === "OpenAction" && this.from.file.get(value) instanceof PDFArray) {
        if (after.has(key)) this.leads(value, after.get(key), ["Catalog", shown]);
        else if (!this.isTold(["Catalog", shown], value)) this.say(["Catalog", shown], "is gone without a notice");
        continue;
      }
      this.entry(before, shown, value, after.get(key), ["Catalog"]);
    }
    // The result has the scripts of the first file. Those of a later one say the same, or a notice names them.
    const scripts = isJoined && !this.notices.names(["Names.JavaScript"]) ? ["Names", "JavaScript"] : undefined;
    if (scripts) {
      const others = this.result.tree(this.result.at(after, ...scripts));
      for (const [key, value] of this.from.file.tree(this.from.file.at(before, ...scripts))) {
        const other = others.find(([own]) => isText(own) && isText(key) && textOf(own) === textOf(key))?.[1];
        if (other) this.value(value, other, scripts);
        else if (!this.saysNothing(value)) this.say(scripts, "a script is gone without a notice");
      }
    }
    const start = name("OpenAction");
    if (!(isJoined && this.from.document! > 0) && !before.has(start) && after.has(start)) this.say(["Catalog", "OpenAction"], "is new");
    const [own, other] = [this.from.file.dict(before.get(name("Outlines"))), this.result.dict(after.get(name("Outlines")))];
    // Without bookmarks there is no list of them.
    for (const [key, value] of own?.has(name("First")) ? own.entries() : [])
      if ((keyOf(key) === "Type" ? other : !BACK.has(keyOf(key))) && !this.notices.names(["Outlines", keyOf(key)]))
        this.entry(own!, keyOf(key), value, other?.get(key), ["Outlines"]);
    const info = this.from.file.document.context.trailerInfo.Info;
    if (info && !(isJoined && this.saysNothing(info)) && !(isJoined && this.from.document! > 0 && this.notices.names(["Trailer.Info"])))
      this.entry(before, "Info", info, this.result.document.context.trailerInfo.Info, ["Trailer"]);
    // Several files share one list of layers. What readers show says whether each layer is on.
    for (const part of ["AcroForm", ...(this.from.untagged ? [] : ["StructTreeRoot"]), ...(isJoined ? [] : ["OCProperties"])]) {
      const [own, other] = [this.from.file.dict(before.get(name(part))), this.result.dict(after.get(name(part)))];
      for (const [key, value] of own?.entries() ?? []) {
        const shown = keyOf(key);
        // Lists by number and by name are written in another shape. The tags themselves are compared.
        if (["ParentTree", "ParentTreeNextKey", "IDTree", "SigFlags", "XFA", "Type"].includes(shown)) continue;
        if (this.isEmpty(value)) continue;
        // The result has the form of the first file, and one notice stands for all of this one.
        if (isJoined && this.from.document! > 0 && this.notices.names([part])) continue;
        this.entry(own!, shown, value, other?.get(key), [part]);
      }
    }
    if (!isJoined) this.layers();
    this.values();
    for (const check of this.jumps.splice(0)) check();
    if (!this.from.partial) for (const list of ["ParentTree", "IDTree"]) this.tagsBy(list);
  }
  /** These wait until it is known what became of each comment. */
  private readonly jumps: (() => void)[] = [];
  /** The page of the result is this one of the file. A file can show one page in several places. */
  private isPage(old: PDFObject | undefined, now: PDFObject | undefined) {
    const { pages } = this.result;
    return this.picks.some((index, position) => this.from.pages[index] === old && pages[this.before + position] === now);
  }
  /** Both views show the same page in the same way. */
  private leads(old: PDFObject | undefined, now: PDFObject | undefined, path: readonly string[]) {
    const [was, is] = [this.from.file.view(old), this.result.view(now)];
    if (!(was?.page instanceof PDFDict) || !this.from.pages.includes(was.page)) {
      if (this.from.document !== undefined && this.result.pages.includes(is?.page as PDFDict)) this.say(path, "leads to a page now");
      return;
    }
    if (!this.isPage(was.page, is?.page)) this.say(path, "leads to another page");
    else if (was.how !== is?.how) this.say(path, `shows ${is?.how} and not ${was.how}`);
  }
  /**
   * What a link, a bookmark or an action leads to. The comparison entry by entry cannot do that, because the result can say it in
   * another way. True when the action now names a page that it meant by its position.
   */
  jump(old: PDFDict, now: PDFDict, path: readonly string[]): boolean {
    const [before, after] = [this.from.file, this.result];
    if (this.from.document !== undefined && before.at(old, "S") instanceof PDFName) this.same(old, now, path);
    const kind = before.at(old, "S");
    if (this.from.document !== undefined) this.outside(old, now, path);
    for (const key of [...(old.has(name("Dest")) ? ["Dest"] : []), ...(kind === name("GoTo") ? ["D"] : [])])
      if (after.get(now.get(name(key)))) this.leads(old.get(name(key)), now.get(name(key)), [...path, key]);
    const goal = kind === name("Named") ? before.at(old, "N") : undefined;
    const at = goal === name("FirstPage") ? 0 : goal === name("LastPage") ? -1 : undefined;
    if (at !== undefined && this.from.document !== undefined) {
      if (!this.isPage(this.from.pages.at(at), after.view(now.get(name("D")))?.page)) this.say(path, "leads to another page");
      return true;
    }
    const [target, copy] = [before.at(old, "T"), after.at(now, "T")];
    if (kind !== name("GoToE") || !(target instanceof PDFDict) || !(copy instanceof PDFDict) || old.has(name("F"))) return false;
    if (before.at(target, "R") !== name("C")) return false;
    if (target.has(name("N"))) {
      const [file, found] = [before.attached(before.at(target, "N")), after.attached(after.at(copy, "N"))];
      if (file && (found?.content !== file.content || !(found.key === file.key || found.key.startsWith(`${file.key} (`))))
        this.say(path, "opens another file");
      return false;
    }
    const pageOf = (file: File, value: PDFObject | undefined) =>
      value instanceof PDFNumber ? file.pages[value.asNumber()] : file.view(value)?.page;
    const [page, other] = [pageOf(before, before.at(target, "P")), pageOf(after, after.at(copy, "P"))];
    if (!page) return false;
    if (!this.isPage(page, other)) this.say(path, "opens a file on another page");
    const [place, next] = [before.at(target, "A"), after.at(copy, "A")];
    if (!(place instanceof PDFNumber)) return false;
    const [comment, moved] = [
      before.dict(before.list(before.at(page, "Annots"))[place.asNumber()]),
      next instanceof PDFNumber ? after.dict(after.list(after.at(other, "Annots"))[next.asNumber()]) : undefined,
    ];
    if (comment && this.seen.get(comment) !== moved) this.say(path, "opens the file of another comment");
    return false;
  }
  /** What an action names in another file is the same in the result. */
  private outside(old: PDFDict, now: PDFDict, path: readonly string[]) {
    const same = (one: PDFDict, other: PDFDict, keys: readonly string[]) => {
      for (const key of keys)
        if (String(this.from.file.at(one, key)) !== String(this.result.at(other, key)))
          this.say([...path, key], "names something else in another file");
    };
    let depth = this.from.file.at(old, "F") ? 1 : 0;
    const seen = new Set<PDFDict>();
    let [step, copy] = [this.from.file.dict(old.get(name("T"))), this.result.dict(now.get(name("T")))];
    while (this.from.file.at(old, "S") === name("GoToE") && step && copy && !seen.has(step)) {
      seen.add(step);
      same(step, copy, depth > 0 ? ["R", "N", "P", "A"] : ["R"]);
      depth += this.from.file.at(step, "R") === name("P") ? -1 : 1;
      [step, copy] = [this.from.file.dict(step.get(name("T"))), this.result.dict(copy.get(name("T")))];
    }
    const goal = this.from.file.at(old, "D");
    const isOwn = goal instanceof PDFArray && goal.asArray().some((item) => item instanceof PDFRef);
    if (depth !== 0 && !isOwn) same(old, now, ["D"]);
  }
  /** An action that no entry of a page or of the document leads to. */
  act(old: PDFDict, now: PDFDict, path: readonly string[]) {
    this.value(old, now, path);
    for (const check of this.jumps.splice(0)) check();
  }
  /** An action finds in the result what it found in its own file, and nothing else. */
  private same(old: PDFDict, now: PDFDict, path: readonly string[]) {
    const [was, is] = [this.from.file.finds(old), this.result.finds(now)];
    const isSame = (one: PDFObject | string, other: PDFObject | string) =>
      typeof one === "string" || typeof other === "string"
        ? one === other
        : this.seen.get(one) === other || (one instanceof PDFDict && this.isPage(one, other));
    if (is.some((other) => !was.some((one) => isSame(one, other)))) this.say(path, "finds something that it did not find in its file");
    const isLess = was.some((one) => !is.some((other) => isSame(one, other)));
    if (isLess && !this.notices.has("links_removed")) this.say(path, "no longer finds what it found in its file");
  }
  /** What a reader shows for each button of a field, and as its value. The texts can stand in a list beside the buttons. */
  private values() {
    const textFor = (file: File, field: PDFDict, at: number) => {
      const text = file.get(file.list(file.nearest(field, "Opt"))[at]);
      return isText(text) ? text.decodeText() : text instanceof PDFName ? keyOf(text) : undefined;
    };
    const statesOf = (file: File, field: PDFDict) =>
      file
        .list(field.get(name("Kids")))
        .map((kid) => (file.dict(file.at(kid, "AP", "N"))?.keys() ?? []).map(keyOf).find((key) => key !== "Off"));
    /** Without a text of its own, a button has that of another one in the same state, or the one at the position that its state names. */
    const read = (file: File, field: PDFDict, state: string, own?: string) => {
      const same = textFor(file, field, statesOf(file, field).indexOf(state));
      return own ?? same ?? ((/^\d+$/.test(state) && textFor(file, field, Number(state))) || state);
    };
    const buttons = (file: File, field: PDFDict) =>
      statesOf(file, field).map((state, at) => ({
        state,
        text: state === undefined ? textFor(file, field, at) : read(file, field, state, textFor(file, field, at)),
      }));
    const valueOf = (file: File, field: PDFDict, value: PDFObject | undefined) => {
      if (!(value instanceof PDFName)) return [String(value)];
      const own = buttons(file, field).flatMap(({ state, text }) => (state === keyOf(value) ? [text] : []));
      return own.length > 0 ? own : [read(file, field, keyOf(value))];
    };
    const [before, after] = [this.from.file, this.result];
    for (const [old, now] of this.seen) {
      const all = old instanceof PDFDict && now instanceof PDFDict ? this.from.buttonsOf(old, true) : undefined;
      if (!all || !(old instanceof PDFDict && now instanceof PDFDict)) continue;
      const [was, is] = [buttons(before, old).filter((_, index) => all[index]!.stays), buttons(after, now)];
      if (JSON.stringify(was) !== JSON.stringify(is) && !this.notices.names(["Opt"]))
        this.say(["Annot", "Opt"], `${JSON.stringify(was)} is ${JSON.stringify(is)}`);
      for (const key of ["V", "DV"]) {
        const [value, copy] = [before.at(old, key), after.at(now, key)];
        const [values, others] = [valueOf(before, old, value), valueOf(after, now, copy)];
        // Without its button, a value says that no button is chosen.
        const isLost = value instanceof PDFName && value !== name("Off") && !was.some(({ state }) => state === keyOf(value));
        const isOff = copy === name("Off") && this.notices.names([key]);
        const fits = others.every((text) => values.includes(text)) && !(isOff && !isLost);
        if (!fits && !(isLost && isOff) && !this.notices.names(["Opt"])) this.say(["Annot", key], `${values} is ${others}`);
      }
    }
  }
  /** The lists that lead to tags: from content by its number, and from a cell of a table by a text. */
  private tagsBy(list: string) {
    const [before, after] = [this.from.file, this.result].map(
      (file) =>
        file.tree(file.at(file.document.catalog, "StructTreeRoot", list)).map(([key, value]) => [String(key), value]) as [
          string,
          PDFObject,
        ][],
    ) as [[string, PDFObject][], [string, PDFObject][]];
    const found = new Map(after);
    for (const [key, value] of new Map(before)) {
      // Something else in the place of the key has another number in the result.
      if (!/^[-+\d.<(]/.test(key) || key.startsWith("<<")) continue;
      const [old, now] = [this.from.file.get(value), this.result.get(found.get(key))];
      const items = old instanceof PDFArray ? old.asArray() : [value];
      const copies = old instanceof PDFArray ? (now instanceof PDFArray ? now.asArray() : []) : [found.get(key)];
      for (const [index, item] of items.entries()) {
        const tag = this.from.file.dict(item);
        const path = ["StructTreeRoot", list, key];
        if (!tag || this.isGone(tag)) continue;
        const copy = this.result.dict(copies[index]);
        if (!copy) {
          if (!this.isTold(path.slice(0, 2), item)) this.say(path, "names a tag that stays, and is gone");
        } else if (this.seen.has(tag) && this.seen.get(tag) !== copy) this.say(path, "leads to another tag");
      }
    }
  }
  /** What a view says about layers, in the lists that several files share. `before`: what the files in front have in each list. */
  view(before: Map<string, number>, isOrdered: boolean) {
    const [file, result] = [this.from.file, this.result];
    const [own, all] = [file, result].map((one) => one.dict(one.at(one.document.catalog, "OCProperties", "D")));
    if (!own || !all || !(file.at(file.document.catalog, "OCProperties", "OCGs") instanceof PDFArray)) return;
    const path = ["OCProperties"];
    for (const [key, value] of own.entries())
      if (
        !["ON", "OFF", "BaseState", "Intent", "Order", "AS", "RBGroups", "Locked"].includes(keyOf(key)) &&
        !this.isTold([...path, keyOf(key)], value)
      )
        this.entry(own, keyOf(key), value, all.get(key), path);
    for (const key of ["Order", "AS", "RBGroups", "Locked"]) {
      const isAdded = key === "Order" && isOrdered && !own.has(name(key));
      const value = isAdded ? file.at(file.document.catalog, "OCProperties", "OCGs") : own.get(name(key));
      const others = flat(result, all.get(name(key)));
      for (const { item, depth } of flat(file, value)) {
        const copy = typeof item === "string" ? item : this.seen.get(item);
        const from = before.get(key) ?? 0;
        // Nothing but the list names this layer, so only its name says which one it is.
        const isSame = (other: PDFDict | string) =>
          copy ? other === copy : other instanceof PDFDict && String(result.at(other, "Name")) === String(file.at(item as PDFDict, "Name"));
        const at = others.findIndex((other, index) => index >= from && isSame(other.item) && other.depth === depth);
        if (at >= 0) before.set(key, at + 1);
        else if (!this.isTold(["OCProperties", key], undefined)) this.say(["OCProperties", key], "has no such layer in this place");
      }
    }
  }
  /** Every attached file with all that its file says about it. The result can have another one of that name, and then it gets a new one. */
  files(taken: Set<PDFDict>) {
    const [file, result] = [this.from.file, this.result];
    const read = (from: File) => from.tree(from.at(from.document.catalog, "Names", "EmbeddedFiles"));
    const others = read(result);
    for (const [key, value] of read(file)) {
      const [spec, own] = [file.dict(value), file.attached(key)];
      if (!spec || !own) continue;
      const found = others.find(([other, copy]) => {
        if (taken.has(result.dict(copy)!)) return false;
        const attached = result.attached(other);
        return attached?.content === own.content && (attached.key === own.key || attached.key.startsWith(`${own.key} (`));
      });
      const copy = result.dict(found?.[1]);
      if (copy) this.value(spec, copy, ["Names", "EmbeddedFiles", own.key]);
      if (copy) taken.add(copy);
      else if (!this.notices.has("attachments_removed")) this.say(["Names", "EmbeddedFiles"], `${own.key} is gone`);
    }
  }
  /** Without a list of layers, viewers show what a layer hides. The title of a group says what the layers in it belong to. */
  private layers() {
    const [before, after] = [this.from.file, this.result].map((file) => file.at(file.document.catalog, "OCProperties"));
    if (this.from.file.at(before, "OCGs") && !this.result.at(after, "OCGs")) this.say(["OCProperties"], "is gone, so nothing hides layers");
    const titles = (file: File, order: PDFObject | undefined) => {
      const found = new Set<string>();
      const read = (value: PDFObject | undefined, above: string, path: readonly PDFObject[]) => {
        const list = file.get(value);
        if (!(list instanceof PDFArray) || path.includes(list) || path.length > 8 || found.size > 10_000) return;
        let title = "";
        for (const item of list.asArray()) {
          const text = file.at(item, "Name");
          if (file.get(item) instanceof PDFArray) read(item, `${above}/${title}`, [...path, list]);
          title = isText(text) ? text.decodeText() : "";
          if (title) found.add(`${above}/${title}`);
        }
      };
      read(order, "", []);
      return found;
    };
    const old = titles(this.from.file, this.from.file.at(before, "D", "Order"));
    for (const title of titles(this.result, this.result.at(after, "D", "Order")))
      if (!old.has(title)) this.say(["OCProperties", "Order"], `has ${title}, which the file does not have`);
  }
  /** Lists in lists with nothing in them. No notice names them. */
  private saysNothing(value: PDFObject | undefined, depth = 0): boolean {
    const found = this.from.file.get(value);
    if (depth > 5 || !(found instanceof PDFArray || found instanceof PDFDict)) return found === undefined;
    return (found instanceof PDFDict ? found.values() : found.asArray()).every((item) => this.saysNothing(item, depth + 1));
  }
  private isEmpty(value: PDFObject | undefined, seen = new Set<PDFObject>()): boolean {
    const found = this.from.file.get(value);
    if (found && seen.has(found)) return true;
    if (found instanceof PDFArray) return found.asArray().every((item) => this.isGone(item) || this.isEmpty(item, seen.add(found)));
    return !found || (found instanceof PDFDict && found.entries().length === 0);
  }
  /** Written anew, and compared on its own. */
  private isPart(value: PDFObject) {
    const { catalog } = this.from.file.document;
    this.parts ??= new Set([
      catalog,
      ...["Names", "AcroForm", "Outlines", "StructTreeRoot", "OCProperties"].map((key) => this.from.file.at(catalog, key)),
    ]);
    return this.parts.has(value) || (value instanceof PDFDict && value.get(name("Type")) === name("Pages"));
  }
  private parts?: ReadonlySet<PDFObject | undefined>;
  private isGone(value: PDFObject | undefined) {
    const found = this.from.file.get(value);
    const dict = this.from.file.dict(value);
    return (found !== undefined && this.from.gone.has(found)) || (dict !== undefined && this.from.gone.has(dict));
  }
  /** One of these notices says why the entry is not there or says less. */
  private isTold(path: readonly string[], value: PDFObject | undefined) {
    const found = this.from.file.dict(value);
    const file = found?.has(name("EF")) || path.some((key) => ["AF", "FS", "Names"].includes(key));
    if (file && this.notices.has("attachments_removed")) return true;
    if (path.some((key) => ["A", "AA", "PA", "Dest", "Next", "OpenAction", "D"].includes(key)) && this.notices.has("links_removed"))
      return true;
    if (path.some((key) => ["OC", "OCGs", "OCProperties", "Properties", "State"].includes(key)) && this.notices.has("layers_removed"))
      return true;
    if (path.some((key) => ["Fields", "CO", "Kids"].includes(key)) && this.notices.has("form_fields_removed")) return true;
    if (path.includes("B") && this.notices.names(["Threads"])) return true;
    // Bookmarks are written anew, so nothing else can lead to one.
    if (found && this.from.marks.has(found) && this.notices.names(["Outlines"])) return true;
    if (this.from.untagged && TO_TAGS.includes(path.at(-1)!)) return true;
    if (this.from.document !== undefined && path.at(-1) === "MarkInfo" && this.notices.names(["StructTreeRoot"])) return true;
    return this.notices.names(path);
  }
  private entry(holder: PDFDict, key: string, before: PDFObject, after: PDFObject | undefined, above: readonly string[]) {
    if (!this.from.file.get(before)) return;
    const path = [...above, key];
    if (this.leadsBack(holder, key)) return;
    if (!this.result.get(after)) {
      // What nobody can see, and lists that have nothing left.
      if (this.isEmpty(before) && (key === "Kids" || key === "Annots" || !this.isGone(before))) {
        if (this.from.file.list(before).length === 0 || ["Kids", "Annots"].includes(key)) return;
      }
      if (!this.isTold(path, before)) this.say(path, `is gone without a notice, was ${String(before).slice(0, 80)}`);
      return;
    }
    if (key === "Resources" || key === "DR") return this.lists(holder, before, after, path);
    // `values` reads these.
    if (key === "Opt" && this.from.buttonsOf(holder)?.some(({ stays }) => !stays)) return;
    this.value(before, after!, path);
  }
  /** The entry names what holds the object, or its page. What it names may go, and nothing on a page is lost with it. */
  private leadsBack(holder: PDFDict, key: string) {
    if (!BACK.has(key)) return false;
    const { file } = this.from;
    const [kind, type] = [file.at(holder, "Subtype"), file.at(holder, "Type")];
    if (key === "Next") return !holder.has(name("S"));
    if (key === "Type") return this.from.document === undefined;
    if (key === "P" || key === "Pg")
      return kind instanceof PDFName || holder.has(name("S")) || type === name("MCR") || type === name("OBJR");
    if (key === "Parent")
      return (
        kind !== name("Popup") &&
        (kind instanceof PDFName || ["T", "FT", "Kids", "Title", "Contents", "MediaBox"].some((own) => holder.has(name(own))))
      );
    return true;
  }
  /** Of a list of fonts and pictures, only what the content does not name may go. */
  private lists(holder: PDFDict, before: PDFObject, after: PDFObject | undefined, path: readonly string[]) {
    for (const [group, value] of this.from.file.dict(before)?.entries() ?? []) {
      const [list, other] = [this.from.file.dict(value), this.result.dict(this.result.dict(after)?.get(group))];
      if (!list) {
        const way = [...path, keyOf(group)];
        if (this.from.file.get(value) && !this.result.get(this.result.dict(after)?.get(group)) && !this.isTold(way, value))
          this.say(way, "is gone without a notice");
        continue;
      }
      for (const [key, item] of list.entries()) {
        if (!this.from.file.get(item)) continue;
        const [copy, way] = [other?.get(key), [...path, keyOf(group), keyOf(key)]];
        if (this.result.get(copy)) this.value(item, copy!, way);
        else if (!(this.from.partial && this.from.isUnused(holder, keyOf(key))) && !this.isTold(way, item))
          this.say(way, "is gone, and the page uses it");
      }
    }
  }
  private readonly within = new Set<PDFArray>();
  private value(before: PDFObject, after: PDFObject, path: readonly string[]) {
    const [old, now] = [this.from.file.get(before), this.result.get(after)];
    if (!old || !now) return;
    if (old instanceof PDFDict || old instanceof PDFRawStream) {
      const known = this.seen.get(old);
      if (known) {
        // A page of the file can lie in the result only once for a link.
        if (known !== now && old instanceof PDFDict && this.from.pages.includes(old)) this.say(path, "leads to another page");
        return;
      }
      this.seen.set(old, now);
    }
    // What names an older catalog of the file leads to the one catalog of the result.
    if (path.length > 60 || this.isPart(old) || now === this.result.document.catalog) return;
    if (old instanceof PDFRawStream) {
      if (!(now instanceof PDFRawStream) || hashOf(old) !== hashOf(now)) return this.say(path, "has another content");
      return this.dictionary(old.dict, now.dict, path);
    }
    if (old instanceof PDFDict) return now instanceof PDFDict ? this.dictionary(old, now, path) : this.say(path, "is of another kind");
    if (old instanceof PDFArray) {
      if (!(now instanceof PDFArray)) return this.say(path, "is of another kind");
      // A list can stand in itself.
      if (this.within.has(old)) return;
      this.within.add(old);
      this.array(old, now, path);
      this.within.delete(old);
      return;
    }
    const same = isText(old) && isText(now) ? textOf(old) === textOf(now) : old.toString() === now.toString();
    if (same) return;
    // A page named by its position or by a name, and the number of a page that moved. `jump` compares these.
    if (path.includes("Dest") || path.includes("D") || (["P", "A", "N"].includes(path.at(-1)!) && path.at(-2) === "T")) return;
    if (!this.isTold(path, before)) this.say(path, `was ${String(old).slice(0, 60)} and is ${String(now).slice(0, 60)}`);
  }
  private dictionary(old: PDFDict, now: PDFDict, path: readonly string[]) {
    // The texts of a level above can become the field's own. `values` compares them.
    const isShared = (key: string) => key === "Opt" && this.from.buttonsOf(old, true) !== undefined;
    const isNamed = this.from.file.at(old, "S") === name("Named") && this.result.at(now, "S") === name("GoTo");
    this.jumps.push(() => {
      if (!this.jump(old, now, path) && isNamed) this.say(path, "is another action");
    });
    // So does an action that names its video by the title.
    const isTitled =
      this.from.document !== undefined && this.from.file.at(old, "S") === name("Movie") && isText(this.from.file.at(old, "T"));
    for (const [key, value] of now.entries())
      if ((isNamed && keyOf(key) === "D") || (isTitled && keyOf(key) === "Annotation")) continue;
      else if (!this.from.file.get(old.get(key)) && !NEW.has(keyOf(key)) && !isShared(keyOf(key)) && this.result.get(value))
        this.say([...path, keyOf(key)], `is new: ${String(value).slice(0, 60)}`);
    for (const [key, value] of old.entries())
      if (
        !(isNamed && ["S", "N"].includes(keyOf(key))) &&
        !(isTitled && keyOf(key) === "T") &&
        (!this.from.unplaced.has(old) || OF_FIELD.has(keyOf(key)))
      )
        this.entry(old, keyOf(key), value, now.get(key), path);
  }
  private array(old: PDFArray, now: PDFArray, path: readonly string[]) {
    const { file } = this.from;
    const first = file.get(old.asArray()[0]);
    const view = first instanceof PDFNumber && (path.includes("Dest") || path.includes("D"));
    let items = old.asArray();
    let rest = now.asArray();
    if (items.length !== rest.length) {
      items = items.filter((item) => file.get(item) && !this.isGone(item) && !this.isHollow(item));
      rest = rest.filter((item) => this.result.get(item));
    }
    if (items.length !== rest.length) {
      if (!this.isTold(path, undefined)) this.say(path, `had ${items.length} items that stay and has ${rest.length}`);
      return;
    }
    for (const [index, item] of items.entries()) if (!(view && index === 0)) this.element(item, rest[index]!, path);
  }
  /** A list in a list with nothing left in it. */
  private isHollow(item: PDFObject) {
    const found = this.from.file.get(item);
    return found instanceof PDFArray && found.size() > 0 && found.asArray().every((inner) => this.isGone(inner));
  }
  private element(before: PDFObject, after: PDFObject, path: readonly string[]) {
    const found = this.from.file.get(before);
    // A list of bookmarks without any is not in the result.
    if (!found || this.isPart(found)) return;
    if (this.result.get(after)) return this.value(before, after, path);
    if (!this.isTold(path, before)) this.say(path, `an item is gone without a notice, was ${String(before).slice(0, 80)}`);
  }
}

/** Who reads only the names in a notice must be able to see that some are missing. */
const namesIn = (notices: readonly PdfAppendNotice[]) =>
  notices.flatMap((notice) => {
    const names = Object.values(notice).find((value): value is string[] => Array.isArray(value));
    const count = "count" in notice ? notice.count : undefined;
    return !names || names.length === Math.min(count ?? -1, 1000) ? [] : [`${notice.code} has ${names.length} names for ${count}`];
  });
/** Entries that lead to tags, or say that there are some. */
const wordsForTags = (file: File) => {
  const [open, seen] = [file.document.context.enumerateIndirectObjects().map(([, value]) => value), new Set<PDFObject>()];
  const found: string[] = [];
  for (let value = open.pop(); value; value = open.pop()) {
    if (value instanceof PDFRef || seen.has(value)) continue;
    seen.add(value);
    const dict = value instanceof PDFRawStream ? value.dict : value;
    if (dict instanceof PDFArray) open.push(...dict.asArray());
    if (!(dict instanceof PDFDict)) continue;
    open.push(...dict.values());
    // Data of programs may use the same words.
    const isShown =
      dict === file.document.catalog.lookup(name("MarkInfo")) || ["Subtype", "MediaBox", "Title", "S"].some((key) => dict.has(name(key)));
    for (const key of TO_TAGS) if (isShown && dict.has(name(key))) found.push(key);
  }
  return found;
};
/** Every reference in the result leads to something. */
const leadsToNothing = (result: File) => {
  const problems = new Set<string>();
  const look = (value: PDFObject, from: number, depth = 0) => {
    if (value instanceof PDFRef && !result.document.context.lookup(value)) problems.add(`object ${from} refers to nothing`);
    const dict = value instanceof PDFRawStream ? value.dict : value;
    if (depth < 100)
      for (const item of dict instanceof PDFDict ? dict.values() : dict instanceof PDFArray ? dict.asArray() : [])
        look(item, from, depth + 1);
  };
  for (const [ref, value] of result.document.context.enumerateIndirectObjects()) look(value, ref.objectNumber);
  return [...problems].slice(0, 20);
};
/** The named places of all files stand in one list. A name that several files have leads into the first of them. */
const comparePlaces = (files: readonly File[], result: File, notices: readonly PdfAppendNotice[]) => {
  const problems: string[] = [];
  type Place = { text: string; page: number; how: string };
  const read = (file: File, entries: readonly (readonly [PDFObject, PDFObject])[]): Place[] => {
    const found = new Map<string, Place>();
    for (const [key, value] of entries) {
      const text = key instanceof PDFName ? PDFHexString.fromBytes(key.asBytes()).decodeText() : isText(key) ? key.decodeText() : undefined;
      const view = file.view(value);
      if (text !== undefined && !found.has(text))
        found.set(text, { text, page: file.pages.indexOf(view?.page as PDFDict), how: view?.how ?? "" });
    }
    return [...found.values()].filter(({ page }) => page >= 0);
  };
  const lists = (file: File) => {
    const { catalog } = file.document;
    const old = file.dict(catalog.get(name("Dests")))?.entries() ?? [];
    return [read(file, old), read(file, file.tree(file.at(catalog, "Names", "Dests")))];
  };
  const left = lists(result).flat();
  const first = new Set<string>();
  let before = 0;
  for (const [document, file] of files.entries()) {
    const isTold = notices.some((notice) => notice.document === document && notice.code === "destinations_removed");
    for (const { text, page, how } of lists(file).flat()) {
      const isFirst = !first.has(text);
      first.add(text);
      const at = left.findIndex(
        (other) =>
          other.page === page + before && other.how === how && (isFirst ? other.text === text : other.text.startsWith(`${text} (`)),
      );
      if (at >= 0) left.splice(at, 1);
      else if (!isTold) problems.push(`file ${document + 1}: the place ${text} is gone or leads elsewhere`);
    }
    before += file.pages.length;
  }
  for (const { text } of left) problems.push(`no file has a place like ${text}`);
  return problems;
};
/** What is left of the tags in a result that must have none. */
const tracesOfTags = (result: File, notices: readonly PdfAppendNotice[], count = 1, before: readonly File[] = []) => {
  const problems: string[] = [];
  // Data of programs may use the same words, also in a file without tags.
  const [data, left] = [before.flatMap((file) => wordsForTags(file)), wordsForTags(result)];
  for (const key of new Set(left)) {
    const has = (list: readonly string[]) => list.filter((other) => other === key).length;
    if (has(left) > has(data)) problems.push(`${key} is left`);
  }
  const { catalog, context } = result.document;
  const told = notices.filter((notice) => notice.code === "document_entry_removed" && notice.entry === "StructTreeRoot");
  if (told.length !== count) problems.push(`the tags are gone with ${told.length} notices`);
  if (catalog.has(name("StructTreeRoot"))) problems.push("the result has tags");
  const [open, seen] = [context.enumerateIndirectObjects().map(([, value]) => value), new Set<PDFObject>()];
  for (let value = open.pop(); value; value = open.pop()) {
    if (value instanceof PDFRef || seen.has(value)) continue;
    seen.add(value);
    const dict = value instanceof PDFRawStream ? value.dict : value;
    if (dict instanceof PDFArray) open.push(...dict.asArray());
    if (!(dict instanceof PDFDict)) continue;
    open.push(...dict.values());
    if (isTag(result, dict)) problems.push(`a tag is left: ${String(dict).slice(0, 80)}`);
  }
  return problems;
};
/** Everything that is wrong with a result, or nothing. `picks` has the pages of the result, counted from 0. */
export const compareObjects = async (
  before: Uint8Array,
  after: Uint8Array,
  picks: readonly number[],
  notices: readonly PdfAppendNotice[],
): Promise<string[]> => {
  const [file, result] = [await File.open(before), await File.open(after)];
  const own = new Ownership(file, picks);
  const problems: string[] = [...own.odd].map((what) => `must be refused: ${what}`);
  if (own.partial) {
    const everything = own.everything();
    const allowed = flatTokens(everything);
    const known = tokens(file.document.context.enumerateIndirectObjects().map(([, value]) => value));
    for (const token of tokens(result.document.context.enumerateIndirectObjects().map(([, value]) => value)))
      if (known.has(token) && !allowed.has(token)) problems.push(`belongs to no page of the result: ${token.slice(0, 100)}`);
    const written = tokens(result.document.context.enumerateIndirectObjects().map(([, value]) => value));
    for (const token of flatTokens(own.followUps(everything)))
      if (!written.has(token)) problems.push(`starts after another action and is gone: ${token.slice(0, 100)}`);
  }
  const told = new Notices(notices);
  problems.push(...namesIn(notices));
  if (own.untagged) problems.push(...tracesOfTags(result, notices));
  const walk = new SideBySide(own, result, told, picks);
  walk.pages();
  walk.document();
  return [...problems, ...walk.problems];
};

/** The same for several files that were put together: each of them with its pages, and all of them with everything in the result. */
export const compareJoined = async (
  before: readonly Uint8Array[],
  after: Uint8Array,
  notices: readonly PdfAppendNotice[],
): Promise<string[]> => {
  const [files, result] = [await Promise.all(before.map((bytes) => File.open(bytes))), await File.open(after)];
  const objectsOf = (file: File) => file.document.context.enumerateIndirectObjects().map(([, value]) => value);
  const [known, allowed, written] = [new Set<string>(), new Set<string>(), tokens(objectsOf(result))];
  const { found: bookmarks, problems: breaks } = result.bookmarks();
  const problems = [
    ...[...namesIn(notices), ...leadsToNothing(result), ...breaks, ...result.levels()],
    ...comparePlaces(files, result, notices),
  ];
  const [listed, taken] = [new Map<string, number>(), new Set<PDFDict>()];
  const isOrdered = files.some(({ document: { catalog } }, at) => files[at]!.at(catalog, "OCProperties", "D", "Order"));
  const entries = notices.flatMap((notice) => (notice.code === "document_entry_removed" ? [`${notice.document}: ${notice.entry}`] : []));
  if (new Set(entries).size < entries.length) problems.push(`a notice comes twice: ${entries}`);
  let position = 0;
  for (const [document, file] of files.entries()) {
    const picks = file.pages.map((_, index) => index);
    const own = new Ownership(file, picks, document);
    const everything = own.everything();
    for (const token of tokens(objectsOf(file))) known.add(token);
    for (const token of flatTokens(everything)) allowed.add(token);
    const told = notices.filter((notice) => notice.document === undefined || notice.document === document);
    const names = new Notices(told);
    const walk = new SideBySide(own, result, names, picks, position);
    walk.pages();
    walk.document();
    walk.view(listed, isOrdered);
    walk.files(taken);
    for (const item of file.bookmarks().found) {
      const [title, copy] = [file.at(item, "Title"), bookmarks[0]];
      if (!copy || String(title) !== String(result.at(copy, "Title"))) {
        if (!names.has("bookmarks_removed")) problems.push(`file ${document + 1}: the bookmark ${title} is gone`);
        continue;
      }
      bookmarks.shift();
      if (file.isOpen(item) !== result.isOpen(copy) && result.at(copy, "First"))
        problems.push(`file ${document + 1}: the bookmark ${title} is ${result.isOpen(copy) ? "open" : "closed"}`);
      const [action, other] = [file.dict(item.get(name("A"))), result.dict(copy.get(name("A")))];
      walk.jump(item, copy, ["Outlines"]);
      if (action && other) walk.act(action, other, ["Outlines", "A"]);
      else if (action && !names.has("links_removed")) problems.push(`file ${document + 1}: the action of the bookmark ${title} is gone`);
    }
    const layers = file.at(file.document.catalog, "OCProperties");
    const hasGap = file.list(file.at(layers, "OCGs")).some((layer) => !file.dict(layer));
    if (file.at(layers, "D") && hasGap && !names.names(["OCGs"]))
      problems.push(`file ${document + 1}: an empty layer is gone without a notice`);
    problems.push(
      ...[...[...own.odd].map((what) => `must be refused: ${what}`), ...walk.problems].map((what) => `file ${document + 1}: ${what}`),
    );
    position += picks.length;
  }
  if (bookmarks.length > 0) problems.push(`${bookmarks.length} bookmarks are new`);
  if (result.pages.length !== position) problems.push(`${position} pages became ${result.pages.length}`);
  for (const token of written)
    if (known.has(token) && !allowed.has(token)) problems.push(`belongs to nothing of the result: ${token.slice(0, 100)}`);
  const hasTags = files.some((file) => file.dict(file.document.catalog.get(name("StructTreeRoot")))?.entries().length);
  const untagged = files.filter((file) => !file.document.catalog.has(name("StructTreeRoot")));
  problems.push(...tracesOfTags(result, notices, hasTags ? 1 : 0, untagged));
  const associated = (file: File) => file.list(file.document.catalog.get(name("AF"))).filter((item) => file.dict(item)).length;
  const count = files.reduce((sum, file) => sum + associated(file), 0);
  if (associated(result) !== count && !notices.some(({ code }) => code === "attachments_removed"))
    problems.push(`${count} files of the documents became ${associated(result)}`);
  return problems;
};
