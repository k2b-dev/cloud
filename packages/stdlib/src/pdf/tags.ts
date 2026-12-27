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
const ID = name("ID");
const HEADERS = name("Headers");
/** Texts that a screen reader or a search uses in place of everything in a tag. */
const TEXTS = ["ActualText", "Alt", "E"].map(name);
const SAYING = [...TEXTS, ...["T", "ID", "AF", "Ref"].map(name)];
/** What a part of a tag can name besides its page: a comment or a picture, and the content that it stands in. */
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
  /** Positions of tags that the tree has at another place already. */
  again: number[];
  /** It has a text or a name, so somebody can miss it. `heard`: how many tags without a page directly in it do. */
  says: boolean;
  heard: number;
  /** Something in it is content, but nobody can tell of which page. Some programs take out a page and leave its tags like that. */
  lost: boolean;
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
  /** Tags by the name that cells of a table use for them. */
  named: ReadonlyMap<string, readonly PDFDict[]>;
  /** Shared attributes that name such tags. */
  classes: readonly PDFDict[];
};
const isPage = (source: Source, pages: readonly SourcePage[], value: PDFObject | undefined): value is PDFRef =>
  value instanceof PDFRef && allPages(source, pages).has(value);
/** The attributes in an entry: one of them, or a list that can also count their changes. */
const attributesOf = (source: Source, value: PDFObject | undefined): PDFDict[] => {
  const found = source.get(value);
  return (found instanceof PDFArray ? source.array(found) : [value]).flatMap((item) => {
    const one = source.get(item);
    return one instanceof PDFRawStream ? [one.dict] : one instanceof PDFDict ? [one] : [];
  });
};

