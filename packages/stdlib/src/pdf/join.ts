import {
  PDFArray,
  PDFContext,
  PDFDict,
  PDFHexString,
  PDFName,
  PDFNull,
  PDFNumber,
  type PDFObject,
  PDFRef,
  type PDFString,
} from "@cantoo/pdf-lib";
import { arrayOf, nameTree, Unique } from "./parts";
import { isText, name, plainName, Refusal, textOf } from "./source";

/** What a file has to know about the files in front of it, so that their results fit together. */
export type Joining = {
  /** Zero-based position of the file in the call. */
  document: number;
  /** Pages of the files in front of it. */
  before: number;
  /** The last object number in use. */
  objects: number;
  /** The new frame, which all files share. */
  parts: Map<string, PDFRef>;
  /** Keys of attached files. */
  fileKeys: Unique;
  /** What the result says in entries that a document has only once, if it means the same for every file. The first file sets it. */
  first: Map<string, string>;
};
/** One file as a document of its own, with object numbers that no other file has. */
export type Built = {
  out: PDFContext;
  catalog: PDFDict;
  pages: readonly PDFRef[];
  /** The page tree with all its levels. */
  tree: PDFRef;
  levels: ReadonlySet<PDFRef>;
  /** All dictionaries in it. */
  dicts: ReadonlySet<PDFDict>;
  /** Viewers find layers in the list of the file. The result may have fewer, and none of them. */
  hasLayers: boolean;
  /** Content of the file has a rule about layers in itself. */
  hasRules: boolean;
};

const NEXT = name("Next");
const LAST = name("Last");
const COUNT = name("Count");
const TYPE = name("Type");
const NAMES = name("Names");
const DESTS = name("Dests");
const FILES = name("EmbeddedFiles");
const OCGS = name("OCGs");
const ORDER = name("Order");
const D = name("D");
const VE = name("VE");
const AND_OR = new Set<PDFObject>(["And", "Or"].map(name));
const ALL_ON = new Set<PDFObject | undefined>([undefined, name("AnyOn"), name("AllOn")]);

/** Pages or groups of pages below one level. A long list would make readers slow. */
const GROUP = 50;

/** What the result has from every file, not only from the first one. */
const TAKEN = new Set(["Type", "Pages", "PageLabels", "Outlines", "Names", "Dests", "AF", "OCProperties"].map(name));
const TREES = new Set([DESTS, FILES]);
const CHAIN = new Set(["Type", "First", "Last", "Count"].map(name));

type Place = { key: PDFName | PDFString | PDFHexString; value: PDFObject };
type Layers = {
  document: number;
  listed: readonly PDFObject[];
  /** Set if the file has a list of layers and a view. */
  view?: PDFDict;
  /** Viewers hide layers in the file alone. They need a view and a layer in the list for that. Undefined if they do not agree. */
  isHiding?: boolean;
  /** Everything in the file shows, whether viewers hide layers or not. */
  isOpen: boolean;
  /** A group of layers or its rule names something that is no layer. Viewers read such a group in another way in the result. */
  isBroken: boolean;
};

/** Puts files together that are complete, and writes anew what stands once in a document. */
export class Join {
  readonly out = PDFContext.create();
  readonly pages: PDFRef[] = [];
  readonly levels = new Set<PDFRef>();
  readonly parts = new Map<string, PDFRef>();
  readonly fileKeys = new Unique();
  private catalog?: PDFDict;
  private names?: PDFDict;
  private readonly trees: { ref: PDFRef; count: number }[] = [];
  private readonly outlines: PDFDict[] = [];
  private readonly labels: { from: number; list?: PDFArray }[] = [];
  private readonly files: [PDFString | PDFHexString, PDFObject][] = [];
  private readonly places: Place[] = [];
  private readonly associated: PDFObject[] = [];
  private readonly layers: Layers[] = [];

  constructor(private readonly lost: (document: number, entry: string) => void) {}

