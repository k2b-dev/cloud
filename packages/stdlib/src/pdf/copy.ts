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
import { ACTIONS } from "./entries";
import { type Files, streamsOf } from "./files";
import type { FramePart } from "./frame";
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
/** Lists of what the content of a page can use. */
const GROUPS = new Set(["XObject", "Font", "Pattern", "ExtGState", "Shading", "Properties", "ColorSpace"].map(name));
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
const EF = name("EF");
const URI = name("URI");
const FLAGS = name("Flags");
const ACTION = name("Action");
/** Which fields a signature locks: all, those of a list, or all but those. */
const [ALL, INCLUDE, EXCLUDE] = [name("All"), name("Include"), name("Exclude")];
const LOCKS = new Set<PDFObject | undefined>([ALL, INCLUDE, EXCLUDE]);
const HIDE = name("Hide");
const JS = name("JS");
const AA = name("AA");
/** Entries that hold an action and nothing else. `AA` holds several. */
const ACTION_KEYS = new Set(["A", "PA", "NA", "Next"].map(name));
/** Calls that Acrobat writes for the format of a field. They only read and change that field. */
const FORMATS = /^(\s*AF(Number|Percent|Date|Time|Special|Range)_?\w*\([^()]*\)\s*;?)*\s*$/;
/** Pages that a jump by name finds from where it stands. */
const NEXT_TO = new Set<PDFObject | undefined>([name("NextPage"), name("PrevPage")]);
/** Actions with a list of fields. Without one, they act on all fields. */
const FORM_ACTIONS = new Set<PDFObject | undefined>([name("ResetForm"), name("SubmitForm")]);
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
type Loss = { kind: "none" } | { kind: "all" } | { kind: "some"; rest: PDFDict };
const NOTHING: Loss = { kind: "none" };
const EVERYTHING: Loss = { kind: "all" };

/** A field name up to its first dot. Programs see `a.b` as one name, whether one field or two levels hold it. */
export const headOf = (field: string) => field.split(".", 1)[0]!;

/**
 * Copies what the result needs from one file. Only objects that something in the result refers to are copied. The source is
 * never changed: `replaced` holds other versions of its objects.
 */