/** Every tag must say what it is. Content that lies on no page of the file goes with the tag that holds nothing else. */
const readTags = perSource(
  async (source: Source, root: PDFDict, partial: LeaveOut, pages: readonly SourcePage[], pace: Pace): Promise<Tags> => {
    const byPage = new Map<PDFRef, Leaf[]>();
    const add = (leaf: Leaf, on: readonly PDFRef[]) => {
      source.spend(on.length);
      for (const page of on) push(byPage, page, leaf);
    };
    const known = new Set<PDFDict>();
    const named = new Map<string, PDFDict[]>();
    type Open = { tag: Tag; page: PDFRef | undefined; next: number };
    const enter = (dict: PDFDict, value: PDFObject, page: PDFRef | undefined, above?: Tag, at = -1): Open => {
      const content = source.get(dict.get(K));
      const kids = content === undefined ? [] : content instanceof PDFArray ? source.array(content) : [dict.get(K)!];
      const none = { tags: new Map(), filled: [], empty: [], again: [], heard: 0, lost: false };
      const tag: Tag = { dict, value, above, at, kids, says: false, ...none };
      tag.says = SAYING.some((key) => source.get(dict.get(key)) !== undefined);
      const id = source.get(dict.get(ID));
      if (isText(id)) push(named, source.bytes(id), dict);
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
        // Nothing in it lies on a page, but it says to which one it belongs. How it writes that it is empty does not matter.
        if (tag.filled.length === 0 && page) {
          tag.filled.push(-1);
          add({ tag, at: -1 }, [page]);
        }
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
      const own = child instanceof PDFDict ? child.get(PG) : undefined;
      // An entry that leads to nothing counts as missing.
      const place = !source.get(own) ? page : isPage(source, pages, own) ? own : undefined;
      const type = child instanceof PDFDict ? source.get(child.get(TYPE)) : undefined;
      const object = child instanceof PDFDict && type === name("OBJR") ? child.get(name("Obj")) : undefined;
      // The page that shows a comment or a link counts, whatever page its tag names.
      const showing = object && partial.pagesOf(object);
      if (!child || (type === name("OBJR") && !showing && !place && !source.get(object))) tag.empty.push(at);
      else if (!(child instanceof PDFDict) || type === name("MCR") || type === name("OBJR")) {
        if (!(child instanceof PDFDict || child instanceof PDFNumber)) throw strange("something in the tags that is no tag");
        if (showing || place) {
          tag.filled.push(at);
          add({ tag, at }, showing ?? [place!]);
        } else tag.lost = true;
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
    const classes = source.entries(source.dict(root.get(name("ClassMap")))).flatMap(([, value]) => attributesOf(source, value));
    return {
      ...{ root: top.tag, known, byPage, parents, shown, named },
      ids: await listed("IDTree", "Names"),
      classes: classes.filter((attributes) => attributes.has(HEADERS)),
    };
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

/** Tags of the result with the positions of what stays in them. A tag comes after the one above it. */
type Staying = readonly (readonly [tag: Tag, positions: Set<number>])[];
type Left = { root: PDFDict; tags: Tags; kept: ReadonlySet<PDFDict>; staying: Staying; divided: number };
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
    let heard = 0;
    for (const position of positions) {
      const below = tag.tags.get(position);
      if (!below) continue;
      kept.add(below.dict);
      open.push(below);
      if (below.says && below.filled.length === 0) heard++;
    }
    // Nobody can tell to which page such a tag belongs. It goes with its neighbors, and its text with it.
    if (heard < tag.heard) copier.lostEntries.add("StructElem.K");
  }
  // From the last tag up to the root: what covers something of the result and something that is left out.
  const both = new Set<Tag | undefined>();
  let divided = 0;
  for (const [tag] of staying.toReversed()) {
    if (pace.due) await pace.pause();
    if (!both.has(tag) && !tag.lost && (used.get(tag)?.size ?? 0) === tag.filled.length) continue;
    both.add(tag.above);
    if (TEXTS.some((key) => isText(source.get(tag.dict.get(key))))) divided++;
  }
  return { root, tags, kept, staying, divided };
};
/** Takes out of the tags what the result does not have. The pages are copied, so it is known which pictures they show. */
const cutTags = async (copier: Copier, { tags, kept, staying }: Left, out: PDFContext, pace: Pace) => {
  const { source, replaced, lostEntries } = copier;
  /** Cells name the tags of their headings by a text. Without the heading, it would lead nowhere. */
  const headers = (dict: PDFDict): [PDFName, PDFObject | undefined][] => {
    const value = dict.get(HEADERS);
    if (!value) return [];
    const list = source.get(value) instanceof PDFArray ? source.array(value) : [value];
    const rest = list.filter((item) => {
      const text = source.get(item);
      const targets = isText(text) ? tags.named.get(source.bytes(text)) : undefined;
      source.spend(targets?.length ?? 0);
      return !targets || targets.some((tag) => kept.has(tag));
    });
    if (rest.length === list.length) return [];
    lostEntries.add("StructElem.Headers");
    return [[HEADERS, rest.length > 0 ? arrayOf(out, rest) : undefined]];
  };
  const cut = (attributes: PDFDict) => {
    const changes = replaced.has(attributes) ? [] : headers(attributes);
    if (changes.length > 0) replaced.set(attributes, altered(source, attributes, changes));
  };
  for (const attributes of tags.classes) cut(attributes);
  /** A picture that no page of the result shows. Only the tag would bring it along. */
  const isHidden = (part: PDFDict | undefined) =>
    SHOWN.some((key) => {
      const value = part?.get(key);
      return value !== undefined && source.get(value) instanceof PDFRawStream && !copier.has(value);
    });
  for (const [tag, positions] of staying) {
    if (pace.due) await pace.pause();
    for (const attributes of attributesOf(source, tag.dict.get(name("A")))) cut(attributes);
    const changes = headers(tag.dict);
    // A tag without anything on a page has the position -1.
    positions.delete(-1);
    for (const position of tag.again) if (kept.has(source.dict(tag.kids[position])!)) positions.add(position);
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
  await cutTags(copier, left, out, pace);
  if (divided > 0) notify({ code: "tag_texts_kept", count: divided });
  const listed = (value: PDFObject, list: "ParentTree" | "IDTree") => {
    const tag = source.dict(value);
    if (tag ? tags.known.has(tag) : partial.grammar.isPlain(value)) return value;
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
  const tree = copier.dictionary(root, new Set(["ParentTree", "IDTree"].map(name)));
  const parents: PDFObject[] = [];
  for (const [key, value] of pairsOf(tags.parents)) {
    if (pace.due) await pace.pause();
    const found = source.get(value);
    const copy =
      found instanceof PDFArray
        ? copier.list(source.array(value).map((item) => listed(item, "ParentTree")))
        : copier.copy(listed(value, "ParentTree"));
    const empty = copy === PDFNull || (copy instanceof PDFArray && copy.asArray().every((item) => item === PDFNull));
    if (!empty) parents.push(key, copy);
  }
  const numbers = PDFDict.withContext(out);
  numbers.set(name("Nums"), arrayOf(out, parents));
  if (root.has(name("ParentTree"))) tree.set(name("ParentTree"), out.register(numbers));
  const ids: [PDFString | PDFHexString, PDFObject][] = [];
  for (const [key, value] of pairsOf(tags.ids)) {
    if (pace.due) await pace.pause();
    const copy = copier.copy(listed(value, "IDTree"));
    if (isText(key) && copy !== PDFNull) ids.push([key, copy]);
  }
  if (ids.length > 0) tree.set(name("IDTree"), nameTree(ids, out));
  return tree;
};
