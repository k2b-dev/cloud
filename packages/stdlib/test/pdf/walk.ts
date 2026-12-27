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
  PDFStream,
  PDFString,
} from "@cantoo/pdf-lib";
import type { PdfAppendNotice } from "../../src/pdf";
import { openPdfjs } from "./readers";

/**
 * Goes through everything that the pages, the bookmarks, the names and the catalog of each file reach, and looks for it in
 * the result. It leaves out only what a notice names and what the lists below name. It uses nothing of `src/pdf`, so it also
 * finds what the check in the code misses.
 */

/** The library that this walk reads with takes two numbers of this made-up file for a single number. */
export const MISREAD: ReadonlySet<string> = new Set(["packed-without-space"]);

const name = (text: string) => PDFName.of(text);
/** Written anew. The page tree, the order of the bookmarks and the inner levels of lists say the same in another way. */
const ORDER = new Set(["Parent", "Prev", "Next", "First", "Last", "Count", "Kids", "Limits", "Type"]);
/** Lead back to a page. When another program took this page out, nothing that a person sees is gone. */
const BACK = new Set(["P", "Pg", "Parent"]);
const ACTIONS = new Set(["A", "PA", "NA", "OpenAction"]);
const INHERITED = ["Resources", "MediaBox", "CropBox"];
/** The notice about the loss of such an entry has a code of its own. */
const CODES: Record<string, PdfAppendNotice["code"]> = {
  StructTreeRoot: "tags_removed",
  Metadata: "metadata_removed",
  "AcroForm.XFA": "xfa_removed",
};
/** Entries that the walk itself knows how to follow. */
const KNOWN: Record<string, string> = {
  Trailer: "Size Prev Root Info Encrypt ID XRefStm Type W Index Length Filter DecodeParms DocChecksum",
  Pages: "Type Parent Kids Count Resources MediaBox CropBox Rotate",
  Outlines: "Type First Last Count",
  PageLabels: "Kids Nums Limits",
  Label: "Type S P St",
  "Names.Dests": "Kids Names Limits",
  "Names.EmbeddedFiles": "Kids Names Limits",
  URI: "Base",
  AcroForm: "Fields SigFlags",
};
/** Parts of an appended file that a notice names as a whole. Data of a program can name such an object as well. */
const TOLD: Record<string, { types: string[]; lists: string[] }> = {
  tags_removed: { types: ["StructTreeRoot", "StructElem"], lists: ["StructTreeRoot.ParentTree", "StructTreeRoot.IDTree"] },
  Threads: { types: ["Thread", "Bead"], lists: ["Threads"] },
  DPartRoot: { types: ["DPartRoot", "DPart"], lists: [] },
  "Names.JavaScript": { types: [], lists: ["Names.JavaScript"] },
};
/** What a file and the result have in common, with the number of times and the way to it. */
type Facts = Map<string, { count: number; ways: string[] }>;
/** A missing thing under one of these belongs to a link, a bookmark or a place, and their notices give a number. */
type Holder = { kind: "links_removed" | "bookmarks_removed" | "destinations_removed"; of: object };
type Way = { path: string; holder?: Holder; quiet?: boolean };

const open = (bytes: Uint8Array) => PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true, preserveXFA: true });
const keyOf = (key: PDFName) => key.decodeText();
const textOf = (value: PDFObject) =>
  value instanceof PDFString || value instanceof PDFHexString ? `(${Buffer.from(value.asBytes()).toString("latin1")})` : String(value);

/** The library that this test reads with takes line ends away from the end of a stream. */
const withoutEnd = (bytes: Uint8Array) => {
  let end = bytes.length;
  while (end > 0 && (bytes[end - 1] === 10 || bytes[end - 1] === 13)) end--;
  return bytes.subarray(0, end);
};

