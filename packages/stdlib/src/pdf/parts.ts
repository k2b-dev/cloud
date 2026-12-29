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
import type { PdfFieldInfo, PdfLeftOutNotice, PdfNotice } from "./contracts";
import { allPages, altered, type Copier, pageOf, placesOf } from "./copy";
import { decisionOf } from "./entries";
import { associatedFiles, pageOfTag, streamsOf } from "./files";
import { strange } from "./forms";
import type { LeaveOut } from "./leave-out";
import { Parted, upwards } from "./parted";
import { ByName, hidesBytes, isText, name, type Pace, partsOf, perSource, Refusal, type Source, type SourcePage } from "./source";

/** The parts of a document that lie beside its pages. Each function writes its part of the result. */

type Notify = (notice: PdfNotice) => void;
/** For what only happens when pages are left out. */
type NotifyLeftOut = (notice: PdfLeftOutNotice) => void;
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
const DR = name("DR");
const AS = name("AS");
const CONFIGS = name("Configs");
const SE = name("SE");

/** Adds to the list of a key. */
const push = <Key, Value>(map: Map<Key, Value[]>, key: Key, value: Value) => {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
};

export const arrayOf = (context: PDFContext, values: readonly PDFObject[]) => {
  const out = PDFArray.withContext(context);
  for (const value of values) out.push(value);
  return out;
};

const formOf = (source: Source) => source.part("AcroForm");
const namesOf = (source: Source) => source.part("Names");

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
const annotationsOf = (source: Source, pages: readonly SourcePage[]) => pages.flatMap((page) => source.items(page.dict, name("Annots")));

/** A field or a level above fields, with the positions of those below it. Only what shows or stores a value is a `field`. */
type Node = { value: PDFObject; dict: PDFDict; field?: Field; kids: readonly number[] };
type Fields = {
  nodes: readonly Node[];
  positions: ReadonlyMap<PDFObject, number>;
  /** Those that the form lists. */
  listed: readonly number[];
  dropped: boolean;
  odd: boolean;
};
/** All fields with their full names. A field without a name has an empty one. What lies below a field comes before it. */
const fieldsOf = perSource(async (source: Source, pages: readonly SourcePage[], pace: Pace): Promise<Fields> => {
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
  const nodes: Node[] = [];
  const positions = new Map<PDFObject, number>();
  const visited = new Set<PDFDict>();
  /** The position of the field, or -1 when there is none, or one that was found before. */
  const walk = async (value: PDFObject, path?: string, kind?: PDFName, content?: PDFObject, depth = 0): Promise<number> => {
    const dict = source.dict(value);
    if (!dict || visited.has(dict) || allPages(source, pages).has(value)) return -1;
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
    const below: number[] = [];
    for (const kid of kids) below.push(await walk(kid, full, nextKind, nextContent, depth + 1));
    // Kids without a name are only the places where one field is shown.
    const isField = (!named || dict.has(RECT)) && (own !== undefined || path === undefined);
    const signed = nextKind === name("Sig") && nextContent instanceof PDFDict;
    const field = isField ? { name: full, kind: KINDS[String(nextKind)] ?? "other", signed } : undefined;
    const at = nodes.push({ value, dict, field, kids: below.filter((kid) => kid >= 0) }) - 1;
    positions.set(value, at);
    return at;
  };
  // Some forms list a field and also a level below it. The field brings that level along.
  const inForm = source.items(formOf(source), name("Fields"));
  const odd = inForm.some((value) => source.get(value) && !source.dict(value));
  const tops = new Set(inForm.filter((value) => !source.dict(source.dict(value)?.get(PARENT))));
  const levels = await levelsOf(source, inForm, pace);
  const listed: number[] = [];
  for (const value of inForm) {
    const at = tops.has(value) || !tops.has(levels.get(value) ?? value) ? await walk(value) : -1;
    if (at >= 0) listed.push(at);
  }
  // Pages can show fields that the form does not list.
  for (const value of new Set(annotations.flatMap((value) => places.get(value) ?? []))) await walk(value);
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
  return { nodes, positions, listed, dropped, odd };
});

/** Text comments and marks for blackening without a stored look. Viewers draw them with a font of the form. */
export const hasOpenComments = (source: Source, pages: readonly SourcePage[]) =>
  annotationsOf(source, pages).some((value) => {
    const dict = source.dict(value);
    return dict?.has(name("DA")) === true && !source.get(source.dict(dict.get(name("AP")))?.get(name("N")));
  });

/** The fields that `inspect` tells. */
export const listFields = async (source: Source, pages: readonly SourcePage[], pace: Pace): Promise<Field[]> => {
  const { nodes } = await fieldsOf(source, pages, pace);
  const fields = nodes.flatMap(({ field }) => field ?? []);
  // In damaged files, levels can lead only to each other. Readers still show their places as fields.
  return fields.length === 0 && nodes.length > 0 ? [{ name: "", kind: "other", signed: false }] : fields;
};