  private lookup(value: PDFObject | undefined) {
    return value instanceof PDFRef ? this.out.lookup(value) : value;
  }
  private dict(value: PDFObject | undefined) {
    const found = this.lookup(value);
    return found instanceof PDFDict ? found : undefined;
  }
  private list(value: PDFObject | undefined): readonly PDFObject[] {
    const found = this.lookup(value);
    return found instanceof PDFArray ? found.asArray() : [];
  }
  private pairs(tree: PDFObject | undefined): [PDFString | PDFHexString, PDFObject][] {
    const list = this.list(this.dict(tree)?.get(NAMES));
    return list.flatMap((key, at): [PDFString | PDFHexString, PDFObject][] => (at % 2 === 0 && isText(key) ? [[key, list[at + 1]!]] : []));
  }

  add(document: number, built: Built) {
    const { out, catalog, pages, tree, levels } = built;
    const shared = new Set(this.parts.values());
    const part = (key: string) => {
      const value = catalog.get(name(key));
      return value instanceof PDFRef ? out.lookup(value) : value;
    };
    const names = part("Names");
    const [outlines, labels, old, layers] = [part("Outlines"), part("PageLabels"), part("Dests"), part("OCProperties")];
    // What the files share is written at the end.
    for (const [ref, object] of out.enumerateIndirectObjects()) if (!shared.has(ref)) this.out.assign(ref, object);
    this.out.largestObjectNumber = out.largestObjectNumber;

    if (document === 0) [this.catalog, this.out.trailerInfo.Info] = [catalog, out.trailerInfo.Info];
    else {
      this.leave(document, "", catalog, TAKEN);
      this.leave(document, "Names.", names, TREES);
    }
    if (this.outlines.length > 0) this.leave(document, "Outlines.", outlines, CHAIN);
    this.trees.push({ ref: tree, count: pages.length });
    for (const level of levels) this.levels.add(level);
    if (outlines instanceof PDFDict) this.outlines.push(outlines);
    this.labels.push({ from: this.pages.length, list: labels instanceof PDFDict ? labels.lookup(name("Nums"), PDFArray) : undefined });
    for (const page of pages) this.pages.push(page);
    const form = part("AcroForm");
    if (form) this.out.assign(this.parts.get("AcroForm")!, form);
    if (names instanceof PDFDict) {
      if (document === 0) this.names = names;
      for (const pair of this.pairs(names.get(FILES))) this.files.push(pair);
      for (const [key, value] of this.pairs(names.get(DESTS))) this.places.push({ key, value });
    }
    if (old instanceof PDFDict) for (const [key, value] of old.entries()) this.places.push({ key, value });
    const associated = catalog.get(name("AF"));
    if (this.dict(associated)) this.associated.push(associated!);
    else for (const file of this.list(associated)) this.associated.push(file);
    this.addLayers(document, layers instanceof PDFDict ? layers : undefined, built);
  }

  /** Names each entry of a part that stays behind, because the result has this part from another file. `taken` moves into that one. */
  private leave(document: number, path: string, part: PDFObject | undefined, taken: ReadonlySet<PDFName>) {
    if (!(part instanceof PDFDict)) return;
    for (const [key, value] of part.entries())
      if (!taken.has(key) && (this.lookup(value) ?? PDFNull) !== PDFNull) this.lost(document, path + plainName(key.asString().slice(1)));
  }

  /** The finished document. Gives its catalog. */
  finish(): PDFRef {
    const { out } = this;
    const catalog = this.catalog!;
    const set = (key: string, value: PDFDict | PDFArray | undefined) => {
      catalog.delete(name(key));
      if (!value) return;
      const ref = this.parts.get(key) ?? out.nextRef();
      out.assign(ref, value);
      catalog.set(name(key), ref);
    };
    catalog.set(name("Pages"), this.writeTree());
    set("Outlines", this.writeOutlines());
    set("PageLabels", this.writeLabels());
    const places = this.writePlaces();
    const names = this.names ?? PDFDict.withContext(out);
    for (const [key, pairs] of [
      [FILES, this.files],
      [DESTS, places],
    ] as const)
      if (pairs.length > 0) names.set(key, nameTree(pairs, out));
      else names.delete(key);
    set("Names", names.keys().length > 0 ? names : undefined);
    set("Dests", undefined);
    set("AF", this.associated.length > 0 ? arrayOf(out, this.associated) : undefined);
    set("OCProperties", this.writeLayers());
    const root = this.parts.get("Catalog")!;
    out.assign(root, catalog);
    // A part that has nothing left in any file. Something can still refer to it.
    for (const ref of this.parts.values()) if (!out.lookup(ref)) out.assign(ref, PDFNull);
    out.trailerInfo.Root = root;
    return root;
  }

