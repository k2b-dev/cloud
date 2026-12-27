import { PDFArray, PDFDict, type PDFName, type PDFObject, PDFRawStream, PDFRef } from "@cantoo/pdf-lib";
import { ROWS, Roles, type Rows, readerOf } from "./roles";
import { name, type Pace, perSource, type Source } from "./source";

/**
 * Every entry of ISO 32000-2 that leads to another dictionary or stream, for all kinds of objects that a page can bring along,
 * and what pdfTeX and Acrobat add to pictures and forms.
 * `roles.ts` has the part of it that the document itself is made of. When only some objects of a file may go into a result,
 * nothing else is followed. So an entry that is missing here costs a notice and never brings along what nobody looked at.
 */
const MORE: Rows = {
  catalog: {
    to: {
      ...{ ViewerPreferences: "data", MarkInfo: "data", URI: "data", Legal: "data", Extensions: "list [data]", Dests: "list place" },
      ...{ Requirements: "[requirement]", OutputIntents: "[intent]", Metadata: "stream", Collection: "collection", OCProperties: "layers" },
    },
  },
  names: { to: { Dests: "names place" } },
  requirement: { to: { RH: "[data]" } },
  page: {
    to: {
      ...{ Contents: "[stream]", Group: "group", Metadata: "stream", BoxColorInfo: "list data", Trans: "data", VP: "[viewport]" },
      OutputIntents: "[intent]",
    },
  },
  annotation: {
    to: {
      ...{ Dest: "place", BS: "data", BE: "data", FixedPrint: "data", Lock: "data", ExData: "data", OC: "layer", Measure: "measure" },
      ...{ Sound: "stream", RC: "stream", RV: "stream", V: "[value]", DV: "[value]", SV: "seed", RichMediaSettings: "mediasettings" },
      ...{ RO: "xobject", Metadata: "stream", "3DA": "data", "3DU": "data" },
    },
  },
  /** The value of a field: a long text, or a signature. */
  value: { to: { Reference: "[sigref]", Prop_Build: "list data" }, stream: "also" },
  sigref: { to: { TransformParams: "data" }, away: ["Data"] },
  seed: { to: { Cert: "data", TimeStamp: "data", MDP: "data" } },
  look: { to: { IF: "data" } },
  bookmark: { to: { Dest: "place", SE: "tag" } },
  action: {
    to: {
      ...{ T: "[annotation]", Fields: "[annotation]", State: "[layer]", JS: "stream", R: "rendition", Sound: "stream", Trans: "data" },
      ...{ Win: "data", Mac: "data", Unix: "data", V: "view", TI: "mediainstance", CMD: "data", O: "data", B: "bead" },
    },
  },
  rendition: { to: { R: "[rendition]", C: "clip", P: "play", SP: "play", MH: "data", BE: "data" } },
  clip: { to: { D: "file", P: "data", MH: "data", BE: "data" } },
  play: { to: { MH: "data", BE: "data" } },
  resources: { to: { ColorSpace: "list [color]", Properties: "list layer", Encoding: "list encoding" } },
  /** A layer, a rule about several of them, or what a part of the content says about itself. */
  layer: { to: { OCGs: "[layer]", VE: "[layer]", Usage: "list data", Metadata: "stream" } },
  layers: { to: { OCGs: "[layer]", D: "layerview", Configs: "[layerview]" } },
  layerview: { to: { ON: "[layer]", OFF: "[layer]", Order: "[layer]", RBGroups: "[layer]", Locked: "[layer]", AS: "[layeruse]" } },
  layeruse: { to: { OCGs: "[layer]" } },
  xobject: {
    to: {
      Group: "group",
      ColorSpace: "[color]",
      OC: "layer",
      Metadata: "stream",
      Measure: "measure",
      PtData: "data",
      "PTEX.InfoDict": "data",
    },
    stream: "only",
  },
  group: { to: { CS: "[color]" } },
  parms: { to: { JBIG2Globals: "stream" } },
  /** The content of a page or of a letter, an attached file, a font, a profile and other bytes. */
  stream: { to: { Metadata: "stream", Resources: "resources", Params: "data" }, stream: "only" },
  font: {
    to: {
      ...{ FontDescriptor: "descriptor", DescendantFonts: "[font]", Encoding: "encoding", ToUnicode: "encoding", CharProcs: "list stream" },
      ...{ CIDSystemInfo: "data", CIDToGIDMap: "stream" },
    },
  },
  descriptor: {
    to: { FontFile: "stream", FontFile2: "stream", FontFile3: "stream", CIDSet: "stream", Style: "data", FD: "list descriptor" },
  },
  encoding: { to: { UseCMap: "encoding", CIDSystemInfo: "[data]" }, stream: "also" },
  pattern: { to: { Shading: "shading", Metadata: "stream" }, stream: "also" },
  shading: { to: { ColorSpace: "[color]", Function: "[function]" }, stream: "also" },
  function: { to: { Functions: "[function]" }, stream: "also" },
  state: {
    to: { BG: "[function]", BG2: "[function]", UCR: "[function]", UCR2: "[function]", TR: "[function]", TR2: "[function]", HT: "halftone" },
  },
  halftone: { to: { TransferFunction: "function" }, each: "halftone", stream: "also" },
  mask: { to: { TR: "function" } },
  /** A color space is a list, and this is what stands in it: a profile, a function, a table, or more about the colors. */
  color: {
    to: {
      ...{ Alternate: "[color]", ColorSpace: "[color]", Colorants: "list [color]", Process: "color", MixingHints: "color" },
      ...{ DotGain: "list function", Functions: "[function]", Metadata: "stream" },
    },
    stream: "also",
  },
  movie: { to: { Poster: "xobject" } },
  space: { to: { AN: "data", OnInstantiate: "stream", ColorSpace: "[color]" }, stream: "also" },
  view: { to: { P: "data", RM: "data", BG: "data", LS: "data", SA: "[data]", NA: "[data]" } },
  media: { to: { Configurations: "[mediaconfig]" } },
  mediaconfig: { to: { Instances: "[mediainstance]" } },
  mediainstance: { to: { Asset: "file", Params: "data" } },
  mediasettings: { to: { Activation: "mediastart", Deactivation: "data" } },
  mediastart: { to: { View: "view", Configuration: "mediaconfig", Animation: "data", Presentation: "data", Scripts: "[file]" } },
  file: { to: { EF: "list stream", RF: "list [stream]", CI: "data", EP: "data" } },
  viewport: { to: { Measure: "measure", PtData: "data" } },
  measure: {
    to: { X: "[data]", Y: "[data]", D: "[data]", A: "[data]", T: "[data]", S: "[data]", GCS: "data", DCS: "data", PDU: "data" },
  },
  intent: { to: { DestOutputProfile: "color", DestOutputProfileRef: "data", MixingHints: "color", SpectralData: "list stream" } },
  tags: {
    to: { RoleMap: "data", ClassMap: "list [attribute]", Namespaces: "[namespace]", PronunciationLexicon: "[file]", AF: "[file]" },
  },
  tag: { to: { A: "[attribute]", NS: "namespace", Stm: "stream", StmOwn: "object" } },
  namespace: { to: { RoleMapNS: "list [namespace]", Schema: "file" } },
  attribute: { to: { NS: "namespace", P: "[data]" } },
  collection: { to: { Schema: "list data", Sort: "data", Colors: "data", Folders: "folder", Split: "data" } },
  folder: { to: { Child: "folder", Next: "folder", CI: "data", Thumb: "xobject" }, away: ["Parent"] },
  /** Numbers, names and texts. Nothing leads on from here. */
  data: {},
};
/** What each stream can have, whatever it is. */
const PACKED = { DecodeParms: "[parms]", FDecodeParms: "[parms]", F: "file" };
export const ALL: Rows = Object.fromEntries(
  [...new Set([...Object.keys(ROWS), ...Object.keys(MORE)])].map((role) => {
    const [first, more] = [ROWS[role], MORE[role]];
    const stream = more?.stream ?? first?.stream;
    return [
      role,
      {
        to: { ...first?.to, ...more?.to, ...(stream && PACKED) },
        away: [...(first?.away ?? []), ...(more?.away ?? [])],
        each: more?.each,
        stream,
      },
    ];
  }),
);
const reader = readerOf(ALL);
/** The roles of all objects in a file, by the whole table. */
export const allRoles = perSource(async (source: Source, pace: Pace): Promise<Roles> => {
  const roles = new Roles((value) => source.peekValue(value), reader);
  await roles.walk(
    [
      [source.catalog, { role: "catalog", many: false }],
      ...[source.trailer.get(name("Info"))].flatMap((info): [PDFObject, { role: string; many: boolean }][] =>
        info ? [[info, { role: "data", many: false }]] : [],
      ),
    ],
    pace,
  );
  return roles;
});

