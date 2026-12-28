import {
  PDFArray,
  type PDFContext,
  PDFDict,
  type PDFHexString,
  PDFName,
  PDFNull,
  PDFNumber,
  type PDFObject,
  PDFRawStream,
  PDFRef,
  type PDFString,
} from "@cantoo/pdf-lib";
import type { PdfLeftOutNotice } from "./contracts";
import { allPages, altered, type Copier } from "./copy";
import type { LeaveOut } from "./leave-out";
import { arrayOf, nameTree, push } from "./parts";
import { isText, name, type Pace, partsOf, perSource, type Source, type SourcePage } from "./source";
import { TagTable, Unproven } from "./tag-table";

/**
 * The tags of a document describe all its pages in one tree. The tree is read once and keeps a list for each page, so
 * the work for a part of the document grows with the pages of that part. Only a tree that `tag-table.ts` knows in full is taken apart.
 * Any other one goes as a whole.
 */

const K = name("K");
const PG = name("Pg");
const TYPE = name("Type");
const ID = name("ID");
const CLASSES = name("ClassMap");
const MARKED = name("Marked");
/** Attributes that name other tags by the text in their `ID`: the headings of a cell, and the list that another one goes on with. */
const NAMING = ["Headers", "ContinuedFrom"].map(name);
/** What a tag can have besides a text, so that somebody can miss it. */
const SAYING = ["ID", "AF", "Ref"].map(name);
/** What a part of a tag can name besides its page: a comment or a picture, the drawing that has the content, and the owner of that. */
const SHOWN = ["Obj", "Stm", "StmOwn"].map(name);

type Tag = {
  dict: PDFDict;
  /** The entry of the tag above, and its position there. */
  value: PDFObject;
  above?: Tag;
  at: number;
  kids: readonly PDFObject[];
  tags: Map<number, Tag>;
  /** Positions of the entries that lead to content of a page, and of those without any, such as an empty cell. */
  filled: number[];
  empty: number[];
  /** It or its attributes have a text for people. */
  texts: boolean;
  /** It has a text or a name, so somebody can miss it. `heard`: how many tags without a page directly in it do. */
  says: boolean;
  heard: number;
  /** Something in it is content, but nobody can tell of which page. Some programs take out a page and leave its tags like that. */
  lost: boolean;
};
/** An entry of a tag that stands for content. A tag that only names its page has no entry, so it has the position -1. */
type Leaf = { tag: Tag; at: number };
type Pair = readonly [key: PDFObject, value: PDFObject];
/** A list of the document, with the positions of the entries that name a tag. `other` name a tag that is not in the tree. */
type Listed = { pairs: readonly Pair[]; byTag: ReadonlyMap<PDFObject, readonly number[]>; other: readonly number[] };
type Tags = {
  root: Tag;
  /** All tags of the tree. A damaged file may list others, so nobody can tell whose text they hold. */
  known: ReadonlySet<PDFDict>;
  byPage: ReadonlyMap<PDFRef, readonly Leaf[]>;
  parents: Listed;
  /** What the numbers of a page and of the comments on it lead to, by position in `parents`. */
  shown: ReadonlyMap<PDFRef, readonly number[]>;
  ids: Listed;
  /** Tags by the text that others use to name them. */
  named: ReadonlyMap<string, PDFDict>;
  /** How many tags without a page say something, although the tag that they stand in has content. */
  heard: number;
  /** Entries that no result has. */
  dropped: ReadonlyMap<PDFDict, readonly PDFName[]>;
};
const isPage = (source: Source, pages: readonly SourcePage[], value: PDFObject | undefined): value is PDFRef =>
  value instanceof PDFRef && allPages(source, pages).has(value);
