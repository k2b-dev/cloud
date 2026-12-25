import {
  PDFArray,
  PDFBool,
  type PDFContext,
  PDFDict,
  PDFHexString,
  PDFName,
  PDFNull,
  PDFNumber,
  type PDFObject,
  type PDFRef,
  PDFString,
} from "@cantoo/pdf-lib";
import type { PdfFieldInfo, PdfNotice } from "./contracts";
import { allPages, altered, type Copier, headOf, pageOf } from "./copy";
import { decisionOf } from "./entries";
import { pageOfTag } from "./files";
import { isText, name, type Pace, perSource, type Source, type SourcePage, textOf } from "./source";

/** The parts of a document that lie beside its pages. Each function writes its part of the result from all files. */

type Notify = (notice: PdfNotice) => void;
type Field = PdfFieldInfo & { signed: boolean };

const KINDS: Record<string, PdfFieldInfo["kind"]> = { "/Tx": "text", "/Btn": "button", "/Ch": "choice", "/Sig": "signature" };
const KIDS = name("Kids");
const PARENT = name("Parent");
const T = name("T");
const FT = name("FT");
const V = name("V");
const DA = name("DA");
const Q = name("Q");
const OCGS = name("OCGs");
const NEXT = name("Next");
const FIRST = name("First");
const PREV = name("Prev");
const LAST = name("Last");
const COUNT = name("Count");
const DEST = name("Dest");
const RECT = name("Rect");
const AP = name("AP");
const NEED_APPEARANCES = name("NeedAppearances");
const A = name("A");
const D = name("D");

const arrayOf = (context: PDFContext, values: readonly PDFObject[]) => {
  const out = PDFArray.withContext(context);
  for (const value of values) out.push(value);
  return out;
};

const formOf = (source: Source) => source.dict(source.catalog.get(name("AcroForm")));
const namesOf = (source: Source) => source.dict(source.catalog.get(name("Names")));

/** In damaged files a field names something else as the level above it, for example a font that a page needs. */
const isLevel = (source: Source, dict: PDFDict | undefined): dict is PDFDict => {
  const type = dict && source.get(dict.get(name("Type")));
  return dict !== undefined && [T, FT, V, KIDS, PARENT].some((key) => dict.has(key)) && type !== name("Page") && type !== name("Pages");
};
/**
 * Fields, their places on a page and all levels above them, each with its top level. Everything else that lies on a page
 * is not in it.
 */
const levelsOf = async (source: Source, values: Iterable<PDFObject>, pace: Pace): Promise<Map<PDFObject, PDFObject>> => {
  const tops = new Map<PDFObject, PDFObject>();
  for (const value of values) {
    if (pace.due) await pace.pause();
    const first = source.dict(value);
    // A comment has `T` as well, for its author.
    const kind = first && source.get(first.get(name("Subtype")));
    if (!first || !(kind === name("Widget") || first.has(FT) || (first.has(T) && !kind))) continue;
    const path = new Set<PDFObject>();
    let top = value;
    for (let next: PDFObject | undefined = value; next; ) {
      const known = tops.get(next);
      top = known ?? next;
      if (known) break;
      path.add(next);
      const parent: PDFObject | undefined = source.dict(next)?.get(PARENT);
      next = parent && isLevel(source, source.dict(parent)) && !path.has(parent) ? parent : undefined;
    }
    for (const level of path) tops.set(level, top);
  }
  return tops;
};
/** Finds free names. It goes on from the last number of each name, so many equal names stay quick. */
const freeNames = (write: (text: string, number: number) => string) => {
  const last = new Map<string, number>();
  return (text: string, taken: (candidate: string) => boolean) => {
    let number = last.get(text) ?? 2;
    while (taken(write(text, number))) number++;
    last.set(text, number);
    return write(text, number);
  };
};

/** Forms that people make have fewer than ten. How deep a program can go differs from browser to browser. */
const MAX_LEVELS = 1000;
/** What lies on these pages. */
const annotationsOf = (source: Source, pages: readonly SourcePage[]) =>
  pages.flatMap((page) => source.array(page.dict.get(name("Annots"))));