/** Names of fields and of the levels above them. */
const withLevels = (source: Source, fields: Iterable<string>) => {
  const names = new Set<string>();
  for (let field of fields)
    while (field && !names.has(field)) {
      // A long name can consist of nothing but dots.
      source.spend(1 + (field.length >> 3));
      names.add(field);
      field = field.slice(0, Math.max(0, field.lastIndexOf(".")));
    }
  return names;
};
/** The level above each field, or -1. */
const levelsAbove = perSource((_: Source, { nodes }: Fields) => {
  const above = nodes.map(() => -1);
  for (const [at, { kids }] of nodes.entries()) for (const kid of kids) above[kid] = at;
  return above;
});
/** The fields by the pages that show them, with the level above each. */
const fieldPages = perSource((source: Source, pages: readonly SourcePage[], fields: Fields, partial: LeaveOut) => {
  const { nodes } = fields;
  /** A level without a place of its own stays only for what lies below it. A field without any place stays in every part. */
  const pagesOf = ({ value, kids }: Node) => {
    const own = partial.pagesOf(value, kids.length === 0)?.filter((page) => allPages(source, pages).has(page));
    return own && own.length > 0 ? own : kids.length === 0 ? undefined : [];
  };
  return {
    above: levelsAbove(source, fields),
    places: new Parted(nodes.map(pagesOf), (steps) => source.spend(steps)),
    named: nodes.flatMap(({ field }, at) => (field ? [{ at, name: field.name }] : [])),
    names: withLevels(
      source,
      nodes.flatMap(({ field }) => field?.name ?? []),
    ),
  };
});
/** What a field says about itself. Everything else in it is about its place on a page. */
const FIELD_ENTRIES = new Set("FT Parent Kids T TU TM Ff V DV AA DA DR Q DS RV Opt MaxLen TI I SV Lock".split(" ").map(name));
/** How many names one notice lists. Without a limit, the lists of many parts would need more memory than the parts. */
const MAX_NAMES = 1000;
/** The first names among these. `count` says how many there are. */
export const firstNames = <T>(source: Source, all: Iterable<T>, count: number, nameOf: (item: T) => string | undefined) => {
  const names: string[] = [];
  for (const item of all) {
    if (names.length >= Math.min(count, MAX_NAMES)) break;
    source.spend(1);
    const name = nameOf(item);
    if (name !== undefined) names.push(name);
  }
  return names;
};
const OPT = name("Opt");
const OFF = name("Off");
/**
 * What readers take for a button in a state if it has no text of its own: the text of the first button with this state, or the one at the
 * position that the state names as a number, or the state itself.
 */
const readerOfStates = (source: Source, states: readonly (PDFName | undefined)[], texts: readonly PDFObject[]) => {
  const first = new Map<PDFName | undefined, number>();
  for (const [at, state] of states.slice(0, texts.length).entries()) if (!first.has(state)) first.set(state, at);
  return (state: PDFName) => {
    const own = source.nameOf(state);
    const at = first.get(state);
    const number = String(Number(own)) === own ? Number(own) : -1;
    return (at === undefined ? undefined : textOf(source, texts[at])) ?? (textOf(source, texts[number]) || own);
  };
};
/** A text for a button. Readers take a name for one as well. */
const textOf = (source: Source, value: PDFObject | undefined) => {
  const found = source.get(value);
  return found instanceof PDFName || isText(found) ? source.shown(found) : undefined;
};
/**
 * A field with several buttons can have a text for each of them (`Opt`), in the order of `Kids`. No result has the places in `Kids`
 * that are empty, lead nowhere, or name a button that is gone, so both lists lose the same positions here. A value that names none of
 * the buttons that stay becomes `Off`, because readers would take it for a position in the shorter list. If a button that stays has no text
 * and would get another value this way, a result without some pages is refused, and one with all pages gets a notice.
 */
