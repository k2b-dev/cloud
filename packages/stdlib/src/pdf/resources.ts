import { PDFArray, type PDFContext, PDFDict, PDFName, PDFNull, type PDFObject, PDFRawStream, PDFRef } from "@cantoo/pdf-lib";
import { altered, type Copier } from "./copy";
import { GROUPS } from "./forms";
import { allRoles } from "./grammar";
import { isText, name, type Pace, perSource, plainName, type Source, type SourcePage } from "./source";

const RESOURCES = name("Resources");
const DR = name("DR");
const FONT = name("Font");
const COLORS = name("ColorSpace");
const PROPERTIES = name("Properties");
const AP = name("AP");
const DA = name("DA");
const CONTENTS = name("Contents");
const CHARS = name("CharProcs");
const SUBTYPE = name("Subtype");
/** Color spaces that count without being named. */
const DEFAULTS = new Set(["DefaultGray", "DefaultRGB", "DefaultCMYK"]);

type Entries = ReadonlyMap<string, readonly [key: PDFName, value: PDFObject]>;
const NONE: Entries = new Map();
const readEntries = perSource((_: Source) => new Map<PDFDict, Entries>());
/** The entries of a list by the bytes of their names. Every part of a file looks into the same lists. */
const entriesOf = (source: Source, group: PDFDict | undefined): Entries => {
  if (!group) return NONE;
  const known = readEntries(source).get(group);
  if (known) return known;
  const entries: Entries = new Map(source.entries(group).map((entry) => [plainName(entry[0].asString().slice(1)), entry]));
  readEntries(source).set(group, entries);
  return entries;
};
/** The names that one of the lists has. */
const matching = (names: ReadonlySet<string>, a: Entries, b: Entries) =>
  names.size < a.size + b.size
    ? [...names].filter((text) => a.has(text) || b.has(text))
    : [...a.keys(), ...b.keys()].filter((text) => names.has(text));
const dictOf = (value: PDFObject | undefined) =>
  value instanceof PDFRawStream ? value.dict : value instanceof PDFDict ? value : undefined;
const listOf = (source: Source, page: SourcePage) => source.dict(page.dict.get(RESOURCES)) ?? source.dict(page.inherited.get(RESOURCES));

/** Everything that the lists of pages name, and those of drawings, patterns and fonts, also inside each other. */
const listed = perSource(async (source: Source, pages: readonly SourcePage[], pace: Pace) => {
  const lists = new Set(pages.map((page) => listOf(source, page)));
  for (const [dict] of (await allRoles(source, pace)).all()) {
    if (dict.has(RESOURCES)) lists.add(source.dict(dict.get(RESOURCES)));
    if (pace.due) await pace.pause();
  }
  const found = new Set<PDFObject>();
  const groups = new Set<PDFDict | undefined>();
  for (const list of lists) for (const key of GROUPS) groups.add(source.dict(list?.get(key)));
  for (const group of groups) {
    for (const [, [, value]] of entriesOf(source, group)) found.add(value);
    if (pace.due) await pace.pause();
  }
  return found;
});

/**
 * Pictures, fonts and patterns of the pages that stay. Many programs give all pages one list with everything in it, so a page
 * would bring along what other pages show. Here each list keeps only what the content that uses it names. A list that several
 * pages share stays one list, so the result does not grow.
 */
export class Resources {
  /** Pages, pictures and fonts of the file with the list that they have in the result. */
  readonly lists = new Map<PDFDict, PDFRef>();
  /** Fields and comments whose list for texts (`DR`) was compared with what the result uses. */
  readonly settled = new Set<PDFDict>();
  private readonly made = new Map<PDFDict, { ref: PDFRef; dict: PDFDict }>();
  private readonly groups = new Map<PDFDict, { ref: PDFRef; dict: PDFDict }>();
  /** What was looked up in each list. */
  private readonly done = new Map<PDFDict, Set<PDFDict>>();

  constructor(
    private readonly copier: Copier,
    private readonly out: PDFContext,
  ) {}

  /** Prepares a page. Comments and fields may look things up in the list of the page. */
  async page(page: SourcePage, pace: Pace): Promise<PDFRef | undefined> {
    const { source } = this.copier;
    const lying = source.items(page.dict, name("Annots")).filter((value) => !this.copier.partial?.isGone(value));
    // Those in objects of their own follow when they are copied.
    for (const value of lying) if (!(value instanceof PDFRef)) await this.enter(value, pace);
    const list = listOf(source, page);
    if (!list) return undefined;
    const ref = this.listFor(list);
    this.lists.set(page.dict, ref);
    await this.use(list, page.dict, pace);
    for (const look of this.looks(lying)) await this.use(list, look, pace);
    return ref;
  }