/** A field or a level above fields. `kids` are the fields below it. `whole`: it lists nothing else there. */
type Node = { value: PDFObject; dict: PDFDict; field: Field; kids: readonly PDFObject[]; whole: boolean };
/** `listed` are the fields that the form lists, with all their `names`, and `loose` those that only pages show. */
type Fields = { nodes: readonly Node[]; listed: readonly PDFObject[]; names: readonly string[]; loose: readonly PDFObject[] };
const NO_FIELD: Field = { name: "", kind: "other", signed: false };
/** All fields with their full names. What lies below a field comes before it. */
const fieldsOf = async (source: Source, pages: readonly SourcePage[], pace: Pace): Promise<Fields> => {
  const annotations = annotationsOf(source, pages);
  const places = await levelsOf(source, annotations, pace);
  // A place on a page may name a level above it that does not list the place. Readers still show it as part of it.
  const listedKids = new Map<PDFDict, Set<PDFObject>>();
  const unlisted = new Map<PDFDict, PDFObject[]>();
  for (const place of places.keys()) {
    if (pace.due) await pace.pause();
    const parent = source.dict(source.dict(place)?.get(PARENT));
    if (!isLevel(source, parent)) continue;
    const kids = listedKids.get(parent) ?? new Set(source.array(parent.get(KIDS)));
    listedKids.set(parent, kids);
    if (kids.has(place)) continue;
    const list = unlisted.get(parent);
    if (list) list.push(place);
    else unlisted.set(parent, [place]);
  }
  const nodes: Node[] = [];
  const visited = new Set<PDFDict>();
  /** False when there is no field, or one that was found before. */
  const walk = async (value: PDFObject, path = "", kind?: PDFName, content?: PDFObject, depth = 0): Promise<boolean> => {
    const dict = source.dict(value);
    if (!dict || visited.has(dict) || allPages(source, pages).has(value)) return false;
    if (depth > MAX_LEVELS) throw source.damaged("The form has too many levels.");
    visited.add(dict);
    if (pace.due) await pace.pause();
    const own = source.text(dict.get(T));
    const full = own === undefined ? path : path ? `${path}.${own}` : own;
    source.spend(full.length);
    const type = source.get(dict.get(FT));
    const nextKind = type instanceof PDFName ? type : kind;
    const nextContent = source.get(dict.get(V)) ?? content;
    const listed = source.array(dict.get(KIDS));
    const all = [...listed, ...(unlisted.get(dict) ?? [])];
    const named = all.some((kid) => source.dict(kid)?.has(T));
    // Damaged forms list a level twice or something that is no field. That is no reason to lose the field above it.
    const kids: PDFObject[] = [];
    for (const [at, kid] of all.entries())
      if ((await walk(kid, full, nextKind, nextContent, depth + 1)) && at < listed.length) kids.push(kid);
    // Kids without a name are only the places where one field is shown.
    const isField = (!named || dict.has(RECT)) && (own !== undefined || !path);
    const signed = nextKind === name("Sig") && nextContent instanceof PDFDict;
    const field = isField ? { name: full, kind: KINDS[String(nextKind)] ?? "other", signed } : NO_FIELD;
    nodes.push({ value, dict, field, kids, whole: kids.length === listed.length });
    return true;
  };
  // Some forms list a field and also a level below it. The field brings that level along.
  const inForm = source.array(formOf(source)?.get(name("Fields")));
  const tops = new Set(inForm.filter((value) => !source.dict(source.dict(value)?.get(PARENT))));
  const levels = await levelsOf(source, inForm, pace);
  const listed: PDFObject[] = [];
  for (const value of inForm) if ((tops.has(value) || !tops.has(levels.get(value) ?? value)) && (await walk(value))) listed.push(value);
  const names = nodes.flatMap(({ field }) => field.name || []);
  const loose: PDFObject[] = [];
  for (const value of new Set(annotations.flatMap((value) => places.get(value) ?? []))) if (await walk(value)) loose.push(value);
  return { nodes, listed, names, loose };
};

export const listFields = async (source: Source, pages: readonly SourcePage[], pace: Pace): Promise<Field[]> =>
  (await fieldsOf(source, pages, pace)).nodes.flatMap(({ field }) => (field.name ? [field] : []));

