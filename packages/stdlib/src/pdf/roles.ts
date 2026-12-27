import { PDFArray, PDFDict, PDFName, PDFNumber, type PDFObject, PDFRawStream, PDFRef } from "@cantoo/pdf-lib";
import type { Pace } from "./source";

/**
 * What an object of a PDF is. Only the way that leads to it decides, and never what it looks like: a font can have the name
 * `SE`, a program can store data of the type `Page`, and a comment can have entries that only its program knows. The table
 * says which entries lead on from each part of the document, as the standard gives them. An object on such a way has a role,
 * also if something else names it as well. Everything else is data: it is copied as it is, and no key in it means anything.
 */

const name = (text: string) => PDFName.of(text);

/**
 * `role`: the entry leads to one object of that kind. `[role]`: it may also lead to an array of them. `list role` is a
 * dictionary whose keys are names that somebody chose. `names role` and `numbers role` are trees.
 */
export type Rows = Readonly<Record<string, Row>>;
type Row = {
  to?: Readonly<Record<string, string>>;
  /** Entries that lead back, or to another page. A page that is gone needs no notice there. */
  away?: readonly string[];
  /** Where all other entries lead. */
  each?: string;
  /** The object is a stream, or it can be one. All others are dictionaries. */
  stream?: "only" | "also";
};
export const ROWS: Rows = {
  catalog: {
    to: {
      Pages: "tree",
      Outlines: "outlines",
      Names: "names",
      OpenAction: "action",
      AA: "list action",
      AcroForm: "form",
      StructTreeRoot: "tags",
      Threads: "[thread]",
      DPartRoot: "mailing",
      AF: "[file]",
    },
    away: ["Pages", "StructTreeRoot"],
  },
  names: {
    to: {
      JavaScript: "names action",
      AP: "names xobject",
      Pages: "names page",
      Templates: "names page",
      EmbeddedFiles: "names file",
    },
  },
  tree: { to: { Kids: "[tree]", Resources: "resources" }, away: ["Parent"] },
  page: {
    to: {
      Annots: "[annotation]",
      Resources: "resources",
      AA: "list action",
      PresSteps: "step",
      B: "[bead]",
      DPart: "mailing",
      AF: "[file]",
      Thumb: "xobject",
    },
    away: ["Parent", "B", "DPart"],
  },
  /** A comment, a link, or a field of the form. One object can be a field and its place on the page. */
  annotation: {
    to: {
      A: "action",
      PA: "action",
      AA: "list action",
      AP: "appearance",
      MK: "look",
      Popup: "annotation",
      IRT: "annotation",
      Parent: "annotation",
      Kids: "[annotation]",
      FS: "file",
      AF: "[file]",
      DR: "resources",
      Movie: "movie",
      "3DD": "space",
      "3DV": "view",
      RichMediaContent: "media",
    },
    away: ["Parent", "P"],
  },
  form: { to: { Fields: "[annotation]", CO: "[annotation]", DR: "resources" } },
  outlines: { to: { First: "bookmark", Last: "bookmark" } },
  bookmark: {
    to: { First: "bookmark", Last: "bookmark", Next: "bookmark", Prev: "bookmark", A: "action" },
    away: ["Parent"],
  },
  action: {
    to: { Next: "[action]", F: "file", SD: "[tag]", Dp: "mailing", AN: "annotation", TA: "annotation", Annotation: "annotation" },
  },
  step: { to: { NA: "action", PA: "action", Next: "step", Prev: "step" } },
  tags: { to: { K: "[tag]", ParentTree: "numbers tag", IDTree: "names tag" }, away: ["ParentTree", "IDTree"] },
  /** Also what a tag names as its content: a part of a page (`MCR`) or an object (`OBJR`). */
  tag: { to: { K: "[tag]", Ref: "[tag]", AF: "[file]", Obj: "object" }, away: ["P", "Pg", "Ref"] },
  thread: { to: { F: "bead" } },
  bead: { to: { N: "bead", V: "bead", T: "thread" }, away: ["P"] },
  mailing: { to: { DPartRootNode: "mailing", DParts: "[mailing]", AF: "[file]" }, away: ["Parent"] },
  resources: {
    to: {
      XObject: "list xobject",
      Font: "list font",
      Pattern: "list pattern",
      ExtGState: "list state",
      Shading: "list shading",
      ColorSpace: "list color",
    },
  },
  appearance: { to: { N: "drawing", R: "drawing", D: "drawing" } },
  look: { to: { I: "xobject", RI: "xobject", IX: "xobject" } },
  xobject: {
    to: {
      Resources: "resources",
      SMask: "xobject",
      Mask: "xobject",
      Alternates: "[alternate]",
      Ref: "elsewhere",
      OPI: "list elsewhere",
      AF: "[file]",
    },
    stream: "only",
  },
  color: { stream: "also" },
  alternate: { to: { Image: "xobject" } },
  /** A picture that stands for a page of another file. */
  elsewhere: { to: { F: "file" } },
  font: { to: { Resources: "resources" } },
  pattern: { to: { Resources: "resources", ExtGState: "state" }, stream: "also" },
  shading: { stream: "also" },
  state: { to: { SMask: "mask", Font: "[font]" } },
  mask: { to: { G: "xobject" } },
  movie: { to: { F: "file" } },
  space: { to: { "3DD": "space", VA: "[view]", DV: "view" }, stream: "also" },
  view: { to: { O: "xobject" } },
  media: { to: { Views: "[view]", Assets: "names file" } },
  file: { to: { Thumb: "xobject" } },
};

