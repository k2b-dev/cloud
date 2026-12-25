import { PDFArray, PDFDict, type PDFObject } from "@cantoo/pdf-lib";
import { name, type Source } from "./source";

/**
 * What becomes of an entry that stands once in a file and can count for all of its pages:
 * - `each`: kept for every file. It is written anew from all files, or moved to the pages, fields, notes and links.
 * - `first`: kept from the first file. It changes nothing for the pages of the other files.
 * - `all`: kept from the first file, and it now counts for the other files as well. A notice says so.
 * - `gone`: left out. A notice says so.
 *
 * `first` and `all` of the other files are left out, and a notice says so.
 */
export type Decision = "each" | "first" | "all" | "gone";

/**
 * All entries of the catalog in ISO 32000-2, of its lists of names and of its form. With several files, an entry that is
 * not in this table is `gone`, because nobody knows what it does to the pages of another file.
 */
export const ENTRIES = new Map<string, Decision>([
  ["Type", "each"],
  ["Version", "each"], // The result says the highest version.
  ["Pages", "each"],
  ["PageLabels", "each"],
  ["Outlines", "each"],
  ["Dests", "each"],
  ["AF", "each"],
  ["OCProperties", "each"], // `writeLayers` reports what one list of layers cannot say for all files.
  ["URI", "each"], // The start of relative links goes into the links.
  ["Extensions", "first"], // Only names additions to the standard.
  ["PageLayout", "first"], // How the window shows pages at first.
  ["PageMode", "first"], // Which list the window shows at first.
  ["Threads", "first"], // Each article names its own places on pages.
  ["StructTreeRoot", "first"], // Each tag names its own page.
  ["Metadata", "first"], // Title, author and dates. Draws and does nothing.
  ["SpiderInfo", "first"], // Where pages of the web came from.
  ["PieceInfo", "first"], // Private data of programs.
  ["Requirements", "first"], // What a program must be able to do for the first file. The result still needs that.
  ["NeedsRendering", "first"], // Only counts together with XFA, which is gone.
  ["DSS", "first"], // Certificates for the signatures of the first file.
  ["DPartRoot", "first"], // Each part of a mailing names its own pages.
  ["Lang", "all"], // The language in which a program reads all pages aloud.
  ["MarkInfo", "all"], // Says that tags describe all content. Screen readers may then skip pages without tags.
  ["OutputIntents", "all"], // The colors for which all pages are made.
  ["ViewerPreferences", "all"], // Also settings for printing and the direction of reading.
  ["AA", "all"], // Runs when somebody closes, saves or prints the document.
  ["OpenAction", "all"], // Runs when the document opens.
  ["Legal", "all"], // Says what the document does not have, for example scripts.
  ["Collection", "all"], // Viewers show a list of files in place of the pages.
  ["Perms", "gone"], // Rights that hold only for the signed file.

  ["Names", "each"],
  ["Names.Dests", "each"],
  ["Names.EmbeddedFiles", "each"],
  // Scripts find these by name. No page looks here.
  ["Names.AP", "first"],
  ["Names.Pages", "first"],
  ["Names.Templates", "first"],
  ["Names.Renditions", "first"],
  ["Names.IDS", "first"],
  ["Names.URLS", "first"],
  ["Names.AlternatePresentations", "first"],
  ["Names.JavaScript", "all"], // Runs when the document opens, and can change all fields.

  ["AcroForm", "each"],
  ["AcroForm.Fields", "each"],
  ["AcroForm.CO", "each"],
  ["AcroForm.SigFlags", "each"],
  ["AcroForm.DR", "each"], // A font whose name another file uses gets a new name.
  ["AcroForm.DA", "each"], // Goes into the fields.
  ["AcroForm.Q", "each"], // Goes into the fields.
  ["AcroForm.NeedAppearances", "all"], // `writeForms` decides and reports it, for each file whose fields it changes.
  ["AcroForm.XFA", "gone"],
]);

/**
 * What becomes of the kinds of action in ISO 32000-2 when files are appended, wherever such an action stands:
 * - `each`: acts only on what it names in its own file, or opens something else. `Copier` moves the names.
 * - `all`: can act on the pages and fields of all files. It stays, and a notice says so.
 * - `gone`: left out, and a notice says so. This is also for a kind that is not in this table.
 */
export const ACTIONS = new Map<string, Exclude<Decision, "first">>([
  ["GoTo", "each"],
  ["GoToR", "each"], // Opens another file.
  ["GoToE", "each"],
  ["GoToDp", "each"],
  ["Launch", "each"], // Starts a program.
  ["Thread", "each"],
  ["URI", "each"],
  ["Sound", "each"],
  ["Movie", "each"], // One that finds its movie by the title is gone.
  ["Hide", "each"],
  ["SubmitForm", "each"], // Reported when no list can limit it.
  ["ResetForm", "each"], // Reported when no list can limit it.
  ["SetOCGState", "each"],
  ["Rendition", "each"], // Its script counts as `JavaScript`.
  ["Trans", "each"], // Changes how the next page appears.
  ["GoTo3DView", "each"],
  ["RichMediaExecute", "each"],
  ["Named", "all"], // For example the first page, the last page or printing. `NextPage` and `PrevPage` need no notice.
  ["JavaScript", "all"], // Names fields by text. A script that only formats its own field needs no notice.
  ["ImportData", "gone"], // The data names its fields itself, in another file.
]);

export const decisionOf = (entry: string, several: boolean): Decision => ENTRIES.get(entry) ?? (several ? "gone" : "first");

/** The entries that a file has, named as in the table. */
export const entriesOf = (source: Source): Map<string, PDFObject> => {
  const found = new Map<string, PDFObject>();
  const add = (dict: PDFDict | undefined, path = "") => {
    for (const [key, entry] of dict?.entries() ?? []) {
      const value = source.get(entry);
      if (value) found.set(path + key.decodeText(), value);
    }
  };
  add(source.catalog);
  for (const part of ["Names", "AcroForm"]) add(source.dict(source.catalog.get(name(part))), `${part}.`);
  return found;
};

/** The same value, so that nothing is lost or new. Values that refer to other objects count as different. */
export const sameValue = (a: PDFObject | undefined, b: PDFObject | undefined) => String(a) === String(b) && !/ R\b/.test(String(a));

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
  if (entry === "ViewerPreferences") return dict?.keys().some((key) => !WINDOW.has(key.decodeText())) === true;
  // The place where the document opens.
  if (entry === "OpenAction")
    return !(value instanceof PDFArray || (source.get(dict?.get(name("S"))) === name("GoTo") && !dict?.has(name("Next"))));
  return true;
};