/** The names of the standard for the kinds of objects, for notices. */
const SHOWN: Record<string, string> = {
  ...{ annotation: "Annot", action: "Action", bookmark: "Outlines", form: "AcroForm", names: "Names", page: "Page", tree: "Pages" },
  ...{ resources: "Resources", xobject: "XObject", font: "Font", descriptor: "FontDescriptor", encoding: "Encoding", pattern: "Pattern" },
  ...{ shading: "Shading", state: "ExtGState", color: "ColorSpace", layer: "OCG", layers: "OCProperties", layerview: "OCProperties" },
  ...{ file: "Filespec", tags: "StructTreeRoot", tag: "StructElem", attribute: "StructElem", intent: "OutputIntent", stream: "Stream" },
  ...{ value: "Sig", sigref: "Sig", collection: "Collection", function: "Function", group: "Group", viewport: "Viewport" },
};
const shownName = (role: string | undefined): string => {
  if (role === "catalog") return "";
  const of = role?.split(" ").at(-1)?.replace(/[[\]]/g, "") ?? "";
  return `${SHOWN[of] ?? "Object"}.`;
};

/** What becomes of an entry. `less`: something in it belongs to what is left out. `unknown`: nobody knows what it leads to. */
export type Fit = "whole" | "less" | "unknown";
/**
 * Decides by what it knows, not by a list of what could be lost. An entry stays if it holds only numbers, names and texts, or if
 * the table knows where it leads and an object of that kind is there. Everything else is `unknown`.
 */
