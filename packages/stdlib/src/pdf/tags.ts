import {
  PDFArray,
  type PDFContext,
  PDFDict,
  type PDFHexString,
  PDFName,
  PDFNull,
  PDFNumber,
  type PDFObject,
  PDFRef,
  type PDFString,
} from "@cantoo/pdf-lib";
import { allPages, altered, type Copier } from "./copy";
import { strange } from "./forms";
import type { LeaveOut } from "./leave-out";
import { arrayOf, nameTree, push } from "./parts";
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
  /** Positions of the entries that lead to content of a page, and of those without any, such as an empty cell. */
  filled: number[];
  empty: number[];
  /** Positions of tags that the tree has at another place already. */
  again: number[];
};
/** An entry of a tag that stands for content. A tag that only names its page has no entry, so it has the position -1. */
type Leaf = { tag: Tag; at: number };
type Pair = readonly [key: PDFObject, value: PDFObject];
/** A list of the document, with the positions of the entries that name a tag. `other` name something else as well. */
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
};

/** Every tag must say what it is, and all its content must lie on a page. Otherwise nobody knows whose text it holds. */
const readTags = perSource(
  async (source: Source, root: PDFDict, partial: LeaveOut, pages: readonly SourcePage[], pace: Pace): Promise<Tags> => {
    const byPage = new Map<PDFRef, Leaf[]>();
    const add = (leaf: Leaf, on: readonly (PDFObject | undefined)[]) => {
      source.spend(on.length);
      for (const page of on) {
        if (!(page instanceof PDFRef && allPages(source, pages).has(page))) throw strange("a tag that does not say on which page it is");
        push(byPage, page, leaf);
      }
    };
    const known = new Set<PDFDict>();
    type Open = { tag: Tag; page: PDFObject | undefined; next: number };
    const enter = (dict: PDFDict, value: PDFObject, page: PDFObject | undefined, above?: Tag, at = -1): Open => {
      const content = source.get(dict.get(K));
      const kids = content === undefined ? [] : content instanceof PDFArray ? source.array(content) : [dict.get(K)!];
      const tag: Tag = { dict, value, above, at, kids, tags: new Map(), filled: [], empty: [], again: [] };
      if (content === undefined && page) {
        tag.filled.push(-1);
        add({ tag, at: -1 }, [page]);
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
      const named = child instanceof PDFDict ? child.get(PG) : undefined;
      // An entry that leads to nothing counts as missing.
      const place = source.get(named) ? named : page;
      const type = child instanceof PDFDict ? source.get(child.get(TYPE)) : undefined;
      const object = child instanceof PDFDict && type === name("OBJR") ? child.get(name("Obj")) : undefined;
      // The page that shows a comment or a link counts, whatever page its tag names.
      const own = object && partial.pagesOf(object);
      if (!child || (type === name("OBJR") && !own && !source.get(object))) tag.empty.push(at);
      else if (!(child instanceof PDFDict) || type === name("MCR") || type === name("OBJR")) {
        if (!(child instanceof PDFDict || child instanceof PDFNumber)) throw strange("something in the tags that is no tag");
        tag.filled.push(at);
        add({ tag, at }, own ?? [place]);
      } else if (!known.has(child)) {
        if (!(source.get(child.get(name("S"))) instanceof PDFName)) throw strange("a tag that does not say what it is");
        known.add(child);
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
        for (const item of found instanceof PDFArray ? source.array(found) : [value]) {
          const tag = source.dict(item);
          if (tag && known.has(tag)) push(byTag, tag, position);
          else if (source.get(item)) rest = true;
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
    return { root: top.tag, known, byPage, parents, shown, ids: await listed("IDTree", "Names") };
  },
);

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

type Left = { root: PDFDict; tags: Tags; kept: ReadonlySet<PDFDict> };
/** Finds the tags that describe pages of the result. All others are gone from here on, whatever leads to them. */
export const leaveTags = async (copier: Copier, partial: LeaveOut, out: PDFContext, pace: Pace): Promise<Left | undefined> => {
  const { source } = copier;
  const { roles } = partial.grammar;
  const kept = new Set<PDFDict>();
  partial.without.push((value) => {
    const tag = source.dict(value);
    if (!tag || kept.has(tag) || !roles.has(tag, "tag")) return false;
    const type = source.get(tag.get(TYPE));
    // A part of a tag. It goes with the list that names it.
    return type !== name("MCR") && type !== name("OBJR");
  });
  const root = source.part("StructTreeRoot");
  if (!root) return undefined;
  const tags = await readTags(source, root, partial, copier.all, pace);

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
    source.spend(1 + positions.size + tag.again.length);
    staying.push([tag, positions]);
    for (const position of positions) {
      const below = tag.tags.get(position);
      if (!below) continue;
      kept.add(below.dict);
      open.push(below);
    }
  }
  for (const [tag, positions] of staying) {
    if (pace.due) await pace.pause();
    for (const position of tag.again) if (kept.has(source.dict(tag.kids[position])!)) positions.add(position);
    // A tag that only names its page has the position -1 and no entries.
    if (positions.size >= tag.kids.length) continue;
    const list = [...positions].sort((a, b) => a - b).map((position) => tag.kids[position]!);
    copier.replaced.set(tag.dict, altered(source, tag.dict, [[K, arrayOf(out, list)]]));
  }
  return { root, tags, kept };
};

/** The tags without those that describe pages that are not in the result. */
export const writeTags = async (copier: Copier, left: Left | undefined, out: PDFContext, pace: Pace): Promise<PDFDict | undefined> => {
  const { source, partial } = copier;
  if (!partial || !left) {
    const root = partial ? undefined : source.part("StructTreeRoot");
    return root && copier.dictionary(root);
  }
  const { root, tags, kept } = left;
  const listed = (value: PDFObject) => {
    const tag = source.dict(value);
    if (tag ? tags.known.has(tag) : partial.grammar.isPlain(value)) return value;
    copier.lostEntries.add("StructTreeRoot.ParentTree");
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
