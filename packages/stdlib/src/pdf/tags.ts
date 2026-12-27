import { PDFArray, type PDFContext, PDFDict, type PDFHexString, PDFNull, type PDFObject, PDFRef, type PDFString } from "@cantoo/pdf-lib";
import { allPages, altered, type Copier } from "./copy";
import { arrayOf, nameTree } from "./parts";
import { isText, name, type Pace, perSource, type Source, type SourcePage } from "./source";

/**
 * The tags of a document describe all its pages in one tree. The tree is read once and keeps a list for each page, so
 * the work for a part of the document grows with the pages of that part.
 */

const K = name("K");
const PG = name("Pg");
const TYPE = name("Type");

type Tag = {
  dict: PDFDict;
  /** The entry of the tag above, and its position there. */
  value: PDFObject;
  above?: Tag;
  at: number;
  kids: readonly PDFObject[];
  tags: Map<number, Tag>;
  /** Positions of the entries that lead to content of a page, and of tags without any, such as an empty cell. */
  filled: number[];
  empty: number[];
  /** Positions of tags that the tree has at another place already. */
  again: number[];
};
/** An entry of a tag that stands for content. A tag that only names its page has no entry, so it has the position -1. */
type Leaf = { tag: Tag; at: number; object?: PDFObject };
type Pair = readonly [key: PDFObject, value: PDFObject];
/** A list of the document, with the positions of the entries that name a tag. `other` name something else as well. */
type Listed = { pairs: readonly Pair[]; byTag: ReadonlyMap<PDFObject, readonly number[]>; other: readonly number[] };
type Tags = {
  root: Tag;
  /** All tags of the tree. A damaged file may list others, so nobody can tell whose text they hold. */
  known: ReadonlySet<PDFDict>;
  /** The tags that other objects can refer to. */
  refs: ReadonlySet<PDFRef>;
  byPage: ReadonlyMap<PDFRef, readonly Leaf[]>;
  /** Content that names no page. */
  always: readonly Leaf[];
  parents: Listed;
  ids: Listed;
};

const push = <Key, Value>(map: Map<Key, Value[]>, key: Key, value: Value) => {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
};