const leaveButtons = (copier: Copier, fields: Fields, at: number) => {
  const { source, replaced, partial } = copier;
  const { nodes } = fields;
  const above = levelsAbove(source, fields);
  const { dict, kids: below } = nodes[at]!;
  const kids = source.array(dict.get(KIDS));
  const listed = new Set(kids);
  const others = below.filter((kid) => !listed.has(nodes[kid]!.value));
  const gone = kids.map((kid) => copier.lacks(kid));
  if (!gone.includes(true) && !(partial && others.some((kid) => copier.lacks(nodes[kid]!.value)))) return;
  const levels: number[] = [];
  for (let level = at; level >= 0; level = above[level]!) levels.push(level);
  source.spend(levels.length + below.length);
  /** What the nearest level says. */
  const nearest = (among: readonly number[], key: PDFName) => {
    for (const level of among) {
      const found = source.get(nodes[level]!.dict.get(key));
      if (found) return { found, level };
    }
    return undefined;
  };
  const texts = nearest(levels, OPT);
  if (!(texts?.found instanceof PDFArray) || nearest([...levels, ...below], FT)?.found !== name("Btn")) return;
  // The texts belong to the buttons of the fields below, and nobody knows to which ones.
  const isGroup = below.some((kid) => nodes[kid]!.kids.length > 0);
  if (partial && (isGroup || texts.level !== at)) throw strange("texts of buttons that stand above several fields");
  if (partial && others.length > 0) throw strange("a button that its field does not list, although the field has texts for its buttons");
  if (isGroup) return;
  if (others.length > 0) copier.lostEntries.add("Annot.Opt");
  // A page in the place of a button.
  if (kids.some((kid, index) => gone[index] && source.get(kid) && !partial?.isGone(kid))) copier.lostEntries.add("Private");
  const left = (list: readonly PDFObject[]) =>
    arrayOf(
      dict.context,
      list.filter((_, index) => !gone[index]),
    );
  const list = source.array(texts.found);
  const changes: [PDFName, PDFObject | undefined][] = [
    [KIDS, left(kids)],
    [OPT, left(list)],
  ];
  const stateOf = kids.map((kid) => {
    const button = source.dict(kid);
    const looks = source.entries(source.dict(source.dict(button?.get(name("AP")))?.get(name("N")))).map(([key]) => key);
    const now = source.get(button?.get(AS));
    const all = new Set([...looks, ...(now instanceof PDFName ? [now] : [])]);
    all.delete(OFF);
    return all;
  });
  const isLeft = (_: unknown, index: number) => !gone[index];
  const states = new Set(stateOf.filter(isLeft).flatMap((all) => [...all]));
  const on = stateOf.map(([first]) => first);
  const [before, after] = [readerOfStates(source, on, list), readerOfStates(source, on.filter(isLeft), list.filter(isLeft))];
  const isOther = (all: ReadonlySet<PDFName>, index: number) =>
    !gone[index] &&
    [...all].some((state) => !(state === on[index] && textOf(source, list[index]) !== undefined) && before(state) !== after(state));
  if (stateOf.some(isOther)) {
    if (partial) throw new Refusal("UNSUPPORTED", "A button has no text of its own in the list of its field, and would get another value.");
    copier.lostEntries.add("Annot.Opt");
  }
  for (const key of ["V", "DV"]) {
    const value = nearest(levels, name(key))?.found;
    const state = value instanceof PDFName ? value : isText(value) ? name(source.shown(value)) : undefined;
    if (!state || state === OFF) continue;
    if (state === value && !states.has(state)) changes.push([name(key), OFF]);
    // Two buttons can have the same state and different texts. Readers take the first one, which can be gone.
    else if (before(state) === after(state)) continue;
    copier.lostEntries.add(`Annot.${key}`);
  }
  replaced.set(dict, altered(source, replaced.get(dict) ?? dict, changes));
};
/**
 * A field goes when all its places lie on pages that are left out. A field without a place on any page belongs to the document
 * and stays. Gives those that stay.
 */
const leaveFields = async (copier: Copier, partial: LeaveOut, fields: Fields, notify: NotifyLeftOut, pace: Pace) => {
  const { source } = copier;
  const { nodes, positions } = fields;
  const { above, places, named, names } = fieldPages(source, copier.all, fields, partial);
  const staying = upwards(above, places.with(copier.pages()));
  const stays = new Uint8Array(nodes.length);
  for (const at of staying) stays[at] = 1;
  /**
   * The field with all levels above it and all that stay below it. The list of fonts can stand in one of them, and the text style or
   * the look that needs it in another one.
   */
  const around = (at: number) => {
    const near = [at];
    for (const level of near) for (const kid of nodes[level]!.kids) if (stays[kid]) near.push(kid);
    for (let level = above[at]!; level >= 0; level = above[level]!) near.push(level);
    source.spend(near.length);
    return near;
  };
  for (const at of staying) {
    const { value, dict } = nodes[at]!;
    if (partial.placeOf(value) === "gone") partial.unplaced.add(value).add(dict);
    if (pace.due) await pace.pause();
  }
  for (const at of staying) {
    if (pace.due) await pace.pause();
    const { value, dict } = nodes[at]!;
    const changes: [PDFName, PDFObject | undefined][] = [];
    if (partial.unplaced.has(value)) {
      for (const [key] of source.entries(dict)) if (!FIELD_ENTRIES.has(key)) changes.push([key, undefined]);
    }
    const own = source.dict(dict.get(DR));
    if (own) {
      const near = around(at);
      const places = near.map((other) => nodes[other]!.value).filter((other) => !partial.unplaced.has(other));
      const holders = [formOf(source), ...near.map((other) => nodes[other]!.dict)];
      const list = await partial.resources.defaults(own, holders, places, () => false, pace);
      partial.resources.settled.add(dict);
      if (list !== own) changes.push([DR, list]);
    }
    if (changes.length > 0) copier.replaced.set(dict, altered(source, dict, changes));
  }
  partial.without.push((value) => {
    const at = positions.get(value);
    return at !== undefined && stays[at] === 0;
  });
  for (const at of staying) {
    if (pace.due) await pace.pause();
    leaveButtons(copier, fields, at);
  }
  if (staying.length < nodes.length) {
    let count = named.length;
    for (const at of staying) if (nodes[at]!.field) count--;
    source.spend(staying.length);
    const lost = firstNames(source, named, count, ({ at, name }) => (stays[at] === 0 ? name : undefined));
    if (count > 0) notify({ code: "form_fields_removed", count, fields: lost });
    // Few actions name a field by text, so this waits until one does.
    let left: ReadonlySet<string> | undefined;
    partial.lostField = (field) => {
      left ??= withLevels(
        source,
        staying.flatMap((at) => nodes[at]!.field?.name ?? []),
      );
      return names.has(field) && !left.has(field);
    };
  }
  return { nodes: staying.map((at) => nodes[at]!), has: (at: number) => stays[at] === 1 };
};

