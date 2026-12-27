import { PDFArray, type PDFContext, PDFDict, type PDFName, type PDFObject, PDFRawStream, PDFRef } from "@cantoo/pdf-lib";
import { partOf } from "./roles";
import { eachPart, name, type Pace, partsOf, Refusal, type Source, type SourcePage } from "./source";

/**
 * The frame of a document: catalog, page tree, bookmarks, lists of names and other parts that describe all pages. The
 * result gets a frame of its own. Any object may refer to the old one, for example a signature that locks fields. A copy
 * of it would be a second document inside the result, so such a reference leads to the new part or nowhere.
 */

const TYPE = name("Type");
const PAGE = name("Page");
/** Parts that the result may have as well. */
const REBUILT = ["Outlines", "Names", "Dests", "PageLabels", "AcroForm", "OCProperties", "StructTreeRoot"] as const;
/** Lists that the result writes anew from all files. */
const NAMED = new Set(["Dests", "EmbeddedFiles"].map(name));
/** The part of the frame, named as in the catalog. `whole` is set for the object that the catalog itself names. */
export type FramePart = { part: string; whole: boolean };

const KINDS = new Map<PDFName, string>([
  [name("Outlines"), "Outlines"],
  [name("StructTreeRoot"), "StructTreeRoot"],
]);
const MAILING = new Set([name("DPart"), name("DPartRoot")]);
const ARTICLES = new Set([name("Thread"), name("Bead")]);
const TAG = name("StructElem");

/**
 * `appended`: of a file behind the first one, tags, articles and all lists of names stay out. `unmailed`: the parts of a
 * mailing stay out. That is so for such a file, and when pages move.
 */
export const frameOf = async (
  source: Source,
  pages: readonly SourcePage[],
  { appended, unmailed }: { appended: boolean; unmailed: boolean },
  pace: Pace,
): Promise<Map<PDFRef, FramePart>> => {
  const frame = new Map<PDFRef, FramePart>();
  /** `marks`: entries of such a part, one of which it must have. A damaged file may name something here that a page needs. */
  const add = (value: PDFObject | undefined, part: string, whole = false, marks?: readonly PDFName[]) => {
    if (!(value instanceof PDFRef) || frame.has(value)) return;
    const found = source.peek(value);
    // In a damaged file, a comment or its action can stand in the place of such a part. It stays what it is.
    if (found instanceof PDFDict && source.roles.has(found, "annotation", "action")) return;
    if (marks && found instanceof PDFDict && !source.roles.frame.has(value) && !marks.some((key) => found.has(key))) return;
    const type = found instanceof PDFDict ? source.peekValue(found.get(TYPE)) : undefined;
    if (!(found instanceof PDFDict || found instanceof PDFArray) || (type && !source.roles.frame.has(value))) return;
    frame.set(value, { part, whole });
  };
  const { catalog } = source;
  for (const key of REBUILT) add(catalog.get(name(key)), key, true);
  for (const [ref, kind] of source.roles.frame) {
    const part = KINDS.get(kind);
    if (part) add(ref, part, true);
    else if (unmailed && MAILING.has(kind)) add(ref, "DPartRoot");
    else if (appended && ARTICLES.has(kind)) add(ref, "Threads");
    else if (appended && kind === TAG) add(ref, "StructTreeRoot");
    if (pace.due) await pace.pause();
  }

  /** Follows references from part to part. */
  const follow = async (part: string, start: readonly (PDFObject | undefined)[], next: readonly string[], marks = next) => {
    const [keys, own] = [next.map(name), marks.map(name)];
    const seen = new Set<PDFObject>();
    const open = [...start];
    while (open.length > 0) {
      const value = open.pop();
      const found = source.peekValue(value);
      if (!found || seen.has(found)) continue;
      seen.add(found);
      add(value, part, false, own.length > 0 ? own : undefined);
      for (const item of source.array(found)) open.push(item);
      if (found instanceof PDFDict) for (const key of keys) open.push(found.get(key));
      if (pace.due) await pace.pause();
    }
  };
  const entry = (from: PDFObject | undefined, key: string) => {
    const found = source.peekValue(from);
    return found instanceof PDFDict ? found.get(name(key)) : undefined;
  };
  await follow("Outlines", [entry(catalog.get(name("Outlines")), "First")], ["First", "Next"], ["Title"]);
  const names = source.peekValue(catalog.get(name("Names")));
  if (names instanceof PDFDict)
    await follow(
      "Names",
      source
        .entries(names)
        .flatMap(([key, value]) => ((appended || NAMED.has(key)) && source.peekValue(value) instanceof PDFDict ? [value] : [])),
      ["Kids"],
      ["Kids", "Names"],
    );
  await follow("PageLabels", [catalog.get(name("PageLabels"))], ["Kids"], ["Kids", "Nums"]);
  if (unmailed)
    await follow(
      "DPartRoot",
      [catalog.get(name("DPartRoot")), ...pages.map((page) => page.dict.get(name("DPart")))],
      ["DPartRootNode", "DParts"],
      ["DPartRootNode", "DParts", "Start", "DPM"],
    );
  if (appended) {
    const tags = catalog.get(name("StructTreeRoot"));
    await follow("StructTreeRoot", [entry(tags, "ParentTree"), entry(tags, "IDTree")], ["Kids"], ["Kids", "Nums", "Names"]);
    await follow("Threads", [catalog.get(name("Threads"))], ["F", "N"], ["F", "R"]);
    await follow("SpiderInfo", [catalog.get(name("SpiderInfo"))], ["C"]);
    await follow("OCProperties", [entry(catalog.get(name("OCProperties")), "D")], []);
  }
  return frame;
};