/** In a damaged file, the tags can lead to a comment or a layer. It stays what it is for the rest of the document. A place can name a tag. */
const isOnlyTag = (partial: LeaveOut, dict: PDFDict) => {
  const { roles } = partial.grammar;
  return roles.has(dict, "tag") && roles.of(dict).every((role) => role === "tag" || role === "place");
};
/** What an entry has: one value, or a list of them. */
const listOf = (source: Source, value: PDFObject | undefined): readonly PDFObject[] =>
  source.get(value) instanceof PDFArray ? source.array(value) : value ? [value] : [];

/**
 * Everything that the document leads to without its tags. A bookmark or an action can name a tag, but then the way ends there. An
 * object that is in this set can belong to any page, whatever the tags say about it.
 */
const outsideOf = async (source: Source, root: PDFDict, known: ReadonlySet<PDFDict>, pace: Pace) => {
  const seen = new Set<PDFRef>();
  const open: PDFObject[] = [source.trailer.get(name("Info")) ?? PDFNull];
  for (const [key, value] of source.entries(source.catalog)) if (key !== name("StructTreeRoot")) open.push(value);
  for (let next = open.pop(); next; next = open.pop()) {
    if (pace.due) await pace.pause();
    source.spend(1);
    if (next instanceof PDFRef && seen.has(next)) continue;
    if (next instanceof PDFRef) seen.add(next);
    const found = next instanceof PDFRef ? source.peek(next) : next;
    const part = found instanceof PDFRawStream ? found.dict : found;
    if (part === source.catalog || (part instanceof PDFDict && (part === root || known.has(part)))) continue;
    for (const item of partsOf(part))
      if (item instanceof PDFRef || item instanceof PDFDict || item instanceof PDFArray || item instanceof PDFRawStream) open.push(item);
  }
  return seen;
};

