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
import { isText, name, type Source, type SourcePage } from "./source";

/** The parts of a document that lie beside its pages. Each function writes its part of the result from all files. */

type Notify = (notice: PdfNotice) => void;
export type Field = PdfFieldInfo & { signed: boolean };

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
const NEXT = name("Next");
const FIRST = name("First");
const COUNT = name("Count");
const DEST = name("Dest");
const A = name("A");
const D = name("D");

const arrayOf = (context: PDFContext, values: readonly PDFObject[]) => {
  const out = PDFArray.withContext(context);
  for (const value of values) out.push(value);
  return out;
};

const formOf = (source: Source) => source.dict(source.catalog.get(name("AcroForm")));
const namesOf = (source: Source) => source.dict(source.catalog.get(name("Names")));

/** A field or its place on a page, followed by the levels above it. Empty for everything else that lies on a page. */
export const above = (source: Source, value: PDFObject): PDFObject[] => {
  const levels: PDFObject[] = [];
  const first = source.dict(value);
  // A comment has `T` as well, for its author.
  const kind = first && source.get(first.get(name("Subtype")));
  if (!first || !(kind === name("Widget") || first.has(FT) || (first.has(T) && !kind))) return levels;
  for (let next: PDFObject | undefined = value; next && source.dict(next) && !levels.includes(next); next = source.dict(next)?.get(PARENT))
    levels.push(next);
  return levels;
};

/** What lies on these pages. */
export const annotationsOf = (source: Source, pages: readonly SourcePage[]) =>
  pages.flatMap((page) => source.array(page.dict.get(name("Annots"))));

/**
 * Walks all fields with their full names: those that the form lists, and `loose` ones that only `annotations` show. A
 * field goes when `gone` says so for all places that show it, unless `shown` holds it.
 */
const walkFields = (
  source: Source,
  annotations: readonly PDFObject[],
  gone: (value: PDFObject) => boolean,
  shown: ReadonlySet<PDFObject>,
  visit: (field: Field, dict: PDFDict, kept: PDFObject[] | undefined, value: PDFObject) => void,
) => {
  const visited = new Set<PDFDict>();
  const walk = (value: PDFObject, above: string, kind: PDFName | undefined, content: PDFObject | undefined): boolean | undefined => {
    const dict = source.dict(value);
    if (!dict || visited.has(dict)) return undefined;
    visited.add(dict);
    const own = source.text(dict.get(T));
    const full = own === undefined ? above : above ? `${above}.${own}` : own;
    const type = source.get(dict.get(FT));
    const nextKind = type instanceof PDFName ? type : kind;
    const nextContent = source.get(dict.get(V)) ?? content;
    const kids = source.array(dict.get(KIDS));
    const named = kids.some((kid) => source.dict(kid)?.has(T));
    // Damaged forms list a level twice or something that is no field. That is no reason to lose the field above it.
    const states = kids.map((kid) => walk(kid, full, nextKind, nextContent));
    const kept = kids.filter((_, index) => states[index]);
    const stays = kept.length > 0 || shown.has(value) || (kids.length > 0 ? !states.includes(false) : !gone(value));
    // Kids without a name are only the places where one field is shown.
    if (!named && (own !== undefined || !above))
      visit(
        { name: full, kind: KINDS[String(nextKind)] ?? "other", signed: nextKind === name("Sig") && nextContent instanceof PDFDict },
        dict,
        stays ? kept : undefined,
        value,
      );
    else visit({ name: "", kind: "other", signed: false }, dict, stays ? kept : undefined, value);
    return stays;
  };
  // Some forms list a field and also a level below it. The field brings that level along.
  const listed = source.array(formOf(source)?.get(name("Fields")));
  const tops = new Set(listed.filter((value) => !source.dict(source.dict(value)?.get(PARENT))));
  const kept = listed.filter(
    (value) => (tops.has(value) || !tops.has(above(source, value).at(-1)!)) && walk(value, "", undefined, undefined),
  );
  const others = new Set(annotations.flatMap((value) => above(source, value).slice(-1)));
  return { kept, loose: [...others].filter((value) => walk(value, "", undefined, undefined)) };
};

