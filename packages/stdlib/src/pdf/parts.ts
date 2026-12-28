import {
  PDFArray,
  type PDFContext,
  PDFDict,
  PDFHexString,
  PDFName,
  PDFNull,
  PDFNumber,
  type PDFObject,
  type PDFRef,
  type PDFString,
} from "@cantoo/pdf-lib";
import type { PdfFieldInfo, PdfNotice } from "./contracts";
import { allPages, type Copier, pageOf, placesOf } from "./copy";
import { decisionOf } from "./entries";
import { pageOfTag } from "./files";
import { ByName, isText, name, type Pace, partsOf, perSource, Refusal, type Source, type SourcePage } from "./source";

/** The parts of a document that lie beside its pages. Each function writes its part of the result. */

type Notify = (notice: PdfNotice) => void;
type Field = PdfFieldInfo & { signed: boolean };

const KINDS: Record<string, PdfFieldInfo["kind"]> = { "/Tx": "text", "/Btn": "button", "/Ch": "choice", "/Sig": "signature" };
const KIDS = name("Kids");
const PARENT = name("Parent");
const T = name("T");
const FT = name("FT");
const V = name("V");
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
/** Forms that people make have fewer than ten. How deep a program can go differs from browser to browser. */
const MAX_LEVELS = 1000;
/** What lies on these pages. */
const annotationsOf = (source: Source, pages: readonly SourcePage[]) =>
  pages.flatMap((page) => source.array(page.dict.get(name("Annots"))));

/**
 * All fields with their full names. A field without a name has an empty one. What lies below a field comes before it.
 * `listed` are those that the form lists.
 */
const fieldsOf = async (
  source: Source,
  pages: readonly SourcePage[],
  pace: Pace,
): Promise<{ nodes: Field[]; listed: PDFObject[]; dropped: boolean }> => {
  const annotations = annotationsOf(source, pages);
  const places = await levelsOf(source, annotations, pace);
  // A place on a page may name a level above it that does not list the place. Readers still show it as part of it.
  const listedKids = new Map<PDFObject | undefined, Set<PDFObject>>();
  const unlisted = new Map<PDFDict, PDFObject[]>();
  for (const place of places.keys()) {
    if (pace.due) await pace.pause();
    const parent = source.dict(source.dict(place)?.get(PARENT));
    if (!isLevel(source, parent)) continue;
    const list = source.get(parent.get(KIDS));
    const kids = listedKids.get(list) ?? new Set(source.array(list));
    listedKids.set(list, kids);
    if (kids.has(place)) continue;
    const others = unlisted.get(parent);
    if (others) others.push(place);
    else unlisted.set(parent, [place]);
  }
  const nodes: Field[] = [];
  const visited = new Set<PDFDict>();
  /** False when there is no field, or one that was found before. */
  const walk = async (value: PDFObject, path?: string, kind?: PDFName, content?: PDFObject, depth = 0): Promise<boolean> => {
    const dict = source.dict(value);
    if (!dict || visited.has(dict) || allPages(source, pages).has(value)) return false;
    if (depth > MAX_LEVELS) throw source.damaged("The form has too many levels.");
    visited.add(dict);
    if (pace.due) await pace.pause();
    const own = source.text(dict.get(T));
    const full = own === undefined ? (path ?? "") : path ? `${path}.${own}` : own;
    source.spend(full.length);
    const type = source.get(dict.get(FT));
    const nextKind = type instanceof PDFName ? type : kind;
    const nextContent = source.get(dict.get(V)) ?? content;
    const kids = [...source.array(dict.get(KIDS)), ...(unlisted.get(dict) ?? [])];
    const named = kids.some((kid) => source.dict(kid)?.has(T));
    for (const kid of kids) await walk(kid, full, nextKind, nextContent, depth + 1);
    // Kids without a name are only the places where one field is shown.
    const isField = (!named || dict.has(RECT)) && (own !== undefined || path === undefined);
    const signed = nextKind === name("Sig") && nextContent instanceof PDFDict;
    if (isField) nodes.push({ name: full, kind: KINDS[String(nextKind)] ?? "other", signed });
    return true;
  };
  // Some forms list a field and also a level below it. The field brings that level along.
  const inForm = source.array(formOf(source)?.get(name("Fields")));
  const tops = new Set(inForm.filter((value) => !source.dict(source.dict(value)?.get(PARENT))));
  const levels = await levelsOf(source, inForm, pace);
  const listed: PDFObject[] = [];
  for (const value of inForm) if ((tops.has(value) || !tops.has(levels.get(value) ?? value)) && (await walk(value))) listed.push(value);
  // Pages can show fields that the form does not list.
  for (const value of new Set(annotations.flatMap((value) => places.get(value) ?? []))) await walk(value);
  // In damaged files, levels can lead only to each other. Readers still show their places as fields.
  if (nodes.length === 0 && visited.size > 0) nodes.push({ name: "", kind: "other", signed: false });
  // A field that the form lists below another one comes along with it. If that one does not know it, it would be gone.
  const unkept = inForm.filter((value) => {
    const dict = source.dict(value);
    return dict !== undefined && !visited.has(dict) && !allPages(source, pages).has(value);
  });
  // A field written into the list itself, word for word like one that stays, adds nothing.
  const kept = new Set<string>();
  if (unkept.some((value) => value instanceof PDFDict))
    for (const dict of visited) {
      if (pace.due) await pace.pause();
      const text = String(dict);
      source.spend(text.length);
      kept.add(text);
    }
  const dropped = unkept.some((value) => !(value instanceof PDFDict && kept.has(String(value))));
  return { nodes, listed, dropped };
};

