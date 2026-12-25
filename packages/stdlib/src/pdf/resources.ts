import { PDFArray, type PDFContext, PDFDict, PDFName, PDFNull, type PDFObject, PDFRawStream, type PDFRef } from "@cantoo/pdf-lib";
import { altered, type Copier, GROUPS } from "./copy";
import { isText, name, type Pace, plainName, type SourcePage } from "./source";

const RESOURCES = name("Resources");
const COLORS = name("ColorSpace");
const AP = name("AP");
const DA = name("DA");
const DR = name("DR");
const CONTENTS = name("Contents");
const CHARS = name("CharProcs");
const SUBTYPE = name("Subtype");
/** Color spaces that count without being named. */
const DEFAULTS = new Set(["DefaultGray", "DefaultRGB", "DefaultCMYK"]);

type Entries = Map<string, [key: PDFName, value: PDFObject]>;
const NONE: Entries = new Map();
/** The names that one of the lists has. Without `names`, all of them. */
const matching = (names: ReadonlySet<string> | undefined, a: Entries, b: Entries) => {
  if (!names) return [...a.keys(), ...b.keys()];
  if (names.size < a.size + b.size) return [...names].filter((text) => a.has(text) || b.has(text));
  return [...a.keys(), ...b.keys()].filter((text) => names.has(text));
};
const dictOf = (value: PDFObject | undefined) =>
  value instanceof PDFRawStream ? value.dict : value instanceof PDFDict ? value : undefined;

/**
 * Pictures, fonts and patterns of the pages that stay. Many programs give all pages one list with everything in it, so a
 * page would bring along what other pages show. Here each list keeps only what the content that uses it names. A list
 * that several pages share stays one list, so the result does not grow.
 */
export class Resources {
  /** Pages, pictures and fonts of the file with the list that they have in the result. */
  readonly lists = new Map<PDFDict, PDFRef>();
  /** Some content could not be read, so its lists were kept as they were. */
  unread = false;
  private readonly made = new Map<PDFDict, { ref: PDFRef; dict: PDFDict }>();
  private readonly groups = new Map<PDFDict, { ref: PDFRef; dict: PDFDict }>();
  private readonly entries = new Map<PDFDict, Entries>();
  /** What was looked up in each list. */
  private readonly done = new Map<PDFDict, Set<PDFDict>>();

  constructor(
    private readonly copier: Copier,
    private readonly out: PDFContext,
  ) {}

  /** Prepares a page. Comments and fields may look things up in the list of the page. */
  async page(page: SourcePage, pace: Pace): Promise<PDFRef | undefined> {
    const { source } = this.copier;
    const list = source.dict(page.dict.get(RESOURCES)) ?? source.dict(page.inherited.get(RESOURCES));
    if (!list) return undefined;
    const ref = this.listFor(list);
    this.lists.set(page.dict, ref);
    await this.use(list, page.dict, pace);
    for (const look of this.looks(source.array(page.dict.get(name("Annots"))))) await this.use(list, look, pace);
    return ref;
  }

  /** Prepares any other object that brings a list along, before it is copied. */
  async enter(value: PDFObject, pace: Pace) {
    const { source } = this.copier;
    const holder = dictOf(value);
    const list = holder && source.dict(holder.get(RESOURCES));
    if (!list || this.lists.has(holder)) return;
    const contents = source.get(holder.get(CONTENTS));
    const drawn = value instanceof PDFRawStream || holder.has(CHARS) || contents instanceof PDFRawStream || contents instanceof PDFArray;
    if (!drawn) return;
    this.lists.set(holder, this.listFor(list));
    await this.use(list, value, pace);
  }

  /**
   * The form has a list for its fields, and some programs take the one of the pages. Such a group keeps only what fields
   * name. `fields` are the fields with their levels, `annotations` lie on the pages that stay.
   */
  async form(fields: Iterable<PDFObject>, annotations: readonly PDFObject[], pages: readonly SourcePage[], pace: Pace) {
    const { source } = this.copier;
    const form = source.dict(source.catalog.get(name("AcroForm")));
    const holders = [form, ...[...fields].map((field) => source.dict(field))].filter((dict) => dict !== undefined);
    const defaults = new Set(holders.map((dict) => source.dict(dict.get(DR))).filter((dict) => dict !== undefined));
    if (defaults.size === 0) return;
    const shared = new Set<PDFDict>();
    const seen = new Set<PDFDict>();
    for (const page of pages) {
      const list = source.dict(page.dict.get(RESOURCES)) ?? source.dict(page.inherited.get(RESOURCES));
      if (!list || seen.has(list)) continue;
      seen.add(list);
      for (const key of GROUPS) {
        const group = source.dict(list.get(key));
        if (group) shared.add(group);
      }
    }
    const groups = new Set([...defaults].flatMap((list) => [...GROUPS].map((key) => source.dict(list.get(key)))));
    const cut = [...groups].filter((group) => group !== undefined && shared.has(group)) as PDFDict[];
    if (cut.length === 0) return;
    const named = new Set<string>();
    for (const holder of holders) {
      const text = source.get(holder.get(DA));
      for (const [, font] of (isText(text) ? String.fromCharCode(...text.asBytes().slice(0, 4096)) : "").matchAll(/\/([^\s()<>[\]{}/%]+)/g))
        named.add(plainName(font!));
    }
    for (const look of this.looks(annotations)) {
      const content = await source.content(look, pace);
      if (!content) {
        this.unread = true;
        return;
      }
      for (const text of content.names) named.add(text);
    }
    for (const group of cut)
      this.copier.replaced.set(
        group,
        altered(
          group,
          group.keys().flatMap((key): [PDFName, undefined][] => (named.has(plainName(key.asString().slice(1))) ? [] : [[key, undefined]])),
        ),
      );
  }

