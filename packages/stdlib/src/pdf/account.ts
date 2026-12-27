import { PDFArray, type PDFContext, PDFDict, PDFName, PDFNull, PDFNumber, type PDFObject, PDFRawStream, PDFRef } from "@cantoo/pdf-lib";
import type { PdfAppendNotice } from "./contracts";
import { ByName, isText, type Key, name, type Pace, partsOf, Refusal, type Source, type SourcePage } from "./source";

/**
 * Nothing may disappear without a word when files come together. The code that leaves something out or changes it says so
 * here, at that place, and names the notice for it. `checkAccount` then compares each file with the result. It knows nothing
 * of how the result was made. A difference that nobody named ends the call.
 */

/** Differences without a notice. For a person who reads the result, nothing is gone. */
const SILENT = {
  empty: "There was nothing in it.",
  back: "It leads back to what holds it, and the page there is not part of the file.",
  written: "The result says the same in its own way, for example the number of pages.",
  same: "The first file says the same, or the file itself says it twice.",
  address: "The start of relative links stands in each link now.",
  renamed: "Another file has an attached file with this key. Links name the new key.",
  moved: "The page has another number now.",
  signing: "It asks programs to only add to the file, so that signatures stay valid. The result is a new file.",
  numbers: "A number for tags that the file does not have.",
};
type Silent = `=${keyof typeof SILENT}`;
type Code = "tags_removed" | "links_removed" | "bookmarks_removed" | "destinations_removed" | "attachments_removed";
/** Why something is not in the result: a notice, or one of the reasons above. */
export type Why = Silent | Code | "metadata_removed" | "xfa_removed" | `document_entry_removed ${string}`;

/** Entries whose loss has a notice of its own. */
const OWN_CODES = new Map<string, "tags_removed" | "metadata_removed" | "xfa_removed">([
  ["StructTreeRoot", "tags_removed"],
  ["Metadata", "metadata_removed"],
  ["AcroForm.XFA", "xfa_removed"],
]);
export const whyOf = (entry: string): Why => OWN_CODES.get(entry) ?? `document_entry_removed ${entry}`;
/** The notice that a setting or another part of a document is gone. */
export const removed = (document: number, entry: string): PdfAppendNotice => {
  const code = OWN_CODES.get(entry);
  return code ? { code, document } : { code: "document_entry_removed", document, entry };
};

/** What the code for one file left out or changed. */
export class Account {
  /** Fields that the form lists although another field brings them along. */
  readonly elsewhere = new Set<PDFObject>();
  private readonly entries = new Map<PDFObject, Map<PDFName, Why>>();
  private readonly values = new Map<PDFObject, Why>();
  /** This entry is not in the result as it was. */
  entry(dict: PDFDict, key: PDFName, why: Why) {
    const known = this.entries.get(dict);
    if (known) known.set(key, why);
    else this.entries.set(dict, new Map([[key, why]]));
  }
  /** This object is not in the result. A notice at one place counts more than none at another. */
  value(value: PDFObject, why: Why) {
    if (!why.startsWith("=") || !this.values.has(value)) this.values.set(value, why);
  }
  ofEntry(dict: PDFDict, key: PDFName) {
    return this.entries.get(dict)?.get(key);
  }
  ofValue(value: PDFObject) {
    return this.values.get(value);
  }
}

const [D, S, SD, FIRST, NEXT, COUNT] = [name("D"), name("S"), name("SD"), name("First"), name("Next"), name("Count")];
const [DEST, OCGS, NAMES, KIDS] = [name("Dest"), name("OCGs"), name("Names"), name("Kids")];
const [ON, OFF, FIELDS] = [name("ON"), name("OFF"), name("Fields")];
const keys = (text: string): ReadonlySet<PDFName> => new Set(text.split(" ").map(name));
/** What the lists of a document say about their own order. The result writes it anew. */
const ORDER = {
  tree: keys("Type Parent Kids Count Resources MediaBox CropBox Rotate"),
  page: keys("Type Parent Rotate"),
  outlines: keys("Type First Last Count"),
  bookmark: keys("Parent Prev Next First Last Count"),
  names: keys("Kids Names Limits"),
  numbers: keys("Kids Nums Limits"),
  label: keys("Type S P St"),
  form: keys("Fields"),
  trailer: keys("Size Prev Root Info Encrypt ID XRefStm Type W Index Length Filter DecodeParms DocChecksum"),
};
/** Lists of the view of layers to which each file adds its part. */
const VIEW_LISTS = keys("Order AS RBGroups Locked");
/** How the view switches layers. The state of each layer is compared instead. */
const SWITCHES = keys("ON OFF BaseState");