const fontName = (key: PDFName) => key.asString().slice(1);
/** Goes over the fonts in the text that says how a field looks. A name may write some letters as numbers. */
const eachFont = (text: string, visit: (font: string) => string | undefined) =>
  text.replace(/\/([^\s()<>[\]{}/%]+)/g, (whole, written: string) => {
    const font = visit(fontName(name(written)));
    return font === undefined ? whole : `/${font}`;
  });
const styleOf = (source: Source, value: PDFObject | undefined) => {
  const text = source.get(value);
  return isText(text) ? (text instanceof PDFString ? text.asString() : text.decodeText()) : "";
};
/** The place of a field on a page without a stored look. Only a program that draws the field shows something there. */
const isBare = (source: Source, { dict }: Node) => dict.has(RECT) && source.get(source.dict(dict.get(AP))?.get(name("N"))) === undefined;

/** Two entries that name the same built-in font need no second name. */
const sameFont = (a: PDFDict | undefined, b: PDFDict | undefined) => {
  const describe = (font: PDFDict) =>
    font
      .entries()
      .map(([key, value]) => `${key}${value}`)
      .sort()
      .join();
  return a !== undefined && b !== undefined && !a.has(name("FontDescriptor")) && !/ R\b/.test(describe(a)) && describe(a) === describe(b);
};