  /** The pictures that show comments and fields. */
  private looks(annotations: readonly PDFObject[]): PDFRawStream[] {
    const { source } = this.copier;
    const looks: PDFRawStream[] = [];
    for (const annotation of annotations)
      for (const state of source.dict(source.dict(annotation)?.get(AP))?.values() ?? []) {
        const found = source.get(state);
        for (const value of found instanceof PDFDict ? found.values() : [state]) {
          const look = source.get(value);
          if (look instanceof PDFRawStream) looks.push(look);
        }
      }
    return looks;
  }

  private listFor(list: PDFDict): PDFRef {
    const known = this.made.get(list);
    if (known) return known.ref;
    for (const key of GROUPS) this.copier.checkGroup(key, list.get(key));
    const dict = PDFDict.withContext(this.out);
    const ref = this.out.register(dict);
    this.made.set(list, { ref, dict });
    for (const [key, value] of list.entries())
      if (!GROUPS.has(key) && !dictOf(this.copier.source.get(value))) dict.set(key, this.copier.copy(value));
    const colors = this.copier.source.dict(list.get(COLORS));
    if (colors)
      this.add(
        list,
        COLORS,
        colors,
        [...this.entriesOf(colors)].filter(([key]) => DEFAULTS.has(key)).map(([, entry]) => entry),
      );
    return ref;
  }
  private entriesOf(group: PDFDict | undefined): Entries {
    if (!group) return NONE;
    let entries = this.entries.get(group);
    if (!entries) {
      entries = new Map(group.entries().map(([key, value]) => [plainName(key.asString().slice(1)), [key, value]]));
      this.entries.set(group, entries);
    }
    return entries;
  }
  private add(list: PDFDict, key: PDFName, group: PDFDict, entries: Iterable<[PDFName, PDFObject]>) {
    let target = this.groups.get(group);
    if (!target) {
      const dict = PDFDict.withContext(this.out);
      target = { ref: this.out.register(dict), dict };
      this.groups.set(group, target);
    }
    this.made.get(list)?.dict.set(key, target.ref);
    for (const [entry, value] of entries) {
      if (target.dict.has(entry)) continue;
      const copy = this.copier.copy(value);
      if (copy !== PDFNull) target.dict.set(entry, copy);
    }
  }

  /**
   * Adds to a list what the content of `first` names, and all content inside it. A picture inside may have a list of its
   * own. Some readers then look for what that one lacks in the lists of everything around it, entry by entry.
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
        // A color may build on another one, and the description of a picture may name its color.
        const colors = new Set(this.colorNames(next));
        for (const key of GROUPS) {
          const group = source.dict(list.get(key));
          const nearer = this.entriesOf(source.dict(own?.get(key)));
          const entries = this.entriesOf(group);
          const found: [PDFName, PDFObject][] = [];
          const wanted = matching(names, nearer, entries);
          source.spend(wanted.length);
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
          if (group) this.add(list, key, group, found);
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
      if (found instanceof PDFName) names.add(plainName(found.asString().slice(1)));
      // The base of a list of colors, or what an unusual color falls back to.
      if (found instanceof PDFArray && depth < 4) for (const item of found.asArray().slice(1, 4)) read(item, depth + 1);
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

  /** The names in the content of a page, picture, pattern or font. Undefined stands for all names. */
  private async namesOf(value: PDFObject, done: Set<PDFDict> | undefined, pace: Pace): Promise<(ReadonlySet<string> | undefined)[]> {
    const { source } = this.copier;
    const streams: PDFRawStream[] = [];
    let known = done;
    if (value instanceof PDFRawStream) {
      const kind = source.get(value.dict.get(SUBTYPE));
      if (kind !== name("Image") && kind !== name("PS")) streams.push(value);
      known = undefined;
    } else if (value instanceof PDFDict) {
      const contents = value.get(CONTENTS);
      const chars = source.dict(value.get(CHARS))?.values() ?? [];
      source.spend(chars.length);
      for (const part of source.get(contents) instanceof PDFArray ? source.array(contents) : [contents, ...chars]) {
        const stream = source.get(part);
        if (stream instanceof PDFRawStream) streams.push(stream);
      }
    }
    const all: (ReadonlySet<string> | undefined)[] = [];
    let end: string | undefined;
    for (const stream of streams) {
      const content = await source.content(stream, pace);
      if (!content) this.unread = true;
      // Some programs cut the content of a page in the middle of a name.
      else if (end !== undefined && content.start) all.push(new Set([plainName(end + content.start)]));
      end = content?.end;
      // Many pages may share a part.
      if (known?.has(stream.dict)) continue;
      known?.add(stream.dict);
      all.push(content?.names);
    }
    return all;
  }
}