export const listFields = (source: Source, pages: readonly SourcePage[]): Field[] => {
  const fields: Field[] = [];
  walkFields(
    source,
    annotationsOf(source, pages),
    () => false,
    new Set(),
    (field) => {
      if (field.name) fields.push(field);
    },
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

export const writeForms = (copiers: readonly Copier[], out: PDFContext, notify: Notify): PDFDict | undefined => {
  let form: PDFDict | undefined;
  const fields = PDFArray.withContext(out);
  const order = PDFArray.withContext(out);
  const roots = new Set<string>();
  const usedFonts = new Map<string, PDFDict | undefined>();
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
      const [font, dict] = [fontName(key), source.dict(value)];
      if (usedFonts.has(font) && !sameFont(usedFonts.get(font), dict)) {
        let next = 2;
        while (usedFonts.has(`${font}_${next}`)) next++;
        fonts.set(font, `${font}_${next}`);
      }
      usedFonts.set(fonts.get(font) ?? font, dict);
    }
    const restyle = (value: PDFObject | undefined) => {
      const text = source.get(value);
      if (!isText(text)) return undefined;
      return fonts.size > 0 ? PDFString.of(renameFonts(text instanceof PDFString ? text.asString() : text.decodeText(), fonts)) : text;
    };
    const { kept, loose } = walkFields(
      source,
      copier.annotations,
      (value) => value instanceof PDFRef && copier.removed.has(value),
      copier.shown,
      (field, dict, kids, value) => {
        if (!kids) {
          if (value instanceof PDFRef) copier.removed.add(value);
          if (field.name) gone.push(field.name);
          return;
        }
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
          const names = list.entries().map(([key, font]): [PDFName, PDFObject] => [name(fonts.get(fontName(key)) ?? fontName(key)), font]);
          changes.push([name("DR"), altered(own, [[name("Font"), PDFDict.fromMapWithContext(new Map(names), out)]])]);
        }
        if (changes.length > 0) copier.replaced.set(dict, altered(copier.replaced.get(dict) ?? dict, changes));
      },
    );
    if (gone.length > 0) notify({ code: "form_fields_removed", document, fields: gone });
    const taken = new Set(roots);
    // A file may list one name twice. Both stay together under the new name.
    const renamed = new Map<string, string>();
    // Names count at the top of a field. The form may list a lower level as well, and pages may show fields that the
    // form does not list at all. Those get no entry in the result either.
    const tops = new Set([...kept.flatMap((value) => above(source, value).slice(-1)), ...loose]);
    const own = new Set([...tops].map((value) => headOf(source.text(source.dict(value)?.get(T)) ?? "")));
    for (const value of tops) {
      const dict = source.dict(value)!;
      const changes: [PDFName, PDFObject | undefined][] = [];
      const full = source.text(dict.get(T)) ?? "";
      const root = headOf(full);
      if (root && taken.has(root)) {
        let renamedTo = renamed.get(root);
        if (!renamedTo) {
          let next = 2;
          while (roots.has(`${root}_${next}`) || own.has(`${root}_${next}`)) next++;
          renamedTo = `${root}_${next}`;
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
      const copy = copier.copy(value);
      if (copy !== PDFNull) order.push(copy);
    }
    if (((source.number(from.get(name("SigFlags"))) ?? 0) & 1) === 1) signed = true;
    if (from.has(name("XFA"))) notify({ code: "xfa_removed", document });
    if (!form) form = copier.dictionary(from, new Set(["Fields", "CO", "XFA", "SigFlags", "DR"].map(name)));
    else if (String(source.get(from.get(name("NeedAppearances")))) === "true") form.set(name("NeedAppearances"), PDFBool.True);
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

/** The page of a tag: its own or that of the first tag inside it. */
const pageOfTag = (source: Source, value: PDFObject | undefined, visited = new Set<PDFDict>()): PDFRef | undefined => {
  const tag = source.dict(value);
  if (!tag || visited.has(tag)) return undefined;
  visited.add(tag);
  const page = tag.get(PG);
  if (page instanceof PDFRef) return page;
  const kids = source.get(tag.get(K));
  for (const kid of kids instanceof PDFArray ? kids.asArray() : kids ? [kids] : []) {
    const found = pageOfTag(source, kid, visited);
    if (found) return found;
  }
  return undefined;
};

/** `page` is set when the bookmark points to a tag and not to a page. */
type Bookmark = { dict: PDFDict; open: boolean; lost: boolean; page?: PDFRef; kids: Bookmark[] };
/** Bookmarks of all files, one after the other. */
export const writeBookmarks = (copiers: readonly Copier[], out: PDFContext, notify: Notify): PDFRef | undefined => {
  const all: { copier: Copier; items: Bookmark[] }[] = [];
  let entries: PDFDict | undefined;
  for (const [document, copier] of copiers.entries()) {
    const { source } = copier;
    const visited = new Set<PDFDict>();
    let count = 0;
    const read = (value: PDFObject | undefined): Bookmark[] => {
      const items: Bookmark[] = [];
      for (let dict = source.node(value); dict; dict = source.node(dict.get(NEXT))) {
        if (visited.has(dict)) break;
        visited.add(dict);
        const hadKids = source.dict(dict.get(FIRST)) !== undefined;
        const kids = read(dict.get(FIRST));
        const [place, action] = [dict.get(DEST), dict.get(A)];
        const page = place || action ? undefined : pageOfTag(source, dict.get(name("SE")));
        const lost =
          (place !== undefined && copier.place(place) === undefined) ||
          (action !== undefined && copier.isLostJump(action)) ||
          (page !== undefined && copier.removed.has(page));
        const empty = hadKids && kids.length === 0 && !place && !action && !page;
        if (lost || empty) count++;
        if ((!lost && !empty) || kids.length > 0) items.push({ dict, open: (source.number(dict.get(COUNT)) ?? 0) > 0, lost, page, kids });
      }
      return items;
    };
    const root = source.dict(source.catalog.get(name("Outlines")));
    const items = read(root?.get(FIRST));
    if (count > 0) notify({ code: "bookmarks_removed", document, count });
    if (items.length > 0) all.push({ copier, items });
    if (document === 0 && root) entries = root;
  }
  if (all.length === 0) return undefined;
  const root = out.nextRef();
  const write = (copier: Copier, items: readonly Bookmark[], parent: PDFRef, refs: PDFRef[]): number => {
    let visible = 0;
    for (const item of items) {
      const ref = out.nextRef();
      refs.push(ref);
      const dict = copier.dictionary(
        item.dict,
        new Set([...["Parent", "Prev", "Next", "First", "Last", "Count"].map(name), ...(item.lost ? [DEST, A] : [])]),
      );
      if (item.page && !item.lost) dict.set(DEST, arrayOf(out, [copier.copy(item.page), name("Fit")]));
      dict.set(name("Parent"), parent);
      const below: PDFRef[] = [];
      const inside = write(copier, item.kids, ref, below);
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
  for (const { copier, items } of all) visible += write(copier, items, root, top);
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
export const nameFiles = (copiers: readonly Copier[]) => {
  const used = new Set<string>();
  for (const copier of copiers) {
    const { source } = copier;
    const keys = new Map<string, string>();
    copier.files = source.tree(namesOf(source)?.get(name("EmbeddedFiles")), "Names").flatMap(([key, value]) => {
      if (!isText(key)) return [];
      const text = key.decodeText();
      let unique = text;
      for (let next = 2; used.has(unique); next++) unique = `${text} (${next})`;
      used.add(unique);
      if (!keys.has(text)) keys.set(text, unique);
      return [{ key: unique === text ? key : PDFHexString.fromText(unique), value }];
    });
    copier.fileKeys = keys;
  }
};

/** Attached files, named places and what else the first file keeps under names. */
export const writeNames = (
  copiers: readonly Copier[],
  out: PDFContext,
  notify: Notify,
): { names?: PDFDict; places?: PDFDict; files?: PDFArray } => {
  const attached: [PDFString | PDFHexString, PDFObject][] = [];
  const places: [PDFString | PDFHexString, PDFObject][] = [];
  const old = PDFDict.withContext(out);
  const usedPlaces = new Set<string>();
  const associated = PDFArray.withContext(out);
  let names: PDFDict | undefined;
  for (const [document, copier] of copiers.entries()) {
    const { source } = copier;
    const from = namesOf(source);
    if (from && document === 0) names = copier.dictionary(from, new Set(["Dests", "EmbeddedFiles"].map(name)));
    for (const { key, value } of copier.files) {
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
    for (const [key, value] of source.dict(source.catalog.get(name("Dests")))?.entries() ?? [])
      take(key.decodeText(), value, (copy) => old.set(key, copy));
    for (const [key, value] of source.tree(from?.get(name("Dests")), "Names")) {
      if (!isText(key)) continue;
      const text = key.decodeText();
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

/** Name of an attached file as a person sees it. */
export const fileName = (source: Source, value: PDFObject | undefined): string | undefined => {
  const file = source.dict(value);
  return file && (source.text(file.get(name("UF"))) ?? source.text(file.get(name("F"))));
};
/** Attached files of the whole document, each once. */
export const listFiles = (source: Source): string[] => [...documentFiles(source).values()];
export const documentFiles = (source: Source): ReadonlyMap<PDFDict, string> => {
  const files = new Map<PDFDict, string>();
  const add = (value: PDFObject, fallback = "") => {
    const dict = source.dict(value);
    if (dict?.has(name("EF"))) files.set(dict, fileName(source, dict) ?? fallback);
  };
  for (const [key, value] of source.tree(namesOf(source)?.get(name("EmbeddedFiles")), "Names"))
    add(value, isText(key) ? key.decodeText() : "");
  for (const value of source.array(source.catalog.get(name("AF")))) add(value);
  return files;
};

/** Layers. A layer that was switched off in its file stays switched off. */
export const writeLayers = (copiers: readonly Copier[], out: PDFContext, notify: Notify): PDFDict | undefined => {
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
    const own = (key: string) => source.array(settings?.get(name(key)));
    if (!result) {
      result = copier.dictionary(from, new Set(["OCGs", "D"].map(name)));
      result.set(name("OCGs"), copier.list(source.array(from.get(name("OCGs")))));
      const view = PDFDict.withContext(out);
      for (const [key, value] of settings?.entries() ?? []) {
        const found = source.get(value);
        view.set(key, found instanceof PDFArray ? copier.list(found.asArray()) : copier.copy(value));
      }
      result.set(D, view);
      continue;
    }
    const view = result.get(D) as PDFDict;
    const off = new Set(own("OFF"));
    const on = new Set(own("ON"));
    const hidden = source.get(settings?.get(name("BaseState"))) === name("OFF");
    for (const layer of source.array(from.get(name("OCGs")))) {
      const copy = copier.copy(layer);
      if (copy === PDFNull) continue;
      list(result, "OCGs").push(copy);
      list(view, off.has(layer) || (hidden && !on.has(layer)) ? "OFF" : "ON").push(copy);
    }
    for (const key of ["Order", "AS", "RBGroups", "Locked"]) for (const value of own(key)) list(view, key).push(copier.copy(value));
    if (source.array(from.get(name("Configs"))).length > 0)
      notify({ code: "document_entry_removed", document, entry: "OCProperties.Configs" });
  }
  return result;
};
type Label = { style?: PDFObject; prefix?: PDFObject; number: number };
/** Each page keeps the number that a reader shows for it. */
export const writeLabels = (picks: readonly { copier: Copier; index: number }[], out: PDFContext): PDFDict | undefined => {
  const known = new Map<Copier, (index: number) => Label>();
  let any = false;
  for (const { copier } of picks) {
    if (known.has(copier)) continue;
    const { source } = copier;
    const ranges = source
      .tree(source.catalog.get(name("PageLabels")), "Nums")
      .flatMap(([key, value]) => (key instanceof PDFNumber ? [{ from: key.asNumber(), dict: source.dict(value) }] : []))
      .sort((a, b) => a.from - b.from);
    if (ranges.length > 0) any = true;
    known.set(copier, (index) => {
      const range = ranges.findLast((item) => item.from <= index);
      // A file without a list shows 1, 2, 3. Pages in front of the first entry of a list show nothing.
      if (!range) return ranges.length > 0 ? { number: index + 1 } : { style: name("D"), number: index + 1 };
      return {
        style: source.get(range.dict?.get(name("S"))),
        prefix: source.get(range.dict?.get(name("P"))),
        number: (source.number(range.dict?.get(name("St"))) ?? 1) + index - range.from,
      };
    });
  }
  if (!any) return undefined;
  const list = PDFArray.withContext(out);
  let last: Label | undefined;
  for (const [position, { copier, index }] of picks.entries()) {
    const label = known.get(copier)!(index);
    if (
      last &&
      String(last.style) === String(label.style) &&
      String(last.prefix) === String(label.prefix) &&
      last.number + 1 === label.number
    ) {
      last = label;
      continue;
    }
    last = label;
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
export const writeTags = (copier: Copier, out: PDFContext): PDFDict | undefined => {
  const { source } = copier;
  const root = source.dict(source.catalog.get(name("StructTreeRoot")));
  if (!root) return undefined;
  if (copier.removed.size === 0) return copier.dictionary(root);
  const visited = new Set<PDFDict>();
  const gone = (page: PDFObject | undefined) => page instanceof PDFRef && copier.removed.has(page);
  const filter = (dict: PDFDict, page: PDFObject | undefined) => {
    const value = source.get(dict.get(K));
    if (value === undefined) return !gone(page);
    const kids = value instanceof PDFArray ? value.asArray() : [dict.get(K)!];
    const kept = kids.filter((kid) => {
      const child = source.get(kid);
      if (!(child instanceof PDFDict)) return !gone(page);
      const place = child.get(PG) ?? page;
      const type = source.get(child.get(name("Type")));
      if (type === name("MCR")) return !gone(place);
      if (type === name("OBJR")) return !gone(place) && !gone(child.get(name("Obj")));
      if (visited.has(child)) return false;
      visited.add(child);
      if (filter(child, place)) return true;
      if (kid instanceof PDFRef) copier.removed.add(kid);
      return false;
    });
    if (kept.length < kids.length) copier.replaced.set(dict, altered(dict, [[K, arrayOf(out, kept)]]));
    return kept.length > 0 || kids.length === 0;
  };
  filter(root, undefined);
  const tree = copier.dictionary(root, new Set(["ParentTree", "IDTree"].map(name)));
  const parents = source.tree(root.get(name("ParentTree")), "Nums").flatMap(([key, value]) => {
    const found = source.get(value);
    const copy = found instanceof PDFArray ? copier.list(found.asArray()) : copier.copy(value);
    const empty = copy === PDFNull || (copy instanceof PDFArray && copy.asArray().every((item) => item === PDFNull));
    return empty ? [] : [key, copy];
  });
  const numbers = PDFDict.withContext(out);
  numbers.set(name("Nums"), arrayOf(out, parents));
  tree.set(name("ParentTree"), out.register(numbers));
  const ids = source.tree(root.get(name("IDTree")), "Names").flatMap(([key, value]): [PDFString | PDFHexString, PDFObject][] => {
    const copy = copier.copy(value);
    return isText(key) && copy !== PDFNull ? [[key, copy]] : [];
  });
  if (ids.length > 0) tree.set(name("IDTree"), nameTree(ids, out));
  return tree;
};

/** Files that lie on a page or belong to it, each once, with their names. */
export const pageFiles = (source: Source, page: SourcePage): ReadonlyMap<PDFDict, string> => {
  const files = new Map<PDFDict, string>();
  const add = (value: PDFObject | undefined) => {
    const dict = source.dict(value);
    if (dict) files.set(dict, fileName(source, dict) ?? "");
  };
  for (const value of source.array(page.dict.get(name("Annots")))) {
    const annotation = source.dict(value);
    if (source.get(annotation?.get(name("Subtype"))) === name("FileAttachment")) add(annotation?.get(name("FS")));
  }
  for (const value of source.array(page.dict.get(name("AF")))) add(value);
  return files;
};