/** Compares everything with the table. Content that lies on no page of the file goes with the tag that holds nothing else. */
const proveTags = async (source: Source, root: PDFDict, partial: LeaveOut, pages: readonly SourcePage[], pace: Pace): Promise<Tags> => {
  const table = new TagTable(source, partial.grammar.roles, (value) => isPage(source, pages, value), root);
  const byPage = new Map<PDFRef, Leaf[]>();
  const add = (leaf: Leaf, on: readonly PDFRef[]) => {
    source.spend(on.length);
    for (const page of on) push(byPage, page, leaf);
  };
  const known = new Set<PDFDict>();
  const named = new Map<string, PDFDict>();
  type Open = { tag: Tag; page: PDFRef | undefined; next: number };
  const enter = (dict: PDFDict, value: PDFObject, page: PDFRef | undefined, above?: Tag, at = -1): Open => {
    const content = source.get(dict.get(K));
    if (content instanceof PDFArray) table.own(dict.get(K));
    const kids = content === undefined ? [] : content instanceof PDFArray ? source.array(content) : [dict.get(K)!];
    const none = { tags: new Map(), filled: [], empty: [], heard: 0, lost: false };
    const texts = above !== undefined && table.tag(dict);
    const says = texts || SAYING.some((key) => source.get(dict.get(key)) !== undefined);
    const tag: Tag = { dict, value, above, at, kids, texts, says, ...none };
    const id = source.get(dict.get(ID));
    // Others name a tag by this text. With two of them, the result could name the other one.
    if (isText(id) && named.has(source.bytes(id))) throw new Unproven("two tags have the same name");
    if (isText(id)) named.set(source.bytes(id), dict);
    return { tag, page, next: 0 };
  };
  const top = enter(root, root, undefined);
  let heard = 0;
  const open = [top];
  for (let level = open.at(-1); level; level = open.at(-1)) {
    if (pace.due) await pace.pause();
    const { tag, page } = level;
    const at = level.next++;
    const kid = tag.kids[at];
    if (kid === undefined) {
      open.pop();
      // Nothing in it lies on a page, but it says to which one it belongs. How it writes that it is empty does not matter.
      if (tag.filled.length === 0 && page) {
        tag.filled.push(-1);
        add({ tag, at: -1 }, [page]);
      }
      if (tag.filled.length > 0) heard += tag.heard;
      if (tag.above && tag.lost) tag.above.lost = true;
      if (!tag.above || (tag.lost && tag.filled.length === 0)) continue;
      if (tag.filled.length === 0 && tag.says) {
        tag.above.heard++;
        tag.above.says = true;
      }
      (tag.filled.length > 0 ? tag.above.filled : tag.above.empty).push(tag.at);
      continue;
    }
    const child = source.get(kid);
    if (!child) {
      tag.empty.push(at);
      continue;
    }
    if (!(child instanceof PDFDict || (child instanceof PDFNumber && tag.above))) throw new Unproven("something in the tags is no tag");
    const own = child instanceof PDFDict ? child.get(PG) : undefined;
    // An entry that leads to nothing counts as missing.
    const place = !source.get(own) ? page : isPage(source, pages, own) ? own : undefined;
    const type = child instanceof PDFDict ? source.get(child.get(TYPE)) : undefined;
    if (child instanceof PDFDict && type !== name("MCR") && type !== name("OBJR")) {
      if ((type && type !== name("StructElem")) || !source.get(child.get(name("S")))) throw new Unproven("a tag does not say what it is");
      if (known.has(child)) throw new Unproven("a tag stands at two places");
      known.add(child);
      const below = enter(child, kid, place, tag, at);
      tag.tags.set(at, below.tag);
      open.push(below);
      continue;
    }
    if (child instanceof PDFDict) (type === name("MCR") ? table.content : table.object)(child);
    table.own(kid);
    const object = child instanceof PDFDict && type === name("OBJR") ? child.get(name("Obj")) : undefined;
    // The page that shows a comment or a link counts, whatever page its tag names.
    const showing = object && partial.pagesOf(object);
    if (type === name("OBJR") && !showing && !place && !source.get(object)) tag.empty.push(at);
    else if (showing || place) {
      tag.filled.push(at);
      add({ tag, at }, showing ?? [place!]);
    } else tag.lost = true;
  }
  for (const tag of table.named) {
    if (tag !== root && !known.has(tag)) throw new Unproven("a tag names one that is not in the tree");
    if (pace.due) await pace.pause();
  }
  const listed = async (key: string, list: "Names" | "Nums"): Promise<Listed> => {
    const pairs = source.tree(root.get(name(key)), list);
    const byTag = new Map<PDFObject, number[]>();
    const other: number[] = [];
    for (const [position, [, value]] of pairs.entries()) {
      if (pace.due) await pace.pause();
      const found = source.get(value);
      let rest = false;
      for (const item of found instanceof PDFArray ? source.array(found) : [value]) {
        const tag = source.get(item);
        if (tag === undefined) continue;
        if (!(tag instanceof PDFDict)) throw new Unproven(`${key} leads to something that is no tag`);
        if (known.has(tag)) push(byTag, tag, position);
        else if (isOnlyTag(partial, tag)) rest = true;
        else throw new Unproven(`${key} leads to something that is no tag`);
      }
      if (rest) other.push(position);
    }
    return { pairs, byTag, other };
  };
  const parents = await listed("ParentTree", "Nums");
  const positions = new Map(parents.pairs.map(([key], position) => [source.number(key), position]));
  const shown = new Map<PDFRef, number[]>();
  for (const page of pages) {
    const numbers = [page.dict.get(name("StructParents"))];
    for (const value of source.items(page.dict, name("Annots"))) numbers.push(source.dict(value)?.get(name("StructParent")));
    for (const number of numbers) {
      const position = number && positions.get(source.number(number));
      if (position !== undefined) push(shown, page.ref, position);
    }
    if (pace.due) await pace.pause();
  }
  const ids = await listed("IDTree", "Names");
  // Another tag names it by this text, so both must say the same. A name stands for one tag and not for a list of them.
  for (const [key, value] of ids.pairs) {
    const tag = source.get(value);
    const id = tag instanceof PDFDict ? source.get(tag.get(ID)) : undefined;
    if (tag && !(isText(id) && isText(key) && source.bytes(id) === source.bytes(key)))
      throw new Unproven("IDTree has another name for a tag");
    if (pace.due) await pace.pause();
  }
  if (table.owned.size > 0) {
    const outside = await outsideOf(source, root, known, pace);
    for (const ref of table.owned)
      if (outside.has(ref)) throw new Unproven("something in the tags also belongs to another part of the document");
  }
  return { root: top.tag, known, byPage, parents, shown, named, ids, heard, dropped: table.dropped };
};
/** The tags of the file, or nothing if something in them is not in the table. */
const readTags = perSource(async (source: Source, root: PDFDict, partial: LeaveOut, pages: readonly SourcePage[], pace: Pace) => {
  try {
    return await proveTags(source, root, partial, pages, pace);
  } catch (error) {
    if (error instanceof Unproven) return undefined;
    throw error;
  }
});