export const writeForms = async (copiers: readonly Copier[], out: PDFContext, notify: Notify, pace: Pace): Promise<PDFDict | undefined> => {
  let form: PDFDict | undefined;
  const fields = PDFArray.withContext(out);
  const order = PDFArray.withContext(out);
  const roots = new Set<string>();
  const usedFonts = new Map<string, PDFDict | undefined>();
  const freeFont = freeNames((font, number) => `${font}_${number}`);
  const freeField = freeNames((field, number) => `${field}_${number}`);
  let signed = false;
  // A form has values for all fields that name none. They do not fit the fields of other files, so with several files
  // each field gets those of its own form, and the form of the result has none.
  const several = copiers.length > 1;
  /** Files with fields. `redraws`: viewers draw all fields anew and do not use the stored looks. */
  const drawn: { document: number; redraws: boolean; bare: boolean }[] = [];
  for (const [document, copier] of copiers.entries()) {
    const { source } = copier;
    const listed = formOf(source);
    const from = listed ?? PDFDict.withContext(out);
    const fonts = new Map<string, string>();
    const resources = source.dict(from.get(name("DR")));
    const all = await fieldsOf(source, copier.all, pace);
    const fontList = new Map(
      (source.dict(resources?.get(name("Font")))?.entries() ?? []).map(([key, font]) => [fontName(key), source.dict(font)]),
    );
    // Comments with text and marks for blackening name a font of the form as well.
    const inFields = new Set(all.nodes.map((node) => node.dict));
    const notes = annotationsOf(source, copier.all)
      .flatMap((value) => source.dict(value) ?? [])
      .filter((dict) => dict.has(DA) && !inFields.has(dict));
    // A name that the list lacks must not find a font of another file.
    for (const dict of [from, ...inFields, ...notes]) {
      if (pace.due) await pace.pause();
      eachFont(styleOf(source, dict.get(DA)), (font) => {
        if (!fontList.has(font)) fontList.set(font, undefined);
        return undefined;
      });
    }
    for (const [font, dict] of fontList) {
      if (pace.due) await pace.pause();
      const used = usedFonts.get(font);
      if (usedFonts.has(font) && (used || dict) && !sameFont(used, dict))
        fonts.set(
          font,
          freeFont(font, (candidate) => usedFonts.has(candidate)),
        );
      usedFonts.set(fonts.get(font) ?? font, dict);
    }
    const restyle = (value: PDFObject | undefined) => {
      const text = source.get(value);
      if (!isText(text)) return undefined;
      return fonts.size > 0 ? PDFString.of(eachFont(styleOf(source, text), (font) => fonts.get(font))) : text;
    };
    for (const dict of fonts.size > 0 ? notes : []) {
      if (pace.due) await pace.pause();
      copier.replaced.set(dict, altered(dict, [[DA, restyle(dict.get(DA))]]));
    }
    /** Lists of fonts with the names of the result. Many fields can share one. */
    const ownLists = new Map<PDFDict, PDFDict>();
    if (all.nodes.length > 0)
      drawn.push({
        document,
        redraws: String(source.get(from.get(NEED_APPEARANCES))) === "true",
        bare: all.nodes.some((node) => isBare(source, node)),
      });
    for (const { dict, field, kids, whole } of all.nodes) {
      if (pace.due) await pace.pause();
      if (field.signed) {
        signed = true;
        notify({ code: "signature_invalidated", document, field: field.name });
      }
      const changes: [PDFName, PDFObject | undefined][] = [];
      if (!whole) changes.push([KIDS, arrayOf(out, kids)]);
      if (fonts.size > 0 && dict.has(DA)) changes.push([DA, restyle(dict.get(DA))]);
      // A field may bring its own list of fonts, where programs look first.
      const own = source.dict(dict.get(name("DR")));
      const list = source.dict(own?.get(name("Font")));
      if (own && list && fonts.size > 0) {
        let renamed = ownLists.get(own);
        if (!renamed) {
          const names = list.entries().map(([key, font]): [PDFName, PDFObject] => [name(fonts.get(fontName(key)) ?? fontName(key)), font]);
          renamed = altered(own, [[name("Font"), PDFDict.fromMapWithContext(new Map(names), out)]]);
          ownLists.set(own, renamed);
        }
        source.spend(list.keys().length);
        changes.push([name("DR"), renamed]);
      }
      if (changes.length > 0) copier.replaced.set(dict, altered(copier.replaced.get(dict) ?? dict, changes));
    }
    const taken = new Set(roots);
    // A file may list one name twice. Both stay together under the new name.
    const renamed = new Map<string, string>();
    // Names count at the top of a field. The form may list a lower level as well, and pages may show fields that the
    // form does not list at all. Those get no entry in the result either.
    const levels = await levelsOf(source, all.listed, pace);
    const tops = new Set([...all.listed.map((value) => levels.get(value) ?? value), ...all.loose]);
    // Below a level without a name, the names begin with its kids.
    const kidsOf = new Map(all.nodes.map(({ dict, kids }) => [dict, kids]));
    const named = (value: PDFObject): PDFDict[] => {
      const dict = source.dict(value);
      return !dict ? [] : source.text(dict.get(T)) ? [dict] : (kidsOf.get(dict) ?? []).flatMap(named);
    };
    const starts = new Set([...tops].flatMap(named));
    const own = new Set([...starts].map((dict) => headOf(source.text(dict.get(T)) ?? "")));
    for (const dict of starts) {
      if (pace.due) await pace.pause();
      const full = source.text(dict.get(T)) ?? "";
      const root = headOf(full);
      if (root && taken.has(root)) {
        let renamedTo = renamed.get(root);
        if (!renamedTo) {
          renamedTo = freeField(root, (candidate) => roots.has(candidate) || own.has(candidate));
          renamed.set(root, renamedTo);
          roots.add(renamedTo);
          notify({ code: "form_field_renamed", document, field: root, renamedTo });
        }
        const next = PDFHexString.fromText(renamedTo + full.slice(root.length));
        copier.replaced.set(dict, altered(copier.replaced.get(dict) ?? dict, [[T, next]]));
      } else if (root) roots.add(root);
    }
    for (const value of several ? tops : []) {
      if (pace.due) await pace.pause();
      const dict = source.dict(value)!;
      const changes: [PDFName, PDFObject | undefined][] = [];
      if (!dict.has(DA) && from.has(DA)) changes.push([DA, restyle(from.get(DA))]);
      if (!dict.has(Q) && from.has(Q)) changes.push([Q, from.get(Q)]);
      if (changes.length > 0) copier.replaced.set(dict, altered(copier.replaced.get(dict) ?? dict, changes));
    }
    copier.fieldNames = renamed;
    copier.ownFields = all.names;
    copier.ownHeads = own;
    if (!listed) continue;
    for (const value of all.listed) fields.push(copier.copy(value));
    for (const value of source.array(from.get(name("CO")))) {
      if (pace.due) await pace.pause();
      const copy = copier.copy(value);
      if (copy !== PDFNull) order.push(copy);
    }
    if (((source.number(from.get(name("SigFlags"))) ?? 0) & 1) === 1) signed = true;
    form ??= several ? PDFDict.withContext(out) : copier.dictionary(from, new Set(["Fields", "CO", "XFA", "SigFlags", "DR"].map(name)));
    if (resources) {
      let target = form.get(name("DR"));
      if (!(target instanceof PDFDict)) {
        target = PDFDict.withContext(out);
        form.set(name("DR"), target);
      }
      for (const [group, list] of resources.entries()) {
        const entries = source.dict(list);
        if (!entries) {
          if (!(target as PDFDict).has(group)) (target as PDFDict).set(group, copier.copy(list));
          continue;
        }
        let merged = (target as PDFDict).get(group);
        if (!(merged instanceof PDFDict)) {
          merged = PDFDict.withContext(out);
          (target as PDFDict).set(group, merged);
        }
        for (const [key, value] of entries.entries()) {
          if (pace.due) await pace.pause();
          const other = group === name("Font") ? fonts.get(fontName(key)) : undefined;
          const target = other ? name(other) : key;
          if (!(merged as PDFDict).has(target)) (merged as PDFDict).set(target, copier.copy(value));
        }
      }
    }
  }
  if (!form) return undefined;
  if (several) {
    // This counts for the whole document. It stays when a field of such a file has nothing else that shows its value.
    const redraws =
      drawn.some((file) => file.redraws) && (drawn.every((file) => file.redraws) || drawn.some((file) => file.redraws && file.bare));
    if (redraws) form.set(NEED_APPEARANCES, PDFBool.True);
    for (const file of drawn) if (file.redraws !== redraws) notify({ code: "form_look_changed", document: file.document });
  }
  form.set(name("Fields"), fields);
  if (order.size() > 0) form.set(name("CO"), order);
  // Without the mark that the file may only grow: it was written anew.
  if (signed) form.set(name("SigFlags"), PDFNumber.of(1));
  return form;
};

