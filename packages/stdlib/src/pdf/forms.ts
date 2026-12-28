import { PDFArray, PDFDict, PDFName, type PDFObject, PDFRef } from "@cantoo/pdf-lib";
import { allRoles } from "./grammar";
import { isTag } from "./leave-out";
import { eachPart, name, type Pace, perSource, Refusal, type Source, type SourcePage } from "./source";

const SUBTYPE = name("Subtype");
const KIDS = name("Kids");
/** Lists of what the content of a page can use. Colors come last, because the others can name them as well. */
export const GROUPS = new Set(["XObject", "Font", "Pattern", "ExtGState", "Shading", "Properties", "ColorSpace"].map(name));

/**
 * The file writes something in a way that nobody can place. It could belong to a page that is left out, so guessing would hide it
 * in the result, or lose something of the pages that stay.
 */
export const strange = (what: string) => new Refusal("UNSUPPORTED", `Nobody can tell to which page this belongs: ${what}.`);

/** Something outside of the tags leads to an object that is only a reference to another one. No tags come into the result. */
const hasTwoNumbers = async (source: Source, pace: Pace) => {
  const twice = new Set<PDFObject>();
  for (const ref of source.refs()) {
    if (source.peek(ref) instanceof PDFRef) twice.add(ref);
    if (pace.due) await pace.pause();
  }
  if (twice.size === 0) return false;
  const roles = await allRoles(source, pace);
  const tags = source.catalog.get(name("StructTreeRoot"));
  const reached = new Set<PDFRef>();
  const add = (part: PDFObject) => {
    if (part instanceof PDFRef && part !== tags) reached.add(part);
  };
  for (const part of [...source.trailer.values(), ...source.catalog.values()]) eachPart(part, add);
  // A set also visits what is added on the way.
  for (const ref of reached) {
    const found = source.get(ref);
    if (!(found instanceof PDFDict && isTag(source, roles, found))) {
      if (twice.has(ref)) return true;
      if (found !== source.catalog) eachPart(found, add);
    }
    if (pace.due) await pace.pause();
  }
  return false;
};

/**
 * What hangs on pages must have the usual form before pages are left out. Layers have their own checks where they are read, and the tags go.
 * Results with all pages do not need this: they keep such things as they are.
 */
export const checkForms = perSource(async (source: Source, pages: readonly SourcePage[], pace: Pace): Promise<void> => {
  // Everything here compares objects by their number, and this would give one object two of them.
  if (await hasTwoNumbers(source, pace)) throw strange("an object that is only a reference to another one");
  // A comment without a place (`Rect`) belongs to the page that lists it. Acrobat and macOS write the windows of comments this way.
  for (const [index, page] of pages.entries()) {
    for (const value of source.items(page.dict, name("Annots"))) {
      const found = source.get(value);
      if (found && !(found instanceof PDFDict && source.get(found.get(SUBTYPE)) instanceof PDFName))
        throw strange(`something among the comments of page ${index + 1} that does not say what it is`);
    }
    if (pace.due) await pace.pause();
  }
  const isList = (value: PDFObject | undefined) => value === undefined || value instanceof PDFArray;
  for (const [dict, roles] of (await allRoles(source, pace)).all()) {
    if (roles.includes("annotation") && !isList(source.get(dict.get(KIDS)))) throw strange("fields that are not in a list");
    if (roles.includes("resources"))
      for (const key of GROUPS) {
        const group = source.get(dict.get(key));
        if (group && !(group instanceof PDFDict)) throw strange("a list of pictures or fonts of another kind");
      }
    if (pace.due) await pace.pause();
  }
});
