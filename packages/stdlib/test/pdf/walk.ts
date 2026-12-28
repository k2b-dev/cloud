import { inflateSync } from "node:zlib";
import {
  PDFArray,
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
import type { PdfLeftOutNotice } from "../../src/pdf";

/**
 * Compares a result with the file that it was made from, object by object. It uses nothing of `src/pdf`, so it also finds what
 * the code there does not see:
 * - Every text and every stream of the result must belong to a page of the result or to the document as a whole.
 * - Everything that hangs on a page of the result must be there as it was, or a notice names it.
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
/** What Acrobat writes in a tag for itself, for example about a file that became a part of this one. */
const ABOUT = ["Info", "Metadata", "ADBE_FT"];
const GROUPS = ["XObject", "Font", "Pattern", "ExtGState", "Shading", "Properties", "ColorSpace"];
const NAME_LISTS = ["AP", "Pages", "Templates", "Renditions", "IDS", "URLS", "AlternatePresentations"];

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
  /** Lists of tags whose bare numbers count the parts of a page that is left out. */
  readonly elsewhere = new Set<PDFObject>();
  /** Texts by which a tag of the result names another one that is left out, with the entry that has them. */
  readonly lostNames = new Map<string, string>();
  /** All tags, and what makes a tree of tags so odd that it must go. */
  readonly tagged = new Set<PDFDict>();
  oddTags?: string;
  /** One text of these tags stands for content that stays and for content that is left out. */
  readonly divided = new Set<PDFObject>();
  /** Tags that say nowhere on which page they are, and have nothing on any. They may go with their neighbors. */
  readonly homeless = new Set<PDFDict>();
  /** A tag has content, and nothing says on which page. */
  placeless = false;
  private readonly goneFields = new Set<string>();
  private readonly cuts = new Map<PDFDict, ReadonlySet<string> | undefined>();
  constructor(
    readonly file: File,
    picks: readonly number[],
    /** The result has tags. Without them, nothing of the tree has a place in it. */
    private readonly keepsTags: boolean,
  ) {
    this.pages = file.pages;
    this.kept = new Set(picks.map((index) => this.pages[index]!));
    this.partial = this.pages.some((page) => !this.kept.has(page));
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
    for (const [ref, value] of file.document.context.enumerateIndirectObjects())
      if (value instanceof PDFRef) this.odd.add(`object ${ref.objectNumber} is only a reference`);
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
  /** A tag goes when everything below it stands on pages that are left out. */
  private tags() {
    const { file, gone } = this;
    const root = file.dict(file.at(file.document.catalog, "StructTreeRoot"));
    /** What has no page of its own goes with the tag that it stands in. */
    const leave = (tag: PDFDict) => {
      for (const kid of file.list(tag.get(name("K")))) {
        const below = file.dict(kid);
        if (!below || !this.homeless.has(below) || gone.has(below)) continue;
        gone.add(below);
        leave(below);
      }
    };
    /** A comment, a layer or an action in the place of a tag belongs to the page that shows it, whatever the tags say. */
    const other = this.outside(
      root,
      (value) => value instanceof PDFDict && value.has(name("S")) && ["P", "K", "Pg"].some((key) => value.has(name(key))),
    );
    const visit = (value: PDFObject, above: PDFObject | undefined, path: Set<PDFObject>): "stays" | "goes" | "empty" => {
      const found = file.get(value);
      if (found instanceof PDFNumber) {
        if (!above) this.placeless = true;
        return !above || gone.has(above) ? "goes" : "stays";
      }
      const tag = found instanceof PDFDict ? found : undefined;
      const part = tag !== undefined && ["MCR", "OBJR"].some((type) => file.at(tag, "Type") === name(type));
      if (found && (!tag || other.has(tag) || !(part || file.at(tag, "S") instanceof PDFName))) {
        this.oddTags = "something in it is no tag";
        return "empty";
      }
      if (!tag || path.has(tag)) return "empty";
      const named = file.get(tag.get(name("Pg")));
      if (named instanceof PDFDict && !(tag.get(name("Pg")) instanceof PDFRef)) this.oddTags = "a page of a tag stands in the tag";
      const page = !named ? above : file.at(named, "Type") === name("Page") ? file.dict(named) : undefined;
      const object = tag.has(name("S")) ? undefined : file.dict(tag.get(name("Obj")));
      // A part of a page or an object on it, and no tag.
      if (!tag.has(name("S"))) {
        // A picture that no page of the result shows. The tag stays with its page, and the picture goes.
        // A comment on another page decides below on which page this part stands. The owner of a drawing does not.
        const isHidden = (key: string) => {
          const value = file.at(tag, key);
          if (!value || this.drawn.has(value)) return false;
          return key !== "Obj" || !(gone.has(value) || this.pages.some((shows) => this.annotations(shows).includes(value as PDFDict)));
        };
        if (page && !gone.has(page) && ["Obj", "Stm", "StmOwn"].some(isHidden)) {
          gone.add(tag);
          return "stays";
        }
        if (!page && file.at(tag, "Type") === name("OBJR") && !object) return "empty";
        if (!page && !(object && this.pages.some((shows) => this.annotations(shows).includes(object)))) {
          this.placeless = true;
          gone.add(tag);
          return "goes";
        }
        const isGone = object ? gone.has(object) || (page && gone.has(page) && !this.isShown(object)) : page && gone.has(page);
        if (isGone) gone.add(tag);
        return isGone ? "goes" : "stays";
      }
      const content = file.get(tag.get(name("K")));
      if (content instanceof PDFArray && (!page || gone.has(page))) this.elsewhere.add(content);
      path.add(tag);
      const kids = file.list(tag.get(name("K"))).map((kid) => visit(kid, page, path));
      path.delete(tag);
      const hasPage = page !== undefined && !kids.some((kid) => kid !== "empty");
      const goes = kids.includes("goes") || (hasPage && gone.has(page));
      const state = kids.includes("stays") || (hasPage && !gone.has(page)) ? "stays" : goes ? "goes" : "empty";
      if (state === "goes") {
        gone.add(tag);
        leave(tag);
      }
      if (state === "empty") this.homeless.add(tag);
      // What is below a tag that goes on both sides also stands in the one above.
      if (state === "stays" && (goes || kids.some((_, at) => this.divides.has(file.dict(file.list(tag.get(name("K")))[at])!)))) {
        this.divides.add(tag);
        if (this.textsOf(tag).size > 0) this.divided.add(tag);
      }
      all.add(tag);
      return state;
    };
    const all = this.tagged;
    for (const page of this.kept) this.reach(page, this.drawn);
    for (const kid of file.list(root?.get(name("K")))) visit(kid, undefined, new Set());
    const names = new Map<string, PDFDict[]>();
    const call = (text: PDFObject | undefined, tag: PDFDict | undefined) => {
      if (isText(text) && tag && all.has(tag)) names.set(textOf(text), [...(names.get(textOf(text)) ?? []), tag]);
    };
    for (const tag of all) call(file.at(tag, "ID"), tag);
    for (const [text, tags] of names) if (tags.length > 1) this.oddTags = `two tags have the name ${text}`;
    // A name stands for one tag, and the tag has the same name.
    for (const [text, value] of file.tree(root?.get(name("IDTree")))) {
      if (!file.get(value)) continue;
      const own = file.at(value, "ID");
      if (!(isText(own) && isText(text) && textOf(own) === textOf(text))) this.oddTags = "the list of names has another name for a tag";
    }
    for (const tag of all) {
      if (gone.has(tag) || this.homeless.has(tag)) continue;
      for (const holder of [tag, ...file.list(tag.get(name("A"))), ...this.classesOf(tag)])
        for (const key of ["Headers", "ContinuedFrom"])
          for (const item of file.list(file.at(holder, key))) {
            const text = file.get(item);
            const targets = isText(text) ? names.get(textOf(text)) : undefined;
            if (isText(text) && targets?.every((target) => gone.has(target))) this.lostNames.set(textOf(text), key);
          }
    }
  }
  /** The shared attributes that a tag names. */
  private classesOf(tag: PDFDict): PDFObject[] {
    const { file } = this;
    return file.list(tag.get(name("C"))).flatMap((key) => {
      const found = file.get(key);
      const list = file.dict(file.at(file.document.catalog, "StructTreeRoot", "ClassMap"));
      return found instanceof PDFName ? file.list(list?.get(found)) : [];
    });
  }
  /** All that a tag says, in its own entries, its attributes and shared ones, without names for tags and languages. No drawing counts. */
  textsOf(tag: PDFDict): Set<PDFObject> {
    const { file } = this;
    const texts = new Set<PDFObject>();
    const seen = new Set<PDFObject>();
    const read = (value: PDFObject | undefined) => {
      const found = file.get(value);
      if (!found || seen.has(found)) return;
      seen.add(found);
      if (isText(found)) texts.add(found);
      if (found instanceof PDFArray) for (const item of found.asArray()) read(item);
      if (found instanceof PDFDict)
        for (const [key, item] of found.entries()) if (!["Headers", "ContinuedFrom", "NS"].includes(keyOf(key))) read(item);
    };
    for (const [key, value] of tag.entries())
      if (!["K", "P", "Pg", "Ref", "AF", "NS", "ID", "Lang", "C", ...ABOUT].includes(keyOf(key))) read(value);
    for (const attributes of this.classesOf(tag)) read(attributes);
    return texts;
  }
  /** What the tags of the result may bring along. A picture belongs to a page that draws it, and never to a tag. */
  private taggedParts(all: Set<PDFObject>) {
    const { file } = this;
    const root = file.dict(file.at(file.document.catalog, "StructTreeRoot"));
    const seen = new Set<PDFObject>();
    const outside = this.outside(root);
    /** `inside`: what attributes or a text lead to. Only the properties of a tag may stand in objects of their own there. */
    const add = (value: PDFObject | undefined, inside = true) => {
      const found = file.get(value);
      // Something else in the document leads to it as well, so it is not the tag's own.
      if (value instanceof PDFRef && found && outside.has(found)) return;
      if (!found || seen.has(found) || found instanceof PDFRawStream || this.tagged.has(found as PDFDict)) return;
      if (inside && value instanceof PDFRef && found instanceof PDFDict && !found.has(name("V"))) return;
      seen.add(found);
      if (found instanceof PDFDict && [name("Page"), name("Catalog")].some((kind) => found.get(name("Type")) === kind)) return;
      all.add(found);
      const items = found instanceof PDFArray ? found.asArray() : found instanceof PDFDict ? found.values() : [];
      for (const item of items) add(item, inside || found instanceof PDFDict);
    };
    const files = (value: PDFObject | undefined) => {
      for (const item of file.list(value)) {
        const found = file.dict(item);
        const isFile =
          found && !found.has(name("Subtype")) && !found.has(name("S")) && (found.has(name("EF")) || isText(file.at(found, "F")));
        if (isFile) this.reach(item, all);
      }
    };
    const spaces = (value: PDFObject | undefined) => {
      const found = file.dict(value);
      if (!found || all.has(found) || (value instanceof PDFRef && outside.has(found))) return;
      all.add(found);
      for (const [key, item] of found.entries())
        if (keyOf(key) === "Schema") files(item);
        else if (keyOf(key) === "NS") add(item);
        else if (keyOf(key) === "RoleMapNS")
          for (const role of file.dict(item)?.values() ?? [])
            for (const part of file.list(role)) if (file.dict(part) !== found) spaces(part);
    };
    for (const [key, value] of root?.entries() ?? [])
      if (["AF", "PronunciationLexicon"].includes(keyOf(key))) files(value);
      else if (keyOf(key) === "Namespaces") for (const space of file.list(value)) spaces(space);
      else if (!["K", "ParentTree", "IDTree", "ClassMap"].includes(keyOf(key))) add(value, keyOf(key) !== "RoleMap");
    for (const tag of this.tagged) {
      if (this.gone.has(tag)) continue;
      all.add(tag);
      for (const [key, value] of tag.entries()) {
        const shown = keyOf(key);
        if (shown === "AF") files(value);
        else if (shown === "NS") spaces(value);
        else if (!["K", "P", "Pg", "Ref", ...ABOUT].includes(shown)) add(value, shown !== "A");
      }
      for (const attributes of this.classesOf(tag)) add(attributes, false);
    }
  }
  /** What the document leads to without its tags. */
  private outside(root: PDFDict | undefined, isTag = (value: PDFObject) => this.tagged.has(value as PDFDict)) {
    const { file } = this;
    const { catalog, context } = file.document;
    const found = new Set<PDFObject>();
    const open = [...catalog.entries()].flatMap(([key, value]) => (keyOf(key) === "StructTreeRoot" ? [] : [value]));
    if (context.trailerInfo.Info) open.push(context.trailerInfo.Info);
    for (let next = open.pop(); next; next = open.pop()) {
      const value = file.get(next);
      if (!value || found.has(value) || value === root || value === catalog || isTag(value)) continue;
      // Names are the same object wherever they stand.
      if (!(value instanceof PDFName)) found.add(value);
      const holder = value instanceof PDFRawStream ? value.dict : value;
      open.push(...(holder instanceof PDFDict ? holder.values() : holder instanceof PDFArray ? holder.asArray() : []));
    }
    return found;
  }
  /** Everything that the pages of the result show. */
  private readonly drawn = new Set<PDFObject>();
  private readonly divides = new Set<PDFObject>();
  private isShown(annotation: PDFDict) {
    return this.pages.some((page) => this.kept.has(page) && this.annotations(page).includes(annotation));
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
      // The tags have rules of their own.
      if (dict && this.tagged.has(dict)) continue;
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
    for (const [key, value] of catalog.entries()) if (!OWN_RULES.has(keyOf(key))) this.reach(value, all);
    const add = (value: PDFObject | undefined) => this.reach(value, all);
    add(file.document.context.trailerInfo.Info);
    add(file.document.context.trailerInfo.ID);
    add(catalog.get(name("PageLabels")));
    // Rules with a layer in them stand in the content. The lists name the layers.
    add(catalog.get(name("OCProperties")));
    add(catalog.get(name("OpenAction")));
    const names = file.dict(catalog.get(name("Names")));
    for (const [key, value] of names?.entries() ?? [])
      if (keyOf(key) !== "Dests" && !NAME_LISTS.includes(keyOf(key))) this.reachTree(value, all);
    add(catalog.get(name("AF")));
    for (const [key, view] of file.tree(names?.get(name("Dests"))))
      if (!this.leadsAway(view)) {
        all.add(key);
        add(view);
      }
    for (const [key, value] of file.dict(catalog.get(name("AcroForm")))?.entries() ?? []) {
      if (keyOf(key) === "DR") {
        const open: { value: PDFObject }[] = [];
        this.reachList(value, file.dict(catalog.get(name("AcroForm")))!, open, true);
        for (const item of open) add(item.value);
      } else if (keyOf(key) !== "XFA") add(value);
      if (keyOf(key) === "Fields") this.below(value, "Kids", all);
    }
    if (this.keepsTags) this.taggedParts(all);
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
    const { file } = this;
    let found = file.get(view);
    if (isText(found) || found instanceof PDFName) {
      const { catalog } = file.document;
      const text = isText(found) ? textOf(found) : keyOf(found);
      const texts = file.tree(file.at(catalog, "Names", "Dests")).find(([key]) => isText(key) && textOf(key) === text)?.[1];
      found = file.get(texts ?? file.at(catalog, "Dests", text));
    }
    if (found instanceof PDFDict) found = file.get(found.get(name("D")));
    const first = found instanceof PDFArray ? file.get(found.asArray()[0]) : undefined;
    const page = first instanceof PDFNumber ? this.pages[first.asNumber()] : first;
    return page !== undefined && this.gone.has(page);
  }
  /** All comments that the action shows or hides are gone. */
  private isIdle(action: PDFObject | undefined) {
    const targets = this.file.at(action, "S") === name("Hide") ? this.file.list(this.file.at(action, "T")) : [];
    return targets.length > 0 && targets.every((target) => this.gone.has(this.file.dict(target)!));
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
      if (!below && (away || (tag && this.gone.has(tag)))) continue;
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
  /** Tags with texts for content of several pages. */
  readonly texts: number;
  constructor(notices: readonly PdfLeftOutNotice[]) {
    this.codes = new Set(notices.map(({ code }) => code));
    this.texts = notices
      .flatMap((notice) => (notice.code === "tag_texts_kept" ? [notice.count] : []))
      .reduce((sum, count) => sum + count, 0);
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

/** Goes through both files side by side. */
class SideBySide {
  readonly problems: string[] = [];
  private readonly seen = new Map<PDFObject, PDFObject>();
  constructor(
    private readonly from: Ownership,
    private readonly result: File,
    private readonly notices: Notices,
    private readonly picks: readonly number[],
  ) {}
  private say(path: readonly string[], what: string) {
    if (this.problems.length < 20) this.problems.push(`${path.join(".")}: ${what}`);
  }
  pages() {
    const pages = this.result.pages;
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
    for (const [key, value] of before.entries()) {
      const shown = keyOf(key);
      if (
        [
          "Type",
          "Version",
          "Pages",
          "PageLabels",
          "Outlines",
          "Dests",
          "Names",
          "OpenAction",
          "AcroForm",
          "StructTreeRoot",
          "OCProperties",
        ].includes(shown)
      )
        continue;
      this.entry(before, shown, value, after.get(key), ["Catalog"]);
    }
    for (const part of ["AcroForm", "StructTreeRoot", "OCProperties"]) {
      const [own, other] = [this.from.file.dict(before.get(name(part))), this.result.dict(after.get(name(part)))];
      for (const [key, value] of own?.entries() ?? []) {
        const shown = keyOf(key);
        // Lists by number and by name are written in another shape. The tags themselves are compared.
        if (["ParentTree", "ParentTreeNextKey", "IDTree", "SigFlags", "XFA", "Type"].includes(shown)) continue;
        if (this.isEmpty(value)) continue;
        this.entry(own!, shown, value, other?.get(key), [part]);
      }
    }
    this.layers();
    this.values();
    for (const list of ["ParentTree", "IDTree"]) this.tagsBy(list);
  }
  /** What a reader shows for each button of a field, and as its value. The texts can stand in a list beside the buttons. */
  private values() {
    /** The text for each button, by the state that turns it on. */
    const buttons = (file: File, field: PDFDict) =>
      file.list(field.get(name("Kids"))).map((kid, index) => {
        const looks = file.dict(file.at(kid, "AP", "N"))?.keys() ?? [];
        const text = file.get(file.list(file.nearest(field, "Opt"))[index]);
        const state = looks.map(keyOf).find((key) => key !== "Off");
        return { state, text: isText(text) ? text.decodeText() : state };
      });
    /** Some readers take a number that no button has as a position in the list of texts. */
    const read = (file: File, field: PDFDict, value: PDFObject | undefined) => {
      if (!(value instanceof PDFName)) return [String(value)];
      const own = buttons(file, field).flatMap(({ state, text }) => (state === keyOf(value) ? [text] : []));
      const other = file.get(file.list(file.nearest(field, "Opt"))[Number(keyOf(value))]);
      return own.length > 0 ? own : [isText(other) ? other.decodeText() : keyOf(value)];
    };
    const [before, after] = [this.from.file, this.result];
    for (const [old, now] of this.seen) {
      const all = old instanceof PDFDict && now instanceof PDFDict ? this.from.buttonsOf(old, true) : undefined;
      if (!all || !(old instanceof PDFDict && now instanceof PDFDict)) continue;
      const [was, is] = [buttons(before, old).filter((_, index) => all[index]!.stays), buttons(after, now)];
      if (JSON.stringify(was) !== JSON.stringify(is)) this.say(["Annot", "Opt"], `${JSON.stringify(was)} is ${JSON.stringify(is)}`);
      for (const key of ["V", "DV"]) {
        const [value, copy] = [before.at(old, key), after.at(now, key)];
        const [values, others] = [read(before, old, value), read(after, now, copy)];
        // Without its button, a value says that no button is chosen.
        const isLost = value instanceof PDFName && value !== name("Off") && !was.some(({ state }) => state === keyOf(value));
        const isOff = copy === name("Off") && this.notices.names([key]);
        const fits = others.every((text) => values.includes(text)) && !(isOff && !isLost);
        if (!fits && !(isLost && isOff)) this.say(["Annot", key], `${values} is ${others}`);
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
        // It may go with its neighbors. Whoever looks for its text gets a notice.
        if (!copy && this.from.homeless.has(tag)) continue;
        if (!copy) {
          if (!this.isTold(path.slice(0, 2), item)) this.say(path, "names a tag that stays, and is gone");
        } else if (this.seen.has(tag) && this.seen.get(tag) !== copy) this.say(path, "leads to another tag");
      }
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
    if (path.at(-1) === "Marked" && this.notices.names(["StructTreeRoot"])) return true;
    return this.notices.names(path);
  }
  private entry(holder: PDFDict, key: string, before: PDFObject, after: PDFObject | undefined, above: readonly string[]) {
    if (!this.from.file.get(before)) return;
    const path = [...above, key];
    if (this.leadsBack(holder, key)) return;
    if (!this.result.get(after)) {
      // What nobody can see, and lists that have nothing left.
      if (this.isEmpty(before) && (key === "K" || key === "Kids" || key === "Annots" || !this.isGone(before))) {
        if (this.from.file.list(before).length === 0 || ["K", "Kids", "Annots"].includes(key)) return;
      }
      if (key === "ClassMap" && !this.isTold(path, before)) return this.classes(before, after, path);
      if (!this.isTold(path, before)) this.say(path, `is gone without a notice, was ${String(before).slice(0, 80)}`);
      return;
    }
    if (key === "Resources" || key === "DR") return this.lists(holder, before, after, path);
    // `values` reads these.
    if (key === "Opt" && this.from.buttonsOf(holder)?.some(({ stays }) => !stays)) return;
    if (key === "ClassMap") return this.classes(before, after, path);
    // The only part of a tag, for example a picture that no page of the result shows.
    if (key === "K" && this.isGone(before) && this.result.list(after).length === 0) return;
    this.value(before, after!, path);
  }
  /** The entry names what holds the object, or its page. What it names may go, and nothing on a page is lost with it. */
  private leadsBack(holder: PDFDict, key: string) {
    if (!BACK.has(key)) return false;
    const { file } = this.from;
    const [kind, type] = [file.at(holder, "Subtype"), file.at(holder, "Type")];
    if (key === "Next") return !holder.has(name("S"));
    if (key === "P" || key === "Pg")
      return kind instanceof PDFName || holder.has(name("S")) || type === name("MCR") || type === name("OBJR");
    if (key === "Parent")
      return (
        kind !== name("Popup") &&
        (kind instanceof PDFName || ["T", "FT", "Kids", "Title", "Contents", "MediaBox"].some((own) => holder.has(name(own))))
      );
    return true;
  }
  /** Shared attributes that no tag of the result uses may go. */
  private classes(before: PDFObject, after: PDFObject | undefined, path: readonly string[]) {
    for (const [key, value] of this.from.file.dict(before)?.entries() ?? []) {
      const copy = this.result.dict(after)?.get(key);
      if (this.result.get(copy)) this.value(value, copy!, [...path, keyOf(key)]);
      else if (this.usesClass(key)) this.say([...path, keyOf(key)], "is gone, and a tag uses it");
    }
  }
  private usesClass(key: PDFName) {
    const { file, tagged, gone, homeless } = this.from;
    return [...tagged].some(
      (tag) => !gone.has(tag) && !homeless.has(tag) && file.list(tag.get(name("C"))).some((item) => file.get(item) === key),
    );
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
    // A place in an attached file, a page named by its position, and the number of a page that moved.
    if (path.includes("Dest") || path.includes("D") || (path.at(-1) === "P" && path.includes("T")) || path.at(-1) === "N") return;
    if (!this.isTold(path, before)) this.say(path, `was ${String(old).slice(0, 60)} and is ${String(now).slice(0, 60)}`);
  }
  private dictionary(old: PDFDict, now: PDFDict, path: readonly string[]) {
    // The texts of a level above can become the field's own. `values` compares them.
    const isShared = (key: string) => key === "Opt" && this.from.buttonsOf(old, true) !== undefined;
    for (const [key, value] of now.entries())
      if (!this.from.file.get(old.get(key)) && !NEW.has(keyOf(key)) && !isShared(keyOf(key)) && this.result.get(value))
        this.say([...path, keyOf(key)], `is new: ${String(value).slice(0, 60)}`);
    for (const [key, value] of old.entries())
      if (!this.from.unplaced.has(old) || OF_FIELD.has(keyOf(key))) this.entry(old, keyOf(key), value, now.get(key), path);
  }
  private array(old: PDFArray, now: PDFArray, path: readonly string[]) {
    const { file } = this.from;
    const first = file.get(old.asArray()[0]);
    const view = first instanceof PDFNumber && (path.includes("Dest") || path.includes("D"));
    let items = old.asArray();
    const isElsewhere = (item: PDFObject) => this.from.elsewhere.has(old) && file.get(item) instanceof PDFNumber;
    let rest = now.asArray();
    if (items.length !== rest.length) {
      items = items.filter((item) => file.get(item) && !this.isGone(item) && !this.isHollow(item) && !isElsewhere(item));
      rest = rest.filter((item) => this.result.get(item));
    }
    if (items.length > rest.length) items = this.without(items, rest);
    if (items.length !== rest.length) {
      if (!this.isTold(path, undefined)) this.say(path, `had ${items.length} items that stay and has ${rest.length}`);
      return;
    }
    for (const [index, item] of items.entries()) if (!(view && index === 0)) this.element(item, rest[index]!, path);
  }
  /** Leaves out tags without a page that are not in the result. */
  private without(items: readonly PDFObject[], rest: readonly PDFObject[]) {
    const kinds = (file: File, tag: PDFObject | undefined) =>
      String(file.list(file.dict(tag)?.get(name("K"))).map((kid) => file.at(kid, "Type")));
    const isSame = (item: PDFObject, copy: PDFObject | undefined) =>
      ["S", "Alt", "ActualText", "E", "T", "ID"].every(
        (key) => String(this.from.file.at(item, key)) === String(this.result.at(copy, key)),
      ) && kinds(this.from.file, item) === kinds(this.result, copy);
    let at = 0;
    return items.filter((item) => {
      const tag = this.from.file.dict(item);
      const stays = !tag || !this.from.homeless.has(tag) || isSame(item, rest[at]);
      if (stays) at++;
      return stays;
    });
  }
  /** A list in a list with nothing left in it. */
  private isHollow(item: PDFObject) {
    const found = this.from.file.get(item);
    return found instanceof PDFArray && found.size() > 0 && found.asArray().every((inner) => this.isGone(inner));
  }
  private element(before: PDFObject, after: PDFObject, path: readonly string[]) {
    if (!this.from.file.get(before)) return;
    if (this.result.get(after)) return this.value(before, after, path);
    if (path.at(-1) !== "K" && !this.isTold(path, before))
      this.say(path, `an item is gone without a notice, was ${String(before).slice(0, 80)}`);
  }
}

/** Who reads only the names in a notice must be able to see that some are missing. */
const namesIn = (notices: readonly PdfLeftOutNotice[]) =>
  notices.flatMap((notice) => {
    const names = Object.values(notice).find((value): value is string[] => Array.isArray(value));
    const count = "count" in notice ? notice.count : undefined;
    return !names || names.length === Math.min(count ?? -1, 1000) ? [] : [`${notice.code} has ${names.length} names for ${count}`];
  });
/** Everything that is wrong with a result, or nothing. `picks` has the pages of the result, counted from 0. */
export const compareObjects = async (
  before: Uint8Array,
  after: Uint8Array,
  picks: readonly number[],
  notices: readonly PdfLeftOutNotice[],
): Promise<string[]> => {
  const [file, result] = [await File.open(before), await File.open(after)];
  const tree = result.at(result.document.catalog, "StructTreeRoot");
  const own = new Ownership(file, picks, tree !== undefined);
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
  if (own.oddTags && tree) problems.push(`the tags must go: ${own.oddTags}`);
  if (own.partial && tree) {
    if (own.placeless && !told.names(["K"])) problems.push("content of a tag lies on no page, and is gone without a notice");
    for (const [text, key] of own.lostNames)
      if (!told.names([key])) problems.push(`${key} names the tag ${text}, which is gone without a notice`);
    if (own.divided.size !== told.texts)
      problems.push(`${own.divided.size} tags with texts cover a page that is left out, not ${told.texts}`);
    // Nobody can tell to which page these belong, so somebody must know when their text is gone.
    const written = tokens(result.document.context.enumerateIndirectObjects().map(([, value]) => value));
    for (const tag of own.homeless)
      for (const token of flatTokens([...own.textsOf(tag), file.at(tag, "ID") ?? PDFNull]))
        if (!written.has(token) && !told.names(["K"]))
          problems.push(`a tag without a page is gone without a notice: ${token.slice(0, 100)}`);
  } else if (told.has("tag_texts_kept")) problems.push("a notice names texts of tags that are not there");
  if (
    !tree &&
    file.at(file.document.catalog, "StructTreeRoot") &&
    String(result.at(result.document.catalog, "MarkInfo", "Marked")) === "true"
  )
    problems.push("the result says that it has tags");
  const walk = new SideBySide(own, result, told, picks);
  walk.pages();
  walk.document();
  return [...problems, ...walk.problems];
};
