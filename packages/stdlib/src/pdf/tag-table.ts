import { PDFArray, PDFDict, PDFName, PDFNumber, type PDFObject, PDFRawStream, PDFRef } from "@cantoo/pdf-lib";
import { streamsOf } from "./files";
import { push } from "./parts";
import type { Roles } from "./roles";
import { isText, name, type Source } from "./source";

/**
 * All that the tags of a document may be made of when some of its pages are left out: each entry of ISO 32000-2, and what kind of value
 * it has. A file that keeps to this table keeps its tags. If anything in the tree is not in the table or has another kind, nobody
 * can tell to which page it belongs, so the whole tree goes and one notice says so. Nothing in between has to be guessed.
 *
 * What an entry looks like does not say what it is. So everything that the tags bring along must be their own: `owned` has the
 * objects of it, and nothing outside of the tags may lead to one of them. A page, a comment, a picture or the owner of a drawing must be in
 * the result without the tags, and an attached file must have no other role in the document.
 */
type Kind =
  | "number"
  | "name"
  /** Something that a person reads or hears. */
  | "text"
  /** A name for another tag or for this one, or the code of a language. Nobody reads it. */
  | "code"
  | "codes"
  /** A page of the file, or one that it had before. No other object will do, whatever it says about itself. */
  | "page"
  /** Tags of this tree. */
  | "tag"
  | "tags"
  /** Content and tags below this one. The code that goes down the tree looks at each of them. */
  | "kids"
  | "attributes"
  /** Names of shared attributes, with or without their changes. */
  | "classes"
  | "files"
  | "namespace"
  | "namespaces"
  /** The drawing that has the content, and what the drawing belongs to. */
  | "drawing"
  | "owner"
  /** A comment, a link, a field or a picture. */
  | "object"
  /** Names that stand for other names. */
  | "names"
  | "names or namespaces"
  | "attributes by name"
  | "properties"
  /** Numbers, names and texts, alone or in a list. Nothing leads on from here. */
  | "plain"
  /** What Acrobat writes for itself, such as a font or the title of a file that became a part of this one. If it leads on, it goes, and a notice names it. */
  | "plain or dropped"
  /** Lists by number or by name. `tags.ts` looks at each pair. */
  | "pairs";
type Row = Readonly<Record<string, Kind>>;
const ROOT: Row = {
  ...{ Type: "name", K: "kids", IDTree: "pairs", ParentTree: "pairs", ParentTreeNextKey: "number", RoleMap: "names" },
  ...{ ClassMap: "attributes by name", Namespaces: "namespaces", PronunciationLexicon: "files", AF: "files" },
};
const TAG: Row = {
  ...{ Type: "name", S: "name", P: "tag", ID: "code", Ref: "tags", Pg: "page", K: "kids", A: "attributes", C: "classes", R: "number" },
  ...{ T: "text", Lang: "code", Alt: "text", E: "text", ActualText: "text", AF: "files", NS: "namespace" },
  ...{ PhoneticAlphabet: "name", Phoneme: "text", Info: "plain or dropped", Metadata: "plain or dropped" },
  ADBE_FT: "plain or dropped",
};
/** A part of the content of a page. */
const CONTENT: Row = { Type: "name", Pg: "page", Stm: "drawing", StmOwn: "owner", MCID: "number" };
/** Something on a page that is no content, such as a link. */
const OBJECT: Row = { Type: "name", Pg: "page", Obj: "object" };
const NAMESPACE: Row = { Type: "name", NS: "text", Schema: "files", RoleMapNS: "names or namespaces" };
/** The owner of attributes decides which entries it has, so any other one may stand here if nothing leads on from it. */
const ATTRIBUTES: Row = { O: "name", NS: "namespace", Headers: "codes", ContinuedFrom: "code", "font-family": "plain or dropped" };
const PROPERTY: Row = { N: "text", V: "plain", F: "text", H: "plain" };

/** Something in the tree is not in the table. Nothing outside of `tags.ts` sees this error. */
export class Unproven extends Error {}

