import { PDFArray, PDFDict, type PDFName, type PDFObject } from "@cantoo/pdf-lib";
import { name, type Pace, type Source } from "./source";

/**
 * What becomes of an entry that stands once in a file and can count for all of its pages:
 * - `each`: kept for every file. It is written anew from all files, or moved to the pages and links. The form is kept from
 *   the first file. No other file can have fields, so the empty list of its fields goes without a notice.
 * - `first`: kept from the first file. It changes nothing for the pages of the other files.
 * - `all`: kept from the first file, and it now counts for the other files as well. A notice says so.
 * - `gone`: left out. A notice says so.
 *
 * `first` and `all` of the other files are left out, and a notice says so. Only a `general` value needs none when the first
 * file has the same one: it names nothing in its file. A value that names something of its `own` file, such as a page, a
 * field or a script, means something else in each file, also when the text is the same.
 */
export type Decision = "each" | "first" | "all" | "gone";
type Row = [entry: string, decision: "each" | "gone"] | [entry: string, decision: "first" | "all", value: "general" | "own"];

/**
 * All entries of the catalog in ISO 32000-2, of its lists of names and of its form. When several files
 * come together or pages move, an entry that is not in this table is `gone`: nobody knows what it does to other pages, or
 * whether it names pages by their old position.
 */
const ROWS: Row[] = [
  ["Type", "each"],
  ["Version", "each"], // The result says the highest version.
  ["Pages", "each"],
  ["PageLabels", "each"],
  ["Outlines", "each"],
  ["Dests", "each"],
  ["AF", "each"],
  ["OCProperties", "each"], // `writeLayers` reports what one list of layers cannot say for all files.
  ["URI", "each"], // The start of relative links goes into the links.
  ["Extensions", "first", "general"], // Only names additions to the standard.
  ["PageLayout", "first", "general"], // How the window shows pages at first.
  ["PageMode", "first", "general"], // Which list the window shows at first.
  ["Threads", "first", "own"], // Each article names its own places on pages.
  ["StructTreeRoot", "first", "own"], // Each tag names its own page.
  ["Metadata", "first", "own"], // Title, author and dates. Draws and does nothing.
  ["SpiderInfo", "first", "own"], // Where pages of the web came from.
  ["PieceInfo", "first", "own"], // Private data of programs.
  ["Requirements", "first", "own"], // What a program must be able to do for the first file. The result still needs that.
  ["NeedsRendering", "first", "general"], // Only counts together with XFA, which is gone.
  ["DSS", "first", "own"], // Certificates for the signatures of the first file.
  ["DPartRoot", "first", "own"], // Each part of a mailing names its own pages.
  ["Lang", "all", "general"], // The language in which a program reads all pages aloud.
  ["MarkInfo", "all", "general"], // Says that tags describe all content. Screen readers may then skip pages without tags.
  ["OutputIntents", "all", "general"], // The colors for which all pages are made.
  ["ViewerPreferences", "all", "general"], // Also settings for printing and the direction of reading.
  ["AA", "all", "own"], // Runs when somebody closes, saves or prints the document.
  ["OpenAction", "all", "own"], // Runs when the document opens.
  ["Legal", "all", "own"], // Says what the document does not have, for example scripts.
  ["Collection", "all", "own"], // Viewers show a list of files in place of the pages.
  ["Perms", "gone"], // Rights that hold only for the signed file.

  ["Names", "each"],
  ["Names.Dests", "each"],
  ["Names.EmbeddedFiles", "each"],
  // Scripts find these by name. No page looks here.
  ["Names.AP", "first", "own"],
  ["Names.Pages", "first", "own"],
  ["Names.Templates", "first", "own"],
  ["Names.Renditions", "first", "own"],
  ["Names.IDS", "first", "own"],
  ["Names.URLS", "first", "own"],
  ["Names.AlternatePresentations", "first", "own"],
  ["Names.JavaScript", "all", "own"], // Runs when the document opens, and can change all fields.

  ["AcroForm", "each"],
  ["AcroForm.Fields", "each"],
  ["AcroForm.CO", "each"],
  ["AcroForm.SigFlags", "each"],
  // For all fields of the first file. Comments of another file may need its fonts. `comment_look_changed` says so.
  ["AcroForm.DR", "first", "own"],
  ["AcroForm.DA", "first", "general"],
  ["AcroForm.Q", "first", "general"],
  ["AcroForm.NeedAppearances", "first", "general"],
  ["AcroForm.XFA", "gone"],
];
export const ENTRIES = new Map(ROWS.map(([entry, decision, value]) => [entry, { decision, general: value === "general" }]));

/**
 * What becomes of the kinds of action in ISO 32000-2 when files are appended, wherever such an action stands:
 * - `each`: acts only on what it names in its own file, or opens something else. `Copier` moves the names.
 * - `first`: acts on the form, which only the first file has. It is left out of the other files, and a notice says so.
 * - `all`: can act on the pages and fields of all files. It stays, and a notice says so.
 * - `gone`: left out, and a notice says so. This is also for a kind that is not in this table.
 */
export const ACTIONS = new Map<string, Decision>([
  ["GoTo", "each"],
  ["GoToR", "each"], // Opens another file.
  ["GoToE", "each"],
  ["GoToDp", "each"],
  ["Launch", "each"], // Starts a program.
  ["Thread", "each"],
  ["URI", "each"],
  ["Sound", "each"],
  ["Movie", "each"], // One that finds its movie by the title is gone.
  ["Hide", "each"], // In another file than the first, the names of fields go.
  ["SubmitForm", "first"], // Reported when it sends the whole document.
  ["ResetForm", "first"],
  ["ImportData", "first"],
  ["SetOCGState", "each"],
  ["Rendition", "each"], // Its script counts as `JavaScript`.
  ["Trans", "each"], // Changes how the next page appears.
  ["GoTo3DView", "each"],
  ["RichMediaExecute", "each"],
  ["Named", "all"], // For example the first page, the last page or printing. `NextPage` and `PrevPage` need no notice.
  ["JavaScript", "all"], // Names fields by text.
]);

