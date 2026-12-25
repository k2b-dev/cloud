import { PDFArray, type PDFContext, PDFDict, type PDFObject, PDFRawStream, PDFRef } from "@cantoo/pdf-lib";
import { eachPart, isText, name, type Pace, type Source, type SourcePage, textOf } from "./source";

const EF = name("EF");
const RF = name("RF");
const K = name("K");
const PG = name("Pg");
const TYPE = name("Type");

type Names = Map<PDFDict, string>;
/** Attached files by their description in the file. `inspect` lists them and the notices compare against them. */
export type Files = {
  /** Files that no page shows, whatever list names them. */
  document: ReadonlyMap<PDFDict, string>;
  /** Files that something on a page brings along: a comment, a picture, a tag or the page itself. */
  pages: ReadonlyMap<PDFRef, ReadonlyMap<PDFDict, string>>;
  /** All of them. */
  all: ReadonlyMap<PDFDict, string>;
  /** The content of all attached files, listed or not. */
  embedded: ReadonlySet<PDFRef>;
  /** Content that belongs to none of them, with its name. Nobody can see it. */
  stray: ReadonlyMap<PDFRef, string>;
};
const NONE: Files = { document: new Map(), pages: new Map(), all: new Map(), embedded: new Set(), stray: new Map() };

/** Name of an attached file as a person sees it. */
const fileName = (source: Source, file: PDFDict) => source.text(file.get(name("UF"))) ?? source.text(file.get(name("F")));

/** Where the content of a file stands. Two descriptions can share it. `related` adds the files that belong to it. */
export const streamsOf = (source: Source, file: PDFDict, related = false): PDFRef[] => {
  const streams: PDFRef[] = [];
  const add = (value: PDFObject, depth = 0) => {
    const found = source.peekValue(value);
    if (value instanceof PDFRef && found instanceof PDFRawStream) streams.push(value);
    else if (found instanceof PDFArray && depth < 2) for (const item of source.array(found)) add(item, depth + 1);
  };
  for (const key of related ? [EF, RF] : [EF]) for (const value of source.dict(file.get(key))?.values() ?? []) add(value);
  return streams;
};

/** A list of files that asks for each part of a document which of them it has, without a look at all the others. */
export class FileList<Entry extends { value: PDFObject }> {
  /** Positions of files that every part has, and of the others by their content. */
  private readonly always: number[] = [];
  private readonly byStream = new Map<PDFRef, number[]>();
  constructor(
    source: Source,
    readonly entries: readonly Entry[],
    { document, embedded }: Files,
  ) {
    const own = new Set([...document.keys()].flatMap((file) => streamsOf(source, file, true)));
    for (const [position, { value }] of entries.entries()) {
      const file = source.dict(value);
      const streams = file ? streamsOf(source, file) : [];
      if (streams.length === 0 || streams.some((ref) => !embedded.has(ref) || own.has(ref))) this.always.push(position);
      else
        for (const ref of streams) {
          const list = this.byStream.get(ref);
          if (list) list.push(position);
          else this.byStream.set(ref, [position]);
        }
    }
  }
  with(streams: Iterable<PDFRef>): Entry[] {
    const positions = new Set(this.always);
    for (const ref of streams) for (const position of this.byStream.get(ref) ?? []) positions.add(position);
    return [...positions].sort((a, b) => a - b).map((position) => this.entries[position]!);
  }
}

/** Files that the document itself lists. */
export const listedFiles = (source: Source): Names => {
  const files: Names = new Map();
  const add = (value: PDFObject, fallback = "") => {
    const dict = source.dict(value);
    if (dict?.has(EF)) files.set(dict, fileName(source, dict) ?? fallback);
  };
  const names = source.dict(source.catalog.get(name("Names")));
  for (const [key, value] of source.tree(names?.get(name("EmbeddedFiles")), "Names")) add(value, isText(key) ? textOf(key) : "");
  for (const value of source.array(source.catalog.get(name("AF")))) add(value);
  return files;
};

/** The page of a tag: its own or that of the first tag inside it. `known` keeps what was found for other tags. */
export const pageOfTag = (source: Source, value: PDFObject | undefined, known: Map<PDFDict, PDFRef | undefined>): PDFRef | undefined => {
  const tag = source.dict(value);
  if (!tag || known.has(tag)) return tag && known.get(tag);
  known.set(tag, undefined);
  let page: PDFObject | undefined = tag.get(PG);
  const kids = tag.get(K);
  if (!(page instanceof PDFRef))
    for (const kid of source.get(kids) instanceof PDFArray ? source.array(kids) : [kids]) {
      page = pageOfTag(source, kid, known);
      if (page) break;
    }
  const found = page instanceof PDFRef ? page : undefined;
  known.set(tag, found);
  return found;
};

/** Leads to other pages, or back to what holds the object. */
const AWAY = new Set(["Parent", "P", "Pg", "B", "DPart", "Ref", "Pages", "StructTreeRoot", "ParentTree", "IDTree"].map(name));

