import {
  PDFArray,
  type PDFContext,
  PDFDict,
  PDFHexString,
  PDFName,
  PDFNull,
  PDFNumber,
  type PDFObject,
  PDFRef,
  type PDFString,
} from "@cantoo/pdf-lib";
import type { Why } from "./account";
import type { PdfAppendNotice, PdfFieldInfo } from "./contracts";
import { allPages, type Copier, pageOf, placesOf } from "./copy";
import { decisionOf } from "./entries";
import { pageOfTag } from "./files";
import { ByName, isText, type Key, name, type Pace, partsOf, perSource, type Source, type SourcePage } from "./source";

/** The parts of a document that lie beside its pages. Each function writes its part of the result from all files. */

type Notify = (notice: PdfAppendNotice) => void;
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
const INTENT = name("Intent");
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
const fieldsOf = async (source: Source, pages: readonly SourcePage[], pace: Pace): Promise<{ nodes: Field[]; listed: PDFObject[] }> => {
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
  return { nodes, listed };
};

/** The only answer to what a field is. `append` refuses a file for its fields exactly when this list is not empty. */
export const listFields = async (source: Source, pages: readonly SourcePage[], pace: Pace): Promise<Field[]> =>
  (await fieldsOf(source, pages, pace)).nodes;
/** Text comments and marks for blackening without a stored look. Viewers draw them with a font of the form. */
export const hasOpenComments = async (source: Source, pages: readonly SourcePage[], pace: Pace) => {
  for (const value of annotationsOf(source, pages)) {
    if (pace.due) await pace.pause();
    const dict = source.dict(value);
    if (dict?.has(name("DA")) && !source.get(source.dict(dict.get(name("AP")))?.get(name("N")))) return true;
  }
  return false;
};

