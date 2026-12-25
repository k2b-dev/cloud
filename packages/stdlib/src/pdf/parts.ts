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
  PDFRef,
  PDFString,
} from "@cantoo/pdf-lib";
import type { PdfFieldInfo, PdfNotice } from "./contracts";
import { altered, type Copier, headOf } from "./copy";
import { pageOfTag } from "./files";
import { isText, name, type Pace, type Source, type SourcePage, textOf } from "./source";

/** The parts of a document that lie beside its pages. Each function writes its part of the result from all files. */

type Notify = (notice: PdfNotice) => void;
/** `level`: other fields lie below this one, which is a place on a page as well. */
export type Field = PdfFieldInfo & { signed: boolean; level?: boolean };

const KINDS: Record<string, PdfFieldInfo["kind"]> = { "/Tx": "text", "/Btn": "button", "/Ch": "choice", "/Sig": "signature" };
const KIDS = name("Kids");
const PARENT = name("Parent");
const T = name("T");
const FT = name("FT");
const V = name("V");
const DA = name("DA");
const Q = name("Q");
const K = name("K");
const PG = name("Pg");
const OCGS = name("OCGs");
const NEXT = name("Next");
const FIRST = name("First");
const PREV = name("Prev");
const LAST = name("Last");
const COUNT = name("Count");
const DEST = name("Dest");
const RECT = name("Rect");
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
/** A comment or field on a page, and not something else that a damaged file lists there. */
export const isAnnotation = (source: Source, value: PDFObject) => {
  const dict = source.dict(value);
  return dict !== undefined && (dict.has(RECT) || source.get(dict.get(name("Type"))) === name("Annot"));
};
/**
 * Fields, their places on a page and all levels above them, each with its top level. Everything else that lies on a page
 * is not in it.
 */
