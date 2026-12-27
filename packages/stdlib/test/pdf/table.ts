import { Draft, markOf } from "./collection";

/**
 * Files for the whole table of `grammar.ts`: for each entry of each kind of object, the shortest way from a page or from the document
 * to such an object, and there the entry with a value in a chosen form. Both pages have the same way, each to values of its own.
 */

type Table = Readonly<Record<string, { to?: Readonly<Record<string, string>>; stream?: "only" | "also" }>>;
type Step = { key: string; way: string };
type Way = { from: "page" | "catalog"; steps: readonly Step[] };
/** What stands around the entry: the pages, the older states of a file and the parts of mailings have tests of their own. */
const FRAME = new Set(["tree", "page", "mailing", "thread", "bead", "object", "catalog", "elsewhere", "step"]);
const roleOf = (way: string) => way.replace(/[[\]]/g, "").split(" ").at(-1)!;

/** The shortest way to each kind of object. */
const waysOf = (table: Table) => {
  const ways = new Map<string, Way>([
    ["page", { from: "page", steps: [] }],
    ["catalog", { from: "catalog", steps: [] }],
    ["annotation", { from: "page", steps: [{ key: "Annots", way: "[annotation]" }] }],
    ["resources", { from: "page", steps: [{ key: "Resources", way: "resources" }] }],
  ]);
  for (const [role, { from, steps }] of ways)
    for (const [key, way] of Object.entries(table[role]?.to ?? {})) {
      const next = roleOf(way);
      if (!FRAME.has(next) && !ways.has(next)) ways.set(next, { from, steps: [...steps, { key, way }] });
    }
  return ways;
};
export type Place = { role: string; key: string; way: string; route: Way };
export const placesOf = (table: Table): Place[] => {
  const ways = waysOf(table);
  return Object.entries(table).flatMap(([role, { to }]) =>
    Object.entries(to ?? {}).flatMap(([key, way]) => {
      const route = ways.get(role);
      return route && !FRAME.has(roleOf(way)) ? [{ role, key, way, route }] : [];
    }),
  );
};

/** What an object of a kind must have. */
const NEEDED: Record<string, (page: string) => string> = {
  annotation: (page) => `/Type /Annot /Subtype /Square /Rect [9 9 20 20] /P ${page}`,
  tag: (page) => `/Type /StructElem /S /P /Pg ${page}`,
  tags: () => "/Type /StructTreeRoot",
  xobject: () => "/Type /XObject /Subtype /Form /BBox [0 0 9 9]",
  pattern: () => "/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 9 9] /XStep 9 /YStep 9",
  font: () => "/Type /Font /Subtype /Type3 /FontBBox [0 0 9 9] /FontMatrix [1 0 0 1 0 0]",
  file: () => "/Type /Filespec /F (a.txt) /UF (a.txt)",
  layer: () => "/Type /OCG /Name (layer)",
  action: () => "/S /Rendition",
  bookmark: () => "/Title (bookmark)",
  color: () => "/N 3",
};
/** Forms in which a value can stand. All but the first one are not what the standard asks for. */
export const FORMS = [
  "usual",
  "behind two references",
  "without what it needs",
  "in a list or without one",
  "a number",
  "a text",
  "a name",
  "a list in lists",
] as const;
/** Each of these lists names the one before it twice, so a few of them stand for millions of values. */
export const DOUBLING = "lists that double";
export type Form = (typeof FORMS)[number] | typeof DOUBLING;

/** One file with two pages. The value of each page has its mark. */
export const fileFor = (table: Table, { role, key, way, route }: Place, form: Form): Uint8Array => {
  const draft = new Draft("table");
  const { pdf } = draft;
  const numbers = [pdf.reserve(), pdf.reserve()];
  /** An object of a kind. Its content uses everything that its list has. */
  const object = (role: string, page: string, entries: string) => {
    const body = `${NEEDED[role]?.(page) ?? ""} ${entries}`;
    const stream = table[role]?.stream;
    return `${stream === "only" || role === "pattern" ? pdf.stream(body, "/Mine Do /Mine gs") : pdf.add(`<< ${body} >>`)} 0 R`;
  };
  /** A value as the way asks for it. */
  const placed = (way: string, value: string): string => {
    if (way.startsWith("[")) return `[${value}]`;
    const [kind, rest] = [way.split(" ")[0], way.slice(way.indexOf(" ") + 1)];
    if (kind === "list" && way !== "list") return `<< /Mine ${placed(rest, value)} >>`;
    if (kind === "names" && way !== "names") return `<< /Names [(Mine) ${value}] >>`;
    if (kind === "numbers") return `<< /Nums [0 ${value}] >>`;
    return value;
  };
  /** The document lists each layer once more. */
  const listing = (kind: string, value: string) =>
    kind === "layers" && role !== "layers" && value.endsWith(" R") ? `/OCGs [${value}]` : "";
  /** Shared attributes stay only with a tag that uses them. */
  const using = (entry: string, page: string) =>
    entry.startsWith("/ClassMap") ? `/K << /Type /StructElem /S /P /Pg ${page} /K 0 /C /Mine >>` : "";
  const written = (page: number) => {
    const ref = `${numbers[page - 1]} 0 R`;
    const target = roleOf(way);
    const mark = `/Mark (${markOf(page)})`;
    const value = {
      usual: () => object(target, ref, mark),
      "behind two references": () => `${pdf.add(object(target, ref, mark))} 0 R`,
      "without what it needs": () => `${pdf.add(`<< ${mark} >>`)} 0 R`,
      "in a list or without one": () => object(target, ref, mark),
      "a number": () => `2026070${page}`,
      "a text": () => `(${markOf(page)})`,
      "a name": () => `/${markOf(page)}`,
      "a list in lists": () => `${pdf.add(`[[${object(target, ref, mark)}]]`)} 0 R`,
      [DOUBLING]: () =>
        Array.from({ length: 28 }).reduce<string>((list) => `${pdf.add(`[${list} ${list}]`)} 0 R`, object(target, ref, mark)),
    }[form]();
    const isUsual = ["usual", "behind two references", "without what it needs"].includes(form);
    let entry = `/${key} ${isUsual ? placed(way, value) : form === "in a list or without one" ? (way.startsWith("[") ? value : `[${value}]`) : value}`;
    for (const step of route.steps.toReversed()) {
      const own = roleOf(step.way);
      entry = `/${step.key} ${placed(step.way, object(own, ref, `${entry} ${listing(own, value)} ${using(entry, ref)}`))}`;
    }
    return entry;
  };
  const isPage = route.from === "page";
  for (const page of [1, 2]) {
    const entries = isPage ? written(page) : "";
    draft.page({ content: "/Mine Do /Mine gs /Mine scn /Mine sh /Mine Tf /Mine cs", entries }, numbers[page - 1]);
    const own = pdf.objects[numbers[page - 1]!]!;
    // The page has a list of pictures and fonts already.
    if (/\/Resources .*\/Resources /s.test(own.body)) own.body = own.body.replace(/\/Resources << \/Font << [^>]*>> >>/, "");
    if (key === "Contents" && role === "page") own.body = own.body.replace(/\/Contents \d+ 0 R/, "");
  }
  return draft.build(isPage ? "" : written(1));
};