/** `page` is set when the bookmark points to a tag and not to a page. `lost`: it stays only for those below it. */
type Bookmark = { dict: PDFDict; open: boolean; lost: boolean; page?: PDFRef; kids: readonly Bookmark[] };

/** The bookmarks of a file that stay, and how many lost what they lead to. */
const readBookmarks = async (copier: Copier, root: PDFDict | undefined, pace: Pace): Promise<{ items: Bookmark[]; lost: number }> => {
  const { source } = copier;
  const visited = new Set<PDFDict>();
  const tagPages = new Map<PDFDict, PDFRef | undefined>();
  let count = 0;
  /** Some programs point back to a copy of the bookmark, or to an empty one. */
  const other = (a: PDFDict | undefined, b: PDFDict | undefined) => {
    const title = a !== b && source.text(a?.get(name("Title")));
    return typeof title === "string" && title !== source.text(b?.get(name("Title")));
  };
  const read = async (level: PDFDict | undefined): Promise<Bookmark[]> => {
    const items: Bookmark[] = [];
    let last: PDFDict | undefined;
    for (let dict = source.node(level?.get(FIRST)); dict; dict = source.node(dict.get(NEXT))) {
      // Some readers would show other bookmarks than others.
      if (visited.has(dict) || other(source.node(dict.get(PREV)), last)) throw source.damaged("The bookmarks are not in one order.");
      visited.add(dict);
      last = dict;
      if (pace.due) await pace.pause();
      const kids = await read(dict);
      const [place, action] = [dict.get(DEST), dict.get(A)];
      const jump = source.dict(action);
      const goal = place ?? (jump && source.get(jump.get(name("S"))) === name("GoTo") ? jump.get(D) : undefined);
      const page = place || action ? undefined : pageOfTag(source, dict.get(name("SE")), tagPages);
      const target = goal ? pageOf(source, copier.all, goal) : page;
      // An action without a page may still name something that is gone.
      const lost = target ? copier.lacksPage(target) : action !== undefined && copier.isLost(action);
      // A title that stood only for bookmarks below it.
      const empty = !place && !action && !page && kids.length === 0 && source.dict(dict.get(FIRST)) !== undefined;
      if (lost || empty) count++;
      if ((!lost && !empty) || kids.length > 0) items.push({ dict, open: (source.number(dict.get(COUNT)) ?? 0) > 0, lost, page, kids });
    }
    if (other(source.node(level?.get(LAST)), last)) throw source.damaged("Some bookmarks are not in the list of bookmarks.");
    return items;
  };
  return { items: await read(root), lost: count };
};