type Places = { old: ByName<PDFObject>; texts: ByName<PDFObject> };
type Get = (value: PDFObject | undefined) => PDFObject | undefined;
/** `wrong`: entries with a value that no label can have. */
type Label = { style?: PDFObject; prefix?: PDFObject; number: number; wrong: readonly string[] };

/** What the comparison needs to know about one file. */
export type Side = {
  source: Source;
  pages: readonly SourcePage[];
  account: Account;
  /** The keys of the attached files in the result, in the order of the list in the file. */
  attached: readonly { key: Key }[];
  /** The page of the result for a page of the file. */
  pageFor(page: PDFObject): PDFRef | undefined;
  /** The page of a tag, for a target that names a tag. */
  pageOfTag(tag: PDFObject): PDFObject | undefined;
};
export type Whole = { out: PDFContext; catalog: PDFDict; pages: readonly { document: number; index: number; ref: PDFRef }[] };

/** The state of each layer, as the default view of a file sets it. */
const switched = (view: PDFDict | undefined, get: Get) => {
  const list = (key: PDFName) => new Set(partsOf(get(view?.get(key))));
  const [on, off, base] = [list(ON), list(OFF), get(view?.get(name("BaseState")))];
  return (layer: PDFObject) => (off.has(layer) ? "OFF" : on.has(layer) || !base ? "ON" : base === OFF ? "OFF" : "ON");
};
const [TYPE, GROUP, MEMBERSHIP] = [name("Type"), name("OCG"), name("OCMD")];
/** Levels of an expression that some viewers follow. */
const DEEPEST = 50;
/**
 * Whether viewers show what belongs to a layer. A membership (`OCMD`) names several layers and says which of them must be on
 * or off. Viewers differ when the list of the document does not have a layer that a membership names. This follows those
 * that hide such content, because the others show it in any case.
 */
class Visibility {
  private readonly isOn: ((layer: PDFObject) => boolean) | undefined;
  private readonly listed: ReadonlySet<PDFObject>;
  /** Thousands of memberships can share one list of layers. */
  private readonly counted = new Map<PDFArray, { on: number; off: number }>();
  private readonly known = new Map<PDFArray, boolean>();
  constructor(
    properties: PDFDict | undefined,
    private readonly get: Get,
  ) {
    const [view, list] = [get(properties?.get(D)), get(properties?.get(OCGS))];
    this.listed = new Set(partsOf(list));
    if (!(view instanceof PDFDict) || !(list instanceof PDFArray)) return;
    const state = switched(view, get);
    // A layer in the list can itself say that it is off on the screen or on paper. Some viewers follow it.
    const inside = (value: PDFObject | undefined, key: string) => {
      const dict = get(value);
      return dict instanceof PDFDict ? dict.get(name(key)) : undefined;
    };
    const isFor = (layer: PDFObject, use: string) => get(inside(inside(inside(layer, "Usage"), use), `${use}State`)) !== OFF;
    this.isOn = (layer) => state(layer) === "ON" && isFor(layer, "View") && isFor(layer, "Print");
  }
  /** `undefined` if the value is no layer. */
  shows(layer: PDFObject): boolean | undefined {
    const dict = this.get(layer);
    const type = dict instanceof PDFDict ? this.get(dict.get(TYPE)) : undefined;
    if (!(dict instanceof PDFDict) || (type !== GROUP && type !== MEMBERSHIP)) return undefined;
    if (!this.isOn) return true;
    if (type === GROUP) return !this.listed.has(layer) || this.isOn(layer);
    const rule = this.get(dict.get(name("VE")));
    if (rule instanceof PDFArray) return this.follows(rule);
    const layers = this.get(dict.get(OCGS));
    if (!layers) return true;
    const { on, off } = layers instanceof PDFArray ? this.count(layers) : this.sum([dict.get(OCGS)!]);
    const policy = this.get(dict.get(name("P")));
    if (policy === name("AllOn")) return off === 0;
    if (policy === name("AnyOff")) return off > 0;
    return policy === name("AllOff") ? on === 0 : on > 0;
  }
  private sum(layers: readonly PDFObject[]) {
    const known = layers.filter((layer) => this.listed.has(layer));
    const on = known.filter((layer) => this.isOn?.(layer)).length;
    return { on, off: known.length - on };
  }
  private count(layers: PDFArray) {
    const count = this.counted.get(layers) ?? this.sum(layers.asArray());
    this.counted.set(layers, count);
    return count;
  }
  /** An expression such as `[/And layer [/Not layer]]`. */
  private follows(rule: PDFArray, depth = 0): boolean {
    const known = this.known.get(rule);
    if (known !== undefined || depth > DEEPEST) return known ?? true;
    this.known.set(rule, true);
    const [operator, ...parts] = rule.asArray();
    const holds = (part: PDFObject) => {
      const found = this.get(part);
      return found instanceof PDFArray ? this.follows(found, depth + 1) : !this.listed.has(part) || this.isOn?.(part) === true;
    };
    const word = this.get(operator);
    const result = word === name("Not") ? !parts.every(holds) : word === name("Or") ? parts.some(holds) : parts.every(holds);
    this.known.set(rule, result);
    return result;
  }
}