  /** The pages of each file stay in a level of their own. */
  private writeTree(): PDFRef {
    let below = this.trees;
    do {
      const above: typeof below = [];
      for (let from = 0; from < below.length; from += GROUP) {
        const kids = below.slice(from, from + GROUP);
        const count = kids.reduce((sum, kid) => sum + kid.count, 0);
        const level = PDFDict.withContext(this.out);
        const ref = this.out.register(level);
        this.levels.add(ref);
        level.set(TYPE, name("Pages"));
        level.set(
          name("Kids"),
          arrayOf(
            this.out,
            kids.map((kid) => kid.ref),
          ),
        );
        level.set(COUNT, PDFNumber.of(count));
        for (const kid of kids) this.dict(kid.ref)!.set(name("Parent"), ref);
        above.push({ ref, count });
      }
      below = above;
    } while (below.length > 1);
    return below[0]!.ref;
  }

  /** The bookmarks of one file follow those of the file before. All of them name the same list above them. */
  private writeOutlines(): PDFDict | undefined {
    const [all, ...others] = this.outlines;
    if (!all) return undefined;
    for (const next of others) {
      const [last, first] = [all.get(LAST)!, next.get(name("First"))!];
      this.dict(last)!.set(NEXT, first);
      this.dict(first)!.set(name("Prev"), last);
      all.set(LAST, next.get(LAST)!);
      all.set(COUNT, PDFNumber.of(all.lookup(COUNT, PDFNumber).asNumber() + next.lookup(COUNT, PDFNumber).asNumber()));
    }
    return all;
  }

  private writeLabels(): PDFDict | undefined {
    const { out } = this;
    if (this.labels.every(({ list }) => !list)) return undefined;
    const all: PDFObject[] = [];
    for (const { from, list } of this.labels) {
      // Viewers count the pages of a file without a list as 1, 2, 3.
      if (!list) all.push(PDFNumber.of(from), out.obj({ S: "D" }));
      else
        for (const [at, item] of list.asArray().entries())
          all.push(at % 2 === 0 ? PDFNumber.of(from + (item as PDFNumber).asNumber()) : item);
    }
    const tree = PDFDict.withContext(out);
    tree.set(name("Nums"), arrayOf(out, all));
    return tree;
  }

  /**
   * One list for the named places of all files. No link in the result needs it, because each names its page itself. Links from
   * outside do, and scripts.
   */
  private writePlaces(): [PDFString | PDFHexString, PDFObject][] {
    const names = new Unique();
    return this.places.map(({ key, value }) => {
      const own = key instanceof PDFName ? PDFHexString.fromBytes(key.asBytes()) : key;
      const text = textOf(own);
      const unique = names.add(text);
      return [unique === text ? own : PDFHexString.fromText(unique), value];
    });
  }

