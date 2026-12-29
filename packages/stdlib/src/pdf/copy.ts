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
import { decisionOf } from "./entries";
import { type Files, streamsOf } from "./files";
import type { FramePart } from "./frame";
import type { Joining } from "./join";
import type { LeaveOut } from "./leave-out";
import { FRAME } from "./roles";
import { ByName, isText, type Key, name, type Pace, perSource, type Source, type SourcePage } from "./source";

const DEST = name("Dest");
const D = name("D");
const S = name("S");
const KIDS = name("Kids");
const PAGE = name("Page");
const CATALOG = name("Catalog");
/** Lists of what draws something on a page. */
const DRAWN = ["xobject", "font", "pattern", "state", "shading", "color"].map((kind) => `list ${kind}`);
const BBOX = name("BBox");
const FIELDS = name("Fields");
const T = name("T");
const N = name("N");
const P = name("P");
const F = name("F");
const NEXT = name("Next");
const RESOURCES = name("Resources");
const DR = name("DR");
const PARENT = name("Parent");
const ANNOTS = name("Annots");
const A = name("A");
const URI = name("URI");
const VIDEO = name("Annotation");
/** The start of a whole address. Viewers also open an address that begins with `www.` as it is. */
const WHOLE = /^(?:[a-z][a-z\d+.-]*:|www\.)/i;
/** Numbers in the list of tags, at pages, comments and drawings. */
const TAG_NUMBERS = new Set(["StructParents", "StructParent"].map(name));
/** Tags that a bookmark or an action names beside its page. */
const TAG_TARGETS = new Set(["SE", "SD"].map(name));

