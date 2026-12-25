import {
  PDFArray,
  type PDFContext,
  PDFDict,
  PDFHexString,
  PDFName,
  PDFNull,
  PDFNumber,
  type PDFObject,
  PDFRawStream,
  PDFRef,
  type PDFString,
} from "@cantoo/pdf-lib";
import { type Files, streamsOf } from "./files";
import { type FramePart, KNOWN } from "./frame";
import type { Resources } from "./resources";
import { isText, name, type Pace, perSource, type Source, type SourcePage, textOf } from "./source";

const DEST = name("Dest");
const D = name("D");
const S = name("S");
const SD = name("SD");
const SE = name("SE");
const KIDS = name("Kids");
const TYPE = name("Type");
const PAGE = name("Page");
const CATALOG = name("Catalog");
const TAGS = "StructTreeRoot";
/** Lists of what the content of a page can use. Colors come last, because the others can name them as well. */
export const GROUPS = new Set(["XObject", "Font", "Pattern", "ExtGState", "Shading", "Properties", "ColorSpace"].map(name));
const PROPERTIES = name("Properties");
const BBOX = name("BBox");
/** What a copy may never bring along, wherever it stands. */
const FRAME = new Set(["Catalog", "Pages", "Page", "Outlines", "StructTreeRoot"].map(name));
const STRUCT_PARENT = name("StructParent");
const STRUCT_PARENTS = name("StructParents");
const FIELDS = name("Fields");
const T = name("T");
const N = name("N");
const P = name("P");
const RESOURCES = name("Resources");
const EF = name("EF");
const PIECE_INFO = name("PieceInfo");
const NEXT = name("Next");
/** Entries of tags and other parts that have a kind under `S` as well. No action has them. */
const NO_ACTION = [P, name("K"), name("Pg")];

/** All pages of a file, also those that were taken out before or belong to an older state of it. */
export const allPages = perSource((source: Source, pages: readonly SourcePage[]) => {
  const all = new Set<PDFObject>(pages.map((page) => page.ref));
  for (const [ref, kind] of source.frame) if (kind === PAGE) all.add(ref);
  return all;
});
/** Named places of a file, from both the old and the new kind of list. */
const namedPlaces = perSource((source: Source) => {
  const places = new Map<string, PDFObject>();
  for (const [key, value] of source.dict(source.catalog.get(name("Dests")))?.entries() ?? []) places.set(plainName(key), value);
  const names = source.dict(source.catalog.get(name("Names")));
  for (const [key, value] of source.tree(names?.get(name("Dests")), "Names")) if (isText(key)) places.set(textOf(key), value);
  return places;
});

/** The same dictionary with other values. `undefined` takes a value away. */
export const altered = (source: PDFDict, changes: readonly [PDFName, PDFObject | undefined][]) => {
  const out = PDFDict.fromMapWithContext(new Map(source.entries()), source.context);
  for (const [key, value] of changes)
    if (value) out.set(key, value);
    else out.delete(key);
  return out;
};
/** A name as the characters that its bytes stand for. */
const plainName = (key: PDFName) => key.decodeText();
/** The view that a link or name stands for. */
const resolve = (source: Source, value: PDFObject) => {
  let found = source.get(value);
  const named = isText(found) || found instanceof PDFName;
  if (isText(found)) found = source.get(namedPlaces(source).get(textOf(found)));
  else if (found instanceof PDFName) found = source.get(namedPlaces(source).get(plainName(found)));
  if (found instanceof PDFDict) found = source.get(found.get(D));
  return { found, named };
};
/** The page of such a view. */
export const pageOf = (source: Source, pages: readonly SourcePage[], value: PDFObject): PDFRef | undefined => {
  const { found } = resolve(source, value);
  const first = found instanceof PDFArray && found.size() > 0 ? found.get(0) : found;
  const page = first instanceof PDFNumber ? pages[first.asNumber()]?.ref : first;
  return page instanceof PDFRef ? page : undefined;
};

/** What an action names and the result does not have. `all`: one of its entries lost everything, so it cannot do its work. */
type Loss = { kind: "none" } | { kind: "all" } | { kind: "some"; rest: PDFDict; quiet: boolean };
const NOTHING: Loss = { kind: "none" };
const EVERYTHING: Loss = { kind: "all" };

/** A field name up to its first dot. Programs see `a.b` as one name, whether one field or two levels hold it. */
export const headOf = (field: string) => field.split(".", 1)[0]!;