const readTags = perSource(async (source: Source, root: PDFDict, pages: readonly SourcePage[], pace: Pace): Promise<Tags> => {
  const places = new Map<PDFObject, PDFRef[]>();
  for (const page of pages) for (const annotation of source.items(page.dict, name("Annots"))) push(places, annotation, page.ref);
  const byPage = new Map<PDFRef, Leaf[]>();
  const always: Leaf[] = [];
  const add = (leaf: Leaf, page: PDFObject | undefined) => {
    // A page that was taken out of the file before is in no result.
    if (page instanceof PDFRef && allPages(source, pages).has(page)) push(byPage, page, leaf);
    else if (!page && leaf.object && places.has(leaf.object)) for (const place of places.get(leaf.object)!) push(byPage, place, leaf);
    else always.push(leaf);
  };
  const known = new Set<PDFDict>();
  const refs = new Set<PDFRef>();
  type Open = { tag: Tag; page: PDFObject | undefined; next: number };
  const enter = (dict: PDFDict, value: PDFObject, page: PDFObject | undefined, above?: Tag, at = -1): Open => {
    const content = source.get(dict.get(K));
    const kids = content === undefined ? [] : content instanceof PDFArray ? source.array(content) : [dict.get(K)!];
    const tag: Tag = { dict, value, above, at, kids, tags: new Map(), filled: [], empty: [], again: [] };
    if (content === undefined && page) {
      tag.filled.push(-1);
      add({ tag, at: -1 }, page);
    }
    return { tag, page, next: 0 };
  };
  const top = enter(root, root, undefined);
  const open = [top];
  for (let level = open.at(-1); level; level = open.at(-1)) {
    if (pace.due) await pace.pause();
    const { tag, page } = level;
    const at = level.next++;
    const kid = tag.kids[at];
    if (kid === undefined) {
      open.pop();
      if (tag.above) (tag.filled.length > 0 ? tag.above.filled : tag.above.empty).push(tag.at);
      continue;
    }
    const child = source.get(kid);
    const place = child instanceof PDFDict ? (child.get(PG) ?? page) : page;
    const type = child instanceof PDFDict ? source.get(child.get(TYPE)) : undefined;
    if (!(child instanceof PDFDict) || type === name("MCR") || type === name("OBJR")) {
      tag.filled.push(at);
      add({ tag, at, object: child instanceof PDFDict && type === name("OBJR") ? child.get(name("Obj")) : undefined }, place);
    } else if (!known.has(child)) {
      known.add(child);
      if (kid instanceof PDFRef && child.has(name("S"))) refs.add(kid);
      const below = enter(child, kid, place, tag, at);
      tag.tags.set(at, below.tag);
      open.push(below);
    } else tag.again.push(at);
  }
  const listed = async (key: string, list: "Names" | "Nums"): Promise<Listed> => {
    const pairs = source.tree(root.get(name(key)), list);
    const byTag = new Map<PDFObject, number[]>();
    const other: number[] = [];
    for (const [position, [, value]] of pairs.entries()) {
      if (pace.due) await pace.pause();
      const found = source.get(value);
      let rest = false;
      for (const item of found instanceof PDFArray ? source.array(found) : [value])
        if (item instanceof PDFRef && refs.has(item)) push(byTag, item, position);
        else if (source.get(item)) rest = true;
      if (rest) other.push(position);
    }
    return { pairs, byTag, other };
  };
  return { root: top.tag, known, refs, byPage, always, parents: await listed("ParentTree", "Nums"), ids: await listed("IDTree", "Names") };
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

/** The tags without those that describe pages that are not in the result. */
export const writeTags = async (copier: Copier, out: PDFContext, pace: Pace): Promise<PDFDict | undefined> => {
  const { source } = copier;
  const root = source.part("StructTreeRoot");
  if (!root) return undefined;
  const { partial } = copier;
  if (!partial) return copier.dictionary(root);
  const tags = await readTags(source, root, copier.all, pace);

  // From the content of the pages up to the root.
  const used = new Map<Tag, Set<number>>();
  for (const leaves of [tags.always, ...copier.pages().map((page) => tags.byPage.get(page) ?? [])])
    for (const { tag, at, object } of leaves) {
      if (pace.due) await pace.pause();
      if (object && copier.isGone(object)) continue;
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
  const kept = new Set<PDFObject>();
  const staying: [Tag, Set<number>][] = [];
  const open = [tags.root];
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
    staying.push([tag, positions]);
    for (const position of positions) {
      const below = tag.tags.get(position);
      if (!below) continue;
      kept.add(below.value);
      open.push(below);
    }
  }
  for (const [tag, positions] of staying) {
    if (pace.due) await pace.pause();
    for (const position of tag.again) if (kept.has(tag.kids[position]!)) positions.add(position);
    // A tag that only names its page has the position -1 and no entries.
    if (positions.size >= tag.kids.length) continue;
    const list = [...positions].sort((a, b) => a - b).map((position) => tag.kids[position]!);
    copier.replaced.set(tag.dict, altered(source, tag.dict, [[K, arrayOf(out, list)]]));
  }
  partial.without.push((value) => value instanceof PDFRef && tags.refs.has(value) && !kept.has(value));

  const listed = (value: PDFObject) => {
    const tag = source.dict(value);
    if (tag ? tags.known.has(tag) || partial.isGone(value) : partial.grammar.isPlain(value)) return value;
    copier.lostEntries.add("StructTreeRoot.ParentTree");
    return PDFNull;
  };
  const pairsOf = ({ pairs, byTag, other }: Listed) => {
    const positions = new Set(other);
    for (const tag of kept) for (const position of byTag.get(tag) ?? []) positions.add(position);
    return [...positions].sort((a, b) => a - b).map((position) => pairs[position]!);
  };
  const tree = copier.dictionary(root, new Set(["ParentTree", "IDTree"].map(name)));
  const parents: PDFObject[] = [];
  for (const [key, value] of pairsOf(tags.parents)) {
    if (pace.due) await pace.pause();
    const found = source.get(value);
    const copy = found instanceof PDFArray ? copier.list(source.array(value).map(listed)) : copier.copy(listed(value));
    const empty = copy === PDFNull || (copy instanceof PDFArray && copy.asArray().every((item) => item === PDFNull));
    if (!empty) parents.push(key, copy);
  }
  const numbers = PDFDict.withContext(out);
  numbers.set(name("Nums"), arrayOf(out, parents));
  if (root.has(name("ParentTree"))) tree.set(name("ParentTree"), out.register(numbers));
  const ids: [PDFString | PDFHexString, PDFObject][] = [];
  for (const [key, value] of pairsOf(tags.ids)) {
    if (pace.due) await pace.pause();
    const copy = copier.copy(listed(value));
    if (isText(key) && copy !== PDFNull) ids.push([key, copy]);
  }
  if (ids.length > 0) tree.set(name("IDTree"), nameTree(ids, out));
  return tree;
};