/** `strict`: the result has pages of several files, or pages stand elsewhere. */
export const decisionOf = (entry: string, strict: boolean): Decision => ENTRIES.get(entry)?.decision ?? (strict ? "gone" : "first");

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

/** An entry with its name as in the table, and the dictionary that it stands in. */
export type Entry = { entry: string; dict: PDFDict; key: PDFName; value: PDFObject };
/** The entries that a file has. */
export const entriesOf = (source: Source): Entry[] => {
  const found: Entry[] = [];
  const add = (dict: PDFDict | undefined, path = "") => {
    for (const [key, item] of source.entries(dict)) {
      const value = source.get(item);
      if (dict && value) found.push({ entry: path + source.nameOf(key), dict, key, value });
    }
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
  OCProperties: "OCGs D Configs",
  "OCProperties.D": "Name Creator BaseState ON OFF Intent AS Order ListMode RBGroups Locked",
  URI: "Base",
  PageLabels: "Kids Nums Limits",
  Label: "Type S P St",
  "Names.Dests": "Kids Names Limits",
  "Names.EmbeddedFiles": "Kids Names Limits",
};
const KNOWN = new Map(Object.entries(WRITTEN).map(([part, keys]) => [part, new Set(keys.split(" "))]));
/** Entries of the page tree that the result writes itself. */
export const LEVEL_ENTRIES: ReadonlySet<PDFName> = new Set(WRITTEN.Pages.split(" ").map(name));

/**
 * What programs added to such parts. The file keeps what they added to its list of bookmarks, to its list of layers or to the
 * top of its page tree if `bookmarks`, `layers` or `top` is set. `several`: the start of relative links is gone.
 */
export const addedEntries = async (
  source: Source,
  { bookmarks, layers, top, several }: { bookmarks: boolean; layers: boolean; top: boolean; several: boolean },
  pace: Pace,
): Promise<ReadonlySet<string>> => {
  const found = new Set<string>();
  const seen = new Map<string, Set<PDFDict>>();
  const look = (part: keyof typeof WRITTEN, dict: PDFDict | undefined, shown: string = part) => {
    const known = seen.get(part) ?? new Set();
    seen.set(part, known);
    if (!dict || known.has(dict)) return false;
    known.add(dict);
    for (const [key, value] of source.entries(dict))
      if (!KNOWN.get(part)!.has(source.nameOf(key)) && source.get(value)) found.add(`${shown}.${source.nameOf(key)}`);
    return true;
  };
  const { catalog } = source;
  look("Trailer", source.trailer);
  const root = source.dict(catalog.get(name("Pages")));
  for (const level of source.levels) if (!top || level !== root) look("Pages", level);
  if (!bookmarks) look("Outlines", source.dict(catalog.get(name("Outlines"))));
  if (!layers) {
    const list = source.dict(catalog.get(name("OCProperties")));
    look("OCProperties", list);
    look("OCProperties.D", source.dict(list?.get(name("D"))));
  }
  if (several) look("URI", source.dict(catalog.get(name("URI"))));
  const names = source.dict(catalog.get(name("Names")));
  const trees = [
    ["PageLabels", catalog.get(name("PageLabels"))],
    ["Names.Dests", names?.get(name("Dests"))],
    ["Names.EmbeddedFiles", names?.get(name("EmbeddedFiles"))],
  ] as const;
  for (const [part, tree] of trees) {
    const open = [tree];
    while (open.length > 0) {
      const node = source.dict(open.pop());
      if (look(part, node)) for (const kid of source.array(node!.get(name("Kids")))) open.push(kid);
      if (pace.due) await pace.pause();
    }
  }
  for (const [, label] of source.tree(trees[0][1], "Nums")) look("Label", source.dict(label), "PageLabels");
  return found;
};

/** Both files say the same, and it is right for both, so nothing is lost or new. */
export const sameValue = (entry: string, a: PDFObject | undefined, b: PDFObject | undefined) => {
  if (!ENTRIES.get(entry)?.general) return false;
  // These settings can name pages for the print dialog.
  if (entry === "ViewerPreferences" && a instanceof PDFDict && a.has(name("PrintPageRange"))) return false;
  return String(a) === String(b) && !/ R\b/.test(String(a));
};

/** Settings that only change the window around the pages. */
const WINDOW = new Set([
  "HideToolbar",
  "HideMenubar",
  "HideWindowUI",
  "FitWindow",
  "CenterWindow",
  "DisplayDocTitle",
  "NonFullScreenPageMode",
]);
/** Some values of an entry that is for `all` do nothing to the pages of other files. */
export const countsForAll = (source: Source, entry: string, value: PDFObject): boolean => {
  const dict = value instanceof PDFDict ? value : undefined;
  if (entry === "MarkInfo") return String(source.get(dict?.get(name("Marked")))) === "true";
  if (entry === "ViewerPreferences") return source.entries(dict).some(([key]) => !WINDOW.has(source.nameOf(key)));
  // The place where the document opens.
  if (entry === "OpenAction")
    return !(value instanceof PDFArray || (source.get(dict?.get(name("S"))) === name("GoTo") && !dict?.has(name("Next"))));
  return true;
};