const STYLES = new Set<PDFObject | undefined>([undefined, ...["D", "R", "r", "A", "a"].map(name)]);
/** The label of each page, read page by page as viewers do. `pairs`: positions of pages and what starts there. */
const readLabels = (pairs: readonly (readonly [PDFObject, PDFObject | undefined])[], count: number, get: Get): Label[] => {
  const starts = new Map(pairs.map(([key, value]) => [key instanceof PDFNumber ? key.asNumber() : -1, get(value)]));
  let label: Label = pairs.length > 0 ? { number: 0, wrong: [] } : { style: D, number: 0, wrong: [] };
  return Array.from({ length: count }, (_, page) => {
    label = { ...label, number: label.number + 1 };
    if (!starts.has(page)) return label;
    const found = starts.get(page);
    const [style, prefix, start] = [S, name("P"), name("St")].map((key) => (found instanceof PDFDict ? get(found.get(key)) : undefined));
    const number = start === undefined ? 1 : start instanceof PDFNumber ? start.asNumber() : 0;
    const right = Number.isInteger(number) && number >= 1 && number < 2 ** 31;
    label = {
      style: STYLES.has(style) ? style : undefined,
      prefix,
      number: right ? number : 1,
      wrong: [
        ...(found && !(found instanceof PDFDict) ? ["PageLabels.Nums"] : []),
        ...(right ? [] : ["PageLabels.St"]),
        ...(STYLES.has(style) ? [] : ["PageLabels.S"]),
      ],
    };
    return label;
  });
};
/** The library has classes of its own for pages and catalogs, but only the kind of the value counts. */
const kindOf = (value: PDFObject) =>
  value instanceof PDFDict ? PDFDict : value instanceof PDFArray ? PDFArray : value instanceof PDFRawStream ? PDFRawStream : undefined;
/** The copy takes over names, numbers and texts as they are, and most values of a file are of these kinds. */
const isSame = (before: PDFObject | undefined, after: PDFObject | undefined) =>
  before === after && (before instanceof PDFNumber || before instanceof PDFName || isText(before));
type Pairs = Map<PDFObject, Set<PDFObject>>;
/** True the first time for these two. Thousands of places can name one object, and it can lead back to itself. */
const isNew = (pairs: Pairs, before: PDFObject, after: PDFObject) => {
  const known = pairs.get(before) ?? new Set();
  pairs.set(before, known);
  return known.size !== known.add(after).size;
};
const chain = (level: PDFDict | undefined, get: Get) => {
  const items: PDFDict[] = [];
  for (let item = get(level?.get(FIRST)); item instanceof PDFDict; item = get(item.get(NEXT))) items.push(item);
  return items;
};