/** The form of the first file with all its fields. */
export const writeForm = async (copier: Copier, out: PDFContext, notify: Notify, pace: Pace): Promise<PDFDict | undefined> => {
  const { source } = copier;
  const { nodes, listed } = await fieldsOf(source, copier.all, pace);
  const from = formOf(source);
  let signed = ((source.number(from?.get(name("SigFlags"))) ?? 0) & 1) === 1;
  for (const field of nodes) {
    if (pace.due) await pace.pause();
    if (field.signed) {
      signed = true;
      notify({ code: "signature_invalidated", document: 0, field: field.name });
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
  const known = new Set(listed);
  for (const value of source.array(from.get(name("Fields")))) if (!known.has(value)) copier.account.elsewhere.add(value);
  form.set(name("Fields"), await list(listed));
  const [CO, SIG_FLAGS] = [name("CO"), name("SigFlags")];
  const wanted = source.array(from.get(CO));
  const order = await list(wanted);
  if (order.size() > 0) form.set(CO, order);
  else copier.account.entry(from, CO, wanted.some((value) => source.get(value)) ? copier.lose("AcroForm.CO") : "=empty");
  // Without the mark that the file may only grow: it was written anew.
  if (signed) form.set(SIG_FLAGS, PDFNumber.of(1));
  copier.account.entry(from, SIG_FLAGS, "=signing");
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
      const page = place || action ? undefined : pageOfTag(source, dict.get(name("SE")), tagPages);
      const lost = page ? copier.lacksPage(page) : place ? !copier.place(place) : action !== undefined && copier.isLost(action);
      // A title that stood only for bookmarks below it.
      const empty = !place && !action && !page && kids.length === 0 && source.dict(dict.get(FIRST)) !== undefined;
      if (lost || empty) count++;
      if (lost) for (const key of [DEST, A]) if (dict.has(key)) copier.account.entry(dict, key, "bookmarks_removed");
      if ((lost || empty) && kids.length === 0) copier.account.value(dict, "bookmarks_removed");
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
      if (item.page && !item.lost) {
        copier.account.entry(item.dict, DEST, "=written");
        dict.set(DEST, arrayOf(out, [copier.copy(item.page), name("Fit")]));
      }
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
  /** The last number of each name, so many equal names stay quick. */
  const last = new Map<string, number>();
  const free = (text: string) => {
    let number = last.get(text) ?? 2;
    while (used.has(`${text} (${number})`)) number++;
    last.set(text, number);
    return `${text} (${number})`;
  };
  for (const copier of copiers) {
    const { source } = copier;
    const keys: Copier["fileKeys"] = new ByName(source);
    copier.attached = [];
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
  const byName = PDFDict.withContext(out);
  /** Names of the files before this one. Some readers compare the bytes and some the text, and look into both lists. */
  const used = { bytes: new Set<string>(), texts: new Set<string>() };
  const associated = PDFArray.withContext(out);
  let names: PDFDict | undefined;
  for (const [document, copier] of copiers.entries()) {
    const { source } = copier;
    const from = namesOf(source);
    if (from && document === 0) {
      const skipped = source
        .entries(from)
        .flatMap(([key]) => (["each", "gone"].includes(decisionOf(`Names.${source.nameOf(key)}`, copier.strict)) ? [key] : []));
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
    const kept: Key[] = [];
    const lists = placesOf(source);
    const old = source.dict(source.catalog.get(name("Dests")));
    const leave = (key: Key, why: Why) => {
      if (!(key instanceof PDFName)) copier.account.value(key, why);
      else if (old) copier.account.entry(old, key, why);
    };
    for (const list of [lists.old, lists.texts]) {
      const seen = new ByName<PDFObject>(source);
      for (const [key, value] of list) {
        if (pace.due) await pace.pause();
        const twin = seen.add(key, value);
        // The same name once more in one list. Readers find only one of the two places.
        if (twin && pageOf(source, copier.all, twin) === pageOf(source, copier.all, value) && String(twin) === String(value)) {
          leave(key, "=same");
          continue;
        }
        const taken = twin || used.bytes.has(source.bytes(key)) || used.texts.has(source.shown(key));
        const place = taken ? undefined : copier.place(value);
        if (!place || place === PDFNull) {
          count++;
          leave(key, "destinations_removed");
          continue;
        }
        kept.push(key);
        source.grow(key.sizeInBytes());
        if (key instanceof PDFName) byName.set(key, copier.copy(place));
        else places.push([key, copier.copy(place)]);
      }
    }
    for (const key of kept) {
      used.bytes.add(source.bytes(key));
      used.texts.add(source.shown(key));
    }
    if (count > 0) notify({ code: "destinations_removed", document, count });
  }
  if (attached.length > 0 || places.length > 0) names ??= PDFDict.withContext(out);
  if (attached.length > 0) names?.set(name("EmbeddedFiles"), nameTree(attached, out));
  if (places.length > 0) names?.set(name("Dests"), nameTree(places, out));
  return {
    names: names && partsOf(names).length > 0 ? names : undefined,
    places: partsOf(byName).length > 0 ? byName : undefined,
    files: associated.size() > 0 ? associated : undefined,
  };
};

/** A layer. Content can use it whether the document lists it or not. */
const GROUP = name("OCG");
const USAGE = name("Usage");
/** A layer can say that it is off on the screen or on paper, for example a header that is only printed. */
const isOffForSomeUse = (source: Source, layer: PDFDict) =>
  ["View", "Print"].some(
    (use) => source.get(source.dict(source.dict(layer.get(USAGE))?.get(name(use)))?.get(name(`${use}State`))) === name("OFF"),
  );
/** How a view switches layers. When files come together, the result says it for each layer. */
const SWITCHES: ReadonlySet<PDFName> = new Set(["ON", "OFF"].map(name));
/**
 * Layers. A layer that was switched off in its file stays switched off. Viewers switch layers only in a document that has
 * both a list of them and a view. Without one of these, they show everything, and so does the result: it gets no list that
 * the files do not have, and when another file brings both, the layers of such a file are listed and on.
 */
export const writeLayers = async (copiers: readonly Copier[], out: PDFContext, pace: Pace): Promise<PDFDict | undefined> => {
  const files = copiers.flatMap((copier) => {
    const { source } = copier;
    const from = source.dict(source.catalog.get(name("OCProperties")));
    const [settings, listed] = [source.get(from?.get(D)), source.get(from?.get(OCGS))];
    if ((settings && !(settings instanceof PDFDict)) || (listed && !(listed instanceof PDFArray)))
      throw source.damaged("The list of layers is damaged.");
    return { copier, source, from, settings, listed, layers: source.array(listed) };
  });
  const base = files.find(({ from }) => from);
  if (!base?.from) return undefined;
  const result = base.copier.dictionary(base.from, new Set([OCGS, D]));
  const view = PDFDict.withContext(out);
  const alone = copiers.length === 1;
  if (files.some(({ settings }) => settings)) result.set(D, view);
  for (const [key, value] of base.source.entries(base.settings)) {
    if (pace.due) await pace.pause();
    if (alone || !SWITCHES.has(key))
      view.set(key, base.source.get(value) instanceof PDFArray ? base.copier.list(base.source.array(value)) : base.copier.copy(value));
  }
  // Some viewers stop at an empty place in the list, so one file keeps its places.
  if (alone && base.listed) result.set(OCGS, base.copier.list(base.layers));
  if (alone) return result;

  const list = (dict: PDFDict, key: string) => {
    const found = dict.get(name(key));
    if (found instanceof PDFArray) return found;
    const created = PDFArray.withContext(out);
    dict.set(name(key), created);
    return created;
  };
  const add = (copy: PDFObject, state: "ON" | "OFF") => {
    list(result, "OCGs").push(copy);
    list(view, state).push(copy);
  };
  const switches = files.some(({ settings }) => settings) && files.some(({ listed }) => listed);
  /** A layer of a file that switches none. In the list, its own words about its use would hide it in some viewers. */
  const show = async (copier: Copier, layer: PDFObject) => {
    const copy = copier.copy(layer);
    if (copy === PDFNull) return;
    add(copy, "ON");
    const before = copier.source.dict(layer);
    if (!switches || !before || !isOffForSomeUse(copier.source, before)) return;
    await copier.drain(pace);
    out.lookup(copy, PDFDict).delete(USAGE);
    copier.account.entry(before, USAGE, copier.lose("OCProperties.OCGs.Usage"));
  };
  const intentOf = ({ source, settings }: (typeof files)[number]) => String(source.get(settings?.get(INTENT)) ?? "/View");
  const intent = intentOf(base);
  if (files.some(({ listed }) => listed)) list(result, "OCGs");
  for (const file of files) {
    const { copier, source, from, settings, layers } = file;
    if (!from) continue;
    // For some viewers, anything else in the list ends it, also for the files behind this one.
    if (layers.some((layer) => source.get(layer) && !(layer instanceof PDFRef && source.dict(layer))))
      throw source.damaged("The list of layers is damaged.");
    const own = (key: string) => source.array(settings?.get(name(key)));
    const known = new Set(layers);
    for (const key of ["ON", "OFF"])
      if (own(key).some((layer) => source.get(layer) && !known.has(layer))) copier.lose(`OCProperties.D.${key}`);
    const off = new Set(own("OFF"));
    const on = new Set(own("ON"));
    const hidden = source.get(settings?.get(name("BaseState"))) === name("OFF");
    for (const layer of layers) {
      if (pace.due) await pace.pause();
      if (!settings) {
        await show(copier, layer);
        continue;
      }
      const copy = copier.copy(layer);
      if (copy !== PDFNull) add(copy, off.has(layer) || (hidden && !on.has(layer)) ? "OFF" : "ON");
    }
    if (file === base) continue;
    if (intentOf(file) !== intent) base.copier.widened.add("OCProperties.D.Intent");
    // One view has one name, one author and one kind of list.
    for (const key of ["Name", "Creator", "ListMode", "Intent"].map(name)) {
      const value = source.get(settings?.get(key));
      if (!settings || !value) continue;
      const same = key === INTENT ? intentOf(file) === intent : String(value) === String(base.source.get(base.settings?.get(key)));
      copier.account.entry(settings, key, same ? "=same" : copier.lose(`OCProperties.D.${source.nameOf(key)}`));
    }
    for (const key of ["Order", "AS", "RBGroups", "Locked"]) {
      if (pace.due) await pace.pause();
      for (const value of own(key)) list(view, key).push(copier.copy(value));
    }
    const configs = source.get(from.get(name("Configs")));
    if (configs && !(configs instanceof PDFArray && configs.size() === 0)) copier.lose("OCProperties.Configs");
  }
  if (!switches) return result;
  for (const file of files) {
    if (file.settings && file.listed) continue;
    const known = new Set(file.layers);
    for (const ref of file.copier.copied()) {
      if (pace.due) await pace.pause();
      if (known.has(ref) || file.source.get(file.source.dict(ref)?.get(name("Type"))) !== GROUP) continue;
      await show(file.copier, ref);
      if (intent !== intentOf(file)) base.copier.widened.add("OCProperties.D.Intent");
    }
  }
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
  // Viewers do not look at a key that is no position of a page.
  const ranges = entries
    .flatMap(([key, value]) => {
      const from = key instanceof PDFNumber ? key.asNumber() : -1;
      if (!Number.isInteger(from) || from < 0 || from >= pages.length) return [];
      const [found, dict] = [source.get(value), source.dict(value)];
      const [style, prefix, start] = ["S", "P", "St"].map((key) => source.get(dict?.get(name(key))));
      if ((style && !(style instanceof PDFName)) || (prefix && !isText(prefix))) throw source.damaged("A page label is damaged.");
      // Acrobat can write an empty text here.
      if (found && !dict) lost.add("PageLabels.Nums");
      const first = start instanceof PDFNumber ? start.asNumber() : start ? 0 : 1;
      const counts = Number.isInteger(first) && first > 0 && first <= LARGEST;
      if (!counts) lost.add("PageLabels.St");
      if (style && !STYLES.has(style)) lost.add("PageLabels.S");
      return [{ from, style: style && STYLES.has(style) ? style : undefined, prefix, first: counts ? first : 1 }];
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
export const writeLabels = (picks: readonly { copier: Copier; index: number }[], out: PDFContext): PDFDict | undefined => {
  const any = picks.some(({ copier }) => labelsOf(copier.source, copier.all).listed);
  if (!any) return undefined;
  for (const copier of new Set(picks.map((pick) => pick.copier)))
    for (const entry of labelsOf(copier.source, copier.all).lost) copier.lostEntries.add(entry);
  const list = PDFArray.withContext(out);
  let before: Label | undefined;
  for (const [position, { copier, index }] of picks.entries()) {
    const label = labelsOf(copier.source, copier.all).labels[index]!;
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