/** The form with all its fields. */
export const writeForm = async (
  copier: Copier,
  out: PDFContext,
  notify: Notify,
  leftOut: NotifyLeftOut,
  pace: Pace,
): Promise<{ form?: PDFDict; defaults?: () => Promise<void> }> => {
  const { source, partial } = copier;
  const fields = await fieldsOf(source, copier.all, pace);
  const { positions, dropped, odd } = fields;
  if (dropped) throw new Refusal("UNSUPPORTED", "Something in the file cannot be kept, and no notice can name it: AcroForm.Fields.");
  if (odd) copier.lostEntries.add("AcroForm.Fields");
  const from = formOf(source);
  let signed = ((source.entry(from, name("SigFlags"), "number")?.asNumber() ?? 0) & 1) === 1;
  const { nodes, has } = partial ? await leaveFields(copier, partial, fields, leftOut, pace) : { nodes: fields.nodes, has: () => true };
  if (!partial)
    for (const at of nodes.keys()) {
      if (pace.due) await pace.pause();
      leaveButtons(copier, fields, at);
    }
  for (const { field } of nodes) {
    if (pace.due) await pace.pause();
    if (field?.signed) {
      signed = true;
      notify({ code: "signature_invalidated", field: field.name });
    }
  }
  if (!from) return {};
  const gone = source.entries(from).flatMap(([key]) => (decisionOf(`AcroForm.${source.nameOf(key)}`, copier) === "gone" ? [key] : []));
  const lists = source.dict(from.get(DR));
  const later = partial && lists ? [DR] : [];
  const form = copier.dictionary(from, new Set([...["Fields", "CO", "SigFlags"].map(name), ...gone, ...later]));
  const list = async (values: readonly PDFObject[], entry: string) => {
    const copies = PDFArray.withContext(out);
    for (const value of values) {
      if (pace.due) await pace.pause();
      const copy = copier.copy(value, entry);
      if (copy !== PDFNull) copies.push(copy);
    }
    return copies;
  };
  form.set(
    name("Fields"),
    await list(
      fields.listed.filter(has).map((at) => fields.nodes[at]!.value),
      "AcroForm.Fields",
    ),
  );
  const order = await list(
    source
      .items(from, name("CO"))
      .filter((value) => has(positions.get(value) ?? -1) || !positions.has(value))
      .map((value) => copier.item(value, "annotation", "AcroForm.CO")),
    "AcroForm.CO",
  );
  if (order.size() > 0) form.set(name("CO"), order);
  // Without the mark that the file may only grow: it was written anew.
  if (signed) form.set(name("SigFlags"), PDFNumber.of(1));
  if (!partial || !lists) return { form };
  // Waits for the pages, because what they brought along can stay here as well.
  const defaults = async () => {
    // A text on a page is no field, but it takes its font from here as well.
    const comments = copier.pages().flatMap((page) => source.items(source.dict(page)!, name("Annots")));
    const dicts = [...nodes.map(({ dict }) => dict), ...comments.map((value) => source.dict(value))];
    const places = [...nodes.flatMap(({ value }) => (partial.unplaced.has(value) ? [] : [value])), ...comments];
    const list = await partial.resources.defaults(lists, [from, ...dicts], places, (value) => copier.has(value), pace);
    form.set(DR, copier.copy(list, "AcroForm.DR"));
  };
  return { form, defaults };
};

/** A bookmark of the file, with the page that it leads to. `aims`: it leads somewhere, or starts an action. */
type Mark = { dict: PDFDict; page?: PDFRef; place?: PDFObject; action?: PDFObject; tag?: PDFObject; aims: boolean };
/** `page` is set when the bookmark points to a tag and not to a page. `lost`: it stays only for those below it. */
type Bookmark = { dict: PDFDict; open: boolean; lost: boolean; page?: PDFRef; kids: readonly Bookmark[] };