/** The position of the first number that is not smaller. */
const firstFrom = (sorted: readonly number[], number: number) => {
  let [low, high] = [0, sorted.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (sorted[middle]! < number) low = middle + 1;
    else high = middle;
  }
  return low;
};

/** Tags of the result with the positions of what stays in them. A tag comes after the one above it. */
type Staying = readonly (readonly [tag: Tag, positions: Set<number>])[];
type Left = { root: PDFDict; tags: Tags; kept: ReadonlySet<PDFDict>; staying: Staying; divided: number };
/** Finds the tags that describe pages of the result. All others are gone from here on, whatever leads to them. */
export const leaveTags = async (copier: Copier, partial: LeaveOut, out: PDFContext, pace: Pace): Promise<Left | undefined> => {
  const { source } = copier;
  const kept = new Set<PDFDict>();
  const root = source.part("StructTreeRoot");
  const tags = root && (await readTags(source, root, partial, copier.all, pace));
  partial.without.push((value) => {
    const tag = source.dict(value);
    if (!tag || kept.has(tag) || !isOnlyTag(partial, tag)) return false;
    const type = source.get(tag.get(TYPE));
    // A part of a tag. It goes with the list that names it.
    return !tags || (type !== name("MCR") && type !== name("OBJR"));
  });
  if (!tags) {
    if (!root) return undefined;
    copier.lostEntries.add("StructTreeRoot");
    // The document no longer says that it has tags.
    const mark = source.dict(source.catalog.get(name("MarkInfo")));
    if (mark?.has(MARKED)) copier.replaced.set(mark, altered(source, mark, [[MARKED, undefined]]));
    return undefined;
  }
  if (tags.root.lost) copier.lostEntries.add("StructElem.K");

  // From the content of the pages up to the root.
  const used = new Map<Tag, Set<number>>();
  for (const page of copier.pages())
    for (const { tag, at } of tags.byPage.get(page) ?? []) {
      if (pace.due) await pace.pause();
      let position = at;
      for (let level: Tag | undefined = tag; level; level = level.above) {
        const known = used.get(level);
        if (known) {
          known.add(position);
          break;
        }
        used.set(level, new Set([position]));
        position = level.at;
      }
    }

  // And down again. An empty tag stays when the nearest tag with content before or after it does.
  const staying: [Tag, Set<number>][] = [];
  const open = [tags.root];
  let heard = 0;
  for (let tag = open.pop(); tag; tag = open.pop()) {
    if (pace.due) await pace.pause();
    const { filled, empty } = tag;
    const positions = new Set(filled.length === 0 ? empty : used.get(tag));
    if (filled.length > 0)
      for (const position of [...positions]) {
        const index = firstFrom(filled, position);
        const [before, after] = [filled[index - 1] ?? -1, filled[index + 1] ?? tag.kids.length];
        for (let next = firstFrom(empty, before); next < empty.length && empty[next]! < after; next++) positions.add(empty[next]!);
      }
    source.spend(1 + positions.size);
    staying.push([tag, positions]);
    for (const position of positions) {
      const below = tag.tags.get(position);
      if (!below) continue;
      kept.add(below.dict);
      open.push(below);
      if (filled.length > 0 && below.says && below.filled.length === 0) heard++;
    }
  }
  // Nobody can tell to which page such a tag belongs. It goes with its neighbors or with the tag above it, and its text with it.
  if (heard < tags.heard) copier.lostEntries.add("StructElem.K");
  // From the last tag up to the root: what covers something of the result and something that is left out.
  const both = new Set<Tag | undefined>();
  let divided = 0;
  for (const [tag] of staying.toReversed()) {
    if (pace.due) await pace.pause();
    if (!both.has(tag) && !tag.lost && (used.get(tag)?.size ?? 0) === tag.filled.length) continue;
    both.add(tag.above);
    if (tag.texts) divided++;
  }
  return { root, tags, kept, staying, divided };
};
/** Takes out of the tags what the result does not have. The pages are copied, so it is known which pictures they show. */
const cutTags = async (copier: Copier, { tags, kept, staying }: Left, out: PDFContext, pace: Pace) => {
  const { source, replaced, lostEntries } = copier;
  /** Without entries that no result has, and without the names of other tags that are gone. They would lead nowhere. */
  const changesOf = (dict: PDFDict): [PDFName, PDFObject | undefined][] => {
    const dropped = (tags.dropped.get(dict) ?? []).map((key): [PDFName, undefined] => [key, undefined]);
    for (const [key] of dropped) lostEntries.add(`StructElem.${source.nameOf(key)}`);
    const named = NAMING.flatMap((key): [PDFName, PDFObject | undefined][] => {
      const list = listOf(source, dict.get(key));
      const rest = list.filter((item) => {
        const text = source.get(item);
        const target = isText(text) ? tags.named.get(source.bytes(text)) : undefined;
        return !target || kept.has(target);
      });
      if (rest.length === list.length) return [];
      lostEntries.add(`StructElem.${source.nameOf(key)}`);
      return [[key, rest.length > 0 ? arrayOf(out, rest) : undefined]];
    });
    return [...dropped, ...named];
  };
  const cut = (value: PDFObject | undefined) => {
    for (const item of listOf(source, value)) {
      const attributes = source.dict(item);
      const changes = attributes && !replaced.has(attributes) ? changesOf(attributes) : [];
      if (changes.length > 0) replaced.set(attributes!, altered(source, attributes!, changes));
    }
  };
  /** Names of shared attributes that a tag of the result uses. */
  const used = new Set<PDFName>();
  /** A picture or a comment that no page of the result shows. Only the tag would bring it along. */
  const isHidden = (part: PDFDict | undefined) =>
    SHOWN.some((key) => {
      const value = part?.get(key);
      return value !== undefined && source.get(value) !== undefined && !copier.has(value);
    });
  for (const [tag, positions] of staying) {
    if (pace.due) await pace.pause();
    cut(tag.dict.get(name("A")));
    for (const item of tag.above ? listOf(source, tag.dict.get(name("C"))) : []) {
      const own = source.get(item);
      if (own instanceof PDFName) used.add(own);
    }
    const changes = changesOf(tag.dict);
    // A tag without anything on a page has the position -1.
    positions.delete(-1);
    for (const position of positions)
      if (!tag.tags.has(position) && isHidden(source.dict(tag.kids[position]))) {
        positions.delete(position);
        lostEntries.add("StructElem.K");
      }
    if (positions.size < tag.kids.length) {
      const list = [...positions].sort((a, b) => a - b).map((position) => tag.kids[position]!);
      changes.push([K, arrayOf(out, list)]);
    }
    if (changes.length > 0) replaced.set(tag.dict, altered(source, tag.dict, changes));
  }
  // Shared attributes that no tag of the result uses belong to other pages.
  const classes = source.entries(source.dict(tags.root.dict.get(CLASSES))).filter(([key]) => used.has(key));
  for (const [, value] of classes) cut(value);
  return classes;
};

