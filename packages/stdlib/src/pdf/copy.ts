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
import { Account, type Why, whyOf } from "./account";
import { ACTIONS } from "./entries";
import { type Files, pageOfTag, streamsOf } from "./files";
import type { FramePart } from "./frame";
import { FRAME } from "./roles";
import { ByName, isText, type Key, name, type Pace, perSource, type Source, type SourcePage } from "./source";

const DEST = name("Dest");
const D = name("D");
const S = name("S");
const SD = name("SD");
const SE = name("SE");
const KIDS = name("Kids");
const PAGE = name("Page");
const CATALOG = name("Catalog");
const TAGS = "StructTreeRoot";
/** Lists of what draws something on a page. */
const DRAWN = ["xobject", "font", "pattern", "state", "shading", "color"].map((kind) => `list ${kind}`);
const BBOX = name("BBox");
const STRUCT_PARENT = name("StructParent");
const STRUCT_PARENTS = name("StructParents");
const FIELDS = name("Fields");
const T = name("T");
const N = name("N");
const P = name("P");
const F = name("F");
const URI = name("URI");
/** Links to another file. Some viewers open them from the start address as well. */
const TO_FILES = new Set<PDFObject | undefined>(["GoToR", "Launch"].map(name));
const FLAGS = name("Flags");
const JS = name("JS");
/** Pages that a jump by name finds from where it stands. */
const NEXT_TO = new Set<PDFObject | undefined>([name("NextPage"), name("PrevPage")]);
const NEXT = name("Next");

/** All pages of a file, also those that were taken out before or belong to an older state of it. */
export const allPages = perSource((source: Source, pages: readonly SourcePage[]) => {
  const all = new Set<PDFObject>(pages.map((page) => page.ref));
  for (const [ref, kind] of source.roles.frame) if (kind === PAGE) all.add(ref);
  return all;
});
/** Named places of a file. They stand in two lists that know nothing of each other: links use the old one with a name, the new one with a text. */
export const placesOf = (source: Source): { old: [PDFName, PDFObject][]; texts: [PDFString | PDFHexString, PDFObject][] } => ({
  old: source.entries(source.dict(source.catalog.get(name("Dests")))),
  texts: source
    .tree(source.dict(source.catalog.get(name("Names")))?.get(name("Dests")), "Names")
    .flatMap(([key, value]): [PDFString | PDFHexString, PDFObject][] => (isText(key) ? [[key, value]] : [])),
});
const namedPlaces = perSource((source: Source) => {
  const { old, texts } = placesOf(source);
  const index = (list: readonly [Key, PDFObject][]) => {
    const places = new ByName<PDFObject>(source);
    for (const [key, value] of list) places.add(key, value);
    return places;
  };
  return { old: index(old), texts: index(texts) };
});

/** The same dictionary with other values. `undefined` takes a value away. The caller says why, because the result differs. */
export const altered = (source: Source, dict: PDFDict, changes: readonly [PDFName, PDFObject | undefined][]) => {
  const out = PDFDict.fromMapWithContext(new Map(source.entries(dict)), dict.context);
  for (const [key, value] of changes)
    if (value) out.set(key, value);
    else out.delete(key);
  return out;
};
/** The view that a link or name stands for. */
const resolve = (source: Source, value: PDFObject) => {
  let found = source.get(value);
  const named = isText(found) || found instanceof PDFName;
  if (isText(found) || found instanceof PDFName) {
    const { old, texts } = namedPlaces(source);
    // Some files have only one of the lists and use it in both ways.
    const [own, other] = found instanceof PDFName ? [old, texts] : [texts, old];
    found = source.get(own.get(found) ?? other.get(found));
  }
  // Without a page, such a dictionary can still name a tag.
  if (found instanceof PDFDict) found = source.get(found.get(D) ?? found.get(SD));
  return { found, named };
};
/** What a view names as its page. A number counts the pages of its own file, and undefined says that it has no such page. */
const firstOf = (source: Source, pages: readonly SourcePage[], first: PDFObject): PDFObject | undefined => {
  const number = source.peekValue(first);
  return number instanceof PDFNumber ? pages[number.asNumber()]?.ref : first;
};
/** The page of such a view. */
export const pageOf = (source: Source, pages: readonly SourcePage[], value: PDFObject): PDFRef | undefined => {
  const { found } = resolve(source, value);
  const first = found instanceof PDFArray && found.size() > 0 ? found.get(0) : found;
  const page = first && firstOf(source, pages, first);
  return page instanceof PDFRef ? page : undefined;
};