/** All objects of a result that its pages and tags lead to, and not only a list of the document. */
export const reachedFrom = async (
  out: PDFContext,
  pages: readonly PDFRef[],
  tags: PDFRef | undefined,
  pace: Pace,
): Promise<ReadonlySet<PDFRef>> => {
  const reached = new Set(pages);
  const root = tags && out.lookup(tags);
  const walk = (value: PDFObject | undefined) => {
    const dict = value instanceof PDFRawStream ? value.dict : value;
    if (dict instanceof PDFRef) reached.add(dict);
    if (dict instanceof PDFArray) for (const item of dict.asArray()) walk(item);
    if (dict instanceof PDFDict) for (const [key, item] of dict.entries()) if (!AWAY.has(key)) walk(item);
  };
  if (root instanceof PDFDict) walk(root.get(K));
  // A set also visits what is added on the way.
  for (const ref of reached) {
    walk(out.lookup(ref));
    if (pace.due) await pace.pause();
  }
  return reached;
};

/**
 * Finds every attached file that something in the document refers to. A file can hang on any object, so this follows all
 * references. It starts at the files and goes back up to the pages first, so that it looks only at objects in between.
 */
export const findFiles = async (source: Source, pages: readonly SourcePage[], pace: Pace): Promise<Files> => {
  // This also reads the lists, so that damage in them shows.
  const document: Names = listedFiles(source);
  if (source.carriers.length === 0 && source.embedded.size === 0) return NONE;
  const content = new Map([...source.embedded].map((ref) => [ref, ""]));
  for (const ref of source.carriers)
    eachPart(source.peek(ref), (part) => {
      if (part instanceof PDFDict && part.has(EF))
        for (const stream of streamsOf(source, part, true)) content.set(stream, content.get(stream) || (fileName(source, part) ?? ""));
    });

  const above = new Map<PDFRef, PDFRef[]>();
  for (const ref of source.refs()) {
    eachPart(source.peek(ref), (part) => {
      if (!(part instanceof PDFRef)) return;
      const list = above.get(part);
      if (list) list.push(ref);
      else above.set(part, [ref]);
    });
    if (pace.due) await pace.pause();
  }
  const stops = new Set(pages.map((page) => page.ref));
  const near = new Set(source.carriers);
  for (const ref of near) {
    if (!stops.has(ref)) for (const next of above.get(ref) ?? []) near.add(next);
    if (pace.due) await pace.pause();
  }

  /** `inside` stays out of the frame of the document. What an object on a page names there does not belong to the page. */
  const collect = async (start: readonly (PDFObject | undefined)[], files: Names, inside = true) => {
    const seen = new Set<PDFRef>();
    const open = start.toReversed();
    while (open.length > 0) {
      let value = open.pop();
      if (value instanceof PDFRef) {
        if (!near.has(value) || stops.has(value) || seen.has(value) || (inside && source.frame.has(value))) continue;
        seen.add(value);
        value = source.peek(value);
      }
      const dict = value instanceof PDFRawStream ? value.dict : value;
      const parts = dict instanceof PDFArray ? dict.asArray() : [];
      if (dict instanceof PDFDict) {
        if (source.dict(dict.get(EF))) files.set(dict, fileName(source, dict) ?? "");
        for (const [key, part] of dict.entries()) if (!AWAY.has(key)) parts.push(part);
      }
      source.spend(parts.length);
      for (const part of parts.toReversed()) open.push(part);
      if (pace.due) await pace.pause();
    }
  };
  const found = new Map<PDFRef, Names>();
  const filesOf = (page: PDFRef) => {
    const files = found.get(page) ?? new Map();
    found.set(page, files);
    return files;
  };
  for (const page of pages) if (!found.has(page.ref)) await collect([page.dict, ...page.inherited.values()], filesOf(page.ref));

  const tagPages = new Map<PDFDict, PDFRef | undefined>();
  const seen = new Set<PDFDict>();
  const root = source.dict(source.catalog.get(name("StructTreeRoot")));
  const tags: { value: PDFObject | undefined; page?: PDFRef }[] = [{ value: root }];
  for (let next = tags.pop(); next; next = tags.pop()) {
    const { value } = next;
    const tag = source.dict(value);
    if (!tag || seen.has(tag) || (value instanceof PDFRef && !near.has(value))) continue;
    seen.add(tag);
    const type = source.get(tag.get(TYPE));
    if (type === name("MCR") || type === name("OBJR")) continue;
    const own = tag.get(PG);
    const page = own instanceof PDFRef ? own : next.page;
    const parts = tag.entries().flatMap(([key, part]) => (key === K || AWAY.has(key) ? [] : [part]));
    const files: Names = new Map();
    await collect(parts, files);
    if (files.size > 0) {
      const target = page ?? pageOfTag(source, tag, tagPages);
      for (const [file, text] of files) (target && stops.has(target) ? filesOf(target) : document).set(file, text);
    }
    const kids = tag.get(K);
    for (const kid of source.get(kids) instanceof PDFArray ? source.array(kids).toReversed() : [kids]) tags.push({ value: kid, page });
    if (pace.due) await pace.pause();
  }

  const rest: Names = new Map();
  await collect([source.catalog], rest, false);
  // A list of the document may name a file that a page shows, or describe it once more. It still belongs to the page.
  const shown = new Map([...found.values()].flatMap((files) => [...files]));
  const streams = new Set([...shown.keys()].flatMap((file) => streamsOf(source, file)));
  for (const [file, text] of rest) if (!document.has(file)) document.set(file, text);
  for (const file of document.keys()) if (shown.has(file) || streamsOf(source, file).some((ref) => streams.has(ref))) document.delete(file);
  const all = new Map([...document, ...shown]);
  const stray = new Map(content);
  for (const file of all.keys()) for (const stream of streamsOf(source, file, true)) stray.delete(stream);
  return { document, pages: found, all, embedded: new Set(content.keys()), stray };
};