  private addLayers(document: number, from: PDFDict | undefined, built: Built) {
    const { used, isOpen, isBroken } = this.groupsOf(built);
    const [view, listed] = [this.dict(from?.get(D)), this.lookup(from?.get(OCGS))];
    if (view && listed instanceof PDFArray) {
      const layers = listed.asArray().filter((layer) => layer instanceof PDFRef && this.dict(layer));
      // Some viewers stop at such a place, and would not find the layers of the next files. Others then hide no layer at all.
      const hasGap = layers.length < listed.size();
      if (hasGap) this.lost(document, "OCProperties.OCGs");
      const isEmpty = (value: PDFObject) => {
        const found = this.lookup(value);
        return !found || (found instanceof PDFArray ? found.size() === 0 : found instanceof PDFDict && found.keys().length === 0);
      };
      for (const [key, value] of from!.entries())
        if (key !== D && key !== OCGS && !isEmpty(value)) this.lost(document, `OCProperties.${plainName(key.asString().slice(1))}`);
      const first = this.layers.find((other) => other.view)?.view;
      for (const [key, value] of view.entries()) {
        if (JOINED.has(key) || isEmpty(value)) continue;
        const isView = key === name("Intent") && this.lookup(value) === name("View");
        const isSame = first !== undefined && String(this.lookup(first.get(key))) === String(this.lookup(value));
        // It says which of the layers count, and would say so for all files.
        if (key === name("Intent") ? !isView : first && !isSame)
          this.lost(document, `OCProperties.D.${plainName(key.asString().slice(1))}`);
      }
      // Only what these entries say about the layers moves into the one view.
      const [base, own] = [this.lookup(view.get(name("BaseState"))), new Set(layers)];
      if (base && !STATES.has(base)) this.lost(document, "OCProperties.D.BaseState");
      for (const key of ["ON", "OFF"])
        if (this.list(view.get(name(key))).some((item) => this.lookup(item) && !own.has(item)))
          this.lost(document, `OCProperties.D.${key}`);
      const isOff = this.offIn(view);
      const isHiding = hasGap ? undefined : built.hasLayers;
      const areOn = !hasGap || !layers.some((layer) => isOff(layer) || this.isOffByUse(layer));
      this.layers.push({ document, listed: layers, view, isHiding, isOpen: isOpen && areOn, isBroken });
      return;
    }
    // Viewers show every layer of such a file, whatever it says about them.
    if (
      from &&
      from
        .entries()
        .some(([, value]) =>
          ((found) => (found instanceof PDFArray ? found.size() : this.dict(found)?.keys().length) !== 0)(this.lookup(value)),
        )
    )
      this.lost(document, "OCProperties");
    this.layers.push({ document, listed: [...used], isHiding: false, isOpen, isBroken });
  }
  /** The layers that a file uses, and whether each group of layers shows its content when all of them are on. */
  private groupsOf({ out, dicts, hasRules }: Built) {
    const [used, shared] = [new Set<PDFObject>(), new Set(this.parts.values())];
    const isLayer = (layer: PDFObject) => layer instanceof PDFRef && this.dict(layer) !== undefined;
    let [isOpen, isBroken] = [!hasRules, false];
    const seen = new Set<PDFArray>();
    /** Only a rule without `Not` always holds when all layers are on. */
    const readRule = (rule: PDFObject, depth = 0) => {
      const found = this.lookup(rule);
      if (isLayer(rule)) used.add(rule);
      else if (!(found instanceof PDFArray) || depth > 32) isBroken = true;
      else if (!seen.has(found)) {
        seen.add(found);
        const [kind, ...items] = found.asArray();
        if (items.length === 0 || !AND_OR.has(this.lookup(kind)!)) isOpen = false;
        for (const item of items) readRule(item, depth + 1);
      }
    };
    for (const [ref, object] of out.enumerateIndirectObjects())
      if (object instanceof PDFDict && !shared.has(ref) && dicts.has(object) && this.lookup(object.get(TYPE)) === name("OCG"))
        used.add(ref);
    for (const dict of dicts) {
      if (this.lookup(dict.get(TYPE)) !== name("OCMD")) continue;
      const [group, rule] = [this.lookup(dict.get(OCGS)), this.lookup(dict.get(VE))];
      const members = group instanceof PDFArray ? group.asArray() : group ? [dict.get(OCGS)!] : [];
      for (const layer of members)
        if (isLayer(layer)) used.add(layer);
        else isBroken = true;
      if (rule) readRule(rule);
      // Viewers read the rule if it is a list, and the members if not.
      if (rule instanceof PDFArray && !group) continue;
      if (members.length === 0 || !ALL_ON.has(this.lookup(dict.get(name("P"))))) isOpen = false;
    }
    return { used, isOpen, isBroken };
  }
  /** What a view says about a layer. */
  private offIn(view: PDFDict) {
    const [on, off] = ["ON", "OFF"].map((key) => new Set(this.list(view.get(name(key)))));
    const isOff = this.lookup(view.get(name("BaseState"))) === name("OFF");
    return (layer: PDFObject) => off!.has(layer) || (isOff && !on!.has(layer));
  }
  /** The layer is meant to be off on a screen or on paper. */
  private isOffByUse(layer: PDFObject) {
    const usage = this.dict(this.dict(layer)?.get(name("Usage")));
    return [["View", "ViewState"] as const, ["Print", "PrintState"] as const].some(
      ([key, state]) => this.lookup(this.dict(usage?.get(name(key)))?.get(name(state))) === name("OFF"),
    );
  }