/**
 * Copies what the result needs from one file. Only objects that something in the result refers to are copied, so nothing
 * of a page that was left out stays hidden in the result. The source is never changed: `replaced` holds other versions
 * of its objects for this one result.
 */
export class Copier {
  readonly replaced = new Map<PDFDict, PDFDict>();
  /** Comments and fields of all pages. Those that `shown` does not have belong to a page that is not in the result. */
  onPages: ReadonlySet<PDFObject> = new Set();
  /** Says that a field, a tag or a layer is not in the result. */
  readonly without: ((ref: PDFRef) => boolean)[] = [];
  /** Says that a name stands for fields that are all gone. */
  lostField: (field: string) => boolean = () => false;
  /** Says that all videos with this title are gone. */
  lostVideo: (title: string) => boolean = () => false;
  /** Set when pages are left out: the lists of pictures and fonts are cut down to what the other pages use. */
  resources: Resources | undefined;
  /** Copies of the descriptions of attached files, each with its original. */
  readonly files = new Map<PDFDict, PDFDict>();
  /** The old frame of the document. References to it lead to the new one, or nowhere. */
  frame: ReadonlyMap<PDFRef, FramePart> = new Map();
  /** Entries that were left out, because they describe other pages or nobody can tell which pages they describe. */
  readonly lostEntries = new Set<string>();
  /** What lies on the pages of the result, and the levels above the fields there. */
  shown: ReadonlySet<PDFObject> = new Set();
  /** Tags of this file are not taken over, so no object may point into them. */
  dropTags = false;
  /** Names of places are resolved, because another file may use the same names. */
  resolveNames = false;
  /** The result holds pages of other files as well. */
  shared = false;
  /** The threads of articles are not taken over, so nothing may jump to one. */
  dropThreads = false;
  /** Attached files of the document with their keys in the result. */
  attached: { key: PDFString | PDFHexString; value: PDFObject }[] = [];
  /** New keys of attached files and new first parts of field names. Actions name both by text. */
  fileKeys: ReadonlyMap<string, string> = new Map();
  fieldNames: ReadonlyMap<string, string> = new Map();
  /** Says that the file with this key is not in the result. */
  lostKey: (key: string) => boolean = () => false;
  lostLinks = 0;
  private readonly copies = new Map<PDFRef, PDFRef>();
  private readonly queue: PDFRef[] = [];
  private readonly anyPage: ReadonlySet<PDFObject>;
  /** The content of attached files that the document has, and that the pages of the result show. */
  readonly ownStreams: ReadonlySet<PDFRef>;
  readonly pageStreams: ReadonlySet<PDFRef>;
  /** What the pages of the result lead to. Known when all of them are copied. */
  placed: ReadonlySet<PDFRef> | undefined;
  /** Attached files that nothing in the document shows. */
  readonly strayFiles = new Set<string>();
  private readonly once = new Map<PDFObject, PDFObject>();
  /** Lists of field names with the names of the result. */
  private readonly renamedLists = new Map<PDFArray, PDFArray>();

  constructor(
    readonly source: Source,
    private readonly out: PDFContext,
    readonly all: readonly SourcePage[],
    /** The pages of the result with their positions in it. */
    private readonly kept: ReadonlyMap<PDFRef, number>,
    refs: readonly PDFRef[],
    /** The place of a new part of the frame. */
    private readonly target: (part: string) => PDFRef,
    readonly attachments: Files,
  ) {
    for (const [page, position] of kept) this.copies.set(page, refs[position]!);
    this.anyPage = allPages(source, all);
    const streams = (files: ReadonlyMap<PDFDict, string>) => [...files.keys()].flatMap((file) => streamsOf(source, file, true));
    this.ownStreams = new Set(streams(attachments.document));
    this.pageStreams = new Set([...kept.keys()].flatMap((page) => streams(attachments.pages.get(page) ?? new Map())));
  }

  /** The pages of this file that the result has. */
  pages(): PDFRef[] {
    return [...this.kept.keys()];
  }
  /** All pages of the file are in the result. */
  get complete() {
    return this.kept.size === this.anyPage.size;
  }
  lacksPage(value: PDFObject) {
    return this.anyPage.has(value) && !this.kept.has(value as PDFRef);
  }
  /** Copies everything that was referred to so far. */
  async drain(pace: Pace) {
    for (let ref = this.queue.pop(); ref; ref = this.queue.pop()) {
      const value = this.source.get(ref);
      if (value) {
        await this.resources?.enter(value, pace);
        this.out.assign(this.copies.get(ref)!, this.copy(value));
      }
      if (pace.due) await pace.pause();
    }
  }