/** Compares a tree of tags with the table. `tags.ts` goes down the tree and asks here about everything that it finds. */
export class TagTable {
  /** Tags that others name. All of them must be in the tree. */
  readonly named: PDFDict[] = [];
  /** Entries that the result does not have. */
  readonly dropped = new Map<PDFDict, PDFName[]>();
  /** Attributes with what they say: a text for people. Many tags can share them. */
  private readonly attributes = new Map<PDFDict, boolean>();
  private readonly namespaces = new Set<PDFDict>();
  /** Objects that only the tags bring along. */
  readonly owned = new Set<PDFRef>();
  private readonly classes = new Map<PDFName, boolean>();
  constructor(
    private readonly source: Source,
    private readonly roles: Roles,
    private readonly isPage: (value: PDFObject) => boolean,
    root: PDFDict,
  ) {
    this.row(root, ROOT, "StructTreeRoot");
    for (const [key, value] of source.entries(source.dict(root.get(name("ClassMap")))))
      this.classes.set(
        key,
        this.items(value).some((item) => this.attributesHaveText(item)),
      );
  }
  tag = (dict: PDFDict) => this.row(dict, TAG, "StructElem");
  content = (dict: PDFDict) => this.row(dict, CONTENT, "MCR");
  object = (dict: PDFDict) => this.row(dict, OBJECT, "OBJR");