/** `offset`: the position of the first page in the result. Without `notices`, everything counts, as in the result. */
class Walk {
  readonly facts: Facts = new Map();
  readonly holders = new Map<string, Holder[]>();
  private readonly seen = new Set<PDFObject>();
  private readonly positions = new Map<PDFObject, number>();
  /** Lists of the document that every result writes anew. The walk goes through each of them on its own. */
  private readonly parts = new Set<PDFObject>();
  private readonly notices: ReadonlySet<string>;
  constructor(
    private readonly document: PDFDocument,
    private readonly offset: number,
    private readonly side?: { index: number; notices: readonly PdfAppendNotice[]; first: PDFDocument },
  ) {
    for (const [index, page] of document.getPages().entries())
      if (!this.positions.has(page.node)) this.positions.set(page.node, index + offset);
    this.notices = new Set(
      side?.notices.flatMap((notice) =>
        notice.document === side.index ? [notice.code === "document_entry_removed" ? notice.entry : notice.code] : [],
      ),
    );
  }
  private findParts() {
    const { catalog } = this.document;
    const [names, layers] = [this.dict(catalog.get(name("Names"))), this.dict(catalog.get(name("OCProperties")))];
    const open: (PDFObject | undefined)[] = ["Pages", "PageLabels", "Dests", "Outlines"].map((key) => catalog.get(name(key)));
    open.push(names?.get(name("Dests")), names?.get(name("EmbeddedFiles")));
    for (const part of [names, layers, this.dict(layers?.get(name("D"))), this.dict(catalog.get(name("AcroForm")))])
      if (part) this.parts.add(part);
    for (const [notice, { types, lists }] of Object.entries(TOLD)) {
      if (!this.later || !this.notices.has(notice)) continue;
      for (const [, value] of this.document.context.enumerateIndirectObjects())
        if (value instanceof PDFDict && types.some((type) => value.get(name("Type")) === name(type))) this.parts.add(value);
      for (const list of lists) {
        const [entry, key] = list.split(".");
        const value = this.get(catalog.get(name(entry!)));
        if (key) open.push(this.dict(value)?.get(name(key)));
        else if (value) this.parts.add(value);
      }
    }
    while (open.length > 0) {
      const part = this.dict(open.pop());
      if (!part || this.parts.has(part) || this.positions.has(part)) continue;
      this.parts.add(part);
      open.push(...this.list(part.get(name("Kids"))), part.get(name("First")), part.get(name("Next")));
    }
  }
  private get later() {
    return this.side !== undefined && this.side.index > 0;
  }
  private get(value: PDFObject | undefined): PDFObject | undefined {
    const found = value instanceof PDFRef ? this.document.context.lookup(value) : value;
    return found === PDFNull ? undefined : found;
  }
  private dict(value: PDFObject | undefined) {
    const found = this.get(value);
    return found instanceof PDFDict ? found : undefined;
  }
  private list(value: PDFObject | undefined) {
    const found = this.get(value);
    return found instanceof PDFArray ? found.asArray() : [];
  }
  private named(entry: string) {
    return this.side !== undefined && this.notices.has(CODES[entry] ?? entry);
  }
  private fact(text: string, { path, holder }: Way) {
    const known = this.facts.get(text) ?? { count: 0, ways: [] };
    this.facts.set(text, known);
    known.count++;
    if (known.ways.length < 3) known.ways.push(path);
    if (holder) this.holders.set(text, [...(this.holders.get(text) ?? []), holder]);
  }
  /** Entries that no list knows. A notice names each of them after its part. */
  private others(dict: PDFDict | undefined, part: string, shown = part) {
    const known = new Set(KNOWN[part]!.split(" "));
    for (const [key, value] of dict?.entries() ?? [])
      if (!known.has(keyOf(key)) && !this.named(`${shown}.${keyOf(key)}`))
        this.value(keyOf(key), value, { path: `${shown}.${keyOf(key)}` });
  }