  copy(value: PDFObject): PDFObject {
    if (value instanceof PDFRef) return this.reference(value);
    if (value instanceof PDFDict) return this.isFrame(value) || this.dropsFile(value) ? PDFNull : this.dictionary(value);
    if (value instanceof PDFRawStream) {
      this.source.checkBox(value.dict.get(BBOX));
      return PDFRawStream.of(this.dictionary(value.dict), value.contents);
    }
    if (value instanceof PDFArray) return this.list((this.renamedLists.get(value) ?? value).asArray());
    return value;
  }
  /** The object belongs to something that is not in the result. */
  isGone(value: PDFObject): boolean {
    if (this.lacksPage(value) || (this.onPages.has(value) && !this.shown.has(value))) return true;
    return value instanceof PDFRef && (this.isLostStream(value) || this.without.some((lacks) => lacks(value)));
  }
  private isLostStream(ref: PDFRef) {
    if (!this.attachments.embedded.has(ref) || this.ownStreams.has(ref)) return false;
    const copy = this.copies.get(ref);
    return !this.pageStreams.has(ref) || (this.placed !== undefined && !(copy && this.placed.has(copy)));
  }
  /** Takes away what the document itself brought along although no page of the result shows it. */
  dropLostFiles() {
    for (const [copy, file] of this.files)
      if (this.isLostFile(file)) {
        for (const key of copy.keys()) copy.delete(key);
        this.files.delete(copy);
      }
  }
  private reportStray(ref: PDFRef) {
    const file = this.attachments.stray.get(ref);
    if (file !== undefined) this.strayFiles.add(file);
  }
  /** An attached file goes with the last page that shows it, whatever else names it. */
  isLostFile(file: PDFDict): boolean {
    if (!file.has(EF)) return false;
    const streams = streamsOf(this.source, file);
    return streams.length > 0 && streams.every((ref) => this.isLostStream(ref));
  }
  private dropsFile(value: PDFDict) {
    if (!this.isLostFile(value)) return false;
    for (const ref of streamsOf(this.source, value)) this.reportStray(ref);
    return true;
  }
  private isFrame(value: PDFDict) {
    const kind = this.source.get(value.get(TYPE));
    return kind instanceof PDFName && FRAME.has(kind);
  }
  /** Entries that the standard does not know. When pages are left out, nobody can tell whether they are about those. */
  unknown(dict: PDFDict, part: keyof typeof KNOWN): PDFName[] {
    const keys = this.resources ? dict.keys().filter((key) => !KNOWN[part].has(key)) : [];
    for (const key of keys) this.lostEntries.add(`${part === "Catalog" ? "" : `${part}.`}${key.decodeText()}`);
    return keys;
  }
  /**
   * A page that uses another page as a font, for example, is damaged. Without it, the page would look different. Properties
   * draw nothing, and some programs give them the type of a page.
   */
  checkGroup(key: PDFName, group: PDFObject | undefined) {
    const entries = key === PROPERTIES ? undefined : this.source.dict(group);
    for (const value of entries && !entries.has(TYPE) ? entries.values() : [])
      if (value instanceof PDFRef && this.source.frame.has(value))
        throw this.source.damaged("A page uses a part of the document in its content.");
  }
  /** Something in the result refers to the object. */
  has(ref: PDFObject) {
    return ref instanceof PDFRef && this.copies.has(ref);
  }
  /** A value that many pages take from the level above them. A long one is written once. */
  inherited(value: PDFObject): PDFObject {
    if (!(value instanceof PDFDict) && !(value instanceof PDFArray && value.size() > 4)) return this.copy(value);
    const copy = this.once.get(value) ?? this.out.register(this.copy(value));
    this.once.set(value, copy);
    return copy;
  }
  list(values: readonly PDFObject[], withoutGaps = false): PDFArray {
    const out = PDFArray.withContext(this.out);
    for (const value of values) {
      const copy = this.copy(value);
      if (!withoutGaps || copy !== PDFNull) out.push(copy);
    }
    return out;
  }
  dictionary(original: PDFDict, skip?: ReadonlySet<PDFName>): PDFDict {
    const source = this.renamed(this.replaced.get(original) ?? original);
    const out = PDFDict.withContext(this.out);
    const goTo = this.source.get(source.get(S)) === name("GoTo");
    if (original.has(EF)) this.files.set(out, original);
    const resources = this.resources?.lists.get(original);
    for (const [key, value] of source.entries()) {
      if (skip?.has(key)) continue;
      if (this.dropTags && (key === STRUCT_PARENT || key === STRUCT_PARENTS || key === SE || (goTo && key === SD))) continue;
      if (key === RESOURCES && resources) {
        out.set(key, resources);
        continue;
      }
      if (key === PIECE_INFO && this.resources) {
        this.lostEntries.add("PieceInfo");
        continue;
      }
      if (GROUPS.has(key)) this.checkGroup(key, value);
      let current = value;
      if (key === DEST || (goTo && key === D)) {
        const place = this.place(value);
        if (!place) {
          this.lostLinks++;
          continue;
        }
        current = place;
      } else if (key === NEXT && this.source.get(value) instanceof PDFArray) {
        const list = this.source.array(value).flatMap((item) => this.action(item) ?? []);
        if (list.length > 0) out.set(key, this.list(list));
        continue;
      } else {
        const action = this.action(value);
        if (!action) continue;
        current = action;
      }
      const kids = key === KIDS && this.source.get(current) instanceof PDFArray;
      const copy = kids ? this.list(this.source.array(current), true) : this.copy(current);
      if (copy !== PDFNull) out.set(key, copy);
    }
    return out;
  }
  private reference(ref: PDFRef): PDFObject {
    const place = this.frame.get(ref);
    if (this.leadsNowhere(ref)) {
      this.reportStray(ref);
      // The notice about the tags of an appended file says it already.
      if (place && !place.whole && !this.isGone(ref) && !(this.dropTags && place.part === TAGS)) this.lostEntries.add(place.part);
      return PDFNull;
    }
    const known = this.copies.get(ref);
    if (known) return known;
    if (place) return this.target(place.part);
    if (this.source.frame.get(ref) === CATALOG) return this.target("Catalog");
    if (!this.source.get(ref)) return PDFNull;
    const copy = this.out.nextRef();
    this.copies.set(ref, copy);
    this.queue.push(ref);
    return copy;
  }
  /** The object is in the file but gets no place in the result. */
  private leadsNowhere(ref: PDFRef): boolean {
    if (this.isGone(ref)) return true;
    if (this.copies.has(ref)) return false;
    const place = this.frame.get(ref);
    if (place) return !place.whole || (this.dropTags && place.part === TAGS);
    if (this.source.frame.get(ref) === CATALOG) return false;
    const target = this.source.get(ref);
    return target instanceof PDFDict && (this.isFrame(target) || this.dropsFile(target));
  }