export const levelsOf = async (source: Source, values: Iterable<PDFObject>, pace: Pace): Promise<Map<PDFObject, PDFObject>> => {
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
export const annotationsOf = (source: Source, pages: readonly SourcePage[]) =>
  pages.flatMap((page) => source.array(page.dict.get(name("Annots"))));

/**
 * Walks all fields with their full names: those that the form lists, and `loose` ones that only `annotations` show. A
 * field goes when `gone` says so for all places that show it, unless `shown` holds it.
 */
const walkFields = async (
  source: Source,
  annotations: readonly PDFObject[],
  gone: (value: PDFObject) => boolean,
  shown: ReadonlySet<PDFObject>,
  visit: (field: Field, dict: PDFDict, kept: PDFObject[] | undefined, value: PDFObject) => void,
  pace: Pace,
) => {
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
  const visited = new Set<PDFDict>();
  const walk = async (value: PDFObject, above = "", kind?: PDFName, content?: PDFObject, depth = 0): Promise<boolean | undefined> => {
    const dict = source.dict(value);
    if (!dict || visited.has(dict)) return undefined;
    if (depth > MAX_LEVELS) throw source.damaged("The form has too many levels.");
    visited.add(dict);
    if (pace.due) await pace.pause();
    const own = source.text(dict.get(T));
    const full = own === undefined ? above : above ? `${above}.${own}` : own;
    source.spend(full.length);
    const type = source.get(dict.get(FT));
    const nextKind = type instanceof PDFName ? type : kind;
    const nextContent = source.get(dict.get(V)) ?? content;
    const listed = source.array(dict.get(KIDS));
    const kids = [...listed, ...(unlisted.get(dict) ?? [])];
    const named = kids.some((kid) => source.dict(kid)?.has(T));
    // Damaged forms list a level twice or something that is no field. That is no reason to lose the field above it.
    const states: (boolean | undefined)[] = [];
    for (const kid of kids) states.push(await walk(kid, full, nextKind, nextContent, depth + 1));
    const stays = states.includes(true) || shown.has(value) || (kids.length > 0 ? !states.includes(false) : !gone(value));
    const kept = stays ? listed.filter((_, index) => states[index]) : undefined;
    // Kids without a name are only the places where one field is shown.
    if ((!named || dict.has(RECT)) && (own !== undefined || !above)) {
      const signed = nextKind === name("Sig") && nextContent instanceof PDFDict;
      visit({ name: full, kind: KINDS[String(nextKind)] ?? "other", signed, level: named }, dict, kept, value);
    } else visit({ name: "", kind: "other", signed: false }, dict, kept, value);
    return stays;
  };
  // Some forms list a field and also a level below it. The field brings that level along.
  const listed = source.array(formOf(source)?.get(name("Fields")));
  const tops = new Set(listed.filter((value) => !source.dict(source.dict(value)?.get(PARENT))));
  const levels = await levelsOf(source, listed, pace);
  const kept: PDFObject[] = [];
  for (const value of listed) if ((tops.has(value) || !tops.has(levels.get(value) ?? value)) && (await walk(value))) kept.push(value);
  const loose: PDFObject[] = [];
  for (const value of new Set(annotations.flatMap((value) => places.get(value) ?? []))) if (await walk(value)) loose.push(value);
  return { kept, loose };
};

export const listFields = async (source: Source, pages: readonly SourcePage[], pace: Pace): Promise<Field[]> => {
  const fields: Field[] = [];
  await walkFields(
    source,
    annotationsOf(source, pages),
    () => false,
    new Set(),
    (field) => {
      if (field.name) fields.push(field);
    },
    pace,
  );
  return fields;
};

const fontName = (key: PDFName) => key.asString().slice(1);
/** Renames fonts in the text that says how a field looks. */
const renameFonts = (text: string, fonts: ReadonlyMap<string, string>) =>
  text.replace(/\/([^\s()<>[\]{}/%]+)/g, (whole, font: string) => (fonts.has(font) ? `/${fonts.get(font)}` : whole));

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
  for (const [document, copier] of copiers.entries()) {
    const { source } = copier;
    const listed = formOf(source);
    const from = listed ?? PDFDict.withContext(out);
    const gone: string[] = [];
    const fonts = new Map<string, string>();
    const resources = source.dict(from.get(name("DR")));
    const fontList = source.dict(resources?.get(name("Font")));
    for (const [key, value] of fontList?.entries() ?? []) {
      if (pace.due) await pace.pause();
      const [font, dict] = [fontName(key), source.dict(value)];
      if (usedFonts.has(font) && !sameFont(usedFonts.get(font), dict))
        fonts.set(
          font,
          freeFont(font, (candidate) => usedFonts.has(candidate)),
        );
      usedFonts.set(fonts.get(font) ?? font, dict);
    }
    const restyle = (value: PDFObject | undefined) => {
      const text = source.get(value);
      if (!isText(text)) return undefined;
      return fonts.size > 0 ? PDFString.of(renameFonts(text instanceof PDFString ? text.asString() : text.decodeText(), fonts)) : text;
    };
    /** Lists of fonts with the names of the result. Many fields can share one. */
    const ownLists = new Map<PDFDict, PDFDict>();
    const { kept, loose } = await walkFields(
      source,
      copier.annotations,
      (value) => copier.removed.has(value),
      copier.shown,
      (field, dict, kids, value) => {
        if (!kids) {
          copier.removed.add(value);
          if (field.name) gone.push(field.name);
          return;
        }
        // Its place was on a page that is left out. It only stays for the fields below it.
        if (field.level && dict.has(RECT) && copier.replaced.get(dict)?.has(RECT) === false) gone.push(field.name);
        if (field.signed) {
          signed = true;
          notify({ code: "signature_invalidated", document, field: field.name });
        }
        const changes: [PDFName, PDFObject | undefined][] = [];
        if (kids.length < source.array(dict.get(KIDS)).length) changes.push([KIDS, arrayOf(out, kids)]);
        if (fonts.size > 0 && dict.has(DA)) changes.push([DA, restyle(dict.get(DA))]);
        // A field may bring its own list of fonts, where programs look first.
        const own = source.dict(dict.get(name("DR")));
        const list = source.dict(own?.get(name("Font")));
        if (own && list && fonts.size > 0) {
          let renamed = ownLists.get(own);
          if (!renamed) {
            const names = list
              .entries()
              .map(([key, font]): [PDFName, PDFObject] => [name(fonts.get(fontName(key)) ?? fontName(key)), font]);
            renamed = altered(own, [[name("Font"), PDFDict.fromMapWithContext(new Map(names), out)]]);
            ownLists.set(own, renamed);
          }
          source.spend(list.keys().length);
          changes.push([name("DR"), renamed]);
        }
        if (changes.length > 0) copier.replaced.set(dict, altered(copier.replaced.get(dict) ?? dict, changes));
      },
      pace,
    );
    if (gone.length > 0) notify({ code: "form_fields_removed", document, fields: gone });
    const taken = new Set(roots);
    // A file may list one name twice. Both stay together under the new name.
    const renamed = new Map<string, string>();
    // Names count at the top of a field. The form may list a lower level as well, and pages may show fields that the
    // form does not list at all. Those get no entry in the result either.
    const levels = await levelsOf(source, kept, pace);
    const tops = new Set([...kept.flatMap((value) => levels.get(value) ?? []), ...loose]);
    const own = new Set([...tops].map((value) => headOf(source.text(source.dict(value)?.get(T)) ?? "")));
    for (const value of tops) {
      if (pace.due) await pace.pause();
      const dict = source.dict(value)!;
      const changes: [PDFName, PDFObject | undefined][] = [];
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
        changes.push([T, PDFHexString.fromText(renamedTo + full.slice(root.length))]);
      } else if (root) roots.add(root);
      if (form) {
        // Values that a field takes from the form of its own file.
        if (!dict.has(DA) && from.has(DA)) changes.push([DA, restyle(from.get(DA))]);
        if (!dict.has(Q) && from.has(Q)) changes.push([Q, from.get(Q)]);
      }
      if (changes.length > 0) copier.replaced.set(dict, altered(copier.replaced.get(dict) ?? dict, changes));
    }
    copier.fieldNames = renamed;
    if (!listed) continue;
    for (const value of kept) fields.push(copier.copy(value));
    for (const value of source.array(from.get(name("CO")))) {
      if (pace.due) await pace.pause();
      const copy = copier.copy(value);
      if (copy !== PDFNull) order.push(copy);
    }
    if (((source.number(from.get(name("SigFlags"))) ?? 0) & 1) === 1) signed = true;
    if (from.has(name("XFA"))) notify({ code: "xfa_removed", document });
    if (!form)
      form = copier.dictionary(
        from,
        new Set([...["Fields", "CO", "XFA", "SigFlags", "DR"].map(name), ...copier.unknown(from, "AcroForm")]),
      );
    else if (String(source.get(from.get(name("NeedAppearances")))) === "true") form.set(name("NeedAppearances"), PDFBool.True);
    if (resources) {
      let target = form.get(name("DR"));
      if (!(target instanceof PDFDict)) {
        target = PDFDict.withContext(out);
        form.set(name("DR"), target);
      }
      for (const [group, list] of resources.entries()) {
        const all = source.dict(list);
        const entries = all && (copier.replaced.get(all) ?? all);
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
  form.set(name("Fields"), fields);
  if (order.size() > 0) form.set(name("CO"), order);
  // Without the mark that the file may only grow: it was written anew.
  if (signed) form.set(name("SigFlags"), PDFNumber.of(1));
  return form;
};

/** `page` is set when the bookmark points to a tag and not to a page. */
type Bookmark = { dict: PDFDict; open: boolean; lost: boolean; page?: PDFRef; kids: Bookmark[] };
/** Bookmarks of all files, one after the other. */
export const writeBookmarks = async (
  copiers: readonly Copier[],
  out: PDFContext,
  notify: Notify,
  pace: Pace,
  place: () => PDFRef,
): Promise<PDFRef | undefined> => {
  const all: { copier: Copier; items: Bookmark[] }[] = [];
  let entries: PDFDict | undefined;
  for (const [document, copier] of copiers.entries()) {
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
        const hadKids = source.dict(dict.get(FIRST)) !== undefined;
        const kids = await read(dict);
        const [place, action] = [dict.get(DEST), dict.get(A)];
        const page = place || action ? undefined : pageOfTag(source, dict.get(name("SE")), tagPages);
        const lost =
          (place !== undefined && copier.place(place) === undefined) ||
          (action !== undefined && copier.isLostJump(action)) ||
          (page !== undefined && copier.removed.has(page));
        const empty = hadKids && kids.length === 0 && !place && !action && !page;
        if (lost || empty) count++;
        if ((!lost && !empty) || kids.length > 0) items.push({ dict, open: (source.number(dict.get(COUNT)) ?? 0) > 0, lost, page, kids });
      }
      if (other(source.node(level?.get(LAST)), last)) throw source.damaged("Some bookmarks are not in the list of bookmarks.");
      return items;
    };
    const root = source.dict(source.catalog.get(name("Outlines")));
    const items = await read(root);
    if (count > 0) notify({ code: "bookmarks_removed", document, count });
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
  const dict = entries
    ? copiers[0]!.dictionary(entries, new Set([...["First", "Last", "Count"].map(name), ...copiers[0]!.unknown(entries, "Outlines")]))
    : PDFDict.withContext(out);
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
      if (!isText(key)) continue;
      if (pace.due) await pace.pause();
      const text = textOf(key);
      const unique = used.has(text) ? free(text, (candidate) => used.has(candidate)) : text;
      used.add(unique);
      if (!keys.has(text)) keys.set(text, unique);
      copier.attached.push({ key: unique === text ? key : PDFHexString.fromText(unique), value });
    }
    copier.fileKeys = keys;
  }
};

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
    if (from && document === 0)
      names = copier.dictionary(from, new Set([name("Dests"), name("EmbeddedFiles"), ...copier.unknown(from, "Names")]));
    for (const { key, value } of copier.attached) {
      if (pace.due) await pace.pause();
      const copy = copier.copy(value);
      if (copy !== PDFNull) attached.push([key, copy]);
    }
    for (const value of source.array(source.catalog.get(name("AF")))) {
      const copy = copier.copy(value);
      if (copy !== PDFNull) associated.push(copy);
    }
    let count = 0;
    const take = (text: string, value: PDFObject, set: (copy: PDFObject) => void) => {
      const place = usedPlaces.has(text) ? undefined : copier.place(value);
      if (!place) {
        count++;
        return;
      }
      usedPlaces.add(text);
      set(copier.copy(place));
    };
    const before = new Set(usedPlaces);
    for (const [key, value] of source.dict(source.catalog.get(name("Dests")))?.entries() ?? []) {
      if (pace.due) await pace.pause();
      take(key.decodeText(), value, (copy) => old.set(key, copy));
    }
    for (const [key, value] of source.tree(from?.get(name("Dests")), "Names")) {
      if (pace.due) await pace.pause();
      if (!isText(key)) continue;
      const text = textOf(key);
      // One file may list the same name in both lists.
      if (usedPlaces.has(text) && !before.has(text)) continue;
      take(text, value, (copy) => places.push([key, copy]));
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

/** A list of layers without those that are not in the result, and without groups that have none left. */
const remainingLayers = (copier: Copier, list: readonly PDFObject[], out: PDFContext): PDFObject[] =>
  list.flatMap((item): PDFObject[] => {
    if (copier.removed.has(item)) return [];
    const found = copier.source.get(item);
    if (found instanceof PDFArray) {
      const inside = remainingLayers(copier, copier.source.array(item), out);
      return inside.some((value) => !isText(copier.source.get(value))) ? [arrayOf(out, inside)] : [];
    }
    if (!(found instanceof PDFDict) || !found.has(OCGS)) return [item];
    return [altered(found, [[OCGS, arrayOf(out, remainingLayers(copier, copier.source.array(found.get(OCGS)), out))]])];
  });
/**
 * Layers. A layer that was switched off in its file stays switched off. When pages are left out, a layer that nothing in
 * the result uses goes with them. Everything else must be copied before.
 */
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
  for (const [document, copier] of copiers.entries()) {
    const { source } = copier;
    const from = source.dict(source.catalog.get(name("OCProperties")));
    if (!from) continue;
    const settings = source.dict(from.get(D));
    if (!settings || !(source.get(from.get(OCGS)) instanceof PDFArray)) throw source.damaged("The list of layers is damaged.");
    const own = (key: string) => source.array(settings.get(name(key)));
    const all = source.array(from.get(OCGS));
    const gone = copier.resources ? all.filter((layer) => layer instanceof PDFRef && !copier.has(layer)) : [];
    if (gone.length > 0) {
      for (const layer of gone) copier.removed.add(layer);
      notify({ code: "layers_removed", document, layers: gone.map((layer) => source.text(source.dict(layer)?.get(name("Name"))) ?? "") });
      if (gone.length === all.length) continue;
    }
    if (!result) {
      const views = name("Configs");
      result = copier.dictionary(from, new Set([OCGS, D, ...(gone.length > 0 ? [views] : []), ...copier.unknown(from, "OCProperties")]));
      if (gone.length > 0 && from.has(views)) notify({ code: "document_entry_removed", document, entry: "OCProperties.Configs" });
      result.set(OCGS, copier.list(all, true));
      const view = PDFDict.withContext(out);
      const unknown = new Set(copier.unknown(settings, "OCProperties.D"));
      for (const [key, value] of settings.entries()) {
        if (unknown.has(key)) continue;
        if (pace.due) await pace.pause();
        const found = source.get(value);
        const items = gone.length > 0 ? remainingLayers(copier, source.array(value), out) : source.array(value);
        view.set(key, found instanceof PDFArray ? copier.list(items) : copier.copy(value));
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
/** Each page keeps the number that a reader shows for it. */
export const writeLabels = (picks: readonly { copier: Copier; index: number }[], out: PDFContext): PDFDict | undefined => {
  const known = new Map<Copier, Label[]>();
  const last = Math.max(...picks.map(({ index }) => index));
  let any = false;
  for (const { copier } of picks) {
    if (known.has(copier)) continue;
    const { source } = copier;
    const ranges = source
      .tree(source.catalog.get(name("PageLabels")), "Nums")
      .flatMap(([key, value]) => (key instanceof PDFNumber ? [{ from: key.asNumber(), dict: source.dict(value) }] : []))
      .sort((a, b) => a.from - b.from);
    if (ranges.length > 0) any = true;
    const labels: Label[] = [];
    let position = -1;
    for (let index = 0; index <= last; index++) {
      while (ranges[position + 1] && ranges[position + 1]!.from <= index) position++;
      const range = ranges[position];
      // A file without a list shows 1, 2, 3. Pages in front of the first entry of a list show nothing.
      if (!range) labels.push(ranges.length > 0 ? { number: index + 1 } : { style: name("D"), number: index + 1 });
      else
        labels.push({
          style: source.get(range.dict?.get(name("S"))),
          prefix: source.get(range.dict?.get(name("P"))),
          number: (source.number(range.dict?.get(name("St"))) ?? 1) + index - range.from,
        });
    }
    known.set(copier, labels);
  }
  if (!any) return undefined;
  const list = PDFArray.withContext(out);
  let before: Label | undefined;
  for (const [position, { copier, index }] of picks.entries()) {
    const label = known.get(copier)![index]!;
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

/** Tags of the first file, without those that describe pages that are not in the result. */
export const writeTags = async (copier: Copier, out: PDFContext, pace: Pace): Promise<PDFDict | undefined> => {
  const { source } = copier;
  const root = source.dict(source.catalog.get(name("StructTreeRoot")));
  if (!root) return undefined;
  if (copier.removed.size === 0) return copier.dictionary(root);
  const visited = new Set<PDFDict>();
  const gone = (page: PDFObject | undefined) => page instanceof PDFRef && copier.removed.has(page);
  // An empty tag, such as an empty cell, names no page. It stays when all or some of the tags beside it do.
  type State = "gone" | "empty" | "used" | "seen";
  const state = async (dict: PDFDict, page: PDFObject | undefined): Promise<State> => {
    const value = source.get(dict.get(K));
    if (value === undefined) return gone(page) ? "gone" : page ? "used" : "empty";
    const kids = value instanceof PDFArray ? source.array(value) : [dict.get(K)!];
    const tags = new Set<PDFObject>();
    const stateOf = async (kid: PDFObject): Promise<State> => {
      if (pace.due) await pace.pause();
      const child = source.get(kid);
      if (!(child instanceof PDFDict)) return gone(page) ? "gone" : "used";
      const place = child.get(PG) ?? page;
      const type = source.get(child.get(name("Type")));
      if (type === name("MCR")) return gone(place) ? "gone" : "used";
      if (type === name("OBJR")) return gone(place) || gone(child.get(name("Obj"))) ? "gone" : "used";
      if (visited.has(child)) return "seen";
      visited.add(child);
      if (child.has(name("S"))) tags.add(kid);
      return state(child, place);
    };
    const states: State[] = [];
    for (const kid of kids) states.push(await stateOf(kid));
    const result = states.includes("used") ? "used" : states.includes("gone") ? "gone" : "empty";
    const kept: PDFObject[] = [];
    for (const [index, kid] of kids.entries()) {
      if (states[index] === "used" || (states[index] === "empty" && result !== "gone")) kept.push(kid);
      // Only tags. A damaged file may list something here that a page needs.
      else if (states[index] !== "seen" && tags.has(kid) && kid instanceof PDFRef) copier.removed.add(kid);
    }
    if (kept.length < kids.length) copier.replaced.set(dict, altered(dict, [[K, arrayOf(out, kept)]]));
    return result;
  };
  await state(root, undefined);
  /** A damaged file may list tags here that do not belong to the tree, so nobody can tell whose text they hold. */
  const listed = (value: PDFObject) => {
    const tag = source.dict(value);
    return tag && !visited.has(tag) ? PDFNull : value;
  };
  const tree = copier.dictionary(root, new Set([...["ParentTree", "IDTree"].map(name), ...copier.unknown(root, "StructTreeRoot")]));
  const parents: PDFObject[] = [];
  for (const [key, value] of source.tree(root.get(name("ParentTree")), "Nums")) {
    if (pace.due) await pace.pause();
    const found = source.get(value);
    const copy = found instanceof PDFArray ? copier.list(source.array(value).map(listed)) : copier.copy(listed(value));
    const empty = copy === PDFNull || (copy instanceof PDFArray && copy.asArray().every((item) => item === PDFNull));
    if (!empty) parents.push(key, copy);
  }
  const numbers = PDFDict.withContext(out);
  numbers.set(name("Nums"), arrayOf(out, parents));
  tree.set(name("ParentTree"), out.register(numbers));
  const ids: [PDFString | PDFHexString, PDFObject][] = [];
  for (const [key, value] of source.tree(root.get(name("IDTree")), "Names")) {
    if (pace.due) await pace.pause();
    const copy = copier.copy(listed(value));
    if (isText(key) && copy !== PDFNull) ids.push([key, copy]);
  }
  if (ids.length > 0) tree.set(name("IDTree"), nameTree(ids, out));
  return tree;
};
