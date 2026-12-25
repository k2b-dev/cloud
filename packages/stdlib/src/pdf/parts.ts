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
import { allPages, altered, type Copier, headOf, pageOf } from "./copy";
import { FileList, type Files, pageOfTag } from "./files";
import { isText, name, type Pace, perSource, type Source, type SourcePage, textOf } from "./source";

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

export const arrayOf = (context: PDFContext, values: readonly PDFObject[]) => {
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

/** The entries at `starts` and all above them, in the order of the list. What a part does not have costs it no time. */
const upwards = (above: readonly number[], starts: Iterable<number>): number[] => {
  const found = new Set<number>();
  for (const start of starts) for (let at = start; at >= 0 && !found.has(at); at = above[at]!) found.add(at);
  return [...found].sort((a, b) => a - b);
};
/** Entries of a list by what they belong to. `rest` belongs to nothing that a part could lack. */
const grouped = <Key>(keys: readonly (Key | undefined)[]) => {
  const by = new Map<Key, number[]>();
  const rest: number[] = [];
  for (const [at, key] of keys.entries()) {
    const list = key === undefined ? rest : by.get(key);
    if (list) list.push(at);
    else by.set(key as Key, [at]);
  }
  return { by, rest };
};

/** A field or a level above fields. `kids` has the position of each one below it, or -1 for something that is no field. */
type Node = { value: PDFObject; dict: PDFDict; field: Field; listed: number; kids: readonly number[] };
type Fields = {
  nodes: readonly Node[];
  /** For each node the position of the one above it, or -1. */
  above: readonly number[];
  positions: ReadonlyMap<PDFObject, number>;
  /** Nodes that stay whatever pages are left out, because no page shows them. */
  always: readonly number[];
  /** Positions in the list of the form and among those that only pages show, by node. */
  listed: ReadonlyMap<number, number>;
  loose: ReadonlyMap<number, number>;
  named: readonly { at: number; name: string }[];
  /** The order in which the values are worked out. */
  order: { values: readonly PDFObject[]; by: ReadonlyMap<number, readonly number[]>; rest: readonly number[] };
};
const NO_FIELD: Field = { name: "", kind: "other", signed: false };
/**
 * All fields with their full names: those that the form lists, and `loose` ones that only pages show. What lies below a
 * field comes before it.
 */
const fieldsOf = perSource(async (source: Source, pages: readonly SourcePage[], pace: Pace): Promise<Fields> => {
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
  const above: number[] = [];
  const visited = new Set<PDFDict>();
  const walk = async (value: PDFObject, path = "", kind?: PDFName, content?: PDFObject, depth = 0): Promise<number> => {
    const dict = source.dict(value);
    if (!dict || visited.has(dict)) return -1;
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
    const kids: number[] = [];
    for (const kid of all) kids.push(await walk(kid, full, nextKind, nextContent, depth + 1));
    // Kids without a name are only the places where one field is shown.
    const isField = (!named || dict.has(RECT)) && (own !== undefined || !path);
    const signed = nextKind === name("Sig") && nextContent instanceof PDFDict;
    const field = isField ? { name: full, kind: KINDS[String(nextKind)] ?? "other", signed, level: named } : NO_FIELD;
    above.push(-1);
    const at = nodes.push({ value, dict, field, listed: listed.length, kids }) - 1;
    for (const kid of kids) if (kid >= 0) above[kid] = at;
    return at;
  };
  // Some forms list a field and also a level below it. The field brings that level along.
  const inForm = source.array(formOf(source)?.get(name("Fields")));
  const tops = new Set(inForm.filter((value) => !source.dict(source.dict(value)?.get(PARENT))));
  const levels = await levelsOf(source, inForm, pace);
  const listed: number[] = [];
  for (const value of inForm) if (tops.has(value) || !tops.has(levels.get(value) ?? value)) listed.push(await walk(value));
  const loose: number[] = [];
  for (const value of new Set(annotations.flatMap((value) => places.get(value) ?? []))) loose.push(await walk(value));
  const positions = new Map(nodes.map(({ value }, position) => [value, position]));
  const onPages = new Set(annotations);
  const free = nodes.flatMap(({ value, kids }, at) =>
    !allPages(source, pages).has(value) &&
    kids.every((kid) => kid < 0) &&
    (kids.length > 0 || !onPages.has(value) || !isAnnotation(source, value))
      ? [at]
      : [],
  );
  const ranks = (list: readonly number[]) => new Map(list.flatMap((at, rank) => (at >= 0 ? [[at, rank] as const] : [])));
  const values = source.array(formOf(source)?.get(name("CO")));
  return {
    nodes,
    above,
    positions,
    always: upwards(above, free),
    listed: ranks(listed),
    loose: ranks(loose),
    named: nodes.flatMap(({ field }, at) => (field.name ? [{ at, name: field.name }] : [])),
    order: { values, ...grouped(values.map((value) => positions.get(value))) },
  };
});
/** All names of fields of a file, with the levels above them. */
const allNames = perSource((_: Source, { named }: Fields) => withLevels(named.map(({ name }) => name)));
/** Names of fields and of the levels above them. */
const withLevels = (fields: Iterable<string>) => {
  const names = new Set<string>();
  for (let field of fields)
    while (field && !names.has(field)) {
      names.add(field);
      field = field.slice(0, Math.max(0, field.lastIndexOf(".")));
    }
  return names;
};

export const listFields = async (source: Source, pages: readonly SourcePage[], pace: Pace): Promise<Field[]> =>
  (await fieldsOf(source, pages, pace)).nodes.flatMap(({ field }) => (field.name ? [field] : []));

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
    const all = await fieldsOf(source, copier.all, pace);
    // A field goes when all places that show it are gone.
    const shown = [...copier.shown].flatMap((value) => all.positions.get(value) ?? []);
    const stay = upwards(all.above, [...all.always, ...shown]);
    const stays = new Uint8Array(all.nodes.length);
    for (const position of stay) stays[position] = 1;
    copier.without.push((ref) => {
      const position = all.positions.get(ref);
      return position !== undefined && stays[position] === 0;
    });
    const staying = (ranks: ReadonlyMap<number, number>) =>
      stay
        .flatMap((at) => (ranks.has(at) ? [{ value: all.nodes[at]!.value, rank: ranks.get(at)! }] : []))
        .sort((a, b) => a.rank - b.rank)
        .map(({ value }) => value);
    const [kept, loose] = [staying(all.listed), staying(all.loose)];
    // Its place was on a page that is left out. It only stays for the fields below it.
    const onlyLevel = ({ dict, field }: Node) => field.level === true && dict.has(RECT) && copier.replaced.get(dict)?.has(RECT) === false;
    if (stay.length < all.nodes.length || stay.some((at) => onlyLevel(all.nodes[at]!)))
      for (const { at, name } of all.named) if (stays[at] === 0 || onlyLevel(all.nodes[at]!)) gone.push(name);
    for (const position of stay) {
      const { dict, field, listed, kids } = all.nodes[position]!;
      if (pace.due) await pace.pause();
      if (field.signed) {
        signed = true;
        notify({ code: "signature_invalidated", document, field: field.name });
      }
      const changes: [PDFName, PDFObject | undefined][] = [];
      const below = kids.slice(0, listed).flatMap((kid) => (kid >= 0 && stays[kid] === 1 ? [all.nodes[kid]!.value] : []));
      if (below.length < listed) changes.push([KIDS, arrayOf(out, below)]);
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
    if (gone.length > 0) {
      // Few actions name a field by text, so this waits until one does.
      let left: ReadonlySet<string> | undefined;
      copier.lostField = (field) => {
        left ??= withLevels(stay.map((at) => all.nodes[at]!.field.name));
        return allNames(source, all).has(field) && !left.has(field);
      };
    }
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
    const { values, by, rest } = all.order;
    for (const at of [...rest, ...stay.flatMap((position) => by.get(position) ?? [])].sort((a, b) => a - b)) {
      if (pace.due) await pace.pause();
      const copy = copier.copy(values[at]!);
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
type Bookmark = { dict: PDFDict; open: boolean; lost: boolean; page?: PDFRef; kids: readonly Bookmark[] };
/** A bookmark of a file. `target` is the page that it leads to. */
type Entry = {
  dict: PDFDict;
  open: boolean;
  hadKids: boolean;
  target?: PDFRef;
  page?: PDFRef;
  action?: PDFObject;
  aims: boolean;
};
const NO_KIDS: readonly Bookmark[] = [];

/** All bookmarks of a file. Those below a bookmark come before it. */
const bookmarksOf = perSource(async (source: Source, pages: readonly SourcePage[], pace: Pace) => {
  const visited = new Set<PDFDict>();
  const tagPages = new Map<PDFDict, PDFRef | undefined>();
  const entries: Entry[] = [];
  const above: number[] = [];
  /** Some programs point back to a copy of the bookmark, or to an empty one. */
  const other = (a: PDFDict | undefined, b: PDFDict | undefined) => {
    const title = a !== b && source.text(a?.get(name("Title")));
    return typeof title === "string" && title !== source.text(b?.get(name("Title")));
  };
  const read = async (level: PDFDict | undefined): Promise<number[]> => {
    const items: number[] = [];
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
      items.push(entries.length);
      for (const kid of kids) above[kid] = entries.length;
      above.push(-1);
      entries.push({
        dict,
        open: (source.number(dict.get(COUNT)) ?? 0) > 0,
        hadKids: source.dict(dict.get(FIRST)) !== undefined,
        target: goal ? pageOf(source, pages, goal) : page,
        page,
        action,
        aims: place !== undefined || action !== undefined || page !== undefined,
      });
    }
    if (other(source.node(level?.get(LAST)), last)) throw source.damaged("Some bookmarks are not in the list of bookmarks.");
    return items;
  };
  const root = source.dict(source.catalog.get(name("Outlines")));
  await read(root);
  const byPage = grouped(entries.map(({ target }) => (target && allPages(source, pages).has(target) ? target : undefined)));
  /** Without a page. An action may still name something that is gone, and a title may stand only for what lies below it. */
  const byAction = ({ target, action }: Entry) => !target && action !== undefined;
  const actions = byPage.rest.filter((at) => byAction(entries[at]!));
  const always = byPage.rest.filter((at) => !byAction(entries[at]!) && (entries[at]!.aims || !entries[at]!.hadKids));
  return { root, entries, above, byPage: byPage.by, always, actions };
});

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
    const found = await bookmarksOf(copier.source, copier.all, pace);
    const { above } = found;
    const good = new Set(found.always);
    for (const page of copier.pages()) for (const at of found.byPage.get(page) ?? []) good.add(at);
    for (const at of found.actions) {
      if (pace.due) await pace.pause();
      if (!copier.isLost(found.entries[at]!.action!)) good.add(at);
    }
    const inside = new Map<number, Bookmark[]>();
    let whole = 0;
    // Those below a bookmark come before it.
    for (const at of upwards(above, good)) {
      if (pace.due) await pace.pause();
      const { dict, open, aims, page } = found.entries[at]!;
      const lost = aims && !good.has(at);
      if (!lost) whole++;
      const bookmark = { dict, open, lost, page, kids: inside.get(at) ?? NO_KIDS };
      const list = inside.get(above[at]!);
      if (list) list.push(bookmark);
      else inside.set(above[at]!, [bookmark]);
    }
    const count = found.entries.length - whole;
    const items = inside.get(-1) ?? NO_KIDS;
    if (count > 0) notify({ code: "bookmarks_removed", document, count });
    if (items.length > 0) all.push({ copier, items });
    if (document === 0 && found.root) entries = found.root;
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
export const nameTree = (pairs: readonly [PDFString | PDFHexString, PDFObject][], out: PDFContext) => {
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

/** The two lists of attached files of a document. */
const attachedOf = perSource((source: Source, files: Files) => {
  const named = source
    .tree(namesOf(source)?.get(name("EmbeddedFiles")), "Names")
    .flatMap(([key, value]) => (isText(key) ? [{ key, text: textOf(key), value }] : []));
  const associated = source.array(source.catalog.get(name("AF"))).map((value) => ({ value }));
  return {
    keys: new Set(named.map(({ text }) => text)),
    named: new FileList(source, named, files),
    associated: new FileList(source, associated, files),
  };
});
/** Gives every attached file a key of its own. Only the key must be unique, the file keeps its name. */
export const nameFiles = async (copiers: readonly Copier[], pace: Pace) => {
  const used = new Set<string>();
  const free = freeNames((text, number) => `${text} (${number})`);
  for (const copier of copiers) {
    const { named, keys: known } = attachedOf(copier.source, copier.attachments);
    const keys = new Map<string, string>();
    copier.attached = [];
    for (const { key, text, value } of named.with(copier.pageStreams)) {
      if (pace.due) await pace.pause();
      const unique = used.has(text) ? free(text, (candidate) => used.has(candidate)) : text;
      used.add(unique);
      if (!keys.has(text)) keys.set(text, unique);
      copier.attached.push({ key: unique === text ? key : PDFHexString.fromText(unique), value });
    }
    copier.lostKey = (key) => known.has(key) && !keys.has(key);
    copier.fileKeys = keys;
  }
};

type Place = { key: PDFString | PDFHexString | PDFName; text: string; value: PDFObject; page?: PDFRef };
/** Named places of a file with their pages, first those of the old kind of list. */
const placesOf = perSource((source: Source, pages: readonly SourcePage[]) => {
  const old = source.dict(source.catalog.get(name("Dests")))?.entries() ?? [];
  const names = source.tree(namesOf(source)?.get(name("Dests")), "Names");
  const list: Place[] = [
    ...old.map(([key, value]) => ({ key, text: key.decodeText(), value, page: pageOf(source, pages, value) })),
    ...names.flatMap(([key, value]) => (isText(key) ? [{ key, text: textOf(key), value, page: pageOf(source, pages, value) }] : [])),
  ];
  // Which of two places with one name stays depends on both.
  const texts = grouped(list.map(({ text }) => text)).by;
  const single = ({ text, page }: Place) => page !== undefined && texts.get(text)!.length === 1 && allPages(source, pages).has(page);
  return { list, ...grouped(list.map((place) => (single(place) ? place.page : undefined))) };
});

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
    for (const { value } of attachedOf(source, copier.attachments).associated.with(copier.pageStreams)) {
      if (pace.due) await pace.pause();
      const copy = copier.copy(value);
      if (copy !== PDFNull) associated.push(copy);
    }
    const { list, by, rest } = placesOf(source, copier.all);
    const found = [...rest, ...copier.pages().flatMap((page) => by.get(page) ?? [])].sort((a, b) => a - b);
    let count = list.length - found.length;
    const before = new Set(usedPlaces);
    for (const at of found) {
      if (pace.due) await pace.pause();
      const { key, text, value, page } = list[at]!;
      // One file may list the same name in both lists.
      if (isText(key) && usedPlaces.has(text) && !before.has(text)) continue;
      const place = usedPlaces.has(text) || (page && copier.lacksPage(page)) ? undefined : copier.place(value);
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

/** A list of layers, or a group in one. `above` is the list around it with the position there. */
type LayerList = { items: readonly PDFObject[]; above?: { list: LayerList; at: number }; inside: Map<number, LayerList>; texts: number[] };
/** The layers of a file, and where its lists name them. */
const layersOf = perSource((source: Source) => {
  const from = source.dict(source.catalog.get(name("OCProperties")));
  if (!from) return undefined;
  const settings = source.dict(from.get(D));
  if (!settings || !(source.get(from.get(OCGS)) instanceof PDFArray)) throw source.damaged("The list of layers is damaged.");
  const all = source.array(from.get(OCGS));
  const refs = new Set(all.filter((layer) => layer instanceof PDFRef));
  const places = new Map<PDFObject, { list: LayerList; at: number }[]>();
  /** Entries that are no layers, for example rules. They stay in every part. */
  const others: { list: LayerList; at: number }[] = [];
  const read = (items: readonly PDFObject[], above?: LayerList["above"], depth = 0): LayerList => {
    source.spend(10);
    if (depth > 1000) throw source.damaged("The groups of layers have too many levels.");
    const list: LayerList = { items, above, inside: new Map(), texts: [] };
    for (const [at, item] of items.entries()) {
      const place = { list, at };
      if (refs.has(item as PDFRef)) {
        const known = places.get(item);
        if (known) known.push(place);
        else places.set(item, [place]);
        continue;
      }
      const found = source.get(item);
      if (found instanceof PDFArray) list.inside.set(at, read(source.array(item), place, depth + 1));
      else if (isText(found)) list.texts.push(at);
      else {
        others.push(place);
        if (found instanceof PDFDict && found.has(OCGS)) list.inside.set(at, read(source.array(found.get(OCGS)), place, depth + 1));
      }
    }
    return list;
  };
  const lists = new Map<PDFName, LayerList>();
  for (const [key, value] of settings.entries()) if (source.get(value) instanceof PDFArray) lists.set(key, read(source.array(value)));
  const names = all.map((layer) => source.text(source.dict(layer)?.get(name("Name"))) ?? "");
  return { from, settings, all, refs, names, places, others, lists };
});
type Layers = NonNullable<ReturnType<typeof layersOf>>;
/** Writes the lists without layers that are not in the result, and without groups that have none left. */
const remainingLayers = (source: Source, { places, others }: Layers, layers: Iterable<PDFObject>, out: PDFContext) => {
  const used = new Map<LayerList, Set<number>>();
  const mark = (place: LayerList["above"]) => {
    for (let next = place; next; next = next.list.above) {
      const known = used.get(next.list);
      if (known) {
        known.add(next.at);
        return;
      }
      used.set(next.list, new Set([next.at]));
    }
  };
  for (const place of others) mark(place);
  for (const layer of layers) for (const place of places.get(layer) ?? []) mark(place);
  const write = (list: LayerList): PDFObject[] => {
    const positions = [...(used.get(list) ?? []), ...list.texts].sort((a, b) => a - b);
    return positions.map((at) => {
      const item = list.items[at]!;
      const inside = list.inside.get(at);
      if (!inside) return item;
      const found = source.get(item);
      const rest = arrayOf(out, write(inside));
      return found instanceof PDFDict ? altered(found, [[OCGS, rest]]) : rest;
    });
  };
  return write;
};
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
    const layers = layersOf(source);
    if (!layers) continue;
    const { from, settings, refs, names } = layers;
    const own = (key: string) => source.array(settings.get(name(key)));
    const gone: string[] = [];
    const all = layers.all.filter((layer, index) => {
      const stays = !copier.resources || !(layer instanceof PDFRef) || copier.has(layer);
      if (!stays) gone.push(names[index]!);
      return stays;
    });
    if (gone.length > 0) {
      const kept = new Set(all);
      copier.without.push((ref) => refs.has(ref) && !kept.has(ref));
      notify({ code: "layers_removed", document, layers: gone });
      if (all.length === 0) continue;
    }
    if (!result) {
      const views = name("Configs");
      result = copier.dictionary(from, new Set([OCGS, D, ...(gone.length > 0 ? [views] : []), ...copier.unknown(from, "OCProperties")]));
      if (gone.length > 0 && from.has(views)) notify({ code: "document_entry_removed", document, entry: "OCProperties.Configs" });
      result.set(OCGS, copier.list(all, true));
      const view = PDFDict.withContext(out);
      const unknown = new Set(copier.unknown(settings, "OCProperties.D"));
      const write = remainingLayers(source, layers, all, out);
      for (const [key, value] of settings.entries()) {
        if (unknown.has(key)) continue;
        if (pace.due) await pace.pause();
        const list = layers.lists.get(key);
        view.set(key, list ? copier.list(gone.length > 0 ? write(list) : list.items) : copier.copy(value));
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