  /**
   * Prepares any other object that brings a list along, before it is copied, and everything that stands in it. An object that a
   * list names is not looked at here, because its place in the result depends on what uses the list.
   */
  async enter(value: PDFObject, pace: Pace) {
    const { roles } = this.copier.partial!.grammar;
    const open = [value];
    for (let next = open.pop(); next; next = open.pop()) {
      if (pace.due) await pace.pause();
      const holder = dictOf(next);
      const parts: readonly (readonly [PDFName | undefined, PDFObject])[] = holder
        ? holder.entries()
        : next instanceof PDFArray
          ? next.asArray().map((item) => [undefined, item] as const)
          : [];
      this.copier.source.spend(parts.length);
      for (const [key, part] of parts) {
        if (!(part instanceof PDFDict || part instanceof PDFArray)) continue;
        if (!(holder && (key === RESOURCES || key === DR) && roles.leads(holder, key, "resources"))) open.push(part);
      }
      if (holder) await this.prepare(next, holder, pace);
    }
  }
  private async prepare(value: PDFObject, holder: PDFDict, pace: Pace) {
    const { source, replaced, partial } = this.copier;
    const { roles } = partial!.grammar;
    const list = source.dict(holder.get(RESOURCES));
    if (list && !this.lists.has(holder) && roles.leads(holder, RESOURCES, "resources")) {
      this.lists.set(holder, this.listFor(list));
      await this.use(list, value, pace);
    }
    // A comment that is no field. `writeForm` looks at all fields.
    const own = source.dict(holder.get(DR));
    if (!own || this.settled.has(holder) || !roles.leads(holder, DR, "resources")) return;
    const rest = await this.defaults(own, [holder, source.part("AcroForm")], [holder], (item) => this.copier.has(item), pace);
    this.settled.add(holder);
    if (rest !== own) replaced.set(holder, altered(source, replaced.get(holder) ?? holder, [[DR, rest]]));
  }

  /**
   * The list of the form, a field or a comment with what a program needs to write its text anew. Many programs take the list of the
   * pages. An entry stays if one of the holders or its look names it, or if `isUsed` says that the result has it anyway. A font
   * also stays if nothing else in the file lists it. No text needs a picture or another part that nobody names.
   */
  async defaults(
    list: PDFDict,
    holders: readonly (PDFDict | undefined)[],
    annotations: readonly PDFObject[],
    isUsed: (value: PDFObject) => boolean,
    pace: Pace,
  ): Promise<PDFDict> {
    const { source } = this.copier;
    const onPages = await listed(source, this.copier.all, pace);
    const named = new Set<string>();
    const doubtful = [...GROUPS].flatMap((key) => {
      const entries = entriesOf(source, source.dict(list.get(key)));
      source.spend(entries.size);
      return [...entries].flatMap(([text, [entry, value]]) => {
        const stays = (key === FONT && !onPages.has(value)) || (key === COLORS && DEFAULTS.has(text)) || isUsed(value);
        return stays ? [] : [{ key, text, entry }];
      });
    });
    if (doubtful.length === 0) {
      await this.enter(list, pace);
      return list;
    }
    for (const holder of holders) {
      const text = source.get(holder?.get(DA));
      const bytes = isText(text) ? source.bytes(text) : "";
      source.spend(bytes.length >> 3);
      for (const [, font] of bytes.matchAll(/\/([^\s()<>[\]{}/%]+)/g)) named.add(plainName(font!));
    }
    const add = (names: ReadonlySet<string>) => {
      source.spend(names.size);
      for (const text of names) named.add(text);
    };
    const open: PDFObject[] = this.looks(annotations);
    const seen = new Set<PDFObject>();
    const follow = (from: PDFDict, key: PDFName, text: string) => {
      const entry = entriesOf(source, source.dict(from.get(key))).get(text);
      const inside = entry && source.get(entry[1]);
      if (!inside) return;
      add(this.colorNames(inside));
      open.push(...this.inside(inside));
    };
    const read = async () => {
      for (let next = open.pop(); next; next = open.pop()) {
        if (seen.has(next)) continue;
        seen.add(next);
        const near = source.dict(dictOf(next)?.get(RESOURCES));
        for (const names of await this.namesOf(next, undefined, pace)) {
          add(names);
          // What it finds in a list of its own can still look for something here.
          for (const key of near ? GROUPS : [])
            for (const text of matching(names, entriesOf(source, source.dict(near?.get(key))), NONE)) follow(near!, key, text);
        }
        if (pace.due) await pace.pause();
      }
    };
    await read();
    // What a name stands for can be a drawing or a color that names more. The set grows while the loop runs.
    for (const text of named) {
      for (const key of GROUPS) follow(list, key, text);
      await read();
    }
    const groups = new Map<PDFName, [PDFName, undefined][]>();
    for (const { key, text, entry } of doubtful) {
      if (named.has(text)) continue;
      const group = groups.get(key);
      if (group) group.push([entry, undefined]);
      else groups.set(key, [[entry, undefined]]);
    }
    const cut = (dict: PDFDict, changes: readonly [PDFName, PDFObject | undefined][]) => {
      const next = altered(source, dict, changes);
      this.copier.give(next, ...this.copier.partial!.grammar.roles.of(dict));
      return next;
    };
    const rest = cut(
      list,
      [...groups].map(([key, changes]) => [key, cut(source.dict(list.get(key))!, changes)]),
    );
    await this.enter(rest, pace);
    return rest;
  }