/** Bookmarks of all files, one after the other. */
export const writeBookmarks = async (
  copiers: readonly Copier[],
  out: PDFContext,
  notify: Notify,
  pace: Pace,
  place: () => PDFRef,
): Promise<PDFRef | undefined> => {
  const all: { copier: Copier; items: readonly Bookmark[] }[] = [];
  let entries: PDFDict | undefined;
  for (const [document, copier] of copiers.entries()) {
    const root = copier.source.dict(copier.source.catalog.get(name("Outlines")));
    const { items, lost } = await readBookmarks(copier, root, pace);
    if (lost > 0) notify({ code: "bookmarks_removed", document, count: lost });
    if (items.length > 0) all.push({ copier, items });
    if (document === 0 && root) entries = root;
  }
  if (all.length === 0) return undefined;
  const root = place();
  const write = async (copier: Copier, items: readonly Bookmark[], parent: PDFRef, refs: PDFRef[]): Promise<number> => {
    let visible = 0;
    for (const item of items) {
      if (pace.due) await pace.pause();
      const ref = out.nextRef();
      refs.push(ref);
      const dict = copier.dictionary(
        item.dict,
        new Set([...["Parent", "Prev", "Next", "First", "Last", "Count"].map(name), ...(item.lost ? [DEST, A] : [])]),
      );
      if (item.page && !item.lost) dict.set(DEST, arrayOf(out, [copier.copy(item.page), name("Fit")]));
      dict.set(name("Parent"), parent);
      const below: PDFRef[] = [];
      const inside = await write(copier, item.kids, ref, below);
      chain(below, dict);
      if (inside > 0) dict.set(COUNT, PDFNumber.of(item.open ? inside : -inside));
      visible += 1 + (item.open ? inside : 0);
      out.assign(ref, dict);
    }
    return visible;
  };
  const chain = (refs: readonly PDFRef[], parent: PDFDict) => {
    if (refs.length === 0) return;
    parent.set(FIRST, refs[0]!);
    parent.set(name("Last"), refs.at(-1)!);
    for (const [index, ref] of refs.entries()) {
      const dict = out.lookup(ref, PDFDict);
      if (index > 0) dict.set(name("Prev"), refs[index - 1]!);
      if (index + 1 < refs.length) dict.set(NEXT, refs[index + 1]!);
    }
  };
  const dict = entries ? copiers[0]!.dictionary(entries, new Set(["First", "Last", "Count"].map(name))) : PDFDict.withContext(out);
  dict.set(name("Type"), name("Outlines"));
  const top: PDFRef[] = [];
  let visible = 0;
  for (const { copier, items } of all) visible += await write(copier, items, root, top);
  chain(top, dict);
  dict.set(COUNT, PDFNumber.of(visible));
  out.assign(root, dict);
  return root;
};

const compare = (a: Uint8Array, b: Uint8Array) => {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return a.length - b.length;
};
const nameTree = (pairs: readonly [PDFString | PDFHexString, PDFObject][], out: PDFContext) => {
  const tree = PDFDict.withContext(out);
  const sorted = pairs.map(([key, value]) => ({ key, value, bytes: key.asBytes() })).sort((a, b) => compare(a.bytes, b.bytes));
  tree.set(
    name("Names"),
    arrayOf(
      out,
      sorted.flatMap(({ key, value }) => [key, value]),
    ),
  );
  return out.register(tree);
};

