import { expect, setDefaultTimeout, test } from "bun:test";
import { inflateSync } from "node:zlib";
import { Draft } from "../../test/pdf/collection";
import { everything } from "../../test/pdf/joinable";
import { type PdfAppendNotice, pdf } from ".";
import { ENTRIES } from "./entries";

setDefaultTimeout(120_000);

/**
 * What describes a whole document has no page that brings it along, so `append` has to look at each entry itself. This writes a mark
 * into every such entry, in every shape that a value can have. The mark must be in the result, or the file has one notice more than
 * without it, or it is refused. So a rule that forgets an entry or a shape fails here, whoever adds it.
 */
const MARK = "MARK987654321";
const SHAPES: Record<string, (draft: Draft, page: string) => string> = {
  text: () => `(${MARK})`,
  name: () => `/${MARK}`,
  number: () => "987654321",
  list: () => `[(${MARK})]`,
  "list of numbers": () => "[987654321]",
  "list in a list": () => `[[/${MARK}]]`,
  "list with a key": () => `[(key) (${MARK})]`,
  "list with a page": (_, page) => `[${page} (${MARK})]`,
  dictionary: () => `<< /Example (${MARK}) >>`,
  "chosen name": () => `<< /${MARK} 1 >>`,
  script: () => `<< /S /JavaScript /JS (${MARK}) >>`,
  jump: (_, page) => `<< /S /GoTo /D [${page} /Fit] /Next << /S /URI /URI (https://example.org/${MARK}) >> >>`,
  "attached file": (draft) => `<< /Type /Filespec /F (a.txt) /EF << /F ${draft.pdf.stream("/Type /EmbeddedFile", MARK)} 0 R >> >>`,
  layer: () => `<< /Type /OCG /Name (${MARK}) >>`,
  stream: (draft) => `${draft.pdf.stream("/Type /Metadata /Subtype /XML", MARK)} 0 R`,
};

const known = [...ENTRIES.keys()].filter((entry) => entry !== "Pages");
/** The entries of a part that the code has a rule for, and one that it does not know. */
const keysOf = (part: string) => [
  ...known.flatMap((entry) => (entry.startsWith(part) && !entry.slice(part.length).includes(".") ? [entry.slice(part.length)] : [])),
  "Example",
];
/** What each entry is called here, its keys, and where it stands: `~` is the entry, in the catalog or in the part that comes first. */
const PLACES: [part: string, keys: readonly string[], text: string, where?: "tree" | "trailer"][] = [
  ["", keysOf(""), "~"],
  ["Names.", keysOf("Names."), "/Names << ~ >>"],
  ["Names.Dests.", ["Names", "Type", "Limits", "Example"], "/Names << /Dests << /Names [] ~ >> >>"],
  ["Names.EmbeddedFiles.", ["Names", "Type", "Limits", "Example"], "/Names << /EmbeddedFiles << /Names [] ~ >> >>"],
  ["Names.JavaScript.", ["Names", "Example"], "/Names << /JavaScript << ~ >> >>"],
  ["Dests.", ["place"], "/Dests << ~ >>"],
  ["AcroForm.", keysOf("AcroForm."), "/AcroForm << ~ >>"],
  ["Outlines.", ["Type", "Title", "Dest", "A", "Example"], "/Outlines BOOKMARKS"],
  ["Outlines without bookmarks.", ["Type", "Title", "Count", "Example"], "/Outlines << ~ >>"],
  ["PageLabels.", ["Nums", "Type", "Limits", "Example"], "/PageLabels << /Nums [0 << /S /D >>] ~ >>"],
  ["PageLabels.Nums.", ["S", "P", "St", "Type", "Example"], "/PageLabels << /Nums [0 << ~ >>] >>"],
  ["OCProperties.", ["OCGs", "D", "Configs", "Example"], "/OCProperties << ~ >>"],
  ["OCProperties with layers.", ["D", "Configs", "Example"], "/OCProperties << /OCGs [LAYER] /D << >> ~ >>"],
  [
    "OCProperties.D.",
    ["Name", "Creator", "BaseState", "ON", "OFF", "Intent", "AS", "Order", "ListMode", "RBGroups", "Locked", "Example"],
    "/OCProperties << /OCGs [LAYER] /D << ~ >> >>",
  ],
  ["MarkInfo.", ["Marked", "Suspects", "Example"], "/MarkInfo << ~ >>"],
  ["ViewerPreferences.", ["Direction", "PrintPageRange", "Example"], "/ViewerPreferences << ~ >>"],
  ["URI.", ["Base", "Example"], "/URI << ~ >>"],
  ["Pages.", ["MediaBox", "Example"], "~", "tree"],
  ["Trailer.", ["Info", "Example"], "~", "trailer"],
  ["Trailer.Info.", ["Title", "Example"], "/Info << ~ >>", "trailer"],
];
/**
 * What says nothing: the kind of a list, how much is in it and between which names it lies, and that a document without fields has
 * signatures.
 */