export type Way = { role: string; many: boolean };
const wayOf = (text: string): Way => (text.startsWith("[") ? { role: text.slice(1, -1), many: true } : { role: text, many: false });
type Role = { to: ReadonlyMap<PDFName, Way>; away: ReadonlySet<PDFName>; each?: Way; stream?: Row["stream"] };
/** The roles of one table. `list role` and the trees need no row in it. */
export const readerOf = (rows: Rows) => {
  const known = new Map<string, Role>();
  return (role: string): Role => {
    const made = known.get(role);
    if (made) return made;
    const [kind, of = ""] = role.split(" ");
    const kids = [name("Kids"), { role, many: true }] as const;
    const items = { role: of, many: true };
    const row = rows[role];
    const next: Role =
      kind === "list" && of
        ? { to: new Map(), away: new Set(), each: wayOf(of) }
        : (kind === "names" || kind === "numbers") && of
          ? { to: new Map([kids, [name(kind === "names" ? "Names" : "Nums"), items]]), away: new Set() }
          : {
              to: new Map(Object.entries(row?.to ?? {}).map(([key, text]) => [name(key), wayOf(text)])),
              away: new Set(row?.away?.map(name)),
              each: row?.each === undefined ? undefined : wayOf(row.each),
              stream: row?.stream,
            };
    known.set(role, next);
    return next;
  };
};
const WAYS = readerOf(ROWS);
const NONE: readonly string[] = [];
const single = new Map<string, readonly string[]>();
const only = (role: string) => {
  const list = single.get(role) ?? [role];
  single.set(role, list);
  return list;
};

const [TYPE, KIDS, PARENT, S] = [name("Type"), name("Kids"), name("Parent"), name("S")];
const [PAGE, PAGES, TAG] = [name("Page"), name("Pages"), name("StructElem")];
const [BOX, CONTENTS, RESOURCES, ANNOTS] = [name("MediaBox"), name("Contents"), name("Resources"), name("Annots")];

/** The parts that make up the document around the content of its pages, with their role and the entry that each of them has. */
const PARTS = new Map(
  Object.entries({
    Catalog: ["catalog", "Pages"],
    Pages: ["tree", "Kids"],
    Page: ["page", "Parent"],
    Outlines: ["outlines", "First"],
    StructTreeRoot: ["tags", "K"],
    StructElem: ["tag", "P"],
    DPart: ["mailing", "Parent"],
    DPartRoot: ["mailing", "DPartRootNode"],
    Thread: ["thread", "F"],
    Bead: ["bead", "N"],
  }).map(([kind, [role, key]]) => [name(kind), { role: role!, key: name(key!) }]),
);
/** What a copy may never bring along, wherever it stands. */
export const FRAME: ReadonlySet<PDFName> = new Set(["Catalog", "Pages", "Page", "Outlines", "StructTreeRoot"].map(name));
type Get = (value: PDFObject | undefined) => PDFObject | undefined;
const isContent = (value: PDFObject | undefined, get: Get) =>
  value instanceof PDFRawStream || (value instanceof PDFArray && value.size() > 0 && get(value.get(0)) instanceof PDFRawStream);