/** Gives every attached file a key of its own. Only the key must be unique, the file keeps its name. */
export const nameFiles = async (copiers: readonly Copier[], pace: Pace) => {
  const used = new Set<string>();
  const free = freeNames((text, number) => `${text} (${number})`);
  for (const copier of copiers) {
    const { source } = copier;
    const keys = new Map<string, string>();
    copier.attached = [];
    for (const [key, value] of source.tree(namesOf(source)?.get(name("EmbeddedFiles")), "Names")) {
      if (pace.due) await pace.pause();
      if (!isText(key)) continue;
      const text = textOf(key);
      const unique = used.has(text) ? free(text, (candidate) => used.has(candidate)) : text;
      used.add(unique);
      if (!keys.has(text)) keys.set(text, unique);
      copier.attached.push({ key: unique === text ? key : PDFHexString.fromText(unique), value });
    }
    copier.fileKeys = keys;
  }
};

type Place = { key: PDFString | PDFHexString | PDFName; text: string; value: PDFObject };
/** Named places of a file, first those of the old kind of list. */
const placesOf = (source: Source): Place[] => [
  ...(source.dict(source.catalog.get(name("Dests")))?.entries() ?? []).map(([key, value]) => ({ key, text: key.decodeText(), value })),
  ...source
    .tree(namesOf(source)?.get(name("Dests")), "Names")
    .flatMap(([key, value]) => (isText(key) ? [{ key, text: textOf(key), value }] : [])),
];

/** Attached files, named places and what else the first file keeps under names. */
export const writeNames = async (
  copiers: readonly Copier[],
  out: PDFContext,
  notify: Notify,
  pace: Pace,
): Promise<{ names?: PDFDict; places?: PDFDict; files?: PDFArray }> => {
  const attached: [PDFString | PDFHexString, PDFObject][] = [];
  const places: [PDFString | PDFHexString, PDFObject][] = [];
  const old = PDFDict.withContext(out);
  const usedPlaces = new Set<string>();
  const associated = PDFArray.withContext(out);
  let names: PDFDict | undefined;
  for (const [document, copier] of copiers.entries()) {
    const { source } = copier;
    const from = namesOf(source);
    if (from && document === 0) {
      const skipped = from.keys().filter((key) => ["each", "gone"].includes(decisionOf(`Names.${key.decodeText()}`, copiers.length > 1)));
      names = copier.dictionary(from, new Set(skipped));
    }
    for (const { key, value } of copier.attached) {
      if (pace.due) await pace.pause();
      const copy = copier.copy(value);
      if (copy !== PDFNull) attached.push([key, copy]);
    }
    for (const value of source.array(source.catalog.get(name("AF")))) {
      if (pace.due) await pace.pause();
      const copy = copier.copy(value);
      if (copy !== PDFNull) associated.push(copy);
    }
    let count = 0;
    const before = new Set(usedPlaces);
    for (const { key, text, value } of placesOf(source)) {
      if (pace.due) await pace.pause();
      // One file may list the same name in both lists.
      if (isText(key) && usedPlaces.has(text) && !before.has(text)) continue;
      const place = usedPlaces.has(text) ? undefined : copier.place(value);
      if (!place) {
        count++;
        continue;
      }
      usedPlaces.add(text);
      if (isText(key)) places.push([key, copier.copy(place)]);
      else old.set(key, copier.copy(place));
    }
    if (count > 0) notify({ code: "destinations_removed", document, count });
  }
  if (attached.length > 0 || places.length > 0) names ??= PDFDict.withContext(out);
  if (attached.length > 0) names?.set(name("EmbeddedFiles"), nameTree(attached, out));
  if (places.length > 0) names?.set(name("Dests"), nameTree(places, out));
  return {
    names: names && names.entries().length > 0 ? names : undefined,
    places: old.entries().length > 0 ? old : undefined,
    files: associated.size() > 0 ? associated : undefined,
  };
};