  /** The target of a link as the result needs it, or undefined when its page is not in the result. */
  place(value: PDFObject): PDFObject | undefined {
    const { found, named } = resolve(this.source, value);
    // A name that this file does not know must not find the place of the same name in another file.
    if (!(found instanceof PDFArray) || found.size() === 0) return named && this.shared ? PDFNull : value;
    let page = found.get(0);
    if (page instanceof PDFNumber) page = this.all[page.asNumber()]?.ref ?? page;
    if (page instanceof PDFRef && this.lacksPage(page)) return undefined;
    if (page === found.get(0) && !(named && this.resolveNames)) return value;
    if (named && !this.resolveNames) return value;
    const direct = PDFArray.withContext(this.out);
    // The page, the kind of view and up to four numbers.
    for (const [index, item] of found.asArray().slice(0, 6).entries()) direct.push(index === 0 ? page : item);
    return direct;
  }
  /** Actions with the names that fields and attached files have in the result. */
  private renamed(source: PDFDict): PDFDict {
    const kind = this.source.get(source.get(S));
    const key = kind === name("Hide") ? T : kind === name("ResetForm") || kind === name("SubmitForm") ? FIELDS : undefined;
    const value = key && source.get(key);
    return key && value && this.fieldNames.size > 0 ? altered(source, [[key, this.fields(value)]]) : source;
  }
  private fields(value: PDFObject): PDFObject {
    const found = this.source.get(value);
    if (found instanceof PDFArray) {
      if (this.renamedLists.has(found)) return value;
      const list = PDFArray.withContext(this.out);
      this.renamedLists.set(found, list);
      for (const item of this.source.array(found)) list.push(this.fields(item));
      return value;
    }
    if (!isText(found)) return value;
    const field = textOf(found);
    const head = this.fieldNames.get(headOf(field));
    return head === undefined ? value : PDFHexString.fromText(head + field.slice(headOf(field).length));
  }
  /** Lets a jump into an attached file find that file in the result. False when the result does not have it. */
  private findsFile(action: PDFDict): boolean {
    const target = this.source.dict(action.get(T));
    if (action.has(name("F")) || !target || this.source.get(target.get(name("R"))) !== name("C")) return true;
    if (this.replaced.has(target)) return true;
    const key = this.source.text(target.get(N));
    if (key !== undefined) {
      if (this.lostKey(key)) return false;
      const next = this.fileKeys.get(key);
      if (next === undefined) return !this.shared;
      if (next !== key) this.replaced.set(target, altered(target, [[N, PDFHexString.fromText(next)]]));
      return true;
    }
    // The file lies on a page, which the action names by its position or by a named place.
    const place = this.source.get(target.get(P));
    if (!place) return true;
    const page = pageOf(this.source, this.all, place);
    const position = page && this.kept.get(page);
    if (position !== undefined) this.replaced.set(target, altered(target, [[P, PDFNumber.of(position)]]));
    return position !== undefined;
  }
  /**
   * An action as the result needs it, or undefined when it has nothing left to act on. An action that lost its target but
   * starts another one stays as an empty link of that chain. Every other value comes back as it is.
   */
  action(value: PDFObject): PDFObject | undefined {
    const action = this.source.get(value);
    if (!(action instanceof PDFDict)) return value;
    const loss = this.lossOf(action);
    if (loss.kind === "none") return value;
    if (loss.kind === "all" || !loss.quiet) this.lostLinks++;
    if (loss.kind === "some") {
      this.replaced.set(action, loss.rest);
      return value;
    }
    const next = action.get(NEXT);
    if (!next) return undefined;
    const link = PDFDict.withContext(this.out);
    link.set(S, name("GoTo"));
    link.set(NEXT, next);
    return link;
  }
  /** True when nothing is left of what the action does. */
  isLost(value: PDFObject): boolean {
    const action = this.source.get(value);
    return action instanceof PDFDict && this.lossOf(action).kind === "all";
  }
  /** Compares what an action names with what the result has. It does not ask for the kind, so it also works for others. */
  private lossOf(action: PDFDict): Loss {
    const { source } = this;
    const kind = source.get(action.get(S));
    const type = source.get(action.get(TYPE));
    if (!(kind instanceof PDFName) || (type && type !== name("Action")) || NO_ACTION.some((key) => action.has(key))) return NOTHING;
    if (kind === name("GoToE")) return this.findsFile(action) ? NOTHING : EVERYTHING;
    if (kind === name("Thread")) return this.dropThreads && !action.has(name("F")) ? EVERYTHING : NOTHING;
    const place = kind === name("GoTo") ? action.get(D) : undefined;
    if (place) return this.place(place) ? NOTHING : EVERYTHING;
    const changes: [PDFName, PDFObject | undefined][] = [];
    let all = false;
    for (const [key, value] of action.entries()) {
      if (key === S || key === TYPE || key === NEXT) continue;
      const names = key === FIELDS || (key === T && kind === name("Hide")) ? this.lostField : key === T ? this.lostVideo : undefined;
      const count = { lost: 0, left: 0 };
      const rest = this.remaining(value, names, count);
      if (count.lost === 0) continue;
      changes.push([key, rest]);
      if (count.left === 0) all = true;
    }
    if (changes.length === 0) return NOTHING;
    // These fields are the ones that the action spares, or the action has a script that works without its target.
    const spares = action.has(FIELDS) && ((source.number(action.get(name("Flags"))) ?? 0) & 1) === 1;
    if (all && !spares && !action.has(name("JS"))) return EVERYTHING;
    return { kind: "some", rest: altered(action, changes), quiet: spares };
  }
  /** A value of an action without what the result does not have. `names` tells which texts stand for something that is gone. */
  private remaining(
    value: PDFObject,
    names: ((text: string) => boolean) | undefined,
    count: { lost: number; left: number },
    depth = 0,
  ): PDFObject | undefined {
    if (value instanceof PDFRef && this.leadsNowhere(value)) {
      count.lost++;
      return undefined;
    }
    const found = this.source.get(value);
    if (found instanceof PDFArray && depth < 8) {
      const before = count.lost;
      const items = this.source.array(found).flatMap((item) => this.remaining(item, names, count, depth + 1) ?? []);
      if (count.lost === before) return value;
      const list = PDFArray.withContext(this.out);
      for (const item of items) list.push(item);
      return list;
    }
    if (names && isText(found)) {
      if (names(textOf(found))) {
        count.lost++;
        return undefined;
      }
      count.left++;
    } else if (found instanceof PDFDict && !(value instanceof PDFRef) && depth < 8) {
      for (const item of found.values()) this.remaining(item, undefined, count, depth + 1);
    } else if (value instanceof PDFRef && found) count.left++;
    return value;
  }
}