  run() {
    const { catalog, context } = this.document;
    this.findParts();
    for (const page of this.document.getPages()) this.page(page.node);
    const outlines = this.dict(catalog.get(name("Outlines")));
    this.others(outlines, "Outlines");
    this.bookmarks(outlines);
    const names = this.dict(catalog.get(name("Names")));
    this.places(
      this.dict(catalog.get(name("Dests")))
        ?.entries()
        .map(([key, value]) => [key, value]) ?? [],
    );
    for (const [key, value] of names?.entries() ?? []) {
      const entry = `Names.${keyOf(key)}`;
      if (this.named(entry)) continue;
      if (entry === "Names.Dests") this.places(this.tree(value, "Names", entry));
      else if (entry === "Names.EmbeddedFiles")
        for (const [text, file] of this.tree(value, "Names", entry)) {
          // Another file can have the key already. Then this one gets a new key.
          if (!this.later) this.fact(`file ${textOf(text)}`, { path: entry });
          this.value("attached", file, { path: entry });
        }
      else this.value(keyOf(key), value, { path: entry });
    }
    for (const [key, value] of catalog.entries()) this.entry(keyOf(key), value);
    const info = this.dict(context.trailerInfo.Info);
    if (info && !(this.later && this.notices.has("metadata_removed"))) this.dictionary(info, { path: "Info" });
  }
  private entry(entry: string, value: PDFObject) {
    const way = { path: entry };
    if (["Type", "Version", "Outlines", "Names", "Dests"].includes(entry) || this.named(entry)) return;
    const dict = this.dict(value);
    if (entry === "Pages") {
      const levels = [value];
      const seen = new Set<PDFDict>();
      for (let next = levels.pop(); next; next = levels.pop()) {
        const level = this.dict(next);
        if (!level || seen.has(level) || !level.has(name("Kids"))) continue;
        seen.add(level);
        this.others(level, "Pages");
        levels.push(...this.list(level.get(name("Kids"))));
      }
    } else if (entry === "OpenAction" && this.get(value) instanceof PDFArray)
      this.target(entry, value, { ...way, holder: { kind: "links_removed", of: {} } });
    else if (entry === "PageLabels")
      for (const [, label] of this.tree(value, "Nums", entry)) this.others(this.dict(label), "Label", "PageLabels");
    else if (entry === "URI") this.others(dict, "URI");
    else if (entry === "OCProperties") this.layers(dict);
    else if (entry === "AF") for (const file of this.list(value)) this.value("AF[]", file, way);
    else if (this.later && entry === "AcroForm") {
      for (const [key, item] of dict?.entries() ?? []) {
        const own = `AcroForm.${keyOf(key)}`;
        const inFirst = this.side!.first.catalog.lookup(name("AcroForm"));
        if (["Fields", "SigFlags"].includes(keyOf(key)) || (keyOf(key) === "CO" && this.list(item).length === 0) || this.named(own))
          continue;
        if (!(inFirst instanceof PDFDict) || String(inFirst.lookup(key)) !== String(this.get(item))) this.value(own, item, { path: own });
      }
    } else if (entry === "AcroForm") {
      this.others(dict, "AcroForm");
      // A field can stand twice in the list, or below another field.
      for (const field of this.list(dict?.get(name("Fields")))) {
        const found = this.dict(field);
        if (found) this.dictionary(found, { path: "AcroForm.Fields" }, "field");
      }
      // The other mark in this number asks programs to keep signatures valid, which a new file cannot do.
      const flags = this.get(dict?.get(name("SigFlags")));
      if (flags instanceof PDFNumber && (flags.asNumber() & 1) === 1) this.fact("the form is signed", way);
    } else if (entry === "MarkInfo" && this.later && this.notices.has("tags_removed") && !dict?.has(name("Mark"))) return;
    // The first file says the same, and the value names nothing of its file.
    else if (
      this.later &&
      String(this.side!.first.catalog.lookup(name(entry))) === String(this.get(value)) &&
      !/ R\b/.test(String(this.get(value)))
    )
      return;
    else this.value(entry, value, way);
  }
  private layers(dict: PDFDict | undefined) {
    for (const [key, value] of dict?.entries() ?? []) {
      const entry = `OCProperties.${keyOf(key)}`;
      if (this.named(entry) || (this.later && this.list(value).length === 0 && entry !== "OCProperties.D")) continue;
      if (entry === "OCProperties.OCGs") for (const layer of this.list(value)) this.value("layer", layer, { path: entry });
      else if (entry !== "OCProperties.D") this.value(entry, value, { path: entry });
      else
        for (const [own, item] of this.dict(value)?.entries() ?? []) {
          const path = `${entry}.${keyOf(own)}`;
          const first = this.side?.first.catalog.lookup(name("OCProperties"));
          const view = first instanceof PDFDict ? first.lookup(name("D")) : undefined;
          const same = this.later && view instanceof PDFDict && String(view.lookup(own)) === String(this.get(item));
          // pdf.js compares which layers are on.
          if (this.named(path) || same || ["ON", "OFF", "BaseState", "Intent"].includes(keyOf(own))) continue;
          for (const part of this.get(item) instanceof PDFArray ? this.list(item) : [item]) this.value(path, part, { path });
        }
    }
  }
  private tree(value: PDFObject | undefined, list: "Names" | "Nums", part: "Names.Dests" | "Names.EmbeddedFiles" | "PageLabels" | string) {
    const pairs: [PDFObject, PDFObject][] = [];
    const nodes = [value];
    const seen = new Set<PDFDict>();
    while (nodes.length > 0) {
      const node = this.dict(nodes.shift());
      if (!node || seen.has(node)) continue;
      seen.add(node);
      this.others(node, part);
      const items = this.list(node.get(name(list)));
      for (let at = 0; at + 1 < items.length; at += 2) pairs.push([this.get(items[at])!, items[at + 1]!]);
      nodes.push(...this.list(node.get(name("Kids"))));
    }
    return pairs;
  }
  private find(value: PDFObject) {
    const { catalog } = this.document;
    const old = this.dict(catalog.get(name("Dests")))?.entries() ?? [];
    const tree = this.dict(this.dict(catalog.get(name("Names")))?.get(name("Dests")));
    const nodes = [tree];
    const pairs: [PDFObject, PDFObject][] = [];
    while (nodes.length > 0) {
      const node = nodes.pop();
      const items = this.list(node?.get(name("Names")));
      for (let at = 0; at + 1 < items.length; at += 2) pairs.push([this.get(items[at])!, items[at + 1]!]);
      for (const kid of this.list(node?.get(name("Kids")))) nodes.push(this.dict(kid));
    }
    const bytes = (key: PDFObject) => (key instanceof PDFName ? `(${keyOf(key)})` : textOf(key));
    const lists: (readonly [PDFObject, PDFObject][])[] = value instanceof PDFName ? [old, pairs] : [pairs, old];
    for (const list of lists) for (const [key, place] of list) if (bytes(key) === bytes(value)) return place;
    return undefined;
  }
  private places(list: readonly (readonly [PDFObject, PDFObject])[]) {
    for (const [key, value] of list) {
      const holder: Holder = { kind: "destinations_removed", of: {} };
      this.fact(`place ${textOf(key)}`, { path: "Dests", holder });
      this.target("Dests", value, { path: "Dests", holder });
    }
  }
  private bookmarks(root: PDFDict | undefined) {
    const levels = [this.dict(root?.get(name("First")))];
    const seen = new Set<PDFDict>();
    while (levels.length > 0)
      for (let item = levels.pop(); item && !seen.has(item); item = this.dict(item.get(name("Next")))) {
        seen.add(item);
        this.dictionary(item, { path: "Bookmark", holder: { kind: "bookmarks_removed", of: item } }, "bookmark");
        levels.push(this.dict(item.get(name("First"))));
      }
  }
  private page(page: PDFDict) {
    if (this.seen.has(page)) return;
    for (const key of INHERITED) {
      let level: PDFDict | undefined = page;
      const seen = new Set<PDFDict>();
      while (level && !seen.has(level) && !this.get(level.get(name(key)))) {
        seen.add(level);
        level = this.dict(level.get(name("Parent")));
      }
      const value = level?.get(name(key));
      if (value && level !== page) this.value(key, value, { path: `Page.${key}` });
    }
    this.dictionary(page, { path: "Page" }, "page");
  }