/** All bookmarks of a file. Those below a bookmark come before it. */
const bookmarksOf = perSource(async (source: Source, pages: readonly SourcePage[], pace: Pace) => {
  const visited = new Set<PDFDict>();
  const tagPages = new Map<PDFDict, PDFRef | undefined>();
  const marks: Mark[] = [];
  const above: number[] = [];
  /** Marks that a part has with one of these pages. */
  const owners: (PDFRef[] | undefined)[] = [];
  /** Marks that name no page. Their target or action may still name something that is gone, such as a tag. */
  const doubtful: number[] = [];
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
      const tag = place || action ? undefined : dict.get(SE);
      const page = pageOfTag(source, tag, tagPages);
      const target = goal ? pageOf(source, pages, goal) : page;
      const at = marks.length;
      items.push(at);
      for (const kid of kids) above[kid] = at;
      above.push(-1);
      const aims = place !== undefined || action !== undefined || tag !== undefined;
      marks.push({ dict, page, place, action, tag, aims });
      if (target && allPages(source, pages).has(target)) owners.push([target]);
      else {
        if (aims) doubtful.push(at);
        // A title that stands only for bookmarks below it goes with the last of them.
        owners.push(aims || source.dict(dict.get(FIRST)) ? [] : undefined);
      }
    }
    if (other(source.node(level?.get(LAST)), last)) throw source.damaged("Some bookmarks are not in the list of bookmarks.");
    return items;
  };
  await read(source.part("Outlines"));
  return { marks, above, doubtful, places: new Parted(owners, (steps) => source.spend(steps)) };
});
/** The bookmarks that stay, and how many lost what they lead to. */
const readBookmarks = async (copier: Copier, pace: Pace): Promise<{ items: readonly Bookmark[]; lost: number }> => {
  const { source } = copier;
  const { marks, above, doubtful, places } = await bookmarksOf(source, copier.all, pace);
  const good = new Set(places.with(copier.pages()));
  for (const at of doubtful) {
    if (pace.due) await pace.pause();
    const { place, action, tag } = marks[at]!;
    if (place ? copier.place(place) : action ? !copier.isLost(action) : tag && !copier.isGone(tag)) good.add(at);
  }
  const inside = new Map<number, Bookmark[]>();
  let whole = 0;
  for (const at of upwards(above, good)) {
    if (pace.due) await pace.pause();
    const { dict, page, aims } = marks[at]!;
    const lost = aims && !good.has(at);
    if (!lost) whole++;
    const open = (source.entry(dict, COUNT, "number")?.asNumber() ?? 0) > 0;
    const list = inside.get(above[at]!) ?? [];
    inside.set(above[at]!, list);
    list.push({ dict, open, lost, page, kids: inside.get(at) ?? [] });
  }
  return { items: inside.get(-1) ?? [], lost: marks.length - whole };
};