  /** The pictures that show comments and fields. */
  private looks(annotations: readonly PDFObject[]): PDFRawStream[] {
    const { source } = this.copier;
    const looks: PDFRawStream[] = [];
    for (const annotation of annotations)
      for (const [, state] of source.entries(source.dict(source.dict(annotation)?.get(AP)))) {
        const found = source.get(state);
        for (const value of found instanceof PDFDict ? source.entries(found).map(([, value]) => value) : [state]) {
          const look = source.get(value);
          if (look instanceof PDFRawStream) looks.push(look);
        }
      }
    return looks;
  }

  private listFor(list: PDFDict): PDFRef {
    const known = this.made.get(list);
    if (known) return known.ref;
    const { source } = this.copier;
    const dict = this.copier.dictionary(list, GROUPS);
    const ref = this.out.register(dict);
    this.made.set(list, { ref, dict });
    const colors = source.dict(list.get(COLORS));
    source.spend(entriesOf(source, colors).size);
    const defaults = [...entriesOf(source, colors)].flatMap(([key, entry]) => (DEFAULTS.has(key) ? [entry] : []));
    if (colors && defaults.length > 0) this.add(list, COLORS, colors, defaults);
    return ref;
  }
  private add(list: PDFDict, key: PDFName, group: PDFDict, entries: Iterable<readonly [PDFName, PDFObject]>) {
    const { source, partial, lostEntries } = this.copier;
    let target = this.groups.get(group);
    if (!target) {
      const dict = PDFDict.withContext(this.out);
      target = { ref: this.out.register(dict), dict };
      this.groups.set(group, target);
    }
    this.made.get(list)?.dict.set(key, target.ref);
    for (const [entry, value] of entries) {
      if (target.dict.has(entry)) continue;
      // Without the other page, this one would look different.
      if (key !== PROPERTIES && value instanceof PDFRef && source.roles.frame.has(value))
        throw source.damaged("A page uses a part of the document in its content.");
      const fit = partial!.grammar.check(group, entry, value);
      const name = `Resources.${source.nameOf(key)}`;
      if (fit !== "whole") lostEntries.add(name);
      const copy = fit === "unknown" ? PDFNull : this.copier.copy(value, name);
      if (copy !== PDFNull) target.dict.set(entry, copy);
    }
  }

