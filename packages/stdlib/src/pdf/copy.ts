import {
  PDFArray,
  type PDFContext,
  PDFDict,
  PDFHexString,
  PDFName,
  PDFNull,
  PDFNumber,
  type PDFObject,
  PDFRawStream,
  PDFRef,
  type PDFString,
} from "@cantoo/pdf-lib";
import { isText, name, type Pace, type Source, type SourcePage } from "./source";

const DEST = name("Dest");
const D = name("D");
const S = name("S");
const SD = name("SD");
const SE = name("SE");
const KIDS = name("Kids");
const TYPE = name("Type");
const PAGES = name("Pages");
const STRUCT_PARENT = name("StructParent");
const STRUCT_PARENTS = name("StructParents");
const FIELDS = name("Fields");
const T = name("T");
const N = name("N");
const P = name("P");

/** The same dictionary with other values. `undefined` takes a value away. */
export const altered = (source: PDFDict, changes: readonly [PDFName, PDFObject | undefined][]) => {
  const out = PDFDict.fromMapWithContext(new Map(source.entries()), source.context);
  for (const [key, value] of changes)
    if (value) out.set(key, value);
    else out.delete(key);
  return out;
};
/** A field name up to its first dot. Programs see `a.b` as one name, whether one field or two levels hold it. */
export const headOf = (field: string) => field.split(".", 1)[0]!;

/**
 * Copies what the result needs from one file. Only objects that something in the result refers to are copied, so nothing
 * of a page that was left out stays hidden in the result. The source is never changed: `replaced` holds other versions
 * of its objects for this one result.
 */
export class Copier {
  readonly replaced = new Map<PDFDict, PDFDict>();
  /** Objects that must not reach the result, because they belong to a page that is not in it. */
  readonly removed = new Set<PDFRef>();
  /** What lies on the pages of the result, and the levels above the fields there. */
  shown: ReadonlySet<PDFObject> = new Set();
  /** Tags of this file are not taken over, so no object may point into them. */
  dropTags = false;
  /** Names of places are resolved, because another file may use the same names. */
  resolveNames = false;
  /** The result holds pages of other files as well. */
  shared = false;
  /** The threads of articles are not taken over, so nothing may jump to one. */
  dropThreads = false;
  /** All annotations of all pages. */
  annotations: readonly PDFObject[] = [];
  /** Attached files of the document with their keys in the result. */
  files: readonly { key: PDFString | PDFHexString; value: PDFObject }[] = [];
  /** New keys of attached files and new first parts of field names. Actions name both by text. */
  fileKeys: ReadonlyMap<string, string> = new Map();
  fieldNames: ReadonlyMap<string, string> = new Map();
  lostLinks = 0;
  private readonly copies = new Map<PDFRef, PDFRef>();
  private readonly queue: PDFRef[] = [];
  private places: Map<string, PDFObject> | undefined;

  constructor(
    readonly source: Source,
    private readonly out: PDFContext,
    private readonly all: readonly SourcePage[],
    /** The pages of the result with their positions in it. */
    private readonly kept: ReadonlyMap<PDFRef, number>,
    refs: readonly PDFRef[],
  ) {
    for (const [page, position] of kept) this.copies.set(page, refs[position]!);
    for (const page of all) if (!kept.has(page.ref)) this.removed.add(page.ref);
  }

  /** Copies everything that was referred to so far. */
  async drain(pace: Pace) {
    for (let ref = this.queue.pop(); ref; ref = this.queue.pop()) {
      const value = this.source.get(ref);
      if (value) this.out.assign(this.copies.get(ref)!, this.copy(value));
      if (pace.due) await pace.pause();
    }
  }

  copy(value: PDFObject): PDFObject {
    if (value instanceof PDFRef) return this.reference(value);
    if (value instanceof PDFDict) return this.dictionary(value);
    if (value instanceof PDFRawStream) return PDFRawStream.of(this.dictionary(value.dict), value.contents);
    if (value instanceof PDFArray) return this.list(value.asArray());
    return value;
  }
  list(values: readonly PDFObject[], withoutGaps = false): PDFArray {
    const out = PDFArray.withContext(this.out);
    for (const value of values) {
      const copy = this.copy(value);
      if (!withoutGaps || copy !== PDFNull) out.push(copy);
    }
    return out;
  }
  dictionary(original: PDFDict, skip?: ReadonlySet<PDFName>): PDFDict {
    const source = this.renamed(this.replaced.get(original) ?? original);
    const out = PDFDict.withContext(this.out);
    const goTo = this.source.get(source.get(S)) === name("GoTo");
    for (const [key, value] of source.entries()) {
      if (skip?.has(key)) continue;
      if (this.dropTags && (key === STRUCT_PARENT || key === STRUCT_PARENTS || key === SE || (goTo && key === SD))) continue;
      let current = value;
      if (key === DEST || (goTo && key === D)) {
        const place = this.place(value);
        if (!place) {
          this.lostLinks++;
          continue;
        }
        current = place;
      } else if (this.isLostJump(value)) {
        this.lostLinks++;
        continue;
      }
      const list = key === KIDS ? this.source.get(current) : undefined;
      const copy = list instanceof PDFArray ? this.list(list.asArray(), true) : this.copy(current);
      if (copy !== PDFNull) out.set(key, copy);
    }
    return out;
  }
  private reference(ref: PDFRef): PDFObject {
    if (this.removed.has(ref)) return PDFNull;
    const known = this.copies.get(ref);
    if (known) return known;
    const target = this.source.get(ref);
    if (!target || (target instanceof PDFDict && this.source.get(target.get(TYPE)) === PAGES)) return PDFNull;
    const copy = this.out.nextRef();
    this.copies.set(ref, copy);
    this.queue.push(ref);
    return copy;
  }