/** The bookmarks that still lead somewhere. */
export const writeBookmarks = async (
  copier: Copier,
  out: PDFContext,
  notify: Notify,
  pace: Pace,
  place: () => PDFRef,
): Promise<PDFRef | undefined> => {
  const from = copier.source.part("Outlines");
  const { items, lost } = await readBookmarks(copier, pace);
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
      if (item.page && !item.lost) dict.set(DEST, arrayOf(out, [copier.copy(item.page, "Outlines.SE"), name("Fit")]));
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

/** The two lists of attached files of a document. A file that pages show belongs to them, whatever list names it. */
const listsOfFiles = perSource((source: Source, { document }: Copier["attachments"]) => {
  const named = source
    .tree(namesOf(source)?.get(name("EmbeddedFiles")), "Names")
    .flatMap(([key, value]) => (isText(key) && source.text(key) !== undefined ? [{ key, value }] : []));
  const associated = associatedFiles(source);
  const owners = (value: PDFObject) => {
    const file = source.dict(value);
    return !file || !source.hasFile(file) || document.has(file) ? undefined : [file, ...streamsOf(source, file)];
  };
  const keys = new ByName<true>(source);
  for (const { key } of named) keys.add(key, true);
  const spend = (steps: number) => source.spend(steps);
  return {
    ...{ named, associated, keys },
    namedBy: new Parted<PDFObject>(
      named.map(({ value }) => owners(value)),
      spend,
    ),
    associatedBy: new Parted<PDFObject>(associated.map(owners), spend),
  };
});
/** Names of which each is given once. The next one with the same text gets a number. */
export class Unique {
  private readonly used = new Set<string>();
  /** The last number of each name, so many equal names stay quick. */
  private readonly last = new Map<string, number>();
  add(text: string): string {
    let unique = text;
    for (let number = this.last.get(text) ?? 2; this.used.has(unique); number++) {
      unique = `${text} (${number})`;
      this.last.set(text, number + 1);
    }
    this.used.add(unique);
    return unique;
  }
}
/** Gives every attached file a key of its own. Only the key must be unique, the file keeps its name. */
export const nameFiles = async (copier: Copier, pace: Pace) => {
  const { source } = copier;
  const used = copier.joining?.fileKeys ?? new Unique();
  const keys: Copier["fileKeys"] = new ByName(source);
  const lists = listsOfFiles(source, copier.attachments);
  const { named } = lists;
  for (const { key, value } of copier.partial ? lists.namedBy.with(copier.pageFiles).map((at) => named[at]!) : named) {
    if (pace.due) await pace.pause();
    const text = source.text(key)!;
    const unique = used.add(text);
    const renamed = unique !== text;
    const own = renamed ? PDFHexString.fromText(unique) : key;
    if (renamed && hidesBytes(key)) copier.lostEntries.add("Names.EmbeddedFiles");
    keys.add(key, { key: own, renamed });
    source.grow(own.asString().length);
    copier.attached.push({ key: own, value });
  }
  copier.fileKeys = keys;
  copier.allFileKeys = lists.keys;
};

/** The pages of the result are copied. A file that belongs to a page stays in the lists of the document if it came along. */
const hasArrived = (copier: Copier, value: PDFObject): boolean => {
  const { source, partial, attachments } = copier;
  const file = partial && source.dict(value);
  if (!file || !source.hasFile(file) || attachments.document.has(file)) return true;
  return copier.has(value) || copier.brought.has(file) || streamsOf(source, file).some((ref) => copier.has(ref));
};

/** The named places of a file with their pages. `twins` counts those whose name another place has. */
const placesByPage = perSource(async (source: Source, pages: readonly SourcePage[], pace: Pace) => {
  const all: [PDFName | PDFString | PDFHexString, PDFObject][] = [];
  const owners: (PDFRef[] | undefined)[] = [];
  let twins = 0;
  const lists = placesOf(source);
  for (const list of [lists.old, lists.texts]) {
    const seen = new ByName<{ page?: PDFRef }>(source);
    for (const [key, value] of list) {
      if (pace.due) await pace.pause();
      const page = pageOf(source, pages, value);
      const twin = seen.add(key, { page });
      // The same name once more in one list. Readers find only one of the two places.
      if (twin && twin.page !== page) twins++;
      if (twin) continue;
      all.push([key, value]);
      owners.push(page && allPages(source, pages).has(page) ? [page] : undefined);
    }
  }
  return { all, twins, byPage: new Parted(owners, (steps) => source.spend(steps)) };
});
/** Attached files, named places and what else the file keeps under names. */
export const writeNames = async (
  copier: Copier,
  out: PDFContext,
  notify: Notify,
  pace: Pace,
): Promise<{ names?: PDFDict; places?: PDFDict; files?: PDFObject }> => {
  const { source } = copier;
  const attached: [PDFString | PDFHexString, PDFObject][] = [];
  const places: [PDFString | PDFHexString, PDFObject][] = [];
  const old = PDFDict.withContext(out);
  const associated = PDFArray.withContext(out);
  const from = namesOf(source);
  const skipped = source.entries(from).flatMap(([key]) => (decisionOf(`Names.${source.nameOf(key)}`, copier) === "kept" ? [] : [key]));
  let names = from && copier.dictionary(from, new Set(skipped));
  for (const { key, value } of copier.attached) {
    if (pace.due) await pace.pause();
    if (!hasArrived(copier, value)) {
      if (copier.namedFiles.has(key))
        throw new Refusal("UNSUPPORTED", "A link leads to an attached file that no page of the result shows.");
      continue;
    }
    const copy = copier.copy(copier.item(value, "file", "Names.EmbeddedFiles"), "Names.EmbeddedFiles");
    if (copy !== PDFNull) attached.push([key, copy]);
  }
  // Some programs name one file here and not a list.
  const single = source.entry(source.catalog, name("AF"), "array", "dictionary") instanceof PDFDict;
  const { associated: listed, associatedBy } = listsOfFiles(source, copier.attachments);
  for (const value of copier.partial ? associatedBy.with(copier.pageFiles).map((at) => listed[at]!) : listed) {
    if (pace.due) await pace.pause();
    if (!hasArrived(copier, value)) continue;
    const copy = copier.copy(copier.item(value, "file", "AF"), "AF");
    if (copy !== PDFNull) associated.push(copy);
  }
  const { all, twins, byPage } = await placesByPage(source, copier.all, pace);
  let count = all.length + twins;
  for (const at of byPage.with(copier.pages())) {
    if (pace.due) await pace.pause();
    const [key, value] = all[at]!;
    const place = copier.place(value);
    if (!place) continue;
    count--;
    source.grow(key.sizeInBytes());
    if (key instanceof PDFName) old.set(key, copier.copy(place, "Dests"));
    else places.push([key, copier.copy(place, "Names.Dests")]);
  }
  if (count > 0) notify({ code: "destinations_removed", count });
  if (attached.length > 0 || places.length > 0) names ??= PDFDict.withContext(out);
  if (attached.length > 0) names?.set(name("EmbeddedFiles"), nameTree(attached, out));
  if (places.length > 0) names?.set(name("Dests"), nameTree(places, out));
  return {
    names: names && partsOf(names).length > 0 ? names : undefined,
    places: partsOf(old).length > 0 ? old : undefined,
    files: associated.size() === 0 ? undefined : single ? associated.get(0) : associated,
  };
};

/**
 * Layers. A layer that was switched off stays switched off. Viewers switch layers only in a document that has both a list of
 * them and a view. Without one of these, they show everything, and so does the result, because it gets no list that the file
 * does not have.
 */
export const writeLayers = async (copier: Copier, out: PDFContext, notify: NotifyLeftOut, pace: Pace): Promise<PDFDict | undefined> => {
  const { source } = copier;
  const from = source.part("OCProperties");
  if (!from) return undefined;
  const [settings, listed] = [source.get(from.get(D)), source.get(from.get(OCGS))];
  if ((settings && !(settings instanceof PDFDict)) || (listed && !(listed instanceof PDFArray)))
    throw source.damaged("The list of layers is damaged.");
  const layers = copier.partial ? await leaveLayers(copier, copier.partial, out, from, listed, notify, pace) : source.array(listed);
  const result = copier.dictionary(from, new Set([OCGS, D]));
  // Some viewers stop at an empty place in the list, so it stays. Without any list they show what a group of layers hides.
  if (listed)
    result.set(
      OCGS,
      copier.list(
        layers.map((layer) => copier.item(layer, "layer", "OCProperties.OCGs")),
        "OCProperties.OCGs",
      ),
    );
  if (!settings) return result;
  const view = PDFDict.withContext(out);
  if (copier.partial) {
    result.set(D, copier.dictionary(settings));
    return result;
  }
  for (const [key, value] of source.entries(settings)) {
    if (pace.due) await pace.pause();
    view.set(
      key,
      source.get(value) instanceof PDFArray ? copier.list(source.array(value), "OCProperties.D") : copier.copy(value, "OCProperties.D"),
    );
  }
  result.set(D, view);
  return result;
};
/** Lists of layers in a view of the document. */
const VIEW_LISTS = ["ON", "OFF", "Order", "RBGroups", "Locked"].map(name);
type Place = { list: PDFArray; at: number };
type LayerList = {
  items: readonly PDFObject[];
  /** Where the list stands in other lists. */
  inside: Place[];
  /** Positions of texts and of anything else that is no layer. They stay as long as the list does. */
  others: number[];
};
/**
 * The layers of a document with the lists that name them. A list can stand in many others, and each is read once.
 * `top` has the lists that stand in a view itself.
 */
const layersOf = perSource(async (source: Source, from: PDFDict, listed: PDFObject | undefined, pace: Pace) => {
  const all = source.array(listed).filter((layer) => source.dict(layer));
  const set = new Set(all);
  const places = new Map<PDFObject, Place[]>();
  const lists = new Map<PDFArray, LayerList>();
  const top = new Set<PDFArray>();
  const listOf = (value: PDFObject | undefined) => {
    const list = source.get(value);
    if (list && !(list instanceof PDFArray)) throw strange("layers that are not in a list");
    return list;
  };
  const enter = (value: PDFObject | undefined) => {
    const list = listOf(value);
    if (list) top.add(list);
  };
  const views = [source.get(from.get(D)), ...source.array(listOf(from.get(CONFIGS)))];
  for (const view of new Set(views.map((value) => source.dict(value)))) {
    for (const key of VIEW_LISTS) enter(view?.get(key));
    for (const use of source.array(listOf(view?.get(AS)))) enter(source.dict(use)?.get(OCGS));
    if (pace.due) await pace.pause();
  }
  const open = [...top];
  const read = (list: PDFArray) => {
    const known = lists.get(list);
    if (known) return known;
    const made = { items: source.array(list), inside: [], others: [] };
    lists.set(list, made);
    open.push(list);
    return made;
  };
  for (const list of top) read(list);
  for (let list = open.pop(); list; list = open.pop()) {
    const { items, others } = read(list);
    for (const [at, item] of items.entries()) {
      const found = source.get(item);
      if (found instanceof PDFArray) read(found).inside.push({ list, at });
      else if (set.has(item)) push(places, item, { list, at });
      else if (found instanceof PDFDict) throw strange("a layer that the list of layers does not name");
      else others.push(at);
      if (pace.due) await pace.pause();
    }
  }
  return { all, set, names: all.map((layer) => source.text(source.dict(layer)?.get(name("Name"))) ?? ""), places, lists, top };
});
/**
 * A layer that nothing on the pages of the result uses goes with the pages that are left out, unless it is the title of a group that
 * stays. The views of the document then name only the others, and a group in them goes with its last layer.
 */
const leaveLayers = async (
  copier: Copier,
  partial: LeaveOut,
  out: PDFContext,
  from: PDFDict,
  listed: PDFObject | undefined,
  notify: NotifyLeftOut,
  pace: Pace,
): Promise<readonly PDFObject[]> => {
  const { source } = copier;
  const { all, set, names, places, lists, top } = await layersOf(source, from, listed, pace);
  source.spend(all.length);
  const kept = new Set(all.filter((layer) => copier.has(layer)));
  // From the layers up to the lists that hold them, and from such a list to its title.
  const staying = new Map<PDFArray, Set<number>>();
  const open = [...kept];
  const stay = ({ list, at }: Place) => {
    const known = staying.get(list);
    if (known) known.add(at);
    else staying.set(list, new Set([at]));
    return !known;
  };
  for (let layer = open.pop(); layer; layer = open.pop()) {
    const above = [...(places.get(layer) ?? [])];
    source.spend(1 + above.length);
    for (let place = above.pop(); place; place = above.pop()) {
      if (pace.due) await pace.pause();
      if (!stay(place)) continue;
      for (const outer of lists.get(place.list)!.inside) {
        source.spend(1);
        above.push(outer);
        const title = lists.get(outer.list)!.items[outer.at - 1];
        if (!title || !set.has(title) || kept.has(title)) continue;
        kept.add(title);
        open.push(title);
      }
    }
  }
  partial.without.push((value) => set.has(value) && !kept.has(value));
  if (kept.size === set.size) return source.array(listed);
  const count = all.filter((layer) => !kept.has(layer)).length;
  const lost = firstNames(source, all.entries(), count, ([at, layer]) => (kept.has(layer) ? undefined : names[at]!));
  notify({ code: "layers_removed", count, layers: lost });
  const nothing = arrayOf(out, []);
  if (copier.joining) {
    // The notice names layers. A list that has none can still say something.
    const known = new Map<PDFArray, boolean>();
    const hasLayer = (list: PDFArray, depth = 0): boolean => {
      if (known.has(list) || depth > 1000) return known.get(list) !== false;
      known.set(list, false);
      source.spend(1 + lists.get(list)!.items.length);
      const found = lists.get(list)!.items.some((item) => {
        const inner = source.get(item);
        return set.has(item) || (inner instanceof PDFArray && hasLayer(inner, depth + 1));
      });
      known.set(list, found);
      return found;
    };
    for (const [list, { items, others }] of lists)
      if (others.some((at) => source.get(items[at])) && !staying.has(list) && !hasLayer(list)) copier.lostEntries.add("OCProperties.D");
  }
  for (const list of top) {
    source.spend(1);
    const { items, others } = lists.get(list)!;
    if (!staying.has(list) && others.length < items.length) partial.shorter.set(list, nothing);
  }
  for (const [list, positions] of staying) {
    const { items, others } = lists.get(list)!;
    source.spend(positions.size + others.length);
    for (const at of [...positions]) {
      const before = source.get(items[at - 1]);
      // A group belongs to the layer in front of it. An empty one stays between them, so the next one does not take its place.
      if (!(source.get(items[at]) instanceof PDFArray && before instanceof PDFArray) || staying.has(before)) continue;
      partial.shorter.set(before, nothing);
      positions.add(at - 1);
    }
    for (const at of others) positions.add(at);
    if (positions.size < items.length)
      partial.shorter.set(
        list,
        arrayOf(
          out,
          [...positions].sort((a, b) => a - b).map((at) => items[at]!),
        ),
      );
    if (pace.due) await pace.pause();
  }
  return source.array(listed).filter((layer) => !set.has(layer) || kept.has(layer));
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
  return { listed: entries.length > 0, labels, lost, idle: places.size < entries.length };
});
/** Each page keeps the number that a reader shows for it. */
export const writeLabels = (copier: Copier, order: readonly number[], out: PDFContext): PDFDict | undefined => {
  const { listed, labels, lost, idle } = labelsOf(copier.source, copier.all);
  if (!listed) return undefined;
  // Behind the last page of its file, a label would now stand at a page of the next one.
  if (idle && copier.joining) copier.lostEntries.add("PageLabels.Nums");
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
    if (label.style) dict.set(name("S"), label.style);
    if (label.prefix) dict.set(name("P"), copier.copy(label.prefix, "PageLabels.P"));
    if (label.number !== 1) dict.set(name("St"), PDFNumber.of(label.number));
    list.push(PDFNumber.of(position));
    list.push(dict);
  }
  const tree = PDFDict.withContext(out);
  tree.set(name("Nums"), list);
  return tree;
};