  /** The page and the view of a target, whatever way it is written in. */
  private target(key: string, value: PDFObject, way: Way) {
    let found = this.get(value);
    if (!found) return;
    let named = false;
    if (found instanceof PDFName || found instanceof PDFString || found instanceof PDFHexString) {
      found = this.get(this.find(found));
      named = true;
    }
    if (found instanceof PDFDict) {
      if (!named) this.dictionary(found, way, "target");
      found = this.get(found.get(name("D")));
    }
    if (!(found instanceof PDFArray)) return this.fact(`${key} leads nowhere`, way);
    const [first, ...view] = found.asArray();
    const number = this.get(first);
    let page: PDFObject | undefined = number instanceof PDFNumber ? this.document.getPages()[number.asNumber()]?.node : number;
    const tag = page instanceof PDFDict && !this.positions.has(page) && page.has(name("S"));
    if (tag && this.later && this.notices.has("tags_removed")) page = this.pageOfTag(page as PDFDict);
    const position = page && this.positions.get(page);
    const values = view.map((part) => this.get(part) ?? PDFNull);
    const texts = values.map((part) => (part instanceof PDFDict || part instanceof PDFArray || part === PDFNull ? "" : textOf(part)));
    this.fact(`${key} leads to ${position ?? (tag ? "a tag" : "no page")} with ${texts.join(" ")}`, way);
    for (const part of values) if (part instanceof PDFDict || part instanceof PDFArray) this.value(`${key} view`, part, way);
  }
  /** The page that a jump into an attached file names. */
  private pageNumber(value: PDFObject, way: Way) {
    const found = this.get(value);
    if (found instanceof PDFNumber) return this.fact(`P is page ${found.asNumber() + this.offset}`, way);
    this.target("P", value, way);
  }
  private pageOfTag(tag: PDFDict, seen = new Set<PDFDict>()): PDFDict | undefined {
    if (seen.has(tag)) return undefined;
    seen.add(tag);
    const page = this.dict(tag.get(name("Pg")));
    if (page) return page;
    const kids = tag.get(name("K"));
    for (const kid of this.get(kids) instanceof PDFArray ? this.list(kids) : [kids]) {
      const dict = this.dict(kid);
      const found = dict && this.pageOfTag(dict, seen);
      if (found) return found;
    }
    return undefined;
  }
  /** An attached file whose loss a notice names. */
  private isRemovedFile(found: PDFDict) {
    const names = this.side?.notices.flatMap((notice) =>
      notice.code === "attachments_removed" && notice.document === this.side!.index ? notice.files : [],
    );
    if (!names || names.length === 0 || !found.has(name("EF"))) return false;
    return ["UF", "F"].some((key) => {
      const text = this.get(found.get(name(key)));
      return (text instanceof PDFString || text instanceof PDFHexString) && names.includes(text.decodeText());
    });
  }
  /** A page or a catalog that another program took out or replaced. */
  private isPast(found: PDFDict) {
    if (this.positions.has(found) || found === this.document.catalog) return false;
    const type = found.get(name("Type"));
    return type === name("Catalog") || ((type === name("Page") || found.has(name("MediaBox"))) && found.has(name("Parent")));
  }
  private value(key: string, value: PDFObject | undefined, way: Way) {
    const found = this.get(value);
    if (!found) return;
    if (found === this.document.catalog) return this.fact(`${key} is the catalog`, way);
    if (this.parts.has(found)) return;
    const position = this.positions.get(found);
    if (position !== undefined) return this.fact(`${key} is page ${position}`, way);
    if (found instanceof PDFDict && this.isRemovedFile(found)) return;
    if (found instanceof PDFDict && this.isPast(found)) {
      if (!BACK.has(key) && !this.notices.has("Private")) this.fact(`${key} is a part of an older state`, way);
      return;
    }
    if (found instanceof PDFArray) {
      const items = found.asArray().flatMap((item) => this.get(item) ?? []);
      // The result writes parts of the document anew, so such an item can be there more or less often. An empty list says nothing.
      const written = (value: PDFObject) =>
        value === this.document.catalog ||
        this.parts.has(value) ||
        (value instanceof PDFDict && (this.isPast(value) || this.isRemovedFile(value)));
      if (items.length > 0 && !items.some(written)) this.fact(`${key} is a list of ${items.length}`, way);
      if (this.seen.has(found)) return;
      this.seen.add(found);
      for (const item of found.asArray()) this.value(`${key}[]`, item, way);
    } else if (found instanceof PDFDict || found instanceof PDFStream) {
      this.fact(`${key} is ${found instanceof PDFDict ? "a dictionary" : "a stream"}`, way);
      if (this.seen.has(found)) return;
      this.seen.add(found);
      if (found instanceof PDFRawStream) this.fact(`stream ${Bun.hash(withoutEnd(found.contents))}`, way);
      this.dictionary(found instanceof PDFStream ? found.dict : found, way, found instanceof PDFDict ? "data" : "stream");
    } else this.fact(`${key} is ${textOf(found)}`, way);
  }
  private dictionary(dict: PDFDict, way: Way, kind = "data") {
    if (this.seen.has(dict) && kind !== "data" && kind !== "stream") return;
    this.seen.add(dict);
    const action = this.get(dict.get(name("S")));
    const isAction = /\b(A|AA|PA|NA|Next|OpenAction|JavaScript)\b[^.]*$/.test(way.path) || /\bAA\.[^.]+$/.test(way.path);
    const own = isAction && !way.holder ? { ...way, holder: { kind: "links_removed", of: dict } as Holder } : way;
    for (const [name, value] of dict.entries()) {
      const key = keyOf(name);
      const path = `${way.path}.${key}`;
      const acts = !own.holder && ACTIONS.has(key) && this.dict(value);
      const next: Way = acts ? { path, holder: { kind: "links_removed", of: acts } } : { ...own, path };
      if (kind === "bookmark" && ORDER.has(key)) continue;
      if (kind === "page" && (["Parent", "Type", "Rotate"].includes(key) || this.named(`Page.${key}`))) continue;
      if (kind === "page" && ((key === "B" && this.named("Threads")) || (key === "DPart" && this.named("DPartRoot")))) continue;
      if (kind === "target" && key === "D") continue;
      if (key === "Usage" && this.named("OCProperties.OCGs.Usage")) continue;
      if (this.later) {
        const tagged = this.notices.has("tags_removed");
        const none = !this.document.catalog.has(PDFName.of("StructTreeRoot"));
        if (["StructParent", "StructParents"].includes(key) && this.get(value) instanceof PDFNumber && (tagged || none)) continue;
        if (kind === "page" && key === "Tabs" && String(this.get(value)) === "/S" && (tagged || none)) continue;
        if (((kind === "bookmark" && key === "SE") || (key === "SD" && (isAction || kind === "target"))) && tagged) continue;
      }
      if (key === "Dest" && (kind === "bookmark" || this.get(dict.get(PDFName.of("Subtype"))) === PDFName.of("Link")))
        this.target("Dest", value, { ...next, holder: way.holder ?? { kind: "links_removed", of: dict } });
      else if (key === "D" && isAction && action === PDFName.of("GoTo")) this.target("GoTo", value, next);
      // Another file can have an attached file with this key. Then the link names the new key.
      else if (key === "N" && this.later && path.endsWith(".T.N") && this.get(dict.get(PDFName.of("R"))) === PDFName.of("C")) continue;
      else if (key === "P" && path.endsWith(".T.P") && this.get(dict.get(PDFName.of("R"))) === PDFName.of("C"))
        this.pageNumber(value, next);
      else if (key === "URI" && isAction && this.document.catalog.has(PDFName.of("URI"))) continue;
      else this.value(key, value, next);
    }
  }
}