/** Finds the result of one file after the other. Lists that all files share are gone through from the first item to the last. */
class Result {
  readonly cursor = new Map<string, number>();
  readonly names: PDFDict | undefined;
  readonly places: Places;
  readonly files = new Map<string, PDFObject>();
  readonly bookmarks: readonly PDFDict[];
  readonly labels: readonly Label[] | undefined;
  readonly layers: Visibility;
  /** The result has pages of several files. */
  readonly several: boolean;
  constructor(
    readonly whole: Whole,
    private readonly source: Source,
  ) {
    const { catalog } = whole;
    const part = (key: string) => this.dict(catalog.get(name(key)));
    this.names = part("Names");
    this.places = { old: new ByName(source), texts: new ByName(source) };
    for (const [key, value] of part("Dests")?.entries() ?? []) this.places.old.add(key, value);
    for (const [key, value] of this.pairs("Dests")) this.places.texts.add(key, value);
    for (const [key, value] of this.pairs("EmbeddedFiles")) this.files.set(source.bytes(key), value);
    this.bookmarks = chain(part("Outlines"), this.get);
    const [labels, ranges] = [part("PageLabels"), this.list(part("PageLabels")?.get(name("Nums")))];
    const pairs = ranges.flatMap((key, at) => (at % 2 === 0 ? [[key, ranges[at + 1]] as const] : []));
    this.labels = labels && readLabels(pairs, whole.pages.length, this.get);
    this.layers = new Visibility(part("OCProperties"), this.get);
    this.several = whole.pages.some(({ document }) => document > 0);
  }
  readonly get: Get = (value) => {
    const found = value instanceof PDFRef ? this.whole.out.lookup(value) : value;
    return found === PDFNull ? undefined : found;
  };
  dict(value: PDFObject | undefined) {
    const found = this.get(value);
    return found instanceof PDFDict ? found : undefined;
  }
  list(value: PDFObject | undefined): PDFObject[] {
    const found = this.get(value);
    return found instanceof PDFArray ? found.asArray() : [];
  }
  private pairs(tree: string): [Key, PDFObject][] {
    const items = this.list(this.dict(this.names?.get(name(tree)))?.get(NAMES));
    return items.flatMap((key, at): [Key, PDFObject][] => (at % 2 === 0 && isText(key) ? [[key, items[at + 1]!]] : []));
  }
}

/** Compares one file with the result. */
class Comparison {
  private readonly open: [before: PDFObject, after: PDFObject][] = [];
  private readonly seen: Pairs = new Map();
  /** What links and bookmarks lead to. It is compared in another way, because it can give a page by its number. */
  private readonly targets: Pairs = new Map();
  private readonly notices: ReadonlySet<string>;
  /** Parts of the document that are compared on their own, wherever something names them. */
  private readonly parts: ReadonlySet<PDFObject | undefined>;
  private readonly places: Places;
  private readonly layersBefore: Visibility;
  private readonly judged: Pairs = new Map();

  constructor(
    private readonly side: Side,
    private readonly document: number,
    private readonly result: Result,
    notices: readonly PdfAppendNotice[],
  ) {
    const { source } = side;
    const { catalog } = source;
    this.notices = new Set(
      notices.flatMap((notice) =>
        notice.document === document ? [notice.code === "document_entry_removed" ? `${notice.code} ${notice.entry}` : notice.code] : [],
      ),
    );
    const names = source.dict(catalog.get(NAMES));
    this.layersBefore = new Visibility(source.dict(catalog.get(name("OCProperties"))), (value) => source.get(value));
    this.parts = new Set([
      catalog,
      ...["Outlines", "Names", "Dests", "PageLabels", "AcroForm", "OCProperties"].map((key) => source.dict(catalog.get(name(key)))),
    ]);
    this.places = { old: new ByName(source), texts: new ByName(source) };
    for (const [key, value] of source.entries(source.dict(catalog.get(name("Dests"))))) this.places.old.add(key, value);
    for (const [key, value] of source.tree(names?.get(name("Dests")), "Names")) if (isText(key)) this.places.texts.add(key, value);
  }

  /** `key` is set when it is an entry of `what`. A large file has millions of entries, so only an error writes out the names. */
  private lost(what: string, key?: PDFName): never {
    const place = key ? `${what}.${this.side.source.nameOf(key)}` : what;
    throw new Refusal(
      "UNSUPPORTED",
      `Something in the file cannot be kept, and no notice can name it: ${place.slice(0, 100)}.`,
      this.document,
    );
  }
  /** A reason counts only if the caller gets its notice. */
  private told(why: Why | undefined, what: string, key?: PDFName) {
    if (!why || !(why.startsWith("=") || this.notices.has(why))) this.lost(what, key);
  }
  /** Entries of a part that the result writes anew. */
  private others(dict: PDFDict | undefined, known: ReadonlySet<PDFName>, part: string) {
    const { source } = this.side;
    for (const [key, value] of source.entries(dict)) {
      const entry = `${part}.${source.nameOf(key)}`;
      if (!known.has(key) && source.get(value)) this.told(whyOf(entry), entry);
    }
  }