/** All pages of a file, also those that were taken out before or belong to an older state of it. */
export const allPages = perSource((source: Source, pages: readonly SourcePage[]) => {
  const all = new Set<PDFObject>(pages.map((page) => page.ref));
  for (const [ref, kind] of source.roles.frame) if (kind === PAGE) all.add(ref);
  return all;
});
/** Named places of a file. They stand in two lists that know nothing of each other: links use the old one with a name, the new one with a text. */
export const placesOf = (source: Source): { old: [PDFName, PDFObject][]; texts: [PDFString | PDFHexString, PDFObject][] } => ({
  old: source.entries(source.part("Dests")),
  texts: source
    .tree(source.part("Names")?.get(name("Dests")), "Names")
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

/** The same dictionary with other values. `undefined` takes a value away. */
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
  if (found instanceof PDFDict) found = source.get(found.get(D));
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

/** Commands of viewers. They name nothing in the document. The first four go through its pages. */
const COMMANDS: ReadonlySet<PDFObject | undefined> = new Set(
  "FirstPage LastPage NextPage PrevPage GoBack GoForward GoToPage Find Print SaveAs Close Quit FullScreen Presentation"
    .split(" ")
    .map(name),
);
const hasFile = (source: Source, action: PDFDict) => source.get(action.get(F)) !== undefined;
/**
 * Every kind of action in ISO 32000-2, with what it looks up in the document around it. Beside other files it could find something of
 * them there. So an action goes with `links_removed` if its kind is not in this table or if its rule here does not hold. The others
 * keep their own target: references always lead to the copy from the same file, and what stands here says how the rest does.
 */
const RULES: Record<string, (source: Source, action: PDFDict, isLater: boolean) => boolean> = {
  GoTo: () => true, // A page, by a reference, a number or a name. `place` names the page itself.
  GoToR: hasFile, // A page of a file beside this one. Without a file, some viewers take the document.
  // A page of an attached file, whose key or place `findsFile` writes anew. A way that goes on from there could come back here.
  GoToE: (source, action) => {
    const target = source.dict(action.get(T));
    const isDown = source.get(target?.get(name("R"))) === name("C") && !source.get(target?.get(T));
    return hasFile(source, action) || (isDown && (isText(source.get(target?.get(N))) || source.get(target?.get(P)) !== undefined));
  },
  GoToDp: () => false, // A part of a mailing. The result has none.
  Launch: () => true, // A program or a file beside this one.
  Thread: hasFile, // An article of the document. The result has none.
  URI: () => true, // The start of relative links. `wholeAddress` puts it in front.
  Sound: () => true, // Its own sound.
  Movie: () => true, // A video, by a reference or by its title. `ownWords` names the video itself.
  Hide: () => true, // Comments by reference, and fields by name. `namesIn` takes the names from a file without fields.
  Named: (source, action) => COMMANDS.has(source.get(action.get(N))), // `ownWords` names the first and the last page.
  // The form. Only the first file has one.
  SubmitForm: (_source, _action, isLater) => !isLater,
  ResetForm: (_source, _action, isLater) => !isLater,
  ImportData: (_source, _action, isLater) => !isLater,
  SetOCGState: () => true, // The list of layers. `isIdle` takes the layers that are not in it.
  Rendition: () => true, // Its own media, and a comment by reference.
  Trans: () => true, // Its own look.
  GoTo3DView: () => true, // A comment by reference, and a view in it.
  JavaScript: () => true, // Anything. The documentation says that scripts work on the whole result.
  RichMediaExecute: () => true, // A comment by reference, and something in it.
};
const JOINED = new Map(Object.entries(RULES).map(([kind, rule]) => [name(kind), rule]));

/** What an action names and the result does not have. `all`: one of its entries lost everything, so it cannot do its work. */
type Loss = { kind: "none" } | { kind: "all" } | { kind: "some"; rest: PDFDict };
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
  /** Entries that nobody knows stay out: they could name pages by their old position. */
  strict = false;
  /** Attached files of the document with their keys in the result. */
  attached: { key: PDFString | PDFHexString; value: PDFObject }[] = [];
  /** The keys of attached files in the result, by their keys in the file. Actions name them. */
  fileKeys?: ByName<{ key: PDFString | PDFHexString; renamed: boolean }>;
  /** The keys of all attached files that the document lists. */
  allFileKeys?: ByName<true>;
  /** Files that an action names by their key. */
  readonly namedFiles = new Set<PDFString | PDFHexString>();
  /** Attached files on the pages of the result, by their description and by their content. */
  pageFiles: ReadonlySet<PDFObject> = new Set();
  /** Descriptions of attached files that came along so far. */
  readonly brought = new Set<PDFDict>();
  /** Set when the result does not have all pages of the file. */
  partial?: LeaveOut;
  /** Set when the file becomes one with others. */
  joining?: Joining;
  /** Set when the file has tags and the result has none of them. */
  untagged = false;
  lostLinks = 0;
  private readonly copies = new Map<PDFRef, PDFRef>();
  private queue: [ref: PDFRef, quiet: boolean][] = [];
  private readonly anyPage: ReadonlySet<PDFObject>;
  /** Attached files that nothing in the document shows. */
  readonly strayFiles = new Set<string>();
  private readonly once = new Map<PDFObject, PDFObject>();
  private readonly losses = new Map<PDFDict, Loss>();
  /** The layers that viewers can switch. */
  private switched?: ReadonlySet<PDFObject>;
  /** Content has a rule about layers in itself and not in the list of the page. */
  hasRules = false;
  private readonly comments = new Map<PDFRef, readonly (number | undefined)[]>();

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
  /** Another file comes first, so this one brings nothing that a document has only once. */
  get isLater() {
    return this.joining !== undefined && this.joining.document > 0;
  }
  /** The pages of the file that the result has. */
  pages(): PDFRef[] {
    return [...this.kept.keys()];
  }
  /** Something in the result refers to the object. */
  has(value: PDFObject) {
    return value instanceof PDFRef && this.copies.has(value);
  }
  /** The same dictionary can have a role in two tables. What the result writes anew gets it in both, or its entries would be unknown. */
  give(dict: PDFDict, ...roles: readonly string[]) {
    for (const role of roles) {
      this.source.roles.give(dict, role);
      this.partial?.grammar.roles.give(dict, role);
    }
  }
  /** Copies everything that was referred to so far. */
  async drain(pace: Pace) {
    for (let next = this.queue.pop(); next; next = this.queue.pop()) {
      const [ref, quiet] = next;
      const value = this.source.get(ref);
      this.quiet = quiet;
      if (value) {
        await this.partial?.resources.enter(value, pace);
        this.out.assign(this.copies.get(ref)!, this.copyOf(value));
      }
      this.quiet = false;
      if (pace.due) await pace.pause();
    }
  }

  /**
   * The copy of a value that a part of the result asks for. If the result does not have something in it, a notice names `entry`. So
   * whoever writes a part anew cannot lose anything without a word.
   */
  copy(value: PDFObject, entry: string): PDFObject {
    if (this.hasGap(value)) this.lostEntries.add(entry);
    return this.copyOf(value);
  }
  /** Something in the value is in the file, but not in the result. An attached file has a notice of its own. */
  private hasGap(value: PDFObject, seen = new Set<PDFObject>()): boolean {
    if (!this.partial) return false;
    const found = this.source.get(value);
    if (found === undefined || (value instanceof PDFRef && this.attachments.stray.has(value))) return false;
    if (!(found instanceof PDFArray)) return this.isGone(value);
    if (seen.has(found)) return false;
    seen.add(found);
    return this.source.array(this.partial.shorter.get(found) ?? found).some((item) => this.hasGap(item, seen));
  }
  private copyOf(value: PDFObject): PDFObject {
    if (value instanceof PDFRef) {
      const copy = this.reference(value);
      this.source.grow(copy.sizeInBytes());
      return copy;
    }
    if (value instanceof PDFDict) {
      if (this.partial?.isGone(value)) return PDFNull;
      if (!this.isFrame(value)) return this.dropsFile(value) ? PDFNull : this.dictionary(value);
      if (!this.quiet) this.lostEntries.add("Private");
      return PDFNull;
    }
    if (value instanceof PDFRawStream) {
      if (this.source.roles.has(value.dict, "xobject", "pattern")) this.source.checkBox(value.dict.get(BBOX));
      return PDFRawStream.of(this.dictionary(value.dict), value.contents);
    }
    if (value instanceof PDFArray) return this.listOf(this.source.itemsToCopy(this.partial?.shorter.get(value) ?? value));
    // Every other kind of value stands in the result as it is, and can be as long as a text. A number keeps all its digits.
    this.source.grow(value.sizeInBytes());
    return value;
  }
  /**
   * An item of a list that the result writes anew, or null when it is of another kind than the list is for. Such an object could
   * belong to a page that is left out, so `entry` names the loss.
   */
  item(value: PDFObject, role: string, entry: string): PDFObject {
    if (!this.partial || this.partial.grammar.fits(value, role)) return value;
    this.lostEntries.add(entry);
    return PDFNull;
  }
  /** The object belongs to something that is not in the result. */
  isGone(value: PDFObject): boolean {
    return this.lacksPage(value) || (value instanceof PDFRef && this.attachments.stray.has(value)) || this.partial?.isGone(value) === true;
  }
  /** Nothing of the value gets a place in the result, or there is none in the file. */
  lacks(value: PDFObject): boolean {
    const found = this.source.get(value);
    if (found === undefined) return true;
    if (value instanceof PDFRef) return this.leadsNowhere(value);
    return value instanceof PDFDict && (this.isGone(value) || this.isFrame(value) || this.isLostFile(value));
  }
  private reportStray(ref: PDFRef) {
    const file = this.attachments.stray.get(ref);
    if (file !== undefined) this.strayFiles.add(file);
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
    return true;
  }
  private isFrame(value: PDFDict) {
    const kind = this.source.roles.parts.get(value);
    return kind !== undefined && FRAME.has(kind);
  }
  /** A value that many pages take from the level above them. A long one is written once. */
  inherited(value: PDFObject, entry: string): PDFObject {
    if (!(value instanceof PDFDict) && !(value instanceof PDFArray && value.size() > 4)) return this.copy(value, entry);
    const copy = this.once.get(value) ?? this.out.register(this.copy(value, entry));
    this.once.set(value, copy);
    return copy;
  }
  /** The same for the items of a list. */
  list(values: readonly PDFObject[], entry: string, withoutGaps = false): PDFArray {
    if (values.some((value) => this.hasGap(value))) this.lostEntries.add(entry);
    return this.listOf(values, withoutGaps);
  }
  private listOf(values: readonly PDFObject[], withoutGaps = false): PDFArray {
    const out = PDFArray.withContext(this.out);
    for (const value of values) {
      const copy = this.copyOf(value);
      if (!withoutGaps || copy !== PDFNull) out.push(copy);
    }
    return out;
  }
  /** Only the role of an object gives its keys a meaning. In data and in lists with chosen names, all of them stay. */
  dictionary(original: PDFDict, skip?: ReadonlySet<PDFName>): PDFDict {
    const { roles } = this.source;
    const [acts, hasPlace] = [roles.has(original, "action"), roles.has(original, "annotation", "bookmark")];
    const drawn = !roles.has(original, "annotation", "action") && roles.has(original, ...DRAWN);
    const from = this.replaced.get(original) ?? original;
    const out = PDFDict.withContext(this.out);
    this.source.spend(20);
    const goTo = acts && this.source.get(from.get(S)) === name("GoTo");
    if (this.source.hasFile(original)) {
      this.files.set(out, original);
      this.brought.add(original);
    }
    const quiet = this.quiet;
    const { partial } = this;
    const isPlace = partial?.grammar.roles.has(original, "place");
    for (const [key, value] of this.source.entriesToCopy(from)) {
      if (skip?.has(key) || (this.untagged && this.isForTags(original, key, value))) continue;
      this.source.grow(key.asString().length);
      if (partial && (key === RESOURCES || key === DR) && partial.grammar.roles.leads(original, key, "resources")) {
        const list = key === RESOURCES && partial.resources.lists.get(original);
        if (list) out.set(key, list);
        // Nobody compared this list with what the pages of the result use, so it could bring along what only others show.
        const isOpen = !list && !partial.resources.settled.has(original) && this.source.dict(value) !== undefined;
        if (isOpen) this.lostEntries.add(partial.grammar.nameOf(original, key));
        if (list || isOpen) continue;
      }
      // Without the other page, this one would look different.
      if (drawn && value instanceof PDFRef && this.source.roles.frame.has(value))
        throw this.source.damaged("A page uses a part of the document in its content.");
      this.quiet = roles.leadsAway(original, key);
      let current = value;
      const leads = (hasPlace && key === DEST) || (goTo && key === D);
      // The place of a link or a name was looked at before, with its page.
      if (partial && !leads && !(isPlace && key === D)) {
        const fit = partial.grammar.check(original, key, value);
        if (fit === "unknown" || (fit === "less" && !this.leadsBack(original, key)))
          this.lostEntries.add(partial.grammar.nameOf(original, key));
        if (fit === "unknown") continue;
      }
      if (leads) {
        const place = this.place(value);
        if (!place) {
          this.lostLinks++;
          continue;
        }
        current = place;
      } else if (roles.leads(original, key, "action")) {
        if (key === NEXT && this.source.get(value) instanceof PDFArray) {
          const list = this.source.array(value).flatMap((item) => this.action(item) ?? []);
          if (list.length > 0) out.set(key, this.listOf(list));
          continue;
        }
        const action = this.action(value);
        if (!action) continue;
        current = action;
      }
      const kids = key === KIDS && roles.leadsOn(original, KIDS) && this.source.get(current) instanceof PDFArray;
      const copy = kids ? this.listOf(this.source.array(current), true) : this.copyOf(current);
      if (copy !== PDFNull) out.set(key, copy);
    }
    this.quiet = quiet;
    return out;
  }
  /** The entry only leads into the tags. The notice about them says that it is gone. */
  private isForTags(dict: PDFDict, key: PDFName, value: PDFObject) {
    const { roles } = this.source;
    if (TAG_NUMBERS.has(key)) return roles.has(dict, "page", "annotation", "xobject");
    return TAG_TARGETS.has(key) && roles.has(dict, "bookmark", "action") && this.hasGap(value);
  }
  /**
   * The entry leads back, or to other parts of what holds it. It gets shorter with the pages, and nothing on a page is lost. The
   * window of a comment is different: what it names there is the comment that it shows.
   */
  private leadsBack(dict: PDFDict, key: PDFName) {
    const { roles } = this.partial!.grammar;
    if (!roles.has(dict, "annotation")) return false;
    return key === P || key === KIDS || (key === PARENT && this.source.get(dict.get(name("Subtype"))) !== name("Popup"));
  }
  private reference(ref: PDFRef): PDFObject {
    const place = this.frame.get(ref);
    if (this.leadsNowhere(ref)) {
      this.reportStray(ref);
      const target = this.source.peekValue(ref);
      const old = this.source.roles.past.has(ref) || this.lacksPage(ref);
      if (!this.quiet && (old || (!place && target instanceof PDFDict && this.isFrame(target)))) this.lostEntries.add("Private");
      if (place && !this.hasPlace(place) && !this.isGone(ref)) this.lostEntries.add(place.part);
      return PDFNull;
    }
    const known = this.copies.get(ref);
    if (known) return known;
    if (place) return this.target(place.part);
    if (this.source.roles.frame.get(ref) === CATALOG) return this.target("Catalog");
    if (!this.source.get(ref)) return PDFNull;
    // An object takes much longer to write than a value.
    this.source.spend(50);
    const copy = this.out.nextRef();
    this.copies.set(ref, copy);
    this.queue.push([ref, this.quiet]);
    return copy;
  }
  /** The result has this part of the frame as well. */
  private hasPlace({ part, whole }: FramePart) {
    return whole && decisionOf(part, this) !== "gone";
  }
  /** The object is in the file but gets no place in the result. */
  private leadsNowhere(ref: PDFRef): boolean {
    if (this.isGone(ref)) return true;
    if (this.copies.has(ref)) return false;
    const place = this.frame.get(ref);
    if (place) return !this.hasPlace(place);
    if (this.source.roles.frame.get(ref) === CATALOG) return false;
    const target = this.source.get(ref);
    return target instanceof PDFDict && (this.isFrame(target) || this.dropsFile(target));
  }

  /** The target of a link as the result needs it, or undefined when the result does not have its page. */
  place(value: PDFObject): PDFObject | undefined {
    const { found, named } = resolve(this.source, value);
    // It leads nowhere and may stay, unless it is an object of another kind. Together with other files it could lead into one of them.
    const idle = !this.joining && (!this.partial || this.partial.grammar.isPlain(value)) ? value : undefined;
    if (!(found instanceof PDFArray) || found.size() === 0) return idle;
    const page = firstOf(this.source, this.all, found.get(0));
    // A number behind the last page leads nowhere, in the file as in the result.
    if (!page) return idle;
    if (page instanceof PDFRef && this.lacksPage(page)) return undefined;
    if (this.partial && !this.isWholePlace(found, page)) return undefined;
    // Two files can have the same name for different places.
    if (page === found.get(0) ? !(named && this.joining) : named && !this.joining) return value;
    const direct = PDFArray.withContext(this.out);
    // The page, the kind of view and up to four numbers. Beside other files, anything else in the list stays as well.
    const size = this.joining ? found.size() : Math.min(6, found.size());
    for (let index = 0; index < size; index++) direct.push(index === 0 ? page : found.get(index));
    // Some places stand in a dictionary, which can say more than the view.
    const holder = this.source.dict(value);
    if (!holder) return direct;
    const place = altered(this.source, holder, [[D, direct]]);
    this.give(place, "place");
    return place;
  }
  /** The view names a page of the result, and nothing else that would come along. */
  private isWholePlace(view: PDFArray, page: PDFObject) {
    const { grammar } = this.partial!;
    const known = !this.isGone(page) && this.anyPage.has(page);
    return (
      known &&
      this.source
        .array(view)
        .slice(1)
        .every((item) => grammar.isPlain(item))
    );
  }
  /** Lets a jump into an attached file find that file in the result. False when the result does not have it. */
  private findsFile(action: PDFDict): boolean {
    const target = this.source.dict(action.get(T));
    const isOutside = this.joining ? hasFile(this.source, action) : action.has(F);
    if (isOutside || !target || this.source.get(target.get(name("R"))) !== name("C")) return true;
    if (this.replaced.has(target)) return true;
    const key = this.source.get(target.get(N));
    if (isText(key)) {
      const next = this.fileKeys?.get(key);
      if (!next && (this.joining || this.allFileKeys?.get(key))) return false;
      if (next) this.namedFiles.add(next.key);
      if (next?.renamed) this.replaced.set(target, altered(this.source, target, [[N, next.key]]));
      return true;
    }
    // The file lies on a page, which the action names by its position or by a named place.
    const place = this.source.get(target.get(P));
    if (!place) return true;
    const page = pageOf(this.source, this.all, place);
    const position = page && this.kept.get(page);
    if (position === undefined) return false;
    const changes: [PDFName, PDFObject][] = [[P, PDFNumber.of(position + (this.joining?.before ?? 0))]];
    // The comment with the file can be a number as well. The result has no empty places among the comments of a page.
    const number = this.source.number(target.get(A));
    if (number !== undefined) {
      const places = this.commentPlaces(page!);
      const next = places[number];
      if (next === undefined && number < places.length) return false;
      if (next !== undefined) changes.push([A, PDFNumber.of(next)]);
    }
    this.replaced.set(target, altered(this.source, target, changes));
    return true;
  }
  /** The place in the result of each comment of a page. Undefined for one that the result does not have. */
  private commentPlaces(page: PDFRef): readonly (number | undefined)[] {
    const known = this.comments.get(page);
    if (known) return known;
    const items = this.source.items(this.source.dict(page)!, ANNOTS);
    this.source.spend(items.length);
    let next = 0;
    const isComment = (value: PDFObject) => !this.lacks(value) && (!this.partial || this.partial.grammar.fits(value, "annotation"));
    const places = items.map((value) => (isComment(value) ? next++ : undefined));
    this.comments.set(page, places);
    return places;
  }
  /**
   * An action as the result needs it, or undefined when it has nothing left to act on. An action that lost its target but
   * starts another one stays as an empty link of that chain. The caller knows that an action belongs here.
   */
  action(value: PDFObject): PDFObject | undefined {
    const action = this.source.get(value);
    if (!(action instanceof PDFDict)) return value;
    const loss = this.loss(action);
    if (loss.kind === "none") {
      const own = this.ownWords(action);
      if (own) this.replaced.set(action, altered(this.source, action, own));
      return value;
    }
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
    this.give(link, "action");
    return link;
  }
  /** What an action says only together with its own file, said so that it is the same beside other files. */
  private ownWords(action: PDFDict): [PDFName, PDFObject | undefined][] | undefined {
    if (!this.joining) return undefined;
    const address = this.wholeAddress(action);
    if (address) return [[URI, address]];
    const title = this.source.get(action.get(S)) === name("Movie") ? this.source.get(action.get(T)) : undefined;
    const video = isText(title) && !this.source.get(action.get(VIDEO)) && this.partial?.video(title);
    if (video)
      return [
        [T, undefined],
        [VIDEO, video],
      ];
    if (this.source.get(action.get(S)) !== name("Named")) return undefined;
    const goal = this.source.get(action.get(N));
    const page = goal === name("FirstPage") ? this.all[0] : goal === name("LastPage") ? this.all.at(-1) : undefined;
    if (!page) return undefined;
    // Without numbers, viewers keep the zoom.
    const view = PDFArray.withContext(this.out);
    for (const item of [page.ref, name("XYZ"), PDFNull, PDFNull, PDFNull]) view.push(item);
    return [
      [S, name("GoTo")],
      [N, undefined],
      [D, view],
    ];
  }
  /** The address of a relative link, whose start stands once in its file. */
  private wholeAddress(action: PDFDict): PDFHexString | undefined {
    if (this.source.get(action.get(S)) !== URI) return undefined;
    const start = this.source.text(this.source.dict(this.source.catalog.get(URI))?.get(name("Base")));
    const link = this.source.text(action.get(URI));
    if (start === undefined || link === undefined || WHOLE.test(link)) return undefined;
    try {
      return PDFHexString.fromBytes(new TextEncoder().encode(new URL(link, start).href));
    } catch {
      // The start is no address. The link says the same as before.
      return undefined;
    }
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
    if (this.joining && !(kind instanceof PDFName && JOINED.get(kind)?.(source, action, this.isLater))) return EVERYTHING;
    if (!(kind instanceof PDFName)) return NOTHING;
    if (kind === name("GoToE")) return this.findsFile(action) ? NOTHING : EVERYTHING;
    if (kind === name("Thread")) return this.partial && !action.has(F) ? EVERYTHING : NOTHING;
    const place = kind === name("GoTo") ? action.get(D) : undefined;
    if (place) return this.place(place) ? NOTHING : EVERYTHING;
    const changes: [PDFName, PDFObject | undefined][] = [];
    let all = false;
    for (const [key, value] of source.entries(action)) {
      if (key === S || key === NEXT) continue;
      const count = { lost: 0, left: 0 };
      const isIdle = this.joining && key === name("State") ? (item: PDFRef) => !this.layers().has(item) : undefined;
      const rest = this.remaining(value, { text: this.namesIn(kind, key), layer: isIdle }, count);
      if (count.lost === 0) continue;
      changes.push([key, rest]);
      if (count.left === 0) all = true;
    }
    if (changes.length === 0) return NOTHING;
    // A script works without its target, and some actions name the fields that they spare.
    const spares = this.partial && action.has(FIELDS) && ((source.number(action.get(name("Flags"))) ?? 0) & 1) === 1;
    if (all && !spares && !action.has(name("JS"))) return EVERYTHING;
    return { kind: "some", rest: altered(source, action, changes) };
  }
  /**
   * Viewers switch only layers in the list of the document, and only if it has a view as well. In the result, another file can bring
   * both, and any other layer would then listen to an action that did nothing before. Some viewers switch nothing if anything else
   * stands in the list.
   */
  layers(): ReadonlySet<PDFObject> {
    const { source } = this;
    const all = source.dict(source.catalog.get(name("OCProperties")));
    const listed = this.switched ? [] : source.array(all?.get(name("OCGs")));
    this.switched ??= new Set(source.dict(all?.get(D)) && listed.every((layer) => source.dict(layer)) ? listed : []);
    return this.switched;
  }
  /** Tells whether a text in this entry of an action names something that is gone. Undefined when texts there are no names. */
  private namesIn(kind: PDFName, key: PDFName): ((text: PDFString | PDFHexString) => boolean) | undefined {
    if (key !== FIELDS && key !== T) return undefined;
    const { partial } = this;
    if (!partial) return () => false;
    // Another file could have a video with a title that leads nowhere in this one.
    if (kind === name("Movie")) return (text) => (this.joining ? !partial.video(text) : partial.lostVideo(this.source.shown(text)));
    // The file has no fields, and its text could now name a field of another file.
    return (text) => this.isLater || partial.lostField(this.source.shown(text));
  }
  /**
   * A value of an action without what the result does not have. `isLost.text` is set when texts in it are names, for example of fields,
   * and `isLost.layer` when references in it lead to layers.
   */
  private remaining(
    value: PDFObject,
    isLost: { text?: (text: PDFString | PDFHexString) => boolean; layer?: (value: PDFRef) => boolean },
    count: { lost: number; left: number },
    depth = 0,
  ): PDFObject | undefined {
    const found = this.source.get(value);
    if (value instanceof PDFRef && (this.leadsNowhere(value) || (isLost.layer && !(found instanceof PDFArray) && isLost.layer(value)))) {
      count.lost++;
      return undefined;
    }
    if (found instanceof PDFArray && depth < 8) {
      const before = count.lost;
      const items = this.source.array(found).flatMap((item) => this.remaining(item, isLost, count, depth + 1) ?? []);
      if (count.lost === before) return value;
      const list = PDFArray.withContext(this.out);
      for (const item of items) list.push(item);
      return list;
    }
    if (isLost.text && isText(found)) {
      if (isLost.text(found)) {
        count.lost++;
        return undefined;
      }
      count.left++;
    } else if (found instanceof PDFDict && !(value instanceof PDFRef) && depth < 8) {
      for (const [, item] of this.source.entries(found)) this.remaining(item, {}, count, depth + 1);
    } else if (value instanceof PDFRef && found) count.left++;
    return value;
  }
}