const isBox = (value: PDFObject | undefined, get: Get) =>
  value instanceof PDFArray && value.size() === 4 && value.asArray().every((item) => get(item) instanceof PDFNumber);

/**
 * The kind of a part that no way leads to, such as a page that a program took out but left in the file. The `Type` alone does
 * not make one, because private data can have the same: a part also leads to its neighbors, or a page has something to show.
 * A neighbor may be gone from the file.
 */
export const partOf = (dict: PDFDict, get: Get): PDFName | undefined => {
  const type = get(dict.get(TYPE));
  const above = dict.get(PARENT);
  if (!type) {
    // A page does not always say what it is.
    if (!(above || dict.has(BOX)) || dict.has(KIDS) || dict.has(name("Subtype"))) return undefined;
    const level = above instanceof PDFRef ? get(above) : undefined;
    const listed = level instanceof PDFDict && get(level.get(TYPE)) === PAGES && [CONTENTS, RESOURCES, BOX].some((key) => dict.has(key));
    return listed || (isBox(get(dict.get(BOX)), get) && isContent(get(dict.get(CONTENTS)), get)) ? PAGE : undefined;
  }
  const part = type instanceof PDFName ? PARTS.get(type) : undefined;
  if (!part || !(type instanceof PDFName)) return undefined;
  const next = dict.get(part.key);
  const found = get(next);
  if (type !== PAGE) {
    // Many parts can share a long list, and `get` counts each look.
    if (found instanceof PDFArray) return found.asArray().some((item) => item instanceof PDFRef || (get(item), false)) ? type : undefined;
    return next instanceof PDFRef && (!found || found instanceof PDFDict) ? type : undefined;
  }
  const inTree = next instanceof PDFRef && (!found || (found instanceof PDFDict && found.has(KIDS)));
  const shows =
    isBox(get(dict.get(BOX)), get) ||
    isContent(get(dict.get(CONTENTS)), get) ||
    get(dict.get(RESOURCES)) instanceof PDFDict ||
    get(dict.get(ANNOTS)) instanceof PDFArray;
  return inTree || shows ? PAGE : undefined;
};
/** Something that may be a part once the ways are known. Private data and comments can look like one. */
type Candidate = { ref?: PDFRef; dict: PDFDict; type?: PDFName; look?: PDFName };

/** The roles of all objects in one file. */
export class Roles {
  private readonly roles = new Map<PDFDict, readonly string[]>();
  /** Arrays that a way of the same kind led to before. Thousands of places can share a long one. */
  private readonly lists = new Map<string, Set<PDFArray>>();
  private readonly candidates: Candidate[] = [];
  /** All parts of the frame of the document, also those of an older state of the file. */
  readonly parts = new Map<PDFDict, PDFName>();
  readonly frame = new Map<PDFRef, PDFName>();
  /** Parts that no way leads to. */
  readonly past = new Set<PDFRef>();

  constructor(
    private readonly get: Get,
    private readonly roleOf = WAYS,
  ) {}