  /** One value of the file and what stands in its place. Whatever hangs on them follows later. */
  private value(before: PDFObject | undefined, after: PDFObject | undefined, what: string, key?: PDFName) {
    if (isSame(before, after)) return;
    const { source, account } = this.side;
    const [a, b] = [source.get(before), this.result.get(after)];
    if (!before || !a) {
      if (b) this.lost(what, key);
      return;
    }
    const why = account.ofValue(before) ?? account.ofValue(a);
    if (why) return this.told(why, what, key);
    if (!b) this.lost(what, key);
    if (this.parts.has(a)) return;
    const shown = this.layersBefore.shows(before);
    if (shown !== undefined && isNew(this.judged, before, after!) && this.result.layers.shows(after!) !== shown)
      this.lost("the content of a layer (OCMD)");
    const page = before instanceof PDFRef && this.side.pageFor(before);
    if (page) {
      if (after !== page) this.lost(what, key);
    } else if (kindOf(a)) {
      if (kindOf(a) !== kindOf(b)) this.lost(what, key);
      // Two empty lists are the same, and a small file can bring millions of them.
      if (!(a instanceof PDFArray && b instanceof PDFArray && a.size() + b.size() === 0)) this.open.push([a, b]);
    } else if (a !== b && String(a) !== String(b)) this.lost(what, key);
  }
  /** Gives the place behind the last item that belongs to this list. */
  private items(before: readonly PDFObject[], after: readonly PDFObject[], what: string, from = 0) {
    const { source, account } = this.side;
    let at = from;
    for (const item of before) {
      if (isSame(item, after[at])) {
        at++;
        continue;
      }
      const found = source.get(item);
      const why = found && (account.ofValue(item) ?? account.ofValue(found));
      if (why) this.told(why, what);
      if (found && !why) this.value(item, after[at++], what);
      // Some lists close the gap, and some keep it, because the place in the list means something. An older catalog becomes the new one.
      else if (at < after.length && this.isGap(after[at], why)) at++;
    }
    return at;
  }
  private isGap(after: PDFObject | undefined, why: Why | undefined) {
    const found = this.result.get(after);
    return !found || (why !== undefined && found === this.result.whole.catalog);
  }
  private list(before: readonly PDFObject[], after: readonly PDFObject[], what: string) {
    if (this.items(before, after, what) !== after.length) this.lost(what);
  }
  /** The part of this file in a list of all files. */
  private share(before: readonly PDFObject[], after: readonly PDFObject[], what: string) {
    const { cursor } = this.result;
    cursor.set(what, this.items(before, after, what, cursor.get(what)));
  }
  /** `skip`: entries that are compared elsewhere. */
  private dictionary(before: PDFDict, after: PDFDict, what: string, skip?: ReadonlySet<PDFName>) {
    const { source, account } = this.side;
    const goTo = source.roles.has(before, "action") && source.get(before.get(S)) === name("GoTo");
    const hasPlace = source.roles.has(before, "annotation", "bookmark");
    for (const [key, value] of source.entries(before)) {
      if (skip?.has(key)) continue;
      const why = account.ofEntry(before, key);
      if (why) this.told(why, what, key);
      else if ((goTo && key === D) || (hasPlace && key === DEST)) this.target(value, after.get(key), `${what}.${source.nameOf(key)}`);
      else this.value(value, after.get(key), what, key);
    }
    for (const [key, value] of after.entries())
      if (!skip?.has(key) && !source.get(before.get(key)) && this.result.get(value) && !account.ofEntry(before, key)) this.lost(what, key);
  }