/** What an action names and the result does not have. `all`: one of its entries lost everything, so it cannot do its work. */
type Loss = { kind: "none" } | { kind: "all" } | { kind: "some"; rest: PDFDict; changed: readonly PDFName[] };
const NOTHING: Loss = { kind: "none" };
const EVERYTHING: Loss = { kind: "all" };

/**
 * Copies what the result needs from one file. Only objects that something in the result refers to are copied. The source is
 * never changed: `replaced` holds other versions of its objects.
 */
export class Copier {
  readonly replaced = new Map<PDFDict, PDFDict>();
  /** The entry leads back or to another page, or something else says that a page is missing there. */
  private quiet = false;
  /** Copies of the descriptions of attached files, each with its original. */
  readonly files = new Map<PDFDict, PDFDict>();
  /** The old frame of the document. References to it lead to the new one, or nowhere. */
  frame: ReadonlyMap<PDFRef, FramePart> = new Map();
  /** Parts of the old frame that something refers to and that have no counterpart in the result. */
  readonly lostEntries = new Set<string>();
  /** Why something of this file is not in the result, or not as it was. */
  readonly account = new Account();
  /** Not the first file: its tags, articles and form are not taken over, and another file may use the same names. */
  appended = false;
  /** The result holds pages of other files as well. */
  shared = false;
  /** Entries that nobody knows stay out: they could name pages by their old position, or act on another file. */
  strict = false;
  /** Attached files of the document with their keys in the result. */
  attached: { key: PDFString | PDFHexString; value: PDFObject }[] = [];
  /** The keys of attached files in the result, by their keys in the file. Actions name them. */
  fileKeys?: ByName<{ key: PDFString | PDFHexString; renamed: boolean }>;
  lostLinks = 0;
  /** Entries and actions of this file that act on the other files as well. */
  readonly widened = new Set<string>();
  private readonly copies = new Map<PDFRef, PDFRef>();
  private readonly queue: [ref: PDFRef, quiet: boolean][] = [];
  private readonly anyPage: ReadonlySet<PDFObject>;
  /** Attached files that nothing in the document shows. */
  readonly strayFiles = new Set<string>();
  private readonly once = new Map<PDFObject, PDFObject>();
  private readonly losses = new Map<PDFDict, Loss>();
  /** Parts of the frame that something refers to, and whether all of that only leads back. Not every result has each part. */
  private readonly named = new Map<PDFRef, boolean>();
  private readonly tagPages = new Map<PDFDict, PDFRef | undefined>();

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
  /** A part of the document that is gone, named as in the standard. The caller of `append` gets a notice for it. */
  lose(part: string): Why {
    this.lostEntries.add(part);
    return whyOf(part);
  }
  /** Gives an object that the result does not have. */
  private without(value: PDFObject): typeof PDFNull {
    this.account.value(value, this.quiet ? "=back" : this.lose("Private"));
    return PDFNull;
  }
  /** The objects of the file that something in the result refers to. */
  copied() {
    return this.copies.keys();
  }
  /** Reports references to a part that the finished result does not have, for example to the form of a later file. */
  reportMissing() {
    for (const [ref, back] of this.named)
      if (!this.out.lookup(this.target(this.frame.get(ref)!.part))) this.account.value(ref, back ? "=back" : this.lose("Private"));
  }
  /** Copies everything that was referred to so far. */
  async drain(pace: Pace) {
    for (let next = this.queue.pop(); next; next = this.queue.pop()) {
      const [ref, quiet] = next;
      const value = this.source.get(ref);
      this.quiet = quiet;
      if (value) this.out.assign(this.copies.get(ref)!, this.copy(value));
      this.quiet = false;
      if (pace.due) await pace.pause();
    }
  }