/**
 * Checks the finished result once more: one catalog, only the pages that belong to it, and nothing that no part of the
 * file refers to. Gives all dictionaries that the result has.
 */
export const checkFrame = async (
  out: PDFContext,
  { root, info, pages, levels }: { root: PDFRef; info?: PDFObject; pages: readonly PDFRef[]; levels: ReadonlySet<PDFRef> },
  pace: Pace,
): Promise<ReadonlySet<PDFDict>> => {
  const own = new Set(pages);
  const get = (value: PDFObject | undefined) => (value instanceof PDFRef ? out.lookup(value) : value);
  const reached = new Set<PDFRef>([root]);
  const dicts = new Set<PDFDict>();
  if (info instanceof PDFRef) reached.add(info);
  // A set also visits what is added on the way.
  for (const ref of reached) {
    const value = out.lookup(ref);
    const top = value instanceof PDFRawStream ? value.dict : value;
    eachPart(value, (part) => {
      if (part instanceof PDFRef) {
        reached.add(part);
        return;
      }
      dicts.add(part);
      // Private data can have a `Type` with the same name.
      const kind = partOf(part, get);
      const at = part === top ? ref : undefined;
      const fits =
        kind === name("Catalog") ? at === root : kind === name("Pages") ? at && levels.has(at) : kind === PAGE ? at && own.has(at) : true;
      if (!fits) throw new Refusal("DAMAGED", "The file refers to its own frame in an unusual way.");
    });
    if (pace.due) await pace.pause();
  }
  if (pages.some((page) => !reached.has(page))) throw new Refusal("DAMAGED", "A page got lost.");
  for (const [ref] of out.enumerateIndirectObjects()) if (!reached.has(ref)) out.delete(ref);
  return dicts;
};

/** False when the finished result has the content of an attached file that no description in it names. */
export const hasOnlyShownFiles = (out: PDFContext, dicts: ReadonlySet<PDFDict>): boolean => {
  const shown = new Set<PDFObject>();
  /** Many descriptions can share one long list, so nothing is gone through again unless it is nearer than before. */
  const depths = new Map<PDFObject, number>();
  const add = (value: PDFObject | undefined, depth = 0) => {
    if (!value || (depths.get(value) ?? 4) <= depth) return;
    depths.set(value, depth);
    shown.add(value);
    const found = value instanceof PDFRef ? out.lookup(value) : value;
    if (depth < 3) for (const item of partsOf(found)) add(item, depth + 1);
  };
  for (const dict of dicts) if (dict.has(name("EF"))) for (const key of ["EF", "RF"]) add(dict.get(name(key)));
  return out
    .enumerateIndirectObjects()
    .every(([ref, value]) => !(value instanceof PDFRawStream) || value.dict.get(TYPE) !== name("EmbeddedFile") || shown.has(ref));
};