  /**
   * Adds to a list what the content of `first` names, and all content inside it. A picture inside may have a list of its own.
   * Some readers then look for what that one lacks in the lists of everything around it, entry by entry.
   */
  private async use(list: PDFDict, first: PDFObject, pace: Pace) {
    const { source } = this.copier;
    const done = this.done.get(list) ?? new Set();
    this.done.set(list, done);
    const open = [first];
    for (let next = open.pop(); next; next = open.pop()) {
      const holder = dictOf(next)!;
      if (done.has(holder)) continue;
      done.add(holder);
      const brought = source.dict(holder.get(RESOURCES));
      const own = brought === list ? undefined : brought;
      for (const names of await this.namesOf(next, own ? undefined : done, pace)) {
        if (names.has("OCMD")) this.copier.hasRules = true;
        // A color may build on another one, and the description of a picture may name its color.
        const colors = new Set(this.colorNames(next));
        for (const key of GROUPS) {
          const group = source.dict(list.get(key));
          const nearer = entriesOf(source, source.dict(own?.get(key)));
          const entries = entriesOf(source, group);
          const found: (readonly [PDFName, PDFObject])[] = [];
          source.spend(Math.min(names.size, nearer.size + entries.size));
          const wanted = matching(names, nearer, entries);
          if (key === COLORS) for (const text of wanted) colors.add(text);
          for (const text of key === COLORS ? colors : wanted) {
            const near = nearer.get(text);
            const entry = near ?? entries.get(text);
            if (!entry) continue;
            if (!near) found.push(entry);
            const inside = source.get(entry[1]);
            for (const color of this.colorNames(inside)) colors.add(color);
            open.push(...this.inside(inside));
            if (!near && inside && entry[1] === inside) await this.enter(inside, pace);
          }
          if (group && found.length > 0) this.add(list, key, group, found);
          if (pace.due) await pace.pause();
        }
      }
    }
  }

  /** Names of colors that stand in the description of a picture, pattern or color, and not in content. */
  private colorNames(value: PDFObject | undefined): ReadonlySet<string> {
    const { source } = this.copier;
    const names = new Set<string>();
    const read = (value: PDFObject | undefined, depth = 0) => {
      const found = source.get(value);
      if (found instanceof PDFName) {
        source.spend(found.asString().length >> 3);
        names.add(plainName(found.asString().slice(1)));
      }
      // The base of a list of colors, or what an unusual color falls back to.
      if (found instanceof PDFArray && depth < 4) for (const item of source.array(found).slice(1, 4)) read(item, depth + 1);
    };
    const dict = dictOf(value);
    if (value instanceof PDFArray || value instanceof PDFName) read(value);
    read(dict?.get(COLORS));
    read(source.dict(dict?.get(name("Group")))?.get(name("CS")));
    const shading = source.get(dict?.get(name("Shading")));
    read(dictOf(shading)?.get(COLORS));
    return names;
  }

  /** Content that is drawn when content names this entry. */
  private inside(value: PDFObject | undefined): PDFObject[] {
    const { source } = this.copier;
    if (value instanceof PDFRawStream) {
      const form = source.get(value.dict.get(SUBTYPE)) === name("Form") || source.number(value.dict.get(name("PatternType"))) === 1;
      return form ? [value] : [];
    }
    if (!(value instanceof PDFDict)) return [];
    if (value.has(CHARS)) return [value];
    const mask = source.get(source.dict(value.get(name("SMask")))?.get(name("G")));
    const font = source.dict(source.array(value.get(name("Font")))[0]);
    return [
      ...(mask instanceof PDFRawStream ? [mask] : []),
      ...(font?.has(CHARS) ? [font] : []),
      ...this.inside(source.dict(value.get(name("ExtGState")))),
    ];
  }

  /** The names in the content of a page, picture, pattern or font. */
  private async namesOf(value: PDFObject, done: Set<PDFDict> | undefined, pace: Pace): Promise<ReadonlySet<string>[]> {
    const { source } = this.copier;
    const streams: PDFRawStream[] = [];
    let known = done;
    if (value instanceof PDFRawStream) {
      const kind = source.get(value.dict.get(SUBTYPE));
      if (kind !== name("Image") && kind !== name("PS")) streams.push(value);
      known = undefined;
    } else if (value instanceof PDFDict) {
      const contents = value.get(CONTENTS);
      const chars = source.entries(source.dict(value.get(CHARS))).map(([, glyph]) => glyph);
      for (const part of source.get(contents) instanceof PDFArray ? source.array(contents) : contents ? [contents, ...chars] : chars) {
        const stream = source.get(part);
        if (stream instanceof PDFRawStream) streams.push(stream);
      }
    }
    const all: ReadonlySet<string>[] = [];
    let end: string | undefined;
    for (const stream of streams) {
      const content = await source.content(stream, pace);
      // Some programs cut the content of a page in the middle of a name.
      if (end !== undefined && content.start) {
        source.spend((end.length + content.start.length) >> 3);
        all.push(new Set([plainName(end + content.start)]));
      }
      end = content.end;
      // Many pages may share a part.
      if (known?.has(stream.dict)) continue;
      known?.add(stream.dict);
      all.push(content.names);
    }
    return all;
  }
}