  copy(value: PDFObject): PDFObject {
    if (value instanceof PDFRef) {
      const copy = this.reference(value);
      this.source.grow(copy.sizeInBytes());
      return copy;
    }
    if (value instanceof PDFDict) {
      if (this.isFrame(value)) return this.without(value);
      return this.dropsFile(value) ? PDFNull : this.dictionary(value);
    }
    if (value instanceof PDFRawStream) {
      if (this.source.roles.has(value.dict, "xobject", "pattern")) this.source.checkBox(value.dict.get(BBOX));
      return PDFRawStream.of(this.dictionary(value.dict), value.contents);
    }
    if (value instanceof PDFArray) return this.list(this.source.itemsToCopy(value));
    // Every other kind of value stands in the result as it is, and can be as long as a text. A number keeps all its digits.
    this.source.grow(value.sizeInBytes());
    return value;
  }
  /** The object belongs to something that is not in the result. */
  private isGone(value: PDFObject): boolean {
    return this.lacksPage(value) || (value instanceof PDFRef && this.attachments.stray.has(value));
  }
  private reportStray(ref: PDFRef) {
    const file = this.attachments.stray.get(ref);
    if (file === undefined) return;
    this.strayFiles.add(file);
    this.account.value(ref, "attachments_removed");
  }
  /** The description of a file that nothing in the document shows. */
  isLostFile(file: PDFDict): boolean {
    if (!this.source.hasFile(file)) return false;
    const streams = streamsOf(this.source, file);
    return streams.length > 0 && streams.every((ref) => this.attachments.stray.has(ref));
  }
  private dropsFile(value: PDFDict) {
    if (!this.isLostFile(value)) return false;
    for (const ref of streamsOf(this.source, value)) this.reportStray(ref);
    this.account.value(value, "attachments_removed");
    return true;
  }
  private isFrame(value: PDFDict) {
    const kind = this.source.roles.parts.get(value);
    return kind !== undefined && FRAME.has(kind);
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
  /** Only the role of an object gives its keys a meaning. In data and in lists with chosen names, all of them stay. */
  dictionary(original: PDFDict, skip?: ReadonlySet<PDFName>): PDFDict {
    const { source: file, account } = this;
    const { roles } = file;
    const acts = roles.has(original, "action");
    const [hasPlace, numbered] = [roles.has(original, "annotation", "bookmark"), roles.has(original, "page", "annotation", "xobject")];
    const drawn = !roles.has(original, "annotation", "action") && roles.has(original, ...DRAWN);
    const source = this.replaced.get(original) ?? original;
    const from = acts ? this.withBase(source) : source;
    const out = PDFDict.withContext(this.out);
    const goTo = acts && this.source.get(from.get(S)) === name("GoTo");
    if (this.source.hasFile(original)) this.files.set(out, original);
    const quiet = this.quiet;
    for (const [key, value] of this.source.entriesToCopy(from)) {
      if (skip?.has(key)) continue;
      this.source.grow(key.asString().length);
      if (this.appended && ((key === SE && roles.has(original, "bookmark")) || (goTo && key === SD))) {
        account.entry(original, key, this.lose(TAGS));
        continue;
      }
      // The number of a list in the tags. Without the tags, it means nothing.
      if (this.appended && numbered && (key === STRUCT_PARENT || key === STRUCT_PARENTS) && file.get(value) instanceof PDFNumber) {
        account.entry(original, key, file.catalog.has(name(TAGS)) ? this.lose(TAGS) : "=numbers");
        continue;
      }
      // Without the other page, this one would look different.
      if (drawn && value instanceof PDFRef && this.source.roles.frame.has(value))
        throw this.source.damaged("A page uses a part of the document in its content.");
      this.quiet = roles.leadsAway(original, key);
      let current = value;
      if ((hasPlace && key === DEST) || (goTo && key === D)) {
        const place = this.place(value);
        // The file itself may not know the name.
        if (!place || place === PDFNull) {
          this.lostLinks++;
          account.entry(original, key, "links_removed");
          continue;
        }
        current = place;
      } else if (roles.leads(original, key, "action")) {
        if (key === NEXT && this.source.get(value) instanceof PDFArray) {
          const list = this.source.array(value).flatMap((item) => this.action(item) ?? []);
          if (list.length > 0) out.set(key, this.list(list));
          else if (this.source.array(value).length > 0) account.entry(original, key, "links_removed");
          else account.entry(original, key, "=empty");
          continue;
        }
        const action = this.action(value);
        if (!action) {
          account.entry(original, key, "links_removed");
          continue;
        }
        current = action;
      }
      const kids = key === KIDS && roles.leadsOn(original, KIDS) && this.source.get(current) instanceof PDFArray;
      const copy = kids ? this.list(this.source.array(current), true) : this.copy(current);
      if (copy !== PDFNull) out.set(key, copy);
    }
    this.quiet = quiet;
    if (this.shared && acts) this.checkReach(from);
    return out;
  }
  /** Finds what acts on the pages of the other files as well. */
  private checkReach(source: PDFDict) {
    const does = source.has(JS) ? "JavaScript" : (this.source.word(source.get(S)) ?? "");
    const inside = does === "Named" && NEXT_TO.has(this.source.get(source.get(N)));
    // With this mark, a button sends the whole document and not only the fields.
    const sends = does === "SubmitForm" && ((this.source.number(source.get(FLAGS)) ?? 0) & 256) !== 0;
    if (sends || (ACTIONS.get(does) === "all" && !inside)) this.widened.add(does);
  }
  private reference(ref: PDFRef): PDFObject {
    const place = this.frame.get(ref);
    const { roles } = this.source;
    // An older catalog, for example. The reference leads to the new one, which does not say the same.
    if (roles.past.has(ref) && (place?.whole || roles.frame.get(ref) === CATALOG)) this.account.value(ref, this.lose("Private"));
    if (this.leadsNowhere(ref)) {
      this.reportStray(ref);
      if (this.attachments.stray.has(ref)) return PDFNull;
      const target = this.source.peekValue(ref);
      if (target instanceof PDFDict && this.dropsFile(target)) return PDFNull;
      if (place && !this.lacksPage(ref)) {
        this.account.value(ref, this.lose(place.part));
        if (roles.past.has(ref) && !this.quiet) this.lose("Private");
        return PDFNull;
      }
      return this.without(ref);
    }
    const known = this.copies.get(ref);
    if (known) return known;
    if (place) {
      this.named.set(ref, this.quiet && this.named.get(ref) !== false);
      return this.target(place.part);
    }
    if (this.source.roles.frame.get(ref) === CATALOG) return this.target("Catalog");
    if (!this.source.get(ref)) return PDFNull;
    const copy = this.out.nextRef();
    this.copies.set(ref, copy);
    this.queue.push([ref, this.quiet]);
    return copy;
  }
  /** The object is in the file but gets no place in the result. */
  private leadsNowhere(ref: PDFRef): boolean {
    if (this.isGone(ref)) return true;
    if (this.copies.has(ref)) return false;
    const place = this.frame.get(ref);
    if (place) return !place.whole || (this.appended && place.part === TAGS);
    if (this.source.roles.frame.get(ref) === CATALOG) return false;
    const target = this.source.get(ref);
    return target instanceof PDFDict && (this.isFrame(target) || this.dropsFile(target));
  }

  /** A view can name a tag in place of a page. The tags of an appended file are not in the result, so the page of the tag counts. */
  private withoutTag(first: PDFObject): PDFObject | undefined {
    const tag = this.appended && !this.anyPage.has(first) ? this.source.dict(first) : undefined;
    if (!tag || !this.source.roles.has(tag, "tag", "tags")) return first;
    const page = this.pageOfTag(first);
    // The page takes the place of the tag.
    this.account.value(first, this.lose(TAGS));
    return page && this.kept.has(page) ? page : undefined;
  }
  pageOfTag(tag: PDFObject) {
    return pageOfTag(this.source, tag, this.tagPages);
  }
  /** The target of a link as the result needs it, or undefined when the result or the file itself does not have its page. */
  place(value: PDFObject): PDFObject | undefined {
    const { found, named } = resolve(this.source, value);
    // A name that this file does not know must not find the place of the same name in another file.
    if (!(found instanceof PDFArray) || found.size() === 0) return named && this.shared ? PDFNull : value;
    const first = firstOf(this.source, this.all, found.get(0));
    // A number behind the last page leads nowhere. In the result it could count on to a page of another file.
    if (!first) return this.shared ? undefined : value;
    const page = this.withoutTag(first);
    if (!page || this.lacksPage(page)) return undefined;
    // Some places stand in a dictionary, which can say more than the view.
    const holder = named ? undefined : this.source.dict(value);
    if (page === found.get(0) && !(this.appended && (named || holder?.has(SD)))) return value;
    if (named && !this.appended) return value;
    const direct = PDFArray.withContext(this.out);
    for (const [index, item] of this.source.array(found).entries()) direct.push(index === 0 ? page : item);
    if (!holder) return direct;
    if (this.appended && holder.has(SD)) this.account.entry(holder, SD, this.lose(TAGS));
    return altered(this.source, holder, [
      [D, direct],
      [SD, this.appended ? undefined : holder.get(SD)],
    ]);
  }
  /** The address that a relative link opens. The result has no start for such links, because files differ in it. */
  private withBase(source: PDFDict): PDFDict {
    const kind = this.source.get(source.get(S));
    const toFile = TO_FILES.has(kind);
    if (!this.shared || (kind !== URI && !toFile)) return source;
    const start = this.source.dict(this.source.catalog.get(URI))?.get(name("Base"));
    if (!start) return source;
    const link = toFile ? this.fileOf(source.get(F)) : this.addressOf(source.get(URI));
    // Viewers open an address such as "www.example.com" without the start.
    if (!link || /^([a-z][a-z\d+.-]*:|www\..*\.)/i.test(link)) return source;
    const base = this.source.address(start) ?? "";
    // Other viewers look for such a file beside the document. An address of the web would send them somewhere else.
    if (!toFile && !link.includes("\ufffd") && URL.canParse(link, base)) {
      this.account.entry(source, URI, "=address");
      return altered(this.source, source, [[URI, PDFHexString.fromBytes(new TextEncoder().encode(new URL(link, base).href))]]);
    }
    this.lose("URI");
    return source;
  }
  /** The address of a link. Damaged files can have a name there. pdf.js then takes it with its slash. */
  private addressOf(value: PDFObject | undefined): string | undefined {
    const found = this.source.get(value);
    return found instanceof PDFName ? `/${this.source.nameOf(found)}` : this.source.address(found);
  }
  /** The name of a file outside the document. */
  private fileOf(value: PDFObject | undefined): string | undefined {
    const file = this.source.dict(value);
    if (!file) return this.source.text(value);
    for (const key of ["UF", "F", "Unix", "Mac", "DOS"]) {
      const text = this.source.text(file.get(name(key)));
      if (text) return text;
    }
    return undefined;
  }
  /** Lets a jump into an attached file find that file in the result. False when the result does not have it. */
  private findsFile(action: PDFDict): boolean {
    const target = this.source.dict(action.get(T));
    if (action.has(F) || !target || this.source.get(target.get(name("R"))) !== name("C")) return true;
    if (this.replaced.has(target)) return true;
    const key = this.source.get(target.get(N));
    if (isText(key)) {
      const next = this.fileKeys?.get(key);
      if (!next) return !this.shared;
      if (next.renamed) {
        this.account.entry(target, N, "=renamed");
        this.replaced.set(target, altered(this.source, target, [[N, next.key]]));
      }
      return true;
    }
    // The file lies on a page, which the action names by its position or by a named place.
    const place = this.source.get(target.get(P));
    if (!place) return true;
    const page = pageOf(this.source, this.all, place);
    const position = page && this.kept.get(page);
    if (position !== undefined) {
      this.account.entry(target, P, "=moved");
      this.replaced.set(target, altered(this.source, target, [[P, PDFNumber.of(position)]]));
    }
    return position !== undefined;
  }
  /**
   * An action as the result needs it, or undefined when it has nothing left to act on. An action that lost its target but
   * starts another one stays as an empty link of that chain. The caller knows that an action belongs here.
   */
  action(value: PDFObject): PDFObject | undefined {
    const action = this.source.get(value);
    if (!(action instanceof PDFDict)) return value;
    const loss = this.loss(action);
    if (loss.kind === "none") return value;
    this.lostLinks++;
    if (loss.kind === "some") {
      for (const key of loss.changed) this.account.entry(action, key, "links_removed");
      this.replaced.set(action, loss.rest);
      return value;
    }
    const next = action.get(NEXT);
    if (!next) {
      this.account.value(action, "links_removed");
      return undefined;
    }
    for (const [key] of this.source.entries(action)) if (key !== NEXT) this.account.entry(action, key, "links_removed");
    const link = PDFDict.withContext(this.out);
    link.set(S, name("GoTo"));
    link.set(NEXT, next);
    this.source.roles.give(link, "action");
    return link;
  }
  /** True when nothing is left of what the action does. */
  isLost(value: PDFObject): boolean {
    const action = this.source.get(value);
    return action instanceof PDFDict && this.loss(action).kind === "all";
  }
  /** Thousands of links can share one action, so each is compared once. */
  private loss(action: PDFDict): Loss {
    const loss = this.losses.get(action) ?? this.lossOf(action);
    this.losses.set(action, loss);
    return loss;
  }
  /** Compares what an action names with what the result has. */
  private lossOf(action: PDFDict): Loss {
    const { source } = this;
    const kind = source.get(action.get(S));
    if (!(kind instanceof PDFName)) return NOTHING;
    const decision = ACTIONS.get(source.word(kind) ?? "") ?? "gone";
    // Two files can have movies of the same title.
    const byTitle = kind === name("Movie") && !action.has(name("Annotation"));
    if ((this.shared && (decision === "gone" || byTitle)) || (this.appended && decision === "first")) return EVERYTHING;
    if (kind === name("GoToE")) return this.findsFile(action) ? NOTHING : EVERYTHING;
    if (kind === name("Thread")) return this.appended && !action.has(F) ? EVERYTHING : NOTHING;
    const place = kind === name("GoTo") ? action.get(D) : undefined;
    if (place) return this.place(place) ? NOTHING : EVERYTHING;
    const changes: [PDFName, PDFObject | undefined][] = [];
    let all = false;
    for (const [key, value] of source.entries(action)) {
      if (key === S || key === NEXT) continue;
      const count = { lost: 0, left: 0 };
      const rest = this.remaining(value, key === FIELDS || key === T, count);
      if (count.lost === 0) continue;
      changes.push([key, rest]);
      if (count.left === 0) all = true;
    }
    if (changes.length === 0) return NOTHING;
    // A script works without its target.
    if (all && !action.has(name("JS"))) return EVERYTHING;
    return { kind: "some", rest: altered(source, action, changes), changed: changes.map(([key]) => key) };
  }
  /**
   * A value of an action without what the result does not have. `names`: texts in it are names of fields. Only the first
   * file has fields, and nothing of another file may act on them.
   */
  private remaining(value: PDFObject, names: boolean, count: { lost: number; left: number }, depth = 0): PDFObject | undefined {
    const found = this.source.get(value);
    if ((names && this.appended && isText(found)) || (value instanceof PDFRef && this.leadsNowhere(value))) {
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
      for (const [, item] of this.source.entries(found)) this.remaining(item, false, count, depth + 1);
    } else if (value instanceof PDFRef && found) count.left++;
    return value;
  }
}
