import { PDFArray, type PDFContext, PDFDict, PDFName, PDFNull, PDFNumber, type PDFObject, PDFRawStream, PDFRef } from "@cantoo/pdf-lib";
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
  lostLinks = 0;
  private readonly copies = new Map<PDFRef, PDFRef>();
  private readonly queue: PDFRef[] = [];
  private places: Map<string, PDFObject> | undefined;

  constructor(
    readonly source: Source,
    private readonly out: PDFContext,
    private readonly all: readonly SourcePage[],
    kept: ReadonlyMap<PDFRef, PDFRef>,
  ) {
    for (const [from, to] of kept) this.copies.set(from, to);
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
    const source = this.replaced.get(original) ?? original;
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
  /** The target of a link as the result needs it, or undefined when its page is not in the result. */
  place(value: PDFObject): PDFObject | undefined {
    let found = this.source.get(value);
    const named = isText(found) || found instanceof PDFName;
    if (isText(found) || found instanceof PDFName) found = this.source.get(this.named().get(found.decodeText()));
    if (found instanceof PDFDict) found = this.source.get(found.get(D));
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
  /** An action that only jumps to a page that is not in the result. */
  isLostJump(value: PDFObject): boolean {
    const action = this.source.get(value);
    if (!(action instanceof PDFDict) || this.source.get(action.get(S)) !== name("GoTo")) return false;
    const target = action.get(D);
    return target !== undefined && this.place(target) === undefined;
  }
}
