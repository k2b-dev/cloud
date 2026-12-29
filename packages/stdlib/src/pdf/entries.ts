import { PDFArray, type PDFDict, PDFName, PDFNumber, type PDFObject } from "@cantoo/pdf-lib";
import { name, type Pace, perSource, type Source } from "./source";

/**
 * What becomes of an entry that stands once in a file:
 * - `kept`: it says the same in the result.
 * - `anew`: the result gets one of its own, made from the old one.
 * - `gone`: left out, and a notice says so.
 */
export type Decision = "kept" | "anew" | "gone";

/**
 * All entries of the catalog in ISO 32000-2, of its lists of names and of its form. When pages move, an entry that is not
 * in this table is `gone`: nobody knows whether it names pages by their old position.
 *
 * `leftOut` says what happens when the result does not have all pages, if that is something else. An entry that can hold
 * something of any page goes then. What is `anew` loses only what belongs to the pages that are left out.
 */
const ROWS: [entry: string, decision: Decision, leftOut?: Decision][] = [
  ["Type", "anew"],
  ["Version", "anew"], // The result says it at its start.
  ["Pages", "anew"],
  ["PageLabels", "anew"],
  ["Outlines", "anew"],
  ["Dests", "anew"],
  ["AF", "anew"],
  ["OCProperties", "anew"],
  ["URI", "kept"], // The start of relative links.
  ["Extensions", "kept"], // Only names additions to the standard.
  ["PageLayout", "kept"], // How the window shows pages at first.
  ["PageMode", "kept"], // Which list the window shows at first.
  ["Threads", "kept", "gone"], // Each article names its own places on pages, and leads from one page to the next.
  // Each tag names its own page. The order of the tags stays, and a notice says so. One tag can describe many pages and lead to anything,
  // so nobody can tell for sure what of the tree belongs to some pages only.
  ["StructTreeRoot", "anew", "gone"],
  ["Metadata", "kept"], // Title, author and dates.
  ["SpiderInfo", "kept", "gone"], // Where pages of the web came from.
  ["PieceInfo", "kept", "gone"], // Private data of programs. Some store the whole document here once more.
  ["Requirements", "kept"], // What a program must be able to do.
  ["NeedsRendering", "kept"], // Only counts together with XFA, which is gone.
  ["DSS", "kept", "gone"], // Certificates for signatures.
  ["DPartRoot", "kept", "gone"], // Each part of a mailing names its own pages. When pages move, it goes with a notice.
  ["Lang", "kept"],
  ["MarkInfo", "kept"], // Says that tags describe all content.
  ["OutputIntents", "kept"], // The colors for which the pages are made.
  ["ViewerPreferences", "kept"], // Settings for the window and for printing. The pages for the print dialog go when pages move.
  ["AA", "kept"], // Runs when somebody closes, saves or prints the document.
  ["OpenAction", "anew"], // Runs when the document opens.
  ["Legal", "kept"], // Says what the document does not have, for example scripts.
  ["Collection", "kept"], // Viewers show a list of files in place of the pages.
  ["Perms", "gone"], // Rights that hold only for the signed file.

  ["Names", "anew"],
  ["Names.Dests", "anew"],
  ["Names.EmbeddedFiles", "anew"],
  // Scripts find these by name.
  ["Names.AP", "kept", "gone"],
  ["Names.Pages", "kept", "gone"],
  ["Names.Templates", "kept", "gone"],
  ["Names.Renditions", "kept", "gone"],
  ["Names.IDS", "kept", "gone"],
  ["Names.URLS", "kept", "gone"],
  ["Names.AlternatePresentations", "kept", "gone"],
  ["Names.JavaScript", "kept"], // Runs when the document opens.

  ["AcroForm", "anew"],
  ["AcroForm.Fields", "anew"],
  ["AcroForm.CO", "anew"],
  ["AcroForm.SigFlags", "anew"],
  ["AcroForm.DR", "kept"],
  ["AcroForm.DA", "kept"],
  ["AcroForm.Q", "kept"],
  ["AcroForm.NeedAppearances", "kept"],
  ["AcroForm.XFA", "gone"],
];
export const ENTRIES: ReadonlyMap<string, Decision> = new Map(ROWS.map(([entry, decision]) => [entry, decision]));
/** The same for a result that does not have all pages. */
export const LEFT_OUT: ReadonlyMap<string, Decision> = new Map(ROWS.map(([entry, decision, leftOut]) => [entry, leftOut ?? decision]));

/**
 * What cannot count for several files together:
 * - `Collection`: viewers would show the list of files in place of all pages.
 * - `URI`: the links of each file have a start of their own. They get their whole address.
 * - `MarkInfo`: the result has no tags.
 */
const ONLY_ALONE: ReadonlySet<string> = new Set(["Collection", "URI", "MarkInfo"]);
/** What the result writes anew, but only from the first of several files. */
const OF_FIRST: ReadonlySet<string> = new Set(["OpenAction", "AcroForm"]);
/**
 * `strict`: pages stand elsewhere. `partial`: some of them are left out. `joining`: the file becomes one with others. What a document
 * has only once then comes from the first file, and `isLater` stands for all others.
 */
export const decisionOf = (
  entry: string,
  { strict, partial, joining, isLater }: { strict: boolean; partial?: unknown; joining?: unknown; isLater?: boolean },
): Decision => {
  const decision = (partial ? LEFT_OUT : ENTRIES).get(entry) ?? (strict ? "gone" : "kept");
  if (!joining) return decision;
  if (ONLY_ALONE.has(entry)) return "gone";
  return isLater && (decision === "kept" || OF_FIRST.has(entry)) ? "gone" : decision;
};