  /** The value of an entry, or what stands in its list. */
  private items(value: PDFObject | undefined): readonly PDFObject[] {
    const found = this.source.get(value);
    if (!(found instanceof PDFArray)) return found ? [value!] : [];
    this.own(value);
    return this.source.array(found);
  }
  /** The object comes along with the tags. A number or a name says nothing about a page. */
  own(value: PDFObject | undefined) {
    if (!(value instanceof PDFRef)) return;
    const found = this.source.get(value);
    if (found !== undefined && !(found instanceof PDFNumber || found instanceof PDFName)) this.owned.add(value);
  }
  /** The description of a file, and nothing else that has a name of a file in it. */
  private isFile(value: PDFObject) {
    const { source } = this;
    const file = source.dict(value);
    if (!file || this.roles.of(file).some((role) => role !== "file")) return false;
    if (source.hasFile(file) && streamsOf(source, file).length > 0) return true;
    this.own(value);
    return ["F", "UF"].some((key) => isText(source.get(file.get(name(key)))));
  }
  /** Looks at all entries. True if one of them has a text for people. */
  private row(dict: PDFDict, row: Row, what: string, rest?: Kind): boolean {
    let says = false;
    for (const [key, value] of this.source.entries(dict)) {
      if (this.source.get(value) === undefined) continue;
      const text = this.source.nameOf(key);
      const kind = Object.hasOwn(row, text) ? row[text]! : rest;
      if (!kind) throw new Unproven(`${what}.${text} is not in the table`);
      const fits = this.fits(kind, value) ?? (kind === "plain or dropped" ? false : undefined);
      if (kind === "plain or dropped" && this.plain(value) === undefined) push(this.dropped, dict, key);
      if (fits === undefined) throw new Unproven(`${what}.${text} is no ${kind}`);
      says ||= fits;
    }
    return says;
  }
  /** Undefined if the value is of another kind, and true if it has a text for people. */
  private fits(kind: Kind, value: PDFObject): boolean | undefined {
    const { source } = this;
    const found = source.get(value)!;
    const each = (values: readonly PDFObject[], one: (value: PDFObject, found: PDFObject) => boolean | undefined) => {
      let says = false;
      for (const item of values) {
        const inside = source.get(item);
        const fits = inside === undefined ? false : one(item, inside);
        if (fits === undefined) return undefined;
        says ||= fits;
      }
      return says;
    };
    const isA = (right: boolean) => (right ? false : undefined);
    const values = (dict: PDFObject) => (dict instanceof PDFDict ? source.entries(dict).map(([, item]) => item) : undefined);
    switch (kind) {
      case "number":
        return isA(found instanceof PDFNumber);
      case "name":
        return isA(found instanceof PDFName);
      case "text":
        this.own(value);
        return isText(found) || undefined;
      case "code":
        this.own(value);
        return isA(isText(found));
      case "codes":
        return each(this.items(value), (item, text) => {
          this.own(item);
          return isA(isText(text));
        });
      case "page":
        return isA(this.isPage(value));
      case "tag":
      case "tags":
        return each(kind === "tag" ? [value] : this.items(value), (_, tag) => {
          if (tag instanceof PDFDict) this.named.push(tag);
          return isA(tag instanceof PDFDict);
        });
      case "kids":
      case "pairs":
        return isA(kind === "kids" || found instanceof PDFDict);
      case "attributes":
        return each(this.items(value), (item, one) => (one instanceof PDFNumber ? false : this.attributesHaveText(item)));
      case "attributes by name": {
        this.own(value);
        const all = values(found);
        return all && each(all, (item) => this.fits("attributes", item));
      }
      case "classes":
        return each(this.items(value), (_, one) =>
          one instanceof PDFName ? (this.classes.get(one) ?? false) : isA(one instanceof PDFNumber),
        );
      case "files":
        return each(this.items(value), (file) => isA(this.isFile(file)));
      case "namespace":
      case "namespaces":
        return each(kind === "namespace" ? [value] : this.items(value), (item, space) => {
          if (!(space instanceof PDFDict)) return undefined;
          this.own(item);
          if (!this.namespaces.has(space)) {
            this.namespaces.add(space);
            this.row(space, NAMESPACE, "Namespace");
          }
          return false;
        });
      case "drawing":
        return isA(found instanceof PDFRawStream);
      case "owner":
        return isA(value instanceof PDFRef && (found instanceof PDFRawStream || found instanceof PDFDict));
      case "object":
        return isA(value instanceof PDFRef && (found instanceof PDFRawStream || found instanceof PDFDict) && this.isShowable(found));
      case "names":
      case "names or namespaces": {
        this.own(value);
        const all = values(found);
        return (
          all &&
          each(all, (item, one) => {
            if (one instanceof PDFName) return false;
            if (kind === "names" || !(one instanceof PDFArray) || one.size() !== 2) return undefined;
            this.own(item);
            const [other, space] = source.array(one);
            return source.get(other) instanceof PDFName && source.get(space) ? this.fits("namespace", space!) : undefined;
          })
        );
      }
      case "properties":
        return each(this.items(value), (item, one) => {
          this.own(item);
          return one instanceof PDFDict ? this.row(one, PROPERTY, "Property") : undefined;
        });
      case "plain":
      case "plain or dropped":
        return this.plain(value);
    }
  }
  private isShowable(found: PDFDict | PDFRawStream) {
    const dict = found instanceof PDFRawStream ? found.dict : found;
    return this.source.get(dict.get(name("Subtype"))) instanceof PDFName;
  }
  private plain(value: PDFObject, depth = 0): boolean | undefined {
    const found = this.source.get(value);
    if (found instanceof PDFDict || found instanceof PDFRawStream) return undefined;
    this.own(value);
    if (!(found instanceof PDFArray)) return isText(found);
    if (depth > 3) return undefined;
    let says = false;
    for (const item of this.items(found)) {
      const inside = this.plain(item, depth + 1);
      if (inside === undefined) return undefined;
      says ||= inside;
    }
    return says;
  }
  private attributesHaveText(value: PDFObject): boolean {
    const dict = this.source.get(value);
    this.own(value);
    if (dict === undefined || dict instanceof PDFNumber) return false;
    if (!(dict instanceof PDFDict)) throw new Unproven("attributes are no dictionary");
    const known = this.attributes.get(dict);
    if (known !== undefined) return known;
    const isList = this.source.get(dict.get(name("O"))) === name("UserProperties");
    const says = this.row(dict, isList ? { ...ATTRIBUTES, P: "properties" } : ATTRIBUTES, "Attributes", "plain");
    this.attributes.set(dict, says);
    return says;
  }
}