  /** The view that a target stands for, and the dictionary that some targets stand in. */
  private viewOf(value: PDFObject | undefined, get: Get, { old, texts }: Places) {
    let found = get(value);
    const named = isText(found) || found instanceof PDFName;
    if (found instanceof PDFName) found = get(old.get(found) ?? texts.get(found));
    else if (isText(found)) found = get(texts.get(found) ?? old.get(found));
    // Without a page, such a dictionary can still name a tag.
    const inside = found instanceof PDFDict ? (found.get(D) ?? found.get(SD)) : undefined;
    return { named, holder: inside && found instanceof PDFDict ? found : undefined, view: inside ?? found };
  }
  /** A link may name its place in another way than before, but it leads to the same page and view. */
  private target(before: PDFObject, after: PDFObject | undefined, what: string) {
    const { source, account, pages } = this.side;
    const a = this.viewOf(before, (value) => source.get(value), this.places);
    const b = this.viewOf(after, this.result.get, this.result.places);
    if (!a.named && a.holder) {
      if (!b.holder) this.lost(what);
      if (isNew(this.targets, a.holder, b.holder)) this.dictionary(a.holder, b.holder, what, new Set([D]));
    }
    const [want, got] = [source.get(a.view), this.result.get(b.view)];
    if (!(want instanceof PDFArray) || want.size() === 0)
      return a.named || !a.holder ? this.value(before, after, what) : this.value(a.view, b.view, what);
    if (!(got instanceof PDFArray)) this.lost(what);
    if (!isNew(this.targets, want, got)) return;
    const [first, ...rest] = source.array(want);
    const [page, ...view] = got.asArray();
    const number = source.peekValue(first);
    let wanted: PDFObject | undefined = number instanceof PDFNumber ? pages[number.asNumber()]?.ref : first;
    if (wanted && !this.side.pageFor(wanted) && account.ofValue(wanted)) {
      this.told(account.ofValue(wanted), what);
      wanted = this.side.pageOfTag(wanted);
    }
    const kept = wanted && this.side.pageFor(wanted);
    if (!kept) this.value(first, page, what);
    else if (page !== kept) this.lost(what);
    this.list(rest, view, what);
  }

  async run(pace: Pace) {
    const { source, account } = this.side;
    const { catalog, out } = this.result.whole;
    await this.pages(pace);
    for (const [key, value] of source.entries(source.catalog)) {
      const [entry, after] = [source.nameOf(key), catalog.get(key)];
      const why = account.ofEntry(source.catalog, key);
      const [a, b] = [source.dict(value), this.result.dict(after)];
      if (why) this.told(why, entry);
      else if (entry === "Pages") for (const level of source.levels) this.level(level, level === a ? b : undefined);
      else if (entry === "PageLabels") this.pageLabels(value);
      else if (entry === "Outlines") await this.outline(a, b, pace);
      else if (entry === "Names") await this.names(a, b, pace);
      else if (entry === "Dests") for (const [place, target] of source.entries(a)) this.place(a!, place, target, b?.get(place));
      else if (entry === "AF") this.share(source.array(value), this.result.list(after), entry);
      else if (entry === "OCProperties") this.layers(a, b);
      else if (entry === "AcroForm") this.form(a, b);
      else if (entry === "URI" && !b) this.others(a, keys("Base"), entry);
      else if (entry === "OpenAction" && source.get(value) instanceof PDFArray) this.target(value, after, entry);
      else if (entry !== "Type" && entry !== "Version") this.value(value, after, entry);
      await this.follow(pace);
    }
    this.others(source.trailer, ORDER.trailer, "Trailer");
    const info = source.trailer.get(name("Info"));
    if (this.document === 0) this.value(info, out.trailerInfo.Info, "Info");
    else if (source.entries(source.dict(info)).length > 0) this.told("metadata_removed", "Info");
    await this.follow(pace);
    for (const field of account.elsewhere) {
      const found = source.dict(field);
      if (found && !this.seen.has(found) && !(field instanceof PDFRef && this.side.pageFor(field))) this.lost("AcroForm.Fields");
    }
  }
  /** Everything that hangs on the values that were compared so far. */
  private async follow(pace: Pace) {
    const { source } = this.side;
    for (let next = this.open.pop(); next; next = this.open.pop()) {
      if (pace.due) await pace.pause();
      const [a, b] = next;
      if (!isNew(this.seen, a, b)) continue;
      if (a instanceof PDFArray && b instanceof PDFArray) this.list(source.array(a), b.asArray(), "a list");
      else if (a instanceof PDFDict && b instanceof PDFDict) this.dictionary(a, b, source.roles.of(a)[0] ?? "data");
      else if (a instanceof PDFRawStream && b instanceof PDFRawStream) {
        if (a.contents !== b.contents) this.lost("a stream");
        this.dictionary(a.dict, b.dict, source.roles.of(a.dict)[0] ?? "a stream");
      }
    }
  }