  /** Everything that has a role. */
  all(): Iterable<[PDFDict, readonly string[]]> {
    return this.roles;
  }
  of(dict: PDFDict): readonly string[] {
    return this.roles.get(dict) ?? NONE;
  }
  has(dict: PDFDict, ...roles: readonly string[]) {
    return this.of(dict).some((role) => roles.includes(role));
  }
  /** The entry leads to an object with this role. */
  leads(dict: PDFDict, key: PDFName, role: string) {
    return this.of(dict).some((own) => {
      const { to, each } = this.roleOf(own);
      return (to.get(key) ?? each)?.role === role;
    });
  }
  leadsOn(dict: PDFDict, key: PDFName) {
    return this.of(dict).some((own) => this.roleOf(own).to.has(key));
  }
  /** The entry leads to `found`, which has the role that this way gives. */
  reaches(dict: PDFDict, key: PDFName, found: PDFDict | PDFRawStream) {
    return this.of(dict).some((own) => {
      const { to, each } = this.roleOf(own);
      const way = to.get(key) ?? each;
      const role = way && this.fitting(way.role, found);
      return role !== undefined && this.has(found instanceof PDFRawStream ? found.dict : found, role);
    });
  }
  /** The entry leads back, or to another page. */
  leadsAway(dict: PDFDict, key: PDFName) {
    return this.of(dict).some((own) => this.roleOf(own).away.has(key));
  }
  give(dict: PDFDict, role: string) {
    const roles = this.of(dict);
    if (roles.includes(role)) return false;
    this.roles.set(dict, roles.length === 0 ? only(role) : [...roles, role]);
    return true;
  }
  /** Notes what may be a part of the document. `ref` is set if the dictionary is an object of its own. */
  look(dict: PDFDict, ref?: PDFRef) {
    const found = this.get(dict.get(TYPE));
    const type = found instanceof PDFName ? found : undefined;
    const look = partOf(dict, this.get);
    if (look || (type ? PARTS.has(type) : !found && (dict.has(S) || dict.has(KIDS)))) this.candidates.push({ ref, dict, type, look });
  }
  /** Goes all ways from the catalog, and then from the parts that no way leads to. */
  async find(catalog: PDFDict, pace: Pace) {
    await this.walk([[catalog, wayOf("catalog")]], pace);
    const old: [PDFObject, Way][] = [];
    for (const { ref, dict, type, look } of this.candidates) {
      if (pace.due) await pace.pause();
      const roles = this.of(dict);
      // Many programs do not write the type of a tag.
      const placed = type ? roles.includes(PARTS.get(type)?.role ?? "") : roles.includes("tag") || roles.includes("tree");
      const kind = look ?? (placed ? (type ?? (roles.includes("tag") ? TAG : PAGES)) : undefined);
      // In a damaged file, a page can stand where a comment belongs. Other parts can only look like one by chance.
      if (!kind || (!FRAME.has(kind) && roles.some((role) => ["annotation", "action", "file"].includes(role)))) continue;
      this.parts.set(dict, kind);
      if (ref) this.frame.set(ref, kind);
      if (roles.length > 0) continue;
      if (ref) this.past.add(ref);
      old.push([dict, wayOf(PARTS.get(kind)!.role)]);
    }
    await this.walk(old, pace);
  }
  /** Goes on from these objects and gives a role to everything on the way. */
  async walk(open: [PDFObject, Way][], pace: Pace) {
    for (let next = open.pop(); next; next = open.pop()) {
      if (pace.due) await pace.pause();
      const [value, way] = next;
      const found = this.get(value);
      const add = (part: PDFObject | undefined, to: Way) => {
        if (part instanceof PDFRef || part instanceof PDFDict || part instanceof PDFArray || part instanceof PDFRawStream)
          open.push([part, to]);
      };
      if (found instanceof PDFArray) {
        const seen = this.lists.get(way.role) ?? new Set();
        this.lists.set(way.role, seen);
        if (!way.many || seen.has(found)) continue;
        seen.add(found);
        for (const item of found.asArray()) add(item, way);
        continue;
      }
      const dict = found instanceof PDFRawStream ? found.dict : found;
      const role = dict instanceof PDFDict && this.fitting(way.role, found);
      if (!role || !this.give(dict, role)) continue;
      const { to, each } = this.roleOf(role);
      if (each) for (const part of dict.values()) add(part, each);
      for (const [key, on] of to) add(dict.get(key), on);
    }
  }
  /** Some entries can lead to two kinds of objects, and a stream is never a comment. */
  private fitting(role: string, found: PDFObject | undefined): string | undefined {
    const stream = found instanceof PDFRawStream;
    if (role === "drawing") return stream ? "xobject" : "list xobject";
    if (role === "object") return stream ? "xobject" : "annotation";
    const kind = this.roleOf(role).stream;
    if (stream) return kind ? role : undefined;
    if (kind === "only") return undefined;
    if (role !== "tree" || !(found instanceof PDFDict)) return role;
    return this.get(found.get(KIDS)) instanceof PDFArray && this.get(found.get(TYPE)) !== PAGE ? "tree" : "page";
  }
}