export class Grammar {
  constructor(
    private readonly source: Source,
    readonly roles: Roles,
    /** The object belongs to something that is not in the result. */
    private readonly isGone: (value: PDFObject) => boolean,
    /** Lists that the result has without some of their items. */
    private readonly shorter: ReadonlyMap<PDFArray, PDFArray>,
  ) {}
  /** The entry as a notice names it, for example `Annot.IRT`. */
  nameOf(dict: PDFDict, key: PDFName) {
    const roles = this.roles.of(dict);
    const role = roles[0];
    // The keys of such a list are names that somebody chose.
    if (role?.startsWith("list ")) return shownName(role).slice(0, -1);
    return `${shownName(role)}${this.source.nameOf(key)}`;
  }
  check(dict: PDFDict, key: PDFName, value: PDFObject): Fit {
    const { source, roles } = this;
    let less = false;
    const seen = new Set<PDFObject>();
    const fits = (value: PDFObject, depth = 0): boolean => {
      if (this.isGone(value)) {
        less = true;
        return true;
      }
      const found = source.get(value);
      if (found instanceof PDFArray) {
        // Lists can name the same list again and again.
        if (seen.has(found)) return true;
        seen.add(found);
        return depth < 32 && source.array(this.shorter.get(found) ?? found).every((item) => fits(item, depth + 1));
      }
      if (!(found instanceof PDFDict || found instanceof PDFRawStream)) return true;
      if (value instanceof PDFRef && source.roles.frame.has(value) && roles.leadsAway(dict, key)) return true;
      return roles.reaches(dict, key, found) || (!(value instanceof PDFRef) && this.isPlain(value, seen, depth));
    };
    return !fits(value) ? "unknown" : less ? "less" : "whole";
  }
  /** What stands in a list for objects of this kind. Lists that a result writes anew ask this for each of their items. */
  fits(value: PDFObject, role: string): boolean {
    const found = this.source.get(value);
    const dict = found instanceof PDFRawStream ? found.dict : found;
    return (dict instanceof PDFDict && this.roles.has(dict, role)) || this.isGone(value) || this.isPlain(value);
  }
  /** Only numbers, names and texts, in lists and dictionaries that stand here. */
  isPlain(value: PDFObject, seen = new Set<PDFObject>(), depth = 0): boolean {
    if (depth > 32 || this.isGone(value)) return false;
    const found = this.source.get(value);
    if (found instanceof PDFArray) {
      if (seen.has(found)) return true;
      seen.add(found);
      return this.source.array(found).every((item) => this.isPlain(item, seen, depth + 1));
    }
    if (found instanceof PDFDict)
      return !(value instanceof PDFRef) && this.source.entries(found).every(([, item]) => this.isPlain(item, seen, depth + 1));
    return !(found instanceof PDFRawStream);
  }
}