/** Layers. A layer that was switched off in its file stays switched off. */
export const writeLayers = async (
  copiers: readonly Copier[],
  out: PDFContext,
  notify: Notify,
  pace: Pace,
): Promise<PDFDict | undefined> => {
  let result: PDFDict | undefined;
  const list = (dict: PDFDict, key: string) => {
    const found = dict.get(name(key));
    if (found instanceof PDFArray) return found;
    const created = PDFArray.withContext(out);
    dict.set(name(key), created);
    return created;
  };
  /** The first file with layers, and the uses for which it switches layers on and off. */
  let base: { copier: Copier; intent: string } | undefined;
  for (const [document, copier] of copiers.entries()) {
    const { source } = copier;
    const from = source.dict(source.catalog.get(name("OCProperties")));
    if (!from) continue;
    const settings = source.dict(from.get(D));
    if (!settings || !(source.get(from.get(OCGS)) instanceof PDFArray)) throw source.damaged("The list of layers is damaged.");
    const all = source.array(from.get(OCGS));
    const own = (key: string) => source.array(settings.get(name(key)));
    const intent = String(source.get(settings.get(name("Intent"))) ?? "/View");
    base ??= { copier, intent };
    if (intent !== base.intent) base.copier.widened.add("OCProperties.D.Intent");
    if (!result) {
      result = copier.dictionary(from, new Set([OCGS, D]));
      result.set(OCGS, copier.list(all, true));
      const view = PDFDict.withContext(out);
      for (const [key, value] of settings.entries()) {
        if (pace.due) await pace.pause();
        view.set(key, source.get(value) instanceof PDFArray ? copier.list(source.array(value)) : copier.copy(value));
      }
      result.set(D, view);
      continue;
    }
    const view = result.get(D) as PDFDict;
    const off = new Set(own("OFF"));
    const on = new Set(own("ON"));
    const hidden = source.get(settings.get(name("BaseState"))) === name("OFF");
    for (const layer of all) {
      if (pace.due) await pace.pause();
      const copy = copier.copy(layer);
      if (copy === PDFNull) continue;
      list(result, "OCGs").push(copy);
      list(view, off.has(layer) || (hidden && !on.has(layer)) ? "OFF" : "ON").push(copy);
    }
    for (const key of ["Order", "AS", "RBGroups", "Locked"]) {
      if (pace.due) await pace.pause();
      for (const value of own(key)) list(view, key).push(copier.copy(value));
    }
    if (source.array(from.get(name("Configs"))).length > 0)
      notify({ code: "document_entry_removed", document, entry: "OCProperties.Configs" });
  }
  return result;
};
type Label = { style?: PDFObject; prefix?: PDFObject; number: number };
const labelsOf = perSource((source: Source, pages: readonly SourcePage[]) => {
  const ranges = source
    .tree(source.catalog.get(name("PageLabels")), "Nums")
    .flatMap(([key, value]) => (key instanceof PDFNumber ? [{ from: key.asNumber(), dict: source.dict(value) }] : []))
    .sort((a, b) => a.from - b.from);
  let position = -1;
  const labels = pages.map((_, index): Label => {
    while (ranges[position + 1] && ranges[position + 1]!.from <= index) position++;
    const range = ranges[position];
    // A file without a list shows 1, 2, 3. Pages in front of the first entry of a list show nothing.
    if (!range) return ranges.length > 0 ? { number: index + 1 } : { style: name("D"), number: index + 1 };
    return {
      style: source.get(range.dict?.get(name("S"))),
      prefix: source.get(range.dict?.get(name("P"))),
      number: (source.number(range.dict?.get(name("St"))) ?? 1) + index - range.from,
    };
  });
  return { listed: ranges.length > 0, labels };
});
/** Each page keeps the number that a reader shows for it. */
export const writeLabels = (picks: readonly { copier: Copier; index: number }[], out: PDFContext): PDFDict | undefined => {
  const any = picks.some(({ copier }) => labelsOf(copier.source, copier.all).listed);
  if (!any) return undefined;
  const list = PDFArray.withContext(out);
  let before: Label | undefined;
  for (const [position, { copier, index }] of picks.entries()) {
    const label = labelsOf(copier.source, copier.all).labels[index]!;
    const goesOn =
      before &&
      String(before.style) === String(label.style) &&
      String(before.prefix) === String(label.prefix) &&
      before.number + 1 === label.number;
    before = label;
    if (goesOn) continue;
    const dict = PDFDict.withContext(out);
    if (label.style) dict.set(name("S"), label.style);
    if (label.prefix) dict.set(name("P"), label.prefix);
    if (label.number !== 1) dict.set(name("St"), PDFNumber.of(label.number));
    list.push(PDFNumber.of(position));
    list.push(dict);
  }
  const tree = PDFDict.withContext(out);
  tree.set(name("Nums"), list);
  return tree;
};