  private async pages(pace: Pace) {
    const { source, pages } = this.side;
    const { result } = this;
    const tree = source.tree(source.catalog.get(name("PageLabels")), "Nums");
    const labels = tree.length > 0 || result.labels ? readLabels(tree, pages.length, (value) => source.get(value)) : undefined;
    let next = 0;
    for (const [position, { document, index, ref }] of result.whole.pages.entries()) {
      if (document !== this.document) continue;
      next++;
      const page = pages[index]!;
      const after = result.whole.out.lookup(ref, PDFDict);
      this.dictionary(page.dict, after, "Page", new Set([...ORDER.page, ...page.inherited.keys()]));
      for (const [key, above] of page.inherited) {
        const own = page.dict.get(key);
        if (!ORDER.page.has(key)) this.value(source.get(own) ? own : above, after.get(key), `Page.${source.nameOf(key)}`);
      }
      if (labels) this.label(labels[index]!, result.labels?.[position]);
      await this.follow(pace);
    }
    if (new Set(pages.map(({ ref }) => ref)).size > next) this.lost("Pages");
  }
  /** One wrong value in the result would take the labels of all pages away. */
  private label(before: Label, after: Label | undefined) {
    for (const entry of before.wrong) this.told(whyOf(entry), entry);
    const samePrefix = before.prefix === after?.prefix || String(before.prefix) === String(after?.prefix);
    const same = before.style === after?.style && samePrefix;
    if (!after || after.wrong.length > 0 || !same || (before.style && before.number !== after.number)) this.lost("PageLabels");
  }
  private level(level: PDFDict, top: PDFDict | undefined) {
    const { source } = this.side;
    for (const [key, value] of source.entries(level)) {
      const entry = `Pages.${source.nameOf(key)}`;
      if (ORDER.tree.has(key) || !source.get(value)) continue;
      if (top?.has(key)) this.value(value, top.get(key), entry);
      else this.told(whyOf(entry), entry);
    }
  }
  /** All levels of a list of names or numbers. */
  private nodes(tree: PDFObject | undefined, known: ReadonlySet<PDFName>, part: string) {
    const { source } = this.side;
    const open = [tree];
    const seen = new Set<PDFDict>();
    while (open.length > 0) {
      const node = source.dict(open.pop());
      if (!node || seen.has(node)) continue;
      seen.add(node);
      this.others(node, known, part);
      open.push(...source.array(node.get(KIDS)));
    }
  }
  private pageLabels(tree: PDFObject) {
    this.nodes(tree, ORDER.numbers, "PageLabels");
    for (const [, label] of this.side.source.tree(tree, "Nums")) this.others(this.side.source.dict(label), ORDER.label, "PageLabels");
  }

  private async outline(before: PDFDict | undefined, after: PDFDict | undefined, pace: Pace) {
    const { source, account } = this.side;
    const { result } = this;
    if (this.document === 0 && before && after) this.dictionary(before, after, "Outlines", ORDER.outlines);
    else this.others(before, ORDER.outlines, "Outlines");
    const levels: [before: PDFDict | undefined, after: readonly PDFDict[], top: boolean][] = [[before, result.bookmarks, true]];
    for (let next = levels.pop(); next; next = levels.pop()) {
      const [level, items, top] = next;
      let at = top ? (result.cursor.get("Outlines") ?? 0) : 0;
      for (const item of chain(level, (value) => source.get(value))) {
        const why = account.ofValue(item);
        if (why) {
          this.told(why, "bookmark");
          continue;
        }
        const found = items[at++];
        if (!found) this.lost("bookmark");
        this.dictionary(item, found, "bookmark", ORDER.bookmark);
        const below = chain(found, result.get);
        const [was, is] = [source.number(item.get(COUNT)) ?? 0, result.get(found.get(COUNT))];
        if (below.length > 0 && was > 0 !== (is instanceof PDFNumber && is.asNumber() > 0)) this.lost("bookmark.Count");
        levels.push([item, below, false]);
        await this.follow(pace);
      }
      if (top) result.cursor.set("Outlines", at);
      else if (at !== items.length) this.lost("bookmark");
    }
  }