/** Entries that lead on to what a page draws. Those of the second list lead to a dictionary with names that somebody chose. */
const DRAWN = new Set("Resources OC OCGs VE SMask Mask G Alternates Image MK I RI IX".split(" "));
const DRAWN_BY_NAME = new Set("Properties XObject Pattern Font ExtGState AP N R D".split(" "));
/**
 * Every layer and every membership (`OCMD`) that something on a page uses, and whether it is shown: in marked content, forms,
 * pictures, comments and patterns. Some viewers hide a membership when the list of the document lacks its layers.
 */
const layersOf = (document: PDFDocument): string[][] => {
  const { context, catalog } = document;
  const get = (value: PDFObject | undefined) => (value instanceof PDFRef ? context.lookup(value) : value);
  const at = (value: PDFObject | undefined, key: string) => (value instanceof PDFDict ? get(value.get(name(key))) : undefined);
  const items = (value: PDFObject | undefined) => (value instanceof PDFArray ? value.asArray() : []);
  const types = [name("OCG"), name("OCMD")] as (PDFObject | undefined)[];
  const properties = get(catalog.get(name("OCProperties")));
  const [list, view] = [at(properties, "OCGs"), at(properties, "D")];
  const switches = list instanceof PDFArray && view instanceof PDFDict;
  const states = new Map(items(list).map((layer) => [layer, at(view, "BaseState") !== name("OFF")]));
  for (const [key, on] of [["ON", true] as const, ["OFF", false] as const])
    for (const layer of items(at(view, key))) if (states.has(layer)) states.set(layer, on);
  // pdf.js also follows what a listed layer says about the screen and about paper.
  for (const layer of states.keys())
    for (const use of ["View", "Print"]) if (at(at(at(get(layer), "Usage"), use), `${use}State`) === name("OFF")) states.set(layer, false);
  const rule = (part: PDFObject): boolean => {
    const found = get(part);
    if (!(found instanceof PDFArray)) return states.get(part) ?? true;
    const [word, ...parts] = found.asArray();
    const values = parts.map(rule);
    return word === name("Not") ? !values[0] : word === name("Or") ? values.includes(true) : !values.includes(false);
  };
  const isShown = (value: PDFObject, dict: PDFDict) => {
    if (!switches) return true;
    if (at(dict, "Type") === name("OCG")) return states.get(value) ?? true;
    if (at(dict, "VE") instanceof PDFArray) return rule(at(dict, "VE")!);
    const layers = at(dict, "OCGs");
    if (!layers) return true;
    const known = (layers instanceof PDFArray ? layers.asArray() : [dict.get(name("OCGs"))!]).flatMap((layer) => states.get(layer) ?? []);
    const policy = String(at(dict, "P") ?? "/AnyOn");
    return (
      { "/AllOn": !known.includes(false), "/AnyOff": known.includes(false), "/AllOff": !known.includes(true) }[policy] ??
      known.includes(true)
    );
  };
  return document.getPages().map(({ node }) => {
    const found: string[] = [];
    const seen = new Set<PDFObject>();
    const open: (PDFObject | undefined)[] = [node.Resources(), node.Annots()];
    while (open.length > 0) {
      const value = open.pop();
      const target = get(value);
      if (!value || !target || seen.has(target)) continue;
      seen.add(target);
      const dict = target instanceof PDFStream ? target.dict : target;
      if (dict instanceof PDFArray) open.push(...dict.asArray());
      if (!(dict instanceof PDFDict)) continue;
      if (types.includes(at(dict, "Type")))
        found.push(
          `${at(dict, "Type")} ${at(dict, "Name") ?? at(dict, "VE") ?? at(dict, "P") ?? ""}`.replace(/\d+ 0 R/g, "layer") +
            (isShown(value, dict) ? " shown" : " hidden"),
        );
      // Data of a program can name anything, also other pages. It draws nothing.
      for (const [key, item] of dict.entries()) {
        const [word, found] = [keyOf(key), get(item)];
        if (DRAWN.has(word) || DRAWN_BY_NAME.has(word)) open.push(item);
        if (DRAWN_BY_NAME.has(word) && found instanceof PDFDict) open.push(...found.values());
      }
    }
    return found.sort();
  });
};
const labelsOf = async (bytes: Uint8Array) => {
  const document = await openPdfjs(bytes);
  const labels = await document.getPageLabels();
  await document.loadingTask.destroy();
  return labels;
};
/** Page labels as pdf.js shows them, and what hangs on layers. Both stand in lists that all files share. */
const changedPages = async (
  files: readonly Uint8Array[],
  documents: readonly PDFDocument[],
  result: { bytes: Uint8Array; notices: readonly PdfAppendNotice[] },
  after: PDFDocument,
): Promise<string[]> => {
  const [got, ...labels] = await Promise.all([result.bytes, ...files].map(labelsOf));
  /** pdf.js shows no label of a file with a wrong value, and a notice names this value. */
  const wrong = files.map((_, index) =>
    result.notices.some(
      (notice) =>
        notice.code === "document_entry_removed" && (notice.document ?? 0) === index && /^PageLabels\.(S|St|Nums)$/.test(notice.entry),
    ),
  );
  const listed = labels.some(Boolean) || wrong.includes(true);
  const layers = layersOf(after);
  const pages = documents.flatMap((document, file) => layersOf(document).map((layers, index) => ({ file, index, layers })));
  return [
    ...(listed === Boolean(got) ? [] : [`page labels: ${JSON.stringify(labels)} became ${JSON.stringify(got)}`]),
    ...pages.flatMap(({ file, index, layers: before }, position) => {
      const label = labels[file]?.[index] ?? String(index + 1);
      const now = layers[position] ?? [];
      return [
        ...(!got || wrong[file] || got[position] === label ? [] : [`page label ${label} became ${got[position]}`]),
        ...(String(before) === String(now) ? [] : [`file ${file}, page ${index + 1}: ${before} became ${now}`]),
      ];
    }),
  ];
};