export class Copier {
  readonly replaced = new Map<PDFDict, PDFDict>();
  /** Copies of the descriptions of attached files, each with its original. */
  readonly files = new Map<PDFDict, PDFDict>();
  /** The old frame of the document. References to it lead to the new one, or nowhere. */
  frame: ReadonlyMap<PDFRef, FramePart> = new Map();
  /** Parts of the old frame that something refers to and that have no counterpart in the result. */
  readonly lostEntries = new Set<string>();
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
  lostLinks = 0;
  /** Entries and actions of this file that act on the other files as well. */
  readonly widened = new Set<string>();
  /** Names of the fields that the form lists, as they are in the file. */
  ownFields: readonly string[] = [];
  /** First parts of the names of all fields of the file. No other file has them in the result. */
  ownHeads: ReadonlySet<string> = new Set();
  private ownList?: PDFRef;
  /** Dictionaries that hold nothing but actions. */
  private readonly events = new Set<PDFObject>();
  private readonly copies = new Map<PDFRef, PDFRef>();
  private readonly queue: PDFRef[] = [];
  private readonly anyPage: ReadonlySet<PDFObject>;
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
  }

  /** The page was taken out of the file before, or belongs to an older state of it. */
  lacksPage(value: PDFObject) {
    return this.anyPage.has(value) && !this.kept.has(value as PDFRef);
  }
  /** Copies everything that was referred to so far. */
  async drain(pace: Pace) {
    for (let ref = this.queue.pop(); ref; ref = this.queue.pop()) {
      const value = this.source.get(ref);
      if (value) this.out.assign(this.copies.get(ref)!, this.copy(value));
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
  private isGone(value: PDFObject): boolean {
    return this.lacksPage(value) || (value instanceof PDFRef && this.attachments.stray.has(value));
  }
  private reportStray(ref: PDFRef) {
    const file = this.attachments.stray.get(ref);
    if (file !== undefined) this.strayFiles.add(file);
  }
  /** The description of a file that nothing in the document shows. */
  isLostFile(file: PDFDict): boolean {
    if (!file.has(EF)) return false;
    const streams = streamsOf(this.source, file);
    return streams.length > 0 && streams.every((ref) => this.attachments.stray.has(ref));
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
  /**
   * A page that uses another page as a font, for example, is damaged. Without it, the page would look different. Properties
   * draw nothing, and some programs give them the type of a page.
   */
  private checkGroup(key: PDFName, group: PDFObject | undefined) {
    const entries = key === PROPERTIES ? undefined : this.source.dict(group);
    for (const value of entries && !entries.has(TYPE) ? entries.values() : [])
      if (value instanceof PDFRef && this.source.frame.has(value))
        throw this.source.damaged("A page uses a part of the document in its content.");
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
    for (const [key, value] of source.entries()) {
      if (skip?.has(key)) continue;
      if (this.dropTags && (key === STRUCT_PARENT || key === STRUCT_PARENTS || key === SE || (goTo && key === SD))) continue;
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
        const list = this.source.array(value).flatMap((item) => this.action(item, true) ?? []);
        if (list.length > 0) out.set(key, this.list(list));
        continue;
      } else {
        const events = key === AA && this.source.dict(value);
        if (events) this.events.add(events);
        const action = this.action(value, ACTION_KEYS.has(key) || this.events.has(original));
        if (!action) continue;
        current = action;
      }
      const kids = key === KIDS && this.source.get(current) instanceof PDFArray;
      const copy = kids ? this.list(this.source.array(current), true) : this.copy(current);
      if (copy !== PDFNull) out.set(key, copy);
    }
    if (this.shared) this.limit(source, out);
    return out;
  }
  /** Finds what acts on the fields of all files, and gives it a list of the fields of its own file where that is possible. */
  private limit(source: PDFDict, out: PDFDict) {
    const kind = this.source.get(source.get(S));
    const lock = this.source.get(source.get(ACTION));
    // What somebody signs later can close the whole document.
    const wish = this.source.dict(source.get(name("SV")));
    const rights = this.source.number(this.source.dict(wish?.get(name("MDP")))?.get(P)) ?? 0;
    if (rights > 0 || /true$/.test(String(this.source.get(wish?.get(name("LockDocument")))))) this.widened.add("SV");
    const does = source.has(JS) ? "JavaScript" : kind instanceof PDFName ? kind.decodeText() : "";
    const inside =
      kind === name("Named") ? NEXT_TO.has(this.source.get(source.get(N))) : FORMATS.test(this.source.text(source.get(JS)) ?? "?");
    if (ACTIONS.get(does) === "all" && !inside) this.widened.add(does);
    if (LOCKS.has(lock)) {
      if (lock === EXCLUDE || source.has(P) || (lock === ALL && this.ownFields.length === 0)) this.widened.add("SigFieldLock");
      if (lock !== ALL || this.ownFields.length === 0) return;
      out.set(ACTION, INCLUDE);
      out.set(FIELDS, this.listOfOwn());
    }
    if (!(kind instanceof PDFName) || !FORM_ACTIONS.has(kind)) return;
    const { others, whole, flags } = this.reach(source);
    if (source.has(FIELDS) && !others && !whole) return;
    if (source.has(FIELDS) || whole || this.ownFields.length === 0) {
      this.widened.add(kind.decodeText());
      return;
    }
    out.set(FIELDS, this.listOfOwn());
    if (others) out.set(FLAGS, PDFNumber.of(flags - 1));
  }
  private listOfOwn() {
    this.ownList ??= this.out.register(this.list(this.ownFields.flatMap((field) => this.fields(PDFHexString.fromText(field)) ?? [])));
    return this.ownList;
  }
  /** `others`: it acts on all fields but those of its list. `whole`: it sends the whole document. */
  private reach(action: PDFDict) {
    const flags = this.source.number(action.get(FLAGS)) ?? 0;
    return { flags, others: (flags & 1) === 1, whole: this.source.get(action.get(S)) === name("SubmitForm") && (flags & 256) !== 0 };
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
  /** The address that a relative link opens. The result has no start for such links, because files differ in it. */
  private withBase(source: PDFDict): PDFDict {
    const start = this.source.dict(this.source.catalog.get(URI))?.get(name("Base"));
    const [base, link] = [start, source.get(URI)].map((value) => {
      const text = this.source.get(value);
      return isText(text) ? new TextDecoder().decode(text.asBytes()) : "";
    });
    // Viewers open an address such as "www.example.com" without the start.
    if (!start || !link || /^([a-z][a-z\d+.-]*:|www\..*\.)/i.test(link)) return source;
    if (!link.includes("\ufffd") && URL.canParse(link, base))
      return altered(source, [[URI, PDFHexString.fromBytes(new TextEncoder().encode(new URL(link, base).href))]]);
    this.lostEntries.add("URI");
    return source;
  }
  /** Actions and locks with the names that fields have in the result. */
  private renamed(source: PDFDict): PDFDict {
    if (!this.shared) return source;
    const kind = this.source.get(source.get(S));
    if (kind === URI) return this.withBase(source);
    const key = kind === HIDE ? T : FORM_ACTIONS.has(kind) || LOCKS.has(this.source.get(source.get(ACTION))) ? FIELDS : undefined;
    const value = key && source.get(key);
    return key && value ? altered(source, [[key, this.fields(value)]]) : source;
  }
  /** Without names that this file does not know. They must not find a field of another file. */
  private fields(value: PDFObject): PDFObject | undefined {
    const found = this.source.get(value);
    if (found instanceof PDFArray) {
      if (this.renamedLists.has(found)) return value;
      const list = PDFArray.withContext(this.out);
      this.renamedLists.set(found, list);
      for (const item of this.source.array(found)) {
        const field = this.fields(item);
        if (field) list.push(field);
      }
      return value;
    }
    if (!isText(found)) return value;
    const field = textOf(found);
    const head = headOf(field);
    if (!this.ownHeads.has(head)) return undefined;
    const next = this.fieldNames.get(head);
    return next === undefined ? value : PDFHexString.fromText(next + field.slice(head.length));
  }
  /** Lets a jump into an attached file find that file in the result. False when the result does not have it. */
  private findsFile(action: PDFDict): boolean {
    const target = this.source.dict(action.get(T));
    if (action.has(name("F")) || !target || this.source.get(target.get(name("R"))) !== name("C")) return true;
    if (this.replaced.has(target)) return true;
    const key = this.source.text(target.get(N));
    if (key !== undefined) {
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
   * starts another one stays as an empty link of that chain. Every other value comes back as it is. `certain`: nothing but
   * an action can stand here.
   */
  action(value: PDFObject, certain = false): PDFObject | undefined {
    const action = this.source.get(value);
    if (!(action instanceof PDFDict)) return value;
    const loss = this.lossOf(action, certain);
    if (loss.kind === "none") return value;
    this.lostLinks++;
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
    return action instanceof PDFDict && this.lossOf(action, true).kind === "all";
  }
  /** Compares what an action names with what the result has. */
  private lossOf(action: PDFDict, certain: boolean): Loss {
    const { source } = this;
    const kind = source.get(action.get(S));
    const type = source.get(action.get(TYPE));
    if (!(kind instanceof PDFName) || (type && type !== name("Action")) || NO_ACTION.some((key) => action.has(key))) return NOTHING;
    const decision = ACTIONS.get(kind.decodeText()) ?? (certain || type ? "gone" : "each");
    // Two files can have movies of the same title.
    const byTitle = kind === name("Movie") && !action.has(name("Annotation"));
    if (this.shared && (decision === "gone" || byTitle)) return EVERYTHING;
    if (kind === name("GoToE")) return this.findsFile(action) ? NOTHING : EVERYTHING;
    if (kind === name("Thread")) return this.dropThreads && !action.has(name("F")) ? EVERYTHING : NOTHING;
    const place = kind === name("GoTo") ? action.get(D) : undefined;
    if (place) return this.place(place) ? NOTHING : EVERYTHING;
    const { others, whole } = this.reach(action);
    const known = this.shared && (kind === HIDE || (FORM_ACTIONS.has(kind) && !others && !whole));
    const changes: [PDFName, PDFObject | undefined][] = [];
    let all = false;
    for (const [key, value] of action.entries()) {
      if (key === S || key === TYPE || key === NEXT) continue;
      const count = { lost: 0, left: 0 };
      const names = key === FIELDS || key === T;
      const rest = this.remaining(value, names && known ? "own" : names, count);
      if (count.lost === 0) continue;
      changes.push([key, rest]);
      if (count.left === 0) all = true;
    }
    if (changes.length === 0) return NOTHING;
    // A script works without its target.
    if (all && !action.has(name("JS"))) return EVERYTHING;
    return { kind: "some", rest: altered(action, changes) };
  }
  /**
   * A value of an action without what the result does not have. `names`: texts in it stand for something in the file.
   * `own`: they are fields, and one that the file does not have must not find a field of another file.
   */
  private remaining(value: PDFObject, names: boolean | "own", count: { lost: number; left: number }, depth = 0): PDFObject | undefined {
    const found = this.source.get(value);
    const unknown = names === "own" && isText(found) && !this.ownHeads.has(headOf(textOf(found)));
    if (unknown || (value instanceof PDFRef && this.leadsNowhere(value))) {
      count.lost++;
      return undefined;
    }
    if (found instanceof PDFArray && depth < 8) {
      const before = count.lost;
      const items = this.source.array(found).flatMap((item) => this.remaining(item, names, count, depth + 1) ?? []);
      if (count.lost === before) return value;
      const list = PDFArray.withContext(this.out);
      for (const item of items) list.push(item);
      return list;
    }
    if (names && isText(found)) count.left++;
    else if (found instanceof PDFDict && !(value instanceof PDFRef) && depth < 8) {
      for (const item of found.values()) this.remaining(item, false, count, depth + 1);
    } else if (value instanceof PDFRef && found) count.left++;
    return value;
  }
}