/** The fields that `inspect` tells. */
export const listFields = async (source: Source, pages: readonly SourcePage[], pace: Pace): Promise<Field[]> =>
  (await fieldsOf(source, pages, pace)).nodes;
/** The form with all its fields. */
export const writeForm = async (copier: Copier, out: PDFContext, notify: Notify, pace: Pace): Promise<PDFDict | undefined> => {
  const { source } = copier;
  const { nodes, listed, dropped } = await fieldsOf(source, copier.all, pace);
  if (dropped) throw new Refusal("UNSUPPORTED", "Something in the file cannot be kept, and no notice can name it: AcroForm.Fields.");
  const from = formOf(source);
  let signed = ((source.number(from?.get(name("SigFlags"))) ?? 0) & 1) === 1;
  for (const field of nodes) {
    if (pace.due) await pace.pause();
    if (field.signed) {
      signed = true;
      notify({ code: "signature_invalidated", field: field.name });
    }
  }
  if (!from) return undefined;
  const gone = source
    .entries(from)
    .flatMap(([key]) => (decisionOf(`AcroForm.${source.nameOf(key)}`, copier.strict) === "gone" ? [key] : []));
  const form = copier.dictionary(from, new Set([...["Fields", "CO", "SigFlags"].map(name), ...gone]));
  const list = async (values: readonly PDFObject[]) => {
    const copies = PDFArray.withContext(out);
    for (const value of values) {
      if (pace.due) await pace.pause();
      const copy = copier.copy(value);
      if (copy !== PDFNull) copies.push(copy);
    }
    return copies;
  };
  form.set(name("Fields"), await list(listed));
  const order = await list(source.array(from.get(name("CO"))));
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
      // Without a page, the target or the action may still name something that is gone.
      const nowhere = () => (place ? !copier.place(place) : action !== undefined && copier.isLost(action));
      const lost = target ? copier.lacksPage(target) : nowhere();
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

/** The bookmarks that still lead somewhere. */
export const writeBookmarks = async (
  copier: Copier,
  out: PDFContext,
  notify: Notify,
  pace: Pace,
  place: () => PDFRef,
): Promise<PDFRef | undefined> => {
  const from = copier.source.dict(copier.source.catalog.get(name("Outlines")));
  const { items, lost } = await readBookmarks(copier, from, pace);
  if (lost > 0) notify({ code: "bookmarks_removed", count: lost });
  if (!from || items.length === 0) return undefined;
  const root = place();
  const write = async (items: readonly Bookmark[], parent: PDFRef, refs: PDFRef[]): Promise<number> => {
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
      const inside = await write(item.kids, ref, below);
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
  const dict = copier.dictionary(from, new Set(["First", "Last", "Count"].map(name)));
  dict.set(name("Type"), name("Outlines"));
  const top: PDFRef[] = [];
  const visible = await write(items, root, top);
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
export const nameFiles = async (copier: Copier, pace: Pace) => {
  const { source } = copier;
  const used = new Set<string>();
  /** The last number of each name, so many equal names stay quick. */
  const last = new Map<string, number>();
  const free = (text: string) => {
    let number = last.get(text) ?? 2;
    while (used.has(`${text} (${number})`)) number++;
    last.set(text, number);
    return `${text} (${number})`;
  };
  const keys: Copier["fileKeys"] = new ByName(source);
  for (const [key, value] of source.tree(namesOf(source)?.get(name("EmbeddedFiles")), "Names")) {
    if (pace.due) await pace.pause();
    const text = source.text(key);
    if (!isText(key) || text === undefined) continue;
    const unique = used.has(text) ? free(text) : text;
    used.add(unique);
    const renamed = unique !== text;
    const own = renamed ? PDFHexString.fromText(unique) : key;
    keys.add(key, { key: own, renamed });
    source.grow(own.asString().length);
    copier.attached.push({ key: own, value });
  }
  copier.fileKeys = keys;
};

/** Attached files, named places and what else the file keeps under names. */
export const writeNames = async (
  copier: Copier,
  out: PDFContext,
  notify: Notify,
  pace: Pace,
): Promise<{ names?: PDFDict; places?: PDFDict; files?: PDFArray }> => {
  const { source } = copier;
  const attached: [PDFString | PDFHexString, PDFObject][] = [];
  const places: [PDFString | PDFHexString, PDFObject][] = [];
  const old = PDFDict.withContext(out);
  const associated = PDFArray.withContext(out);
  const from = namesOf(source);
  const skipped = source
    .entries(from)
    .flatMap(([key]) => (decisionOf(`Names.${source.nameOf(key)}`, copier.strict) === "kept" ? [] : [key]));
  let names = from && copier.dictionary(from, new Set(skipped));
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
  const lists = placesOf(source);
  for (const list of [lists.old, lists.texts]) {
    const seen = new ByName<PDFObject>(source);
    for (const [key, value] of list) {
      if (pace.due) await pace.pause();
      const twin = seen.add(key, value);
      // The same name once more in one list. Readers find only one of the two places.
      if (twin && pageOf(source, copier.all, twin) === pageOf(source, copier.all, value)) continue;
      const place = twin ? undefined : copier.place(value);
      if (!place) {
        count++;
        continue;
      }
      source.grow(key.sizeInBytes());
      if (key instanceof PDFName) old.set(key, copier.copy(place));
      else places.push([key, copier.copy(place)]);
    }
  }
  if (count > 0) notify({ code: "destinations_removed", count });
  if (attached.length > 0 || places.length > 0) names ??= PDFDict.withContext(out);
  if (attached.length > 0) names?.set(name("EmbeddedFiles"), nameTree(attached, out));
  if (places.length > 0) names?.set(name("Dests"), nameTree(places, out));
  return {
    names: names && partsOf(names).length > 0 ? names : undefined,
    places: partsOf(old).length > 0 ? old : undefined,
    files: associated.size() > 0 ? associated : undefined,
  };
};

/**
 * Layers. A layer that was switched off stays switched off. Viewers switch layers only in a document that has both a list of
 * them and a view. Without one of these, they show everything, and so does the result, because it gets no list that the file
 * does not have.
 */
export const writeLayers = async (copier: Copier, out: PDFContext, pace: Pace): Promise<PDFDict | undefined> => {
  const { source } = copier;
  const from = source.dict(source.catalog.get(name("OCProperties")));
  if (!from) return undefined;
  const [settings, listed] = [source.get(from.get(D)), source.get(from.get(OCGS))];
  if ((settings && !(settings instanceof PDFDict)) || (listed && !(listed instanceof PDFArray)))
    throw source.damaged("The list of layers is damaged.");
  const result = copier.dictionary(from, new Set([OCGS, D]));
  // Some viewers stop at an empty place in the list, so it stays.
  if (listed) result.set(OCGS, copier.list(source.array(listed)));
  if (!settings) return result;
  const view = PDFDict.withContext(out);
  for (const [key, value] of source.entries(settings)) {
    if (pace.due) await pace.pause();
    view.set(key, source.get(value) instanceof PDFArray ? copier.list(source.array(value)) : copier.copy(value));
  }
  result.set(D, view);
  return result;
};
/** How a label can count. Viewers throw away the whole list of labels when one entry has anything else. */
const STYLES: ReadonlySet<PDFName> = new Set(["D", "R", "r", "A", "a"].map(name));
const LARGEST = 2 ** 31 - 1;
type Label = { style?: PDFName; prefix?: PDFString | PDFHexString; number: number };
const labelsOf = perSource((source: Source, pages: readonly SourcePage[]) => {
  const entries = source.tree(source.catalog.get(name("PageLabels")), "Nums");
  /** Entries of labels that the result does not take over. */
  const lost = new Set<string>();
  // Viewers do not look at a key that is no position of a page, nor at an entry that a later one replaces.
  const places = new Map<number, PDFObject>();
  for (const [key, value] of entries) {
    const from = key instanceof PDFNumber ? key.asNumber() : -1;
    if (Number.isInteger(from) && from >= 0 && from < pages.length) places.set(from, value);
  }
  const ranges = [...places]
    .map(([from, value]) => {
      const dict = source.dict(value);
      const [style, prefix, start] = ["S", "P", "St"].map((key) => source.get(dict?.get(name(key))));
      if ((style && !(style instanceof PDFName)) || (prefix && !isText(prefix))) throw source.damaged("A page label is damaged.");
      // Acrobat can write an empty text here. An empty entry or a reference to nothing is no label either.
      if (!dict) lost.add("PageLabels.Nums");
      const first = start instanceof PDFNumber ? start.asNumber() : start ? 0 : 1;
      const counts = Number.isInteger(first) && first > 0 && first <= LARGEST;
      if (!counts) lost.add("PageLabels.St");
      if (style && !STYLES.has(style)) lost.add("PageLabels.S");
      return { from, style: style && STYLES.has(style) ? style : undefined, prefix, first: counts ? first : 1 };
    })
    .sort((a, b) => a.from - b.from);
  let position = -1;
  const labels = pages.map((_, index): Label => {
    while (ranges[position + 1] && ranges[position + 1]!.from <= index) position++;
    const range = ranges[position];
    // A file without a list shows 1, 2, 3. Pages in front of the first entry of a list show nothing.
    if (!range) return entries.length > 0 ? { number: index + 1 } : { style: name("D"), number: index + 1 };
    return { style: range.style, prefix: range.prefix, number: range.first + index - range.from };
  });
  return { listed: entries.length > 0, labels, lost };
});
/** Each page keeps the number that a reader shows for it. */
export const writeLabels = (copier: Copier, order: readonly number[], out: PDFContext): PDFDict | undefined => {
  const { listed, labels, lost } = labelsOf(copier.source, copier.all);
  if (!listed) return undefined;
  for (const entry of lost) copier.lostEntries.add(entry);
  const list = PDFArray.withContext(out);
  let before: Label | undefined;
  for (const [position, index] of order.entries()) {
    const label = labels[index]!;
    if (label.prefix) copier.source.spend(label.prefix.asString().length >> 3);
    const samePrefix = before?.prefix === label.prefix || String(before?.prefix) === String(label.prefix);
    const goesOn = before && before.style === label.style && samePrefix && before.number + 1 === label.number;
    before = label;
    if (goesOn) continue;
    const dict = PDFDict.withContext(out);
    if (label.style) dict.set(name("S"), copier.copy(label.style));
    if (label.prefix) dict.set(name("P"), copier.copy(label.prefix));
    if (label.number !== 1) dict.set(name("St"), PDFNumber.of(label.number));
    list.push(PDFNumber.of(position));
    list.push(dict);
  }
  const tree = PDFDict.withContext(out);
  tree.set(name("Nums"), list);
  return tree;
};