const isIdle = (entry: string, shape: string) =>
  (entry.endsWith(".Type") && shape === "name") ||
  (entry.endsWith(".Limits") && shape.startsWith("list")) ||
  (["AcroForm.SigFlags", "Outlines without bookmarks.Count"].includes(entry) && shape === "number");

/** A file with this entry, or the same file without it. */
const build = ([, , text, where]: (typeof PLACES)[number], key: string, shape?: (typeof SHAPES)[string], isDirect = true) => {
  const draft = new Draft("file");
  const { pdf } = draft;
  const layer = `${pdf.add("<< /Type /OCG /Name (a layer) >>")} 0 R`;
  // The page uses the layer. Another one would go.
  const number = draft.page({ content: "/OC /Layer BDC 0 0 9 9 re f EMC" });
  const page = pdf.objects[number]!;
  page.body = page.body.replace("/Resources <<", `/Resources << /Properties << /Layer ${layer} >>`);
  const value = shape?.(draft, `${number} 0 R`);
  const entry = value === undefined ? "" : `/${key} ${isDirect ? value : `${pdf.add(value)} 0 R`}`;
  const root = pdf.reserve();
  const item = pdf.add(`<< /Title (bookmark) /Parent ${root} 0 R /Dest [${number} 0 R /Fit] >>`);
  pdf.set(root, `<< /First ${item} 0 R /Last ${item} 0 R /Count 1 ${entry} >>`);
  const written = text.replace("LAYER", layer).replace("BOOKMARKS", `${root} 0 R`).replace("~", entry);
  return draft.build(where ? "" : written, where === "trailer" ? { trailer: written } : {}, where === "tree" ? written : "");
};
/** The mark stands in the file, also in a packed part of it. */
const hasMark = (bytes: Uint8Array) => {
  const text = Buffer.from(bytes).toString("latin1");
  const has = (words: string) => words.includes("987654321");
  if (has(text)) return true;
  for (const { index } of text.matchAll(/stream\r?\n/g))
    try {
      if (has(inflateSync(bytes.subarray(text.indexOf("\n", index) + 1), { finishFlush: 2 }).toString("latin1"))) return true;
    } catch {
      // not packed
    }
  return false;
};
const plain = (() => {
  const draft = new Draft("plain");
  draft.page();
  return draft.build();
})();

for (const [at, title, other] of [
  [0, "the first file", plain],
  [1, "a file behind one with everything", everything("partner")],
] as const)
  test(`no entry of ${title} is lost without a word`, async () => {
    const join = (bytes: Uint8Array) => pdf.append(at === 0 ? [bytes, other] : [other, bytes]);
    const own = (notices: readonly PdfAppendNotice[]) =>
      new Set(notices.flatMap((notice) => ((notice.document ?? at) === at ? [JSON.stringify(notice)] : [])));
    const problems: Record<string, string[]> = {};
    for (const place of PLACES)
      for (const key of place[1]) {
        const entry = place[0] + key;
        const without = await join(build(place, key));
        const before = without.ok ? own(without.data.notices) : new Set<string>();
        const wrong: string[] = [];
        for (const [shape, write] of Object.entries(SHAPES))
          for (const isDirect of shape === "stream" ? [true] : [true, false]) {
            const result = await join(build(place, key, write, isDirect));
            const what = isDirect ? shape : `${shape} in an object`;
            if (!result.ok) {
              if (result.error.document !== at) wrong.push(`${what}: refused as ${result.error.code} for ${result.error.document}`);
              continue;
            }
            const { bytes, notices } = result.data;
            // All files share one notice about their tags.
            const isTags = entry === "StructTreeRoot" && notices.some(({ document }) => document === undefined);
            const isTold = isTags || [...own(notices)].some((notice) => !before.has(notice));
            if (!isTold && !hasMark(bytes) && !isIdle(entry, shape)) wrong.push(what);
          }
        if (wrong.length > 0) problems[entry] = wrong;
      }
    expect(problems).toEqual({});
  });