  /** Named places of the file, from both the old and the new kind of list. */
  named(): Map<string, PDFObject> {
    if (!this.places) {
      this.places = new Map();
      const { source } = this;
      for (const [key, value] of source.dict(source.catalog.get(name("Dests")))?.entries() ?? []) this.places.set(key.decodeText(), value);
      const names = source.dict(source.catalog.get(name("Names")));
      for (const [key, value] of source.tree(names?.get(name("Dests")), "Names")) if (isText(key)) this.places.set(key.decodeText(), value);
    }
    return this.places;
  }
  private resolve(value: PDFObject) {
    let found = this.source.get(value);
    const named = isText(found) || found instanceof PDFName;
    if (isText(found) || found instanceof PDFName) found = this.source.get(this.named().get(found.decodeText()));
    if (found instanceof PDFDict) found = this.source.get(found.get(D));
    return { found, named };
  }
  /** The target of a link as the result needs it, or undefined when its page is not in the result. */
  place(value: PDFObject): PDFObject | undefined {
    const { found, named } = this.resolve(value);
    // A name that this file does not know must not find the place of the same name in another file.
    if (!(found instanceof PDFArray) || found.size() === 0) return named && this.shared ? PDFNull : value;
    let page = found.get(0);
    if (page instanceof PDFNumber) page = this.all[page.asNumber()]?.ref ?? page;
    if (page instanceof PDFRef && this.removed.has(page)) return undefined;
    if (page === found.get(0) && !(named && this.resolveNames)) return value;
    if (named && !this.resolveNames) return value;
    const direct = PDFArray.withContext(this.out);
    for (const [index, item] of found.asArray().entries()) direct.push(index === 0 ? page : item);
    return direct;
  }
  /** Actions with the names that fields and attached files have in the result. */
  private renamed(source: PDFDict): PDFDict {
    const kind = this.source.get(source.get(S));
    if (this.isLostJump(source) && kind !== name("GoTo")) {
      // Reached only in a list of actions. A single one is left out where something names it.
      this.lostLinks++;
      return altered(source, [
        [T, undefined],
        [D, undefined],
      ]);
    }
    if (kind === name("GoToE")) return altered(source, [[T, this.attachment(source)]]);
    const key = kind === name("Hide") ? T : kind === name("ResetForm") || kind === name("SubmitForm") ? FIELDS : undefined;
    const value = key && source.get(key);
    return key && value && this.fieldNames.size > 0 ? altered(source, [[key, this.fields(value)]]) : source;
  }
  private fields(value: PDFObject): PDFObject {
    const found = this.source.get(value);
    if (found instanceof PDFArray) {
      const list = PDFArray.withContext(this.out);
      for (const item of found.asArray()) list.push(this.fields(item));
      return list;
    }
    if (!isText(found)) return value;
    const field = found.decodeText();
    const head = this.fieldNames.get(headOf(field));
    return head === undefined ? value : PDFHexString.fromText(head + field.slice(headOf(field).length));
  }
  /** How a jump into an attached file finds that file in the result, or undefined when it does not find it. */
  private attachment(action: PDFDict): PDFObject | undefined {
    const value = action.get(T);
    const target = this.source.dict(value);
    if (action.has(name("F")) || !target || this.source.get(target.get(name("R"))) !== name("C")) return value ?? PDFNull;
    const key = this.source.text(target.get(N));
    if (key !== undefined) {
      const next = this.fileKeys.get(key);
      if (next === undefined) return this.shared ? undefined : value;
      return next === key ? value : altered(target, [[N, PDFHexString.fromText(next)]]);
    }
    // The file lies on a page, which the action names by its position or by a named place.
    const place = this.source.get(target.get(P));
    if (!place) return value;
    const { found } = this.resolve(place);
    const first = found instanceof PDFArray ? found.get(0) : found;
    const page = first instanceof PDFNumber ? this.all[first.asNumber()]?.ref : first;
    const position = page instanceof PDFRef ? this.kept.get(page) : undefined;
    return position === undefined ? undefined : altered(target, [[P, PDFNumber.of(position)]]);
  }
  /** An action that only jumps to something that is not in the result. */
  isLostJump(value: PDFObject): boolean {
    const action = this.source.get(value);
    if (!(action instanceof PDFDict)) return false;
    const kind = this.source.get(action.get(S));
    if (kind === name("GoToE")) return this.attachment(action) === undefined;
    if (kind === name("Thread")) return this.dropThreads && !action.has(name("F"));
    if (kind !== name("GoTo")) return false;
    const target = action.get(D);
    return target !== undefined && this.place(target) === undefined;
  }
}