/** A bookmark can also lose only its action. */
const codesOf = (kind: Holder["kind"]): PdfAppendNotice["code"][] => (kind === "bookmarks_removed" ? [kind, "links_removed"] : [kind]);

/** What is gone from the files although no notice names it. Empty when nothing is. */
export const missing = async (
  files: readonly Uint8Array[],
  result: { bytes: Uint8Array; notices: readonly PdfAppendNotice[] },
): Promise<string[]> => {
  const documents = await Promise.all(files.map(open));
  const whole = await open(result.bytes);
  const after = new Walk(whole, 0);
  after.run();
  const problems = await changedPages(files, documents, result, whole);
  /** What the files have together. The result cannot tell from which of them a thing came. */
  const all = new Map<string, { count: number; ways: string[]; holders: (Holder & { document: number })[] }>();
  const told = (document: number, kind: Holder["kind"]) =>
    result.notices.flatMap((notice) =>
      notice.document === document && "count" in notice && codesOf(kind).includes(notice.code) ? [notice.count] : [],
    );
  let offset = 0;
  for (const [index, document] of documents.entries()) {
    const walk = new Walk(document, offset, { index, notices: result.notices, first: documents[0]! });
    walk.run();
    offset += document.getPageCount();
    for (const [text, { count, ways }] of walk.facts) {
      const known = all.get(text) ?? { count: 0, ways: [], holders: [] };
      all.set(text, known);
      known.count += count;
      known.ways.push(...ways.map((way) => `file ${index}: ${way}`));
      for (const holder of walk.holders.get(text) ?? [])
        if (told(index, holder.kind).length > 0) known.holders.push({ ...holder, document: index });
    }
  }
  /** Links, bookmarks and places that are gone, for each file and kind. */
  const lost = new Map<string, Holder & { document: number; all: Set<object> }>();
  for (const [text, { count, ways, holders }] of all) {
    const gone = count - (after.facts.get(text)?.count ?? 0);
    if (gone <= 0) continue;
    // The same text can hang on a link and on a named place, and only one of them is gone.
    if (holders.length < gone) problems.push(`${text.slice(0, 200)}: ${count}, now ${count - gone} (${ways.join(", ")})`);
    else if (holders.length === gone)
      for (const holder of holders) {
        const key = `${holder.document} ${holder.kind}`;
        const known = lost.get(key) ?? { ...holder, all: new Set() };
        lost.set(key, known);
        known.all.add(holder.of);
      }
  }
  for (const { document, kind, all } of lost.values()) {
    const counted = told(document, kind).reduce((sum, count) => sum + count, 0);
    if (all.size > counted) problems.push(`file ${document}: ${kind} says ${counted}, but ${all.size} are gone`);
  }
  return problems;
};

/** The same file with an entry that nobody knows in every dictionary, each with a text of its own. */
export const marked = async (bytes: Uint8Array): Promise<Uint8Array> => {
  const document = await open(bytes);
  let count = 0;
  const seen = new Set<PDFObject>();
  const mark = (value: PDFObject) => {
    if (seen.has(value)) return;
    seen.add(value);
    const dict = value instanceof PDFStream ? value.dict : value;
    if (dict instanceof PDFDict) {
      for (const item of dict.values()) mark(item);
      dict.set(name("Mark"), PDFString.of(`mark ${++count}.`));
    } else if (dict instanceof PDFArray) for (const item of dict.asArray()) mark(item);
  };
  for (const [, value] of document.context.enumerateIndirectObjects()) mark(value);
  return document.save({ useObjectStreams: false, addDefaultPage: false, updateFieldAppearances: false });
};