/** The tags without those that describe pages that are not in the result. The pages must be copied before. */
export const writeTags = async (
  copier: Copier,
  left: Left | undefined,
  out: PDFContext,
  notify: (notice: PdfLeftOutNotice) => void,
  pace: Pace,
): Promise<PDFDict | undefined> => {
  const { source, partial } = copier;
  if (!partial || !left) {
    const root = partial ? undefined : source.part("StructTreeRoot");
    return root && copier.dictionary(root);
  }
  const { root, tags, kept, divided } = left;
  const classes = await cutTags(copier, left, out, pace);
  if (divided > 0) notify({ code: "tag_texts_kept", count: divided });
  /** A tag that is gone leaves an empty place, because the others keep their positions. */
  const listed = (value: PDFObject, list: "ParentTree" | "IDTree") => {
    const tag = source.dict(value);
    if (!tag || tags.known.has(tag)) return tag && !kept.has(tag) ? PDFNull : value;
    copier.lostEntries.add(`StructTreeRoot.${list}`);
    return PDFNull;
  };
  const pairsOf = ({ pairs, byTag, other }: Listed) => {
    const positions = new Set(other);
    for (const tag of kept) for (const position of byTag.get(tag) ?? []) positions.add(position);
    return [...positions].sort((a, b) => a - b).map((position) => pairs[position]!);
  };
  // A page of the result names a tag that says it belongs to another page.
  for (const page of copier.pages())
    for (const position of tags.shown.get(page) ?? []) {
      const [, value] = tags.parents.pairs[position]!;
      for (const item of source.get(value) instanceof PDFArray ? source.array(value) : [value]) {
        const tag = source.dict(item);
        if (tag && tags.known.has(tag) && !kept.has(tag)) copier.lostEntries.add("StructTreeRoot.ParentTree");
      }
      if (pace.due) await pace.pause();
    }
  const tree = copier.dictionary(root, new Set(["ParentTree", "IDTree", "ClassMap"].map(name)));
  if (classes.length > 0) {
    const shared = PDFDict.withContext(out);
    for (const [key, value] of classes) shared.set(key, copier.copy(value, "StructTreeRoot.ClassMap"));
    tree.set(CLASSES, shared);
  }
  const parents: PDFObject[] = [];
  for (const [key, value] of pairsOf(tags.parents)) {
    if (pace.due) await pace.pause();
    const found = source.get(value);
    const copy =
      found instanceof PDFArray
        ? copier.list(
            source.array(value).map((item) => listed(item, "ParentTree")),
            "StructTreeRoot.ParentTree",
          )
        : copier.copy(listed(value, "ParentTree"), "StructTreeRoot.ParentTree");
    const empty = copy === PDFNull || (copy instanceof PDFArray && copy.asArray().every((item) => item === PDFNull));
    if (!empty) parents.push(key, copy);
  }
  const numbers = PDFDict.withContext(out);
  numbers.set(name("Nums"), arrayOf(out, parents));
  if (root.has(name("ParentTree"))) tree.set(name("ParentTree"), out.register(numbers));
  const ids: [PDFString | PDFHexString, PDFObject][] = [];
  for (const [key, value] of pairsOf(tags.ids)) {
    if (pace.due) await pace.pause();
    const copy = copier.copy(listed(value, "IDTree"), "StructTreeRoot.IDTree");
    if (isText(key) && copy !== PDFNull) ids.push([key, copy]);
  }
  if (ids.length > 0) tree.set(name("IDTree"), nameTree(ids, out));
  return tree;
};