/**
 * All entries of a page in ISO 32000-2. None of them names a page by its position. Only `DPart` depends on the order of the
 * pages: it leads to a part of a mailing, which says at which page it starts and ends.
 */
export const PAGE_ENTRIES: ReadonlySet<string> = new Set([
  "Type",
  "Parent",
  "LastModified",
  "Resources",
  "MediaBox",
  "CropBox",
  "BleedBox",
  "TrimBox",
  "ArtBox",
  "BoxColorInfo",
  "Contents",
  "Rotate",
  "Group",
  "Thumb",
  "B", // The parts of articles on the page. Each names its page and the next part, whatever the order of the pages is.
  "Dur",
  "Trans", // How this page appears, whatever page comes before it.
  "Annots",
  "AA",
  "Metadata",
  "PieceInfo",
  "StructParents", // A number in the list of tags, not a page number.
  "ID",
  "PZ",
  "SeparationInfo", // Names the pages for the other colors of the same page.
  "Tabs",
  "TemplateInstantiated",
  "PresSteps",
  "UserUnit",
  "VP",
  "AF",
  "OutputIntents",
  "DPart",
]);

/** The entries that a file has, named as in the table. */
export const entriesOf = (source: Source): ReadonlyMap<string, PDFObject> => {
  const found = new Map<string, PDFObject>();
  const add = (dict: PDFDict | undefined, path = "") => {
    for (const [key, value] of source.entries(dict)) if (source.get(value)) found.set(path + source.nameOf(key), value);
  };
  add(source.catalog);
  for (const part of ["Names", "AcroForm"]) add(source.dict(source.catalog.get(name(part))), `${part}.`);
  return found;
};

/**
 * Parts that the result does not take over but writes anew, with the entries that this looks at. A program can add others.
 * They go with a notice.
 */
const WRITTEN = {
  Trailer: "Size Prev Root Encrypt Info ID XRefStm Type W Index Length Filter DecodeParms DocChecksum",
  Pages: "Type Parent Kids Count Resources MediaBox CropBox Rotate",
  Outlines: "Type First Last Count",
  PageLabels: "Kids Nums Limits Type S P St",
  "Names.Dests": "Kids Names Limits",
  "Names.EmbeddedFiles": "Kids Names Limits",
};
/** What such an entry can hold so that nothing is lost with it. The others are read, and end with `DAMAGED` when they do not fit. */
const FITS: Record<string, (value: PDFObject) => boolean> = {
  Type: (value) => value instanceof PDFName,
  Count: (value) => value instanceof PDFNumber,
  Limits: (value) => value instanceof PDFArray,
};
const KNOWN = new Map(Object.entries(WRITTEN).map(([part, keys]) => [part, new Set(keys.split(" "))]));
/** Entries of the page tree that the result writes itself. */
export const LEVEL_ENTRIES: ReadonlySet<PDFName> = new Set(WRITTEN.Pages.split(" ").map(name));

/**
 * Notes what is in a part and that this does not know, and what stands there in the place of something that the result writes anew.
 * False when the part was looked at before.
 */
const looker = (source: Source) => {
  const found = new Set<string>();
  const seen = new Set<PDFDict>();
  /** `keeps`: the result takes over what a program added. */
  const look = (part: keyof typeof WRITTEN, dict: PDFDict | undefined, keeps = false) => {
    if (!dict || seen.has(dict)) return false;
    seen.add(dict);
    for (const [key, value] of source.entries(dict)) {
      const [entry, item] = [source.nameOf(key), source.get(value)];
      if (KNOWN.get(part)!.has(entry) ? item && FITS[entry]?.(item) === false : !keeps) found.add(`${part}.${entry}`);
    }
    return true;
  };
  return { found, look };
};
/** What programs added to the lists of names and numbers. */
const addedToLists = perSource(async (source: Source, pace: Pace) => {
  const { catalog } = source;
  const names = source.dict(catalog.get(name("Names")));
  const { found, look } = looker(source);
  const trees: readonly (readonly [keyof typeof WRITTEN, PDFObject | undefined])[] = [
    ["PageLabels", catalog.get(name("PageLabels"))],
    ["Names.Dests", names?.get(name("Dests"))],
    ["Names.EmbeddedFiles", names?.get(name("EmbeddedFiles"))],
  ];
  for (const [part, tree] of trees) {
    const open = [tree];
    while (open.length > 0) {
      const node = source.dict(open.pop());
      if (look(part, node)) for (const kid of source.array(node!.get(name("Kids")))) open.push(kid);
      if (pace.due) await pace.pause();
    }
    if (part === "PageLabels") for (const [, label] of source.tree(tree, "Nums")) look(part, source.dict(label));
  }
  return found;
});

/**
 * What programs added to such parts. The file keeps what they added to its list of bookmarks or to the top of its page tree if
 * `bookmarks` or `top` is set.
 */
export const addedEntries = async (
  source: Source,
  { bookmarks, top }: { bookmarks: boolean; top: boolean },
  pace: Pace,
): Promise<ReadonlySet<string>> => {
  const { found, look } = looker(source);
  look("Trailer", source.trailer);
  const root = source.dict(source.catalog.get(name("Pages")));
  for (const level of source.levels) look("Pages", level, top && level === root);
  look("Outlines", source.dict(source.catalog.get(name("Outlines"))), bookmarks);
  return new Set([...found, ...(await addedToLists(source, pace))]);
};