  /**
   * One list of layers, and one view that says for each of them whether it is off. If no file has a list and a view, the result has
   * no list either, and viewers show everything there as well. A file in which viewers hide layers can stand in a result in which they
   * do not, and the other way round. Then everything in it has to show in both cases.
   */
  private writeLayers(): PDFDict | undefined {
    const { out } = this;
    const first = this.layers.find(({ view }) => view)?.view;
    if (!first) return undefined;
    const lists = {
      OFF: [] as PDFObject[],
      Order: [] as PDFObject[],
      AS: [] as PDFObject[],
      RBGroups: [] as PDFObject[],
      Locked: [] as PDFObject[],
    };
    const isOrdered = this.layers.some(({ view }) => view?.has(ORDER));
    const isHidingNow = this.layers.some(({ listed }) => listed.length > 0);
    for (const { document, listed, view, isHiding, isOpen, isBroken } of this.layers) {
      // Some viewers also look into an empty list, but none looks for one that is not there.
      if ((isBroken && isHidingNow) || (!isOpen && (!view || isHiding !== isHidingNow))) {
        const refusal = new Refusal("UNSUPPORTED", "Viewers would show or hide other layers of this file beside the other files.");
        refusal.document = document;
        throw refusal;
      }
      if (!view) {
        // Now that the result has a list, viewers would also look at when a layer is meant to be off.
        for (const layer of listed) {
          if (!this.isOffByUse(layer)) continue;
          this.dict(layer)!.delete(name("Usage"));
          this.lost(document, "OCProperties.OCGs.Usage");
        }
        continue;
      }
      const isOff = this.offIn(view);
      for (const layer of listed) if (isOff(layer)) lists.OFF.push(layer);
      const order = view.has(ORDER) ? this.list(view.get(ORDER)) : isOrdered ? listed : [];
      // A list belongs to the layer in front of it. An empty one between them keeps the layers of two files apart.
      if (lists.Order.length > 0 && this.lookup(order[0]) instanceof PDFArray) lists.Order.push(arrayOf(out, []));
      for (const item of order) lists.Order.push(item);
      for (const key of ["AS", "RBGroups", "Locked"] as const) for (const item of this.list(view.get(name(key)))) lists[key].push(item);
    }
    const view = PDFDict.withContext(out);
    for (const [key, value] of first.entries()) if (!JOINED.has(key) && key !== name("Intent")) view.set(key, value);
    for (const [key, items] of Object.entries(lists)) if (items.length > 0) view.set(name(key), arrayOf(out, items));
    const layers = PDFDict.withContext(out);
    layers.set(OCGS, arrayOf(out, [...new Set(this.layers.flatMap(({ listed }) => listed))]));
    layers.set(D, view);
    return layers;
  }
}
/** What a view can say about all layers that it does not name. */
const STATES = new Set<PDFObject>(["ON", "OFF", "Unchanged"].map(name));
/** Entries of a view that the result has for the layers of all files. */
const JOINED = new Set(["ON", "OFF", "BaseState", "Order", "AS", "RBGroups", "Locked"].map(name));