  private place(list: PDFDict, key: PDFName, value: PDFObject, after: PDFObject | undefined) {
    const why = this.side.account.ofEntry(list, key);
    if (why) this.told(why, "Dests");
    else this.target(value, after, "Dests");
  }
  private async names(before: PDFDict | undefined, after: PDFDict | undefined, pace: Pace) {
    const { source, account, attached } = this.side;
    for (const [key, value] of source.entries(before)) {
      const entry = `Names.${source.nameOf(key)}`;
      const why = account.ofEntry(before!, key);
      if (why) this.told(why, entry);
      else if (entry === "Names.Dests") {
        this.nodes(value, ORDER.names, entry);
        for (const [place, target] of source.tree(value, "Names")) {
          const gone = account.ofValue(place);
          if (gone) this.told(gone, entry);
          else if (isText(place)) this.target(target, this.result.places.texts.get(place), entry);
          await this.follow(pace);
        }
      } else if (entry === "Names.EmbeddedFiles") {
        this.nodes(value, ORDER.names, entry);
        const files = source.tree(value, "Names");
        if (files.length !== attached.length) this.lost(entry);
        for (const [at, [, file]] of files.entries()) this.value(file, this.result.files.get(source.bytes(attached[at]!.key)), entry);
      } else this.value(value, after?.get(key), entry);
    }
  }

  private layers(before: PDFDict | undefined, after: PDFDict | undefined) {
    const { source, account } = this.side;
    const { result } = this;
    if (!before || !after) return before && this.lost("OCProperties");
    const first = !result.cursor.has("OCProperties.OCGs");
    const [from, view] = [source.dict(before.get(D)), result.dict(after.get(D))];
    const [layers, all] = [source.array(before.get(OCGS)), result.list(after.get(OCGS))];
    const start = result.cursor.get("OCProperties.OCGs") ?? 0;
    this.share(layers, all, "OCProperties.OCGs");
    const [was, is] = [switched(from, (value) => source.get(value)), switched(view, result.get)];
    let at = start;
    for (const layer of layers) {
      const found = source.get(layer);
      if (found && !account.ofValue(layer) && !account.ofValue(found) && was(layer) !== is(all[at++]!)) this.lost("OCProperties.D.ON");
    }
    const listed = new Set(layers);
    for (const key of [ON, OFF])
      if (source.array(from?.get(key)).some((layer) => source.get(layer) && !listed.has(layer)) && result.several)
        this.told(whyOf(`OCProperties.D.${source.nameOf(key)}`), "OCProperties.D");
    for (const [key, value] of source.entries(before)) {
      const entry = `OCProperties.${source.nameOf(key)}`;
      if (key === OCGS || key === D) continue;
      if (first) this.value(value, after.get(key), entry);
      else if (!(source.get(value) instanceof PDFArray && source.array(value).length === 0)) this.told(whyOf(entry), entry);
    }
    for (const [key, value] of source.entries(from)) {
      const entry = `OCProperties.D.${source.nameOf(key)}`;
      const why = account.ofEntry(from!, key);
      if (why) this.told(why, entry);
      else if (VIEW_LISTS.has(key)) this.share(source.array(value), result.list(view?.get(key)), entry);
      else if (first && !(result.several && SWITCHES.has(key))) this.value(value, view?.get(key), entry);
      else if (!SWITCHES.has(key)) this.told(whyOf(entry), entry);
    }
  }

  /** Only the first file has fields. */
  private form(before: PDFDict | undefined, after: PDFDict | undefined) {
    const { source, account } = this.side;
    if (this.document === 0 && before && after) {
      this.dictionary(before, after, "AcroForm", ORDER.form);
      const fields = new Set(source.array(before.get(FIELDS)));
      this.list(
        [...fields].filter((field) => !account.elsewhere.has(field)),
        this.result.list(after.get(FIELDS)),
        "AcroForm.Fields",
      );
      return;
    }
    for (const [key, value] of source.entries(before)) {
      const entry = `AcroForm.${source.nameOf(key)}`;
      if (!ORDER.form.has(key) && source.get(value)) this.told(account.ofEntry(before!, key), entry);
      else if (key === FIELDS && source.array(value).some((field) => source.dict(field) && !this.side.pageFor(field))) this.lost(entry);
    }
  }
}

/** Compares every file with the finished result and refuses it when something is gone or changed that no notice names. */
export const checkAccount = async (sides: readonly Side[], whole: Whole, notices: readonly PdfAppendNotice[], pace: Pace) => {
  const result = new Result(whole, sides[0]!.source);
  for (const [document, side] of sides.entries()) await new Comparison(side, document, result, notices).run(pace);
};
