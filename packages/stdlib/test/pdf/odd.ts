import { Draft, markOf } from "./collection";

/** Files that write something in an unusual way, with a mark of page 2 in it. Each of them once gave a wrong result. */

const SECRET = markOf(2);
const KEPT = markOf(1);
export type Odd = {
  bytes: Uint8Array;
  /** Pages of the result, counted from 1. */
  pages: number[];
  /** What becomes of it: a refusal, or a result with these notices. */
  expected: "UNSUPPORTED" | readonly object[];
  /** Texts that the result must have, and that it must not have. */
  has?: string[];
  lacks?: string[];
};
const removed = (entry: string) => ({ code: "document_entry_removed", entry });

type Parts = { draft: Draft; add: (body: string) => string; pages: [string, string] };
type Written = {
  page?: [string, string];
  annotations?: [string[], string[]];
  catalog?: string;
  resources?: [string, string];
  fonts?: [string, string];
  content?: string;
};
const write = (build: (parts: Parts) => Written) => {
  const draft = new Draft("odd");
  const numbers = [draft.pdf.reserve(), draft.pdf.reserve()] as const;
  const add = (body: string) => `${draft.pdf.add(body)} 0 R`;
  const { page, annotations, catalog, resources, fonts, content } = build({
    ...{ draft, add },
    pages: [`${numbers[0]} 0 R`, `${numbers[1]} 0 R`],
  });
  for (const at of [0, 1] as const) {
    draft.page({ entries: page?.[at], annotations: annotations?.[at], content: at === 0 ? content : "" }, numbers[at]);
    const object = draft.pdf.objects[numbers[at]]!;
    object.body = object.body
      .replace("/Resources <<", `/Resources << ${resources?.[at] ?? ""}`)
      .replace("/Font << /F1", `/Font << ${fonts?.[at] ?? ""} /F1`);
  }
  return draft.build(catalog);
};

/** Three pages with these comments and fields on them. */
const withThreePages = (build: (parts: Omit<Parts, "pages">) => { annotations: string[][]; catalog: string }) => {
  const draft = new Draft("odd");
  const { annotations, catalog } = build({ draft, add: (body) => `${draft.pdf.add(body)} 0 R` });
  for (const list of annotations) draft.page({ annotations: list });
  return draft.build(catalog);
};

/** Two pages with a tag each. `second` writes the tag of page 2. */
const withTags = (
  second: (page: string, parts: Parts) => string,
  more: (tags: { first: string; second: string }, parts: Parts) => Written = () => ({}),
) =>
  write((parts) => {
    const { add, pages } = parts;
    const first = add(`<< /Type /StructElem /S /P /Pg ${pages[0]} /K 0 /ActualText (${KEPT}) >>`);
    const other = add(second(pages[1], parts));
    const written = more({ first, second: other }, parts);
    return {
      ...written,
      page: ["/StructParents 0", "/StructParents 1"],
      catalog: `/StructTreeRoot << /Type /StructTreeRoot /K [${first} ${other}] /ParentTree << /Nums [0 [${first}] 1 [${other}]] >> >> ${written.catalog ?? ""}`,
    };
  });
const tagOf = (page: string) => `<< /Type /StructElem /S /P /Pg ${page} /K 0 /ActualText (${SECRET}) >>`;
const bookmark = ({ draft }: Parts, entries: string) => {
  const [root, item] = [draft.pdf.reserve(), draft.pdf.reserve()];
  draft.pdf.set(root, `<< /Type /Outlines /First ${item} 0 R /Last ${item} 0 R /Count 1 >>`);
  draft.pdf.set(item, `<< /Title (${SECRET} title) /Parent ${root} 0 R ${entries} >>`);
  return `/Outlines ${root} 0 R`;
};
const comment = (entries: string) => `<< /Type /Annot /Subtype /Text /Rect [9 9 20 20] ${entries} >>`;
const layer = ({ add }: Parts, name: string) => add(`<< /Type /OCG /Name (${name}) >>`);
const DRAWN = "/OC /Mine BDC 0 0 90 90 re f EMC";
const one = (pages: number[], expected: Odd["expected"], bytes: Uint8Array, rest: Omit<Odd, "bytes" | "pages" | "expected"> = {}): Odd => ({
  ...{ pages, expected, bytes },
  ...rest,
});
const secret = { lacks: [SECRET], has: [KEPT] };
/** The tags are gone, and so is everything that they say. */
const untagged = { lacks: [SECRET, KEPT, "/StructParent", "/Marked"] };
const refused = (bytes: Uint8Array) => one([1], "UNSUPPORTED", bytes);
export const ODD: Record<string, () => Odd> = {
  "a bookmark that leads to a tag": () =>
    one(
      [1],
      [{ code: "bookmarks_removed", count: 1 }, removed("StructTreeRoot")],
      withTags(tagOf, ({ second }, parts) => ({ catalog: bookmark(parts, `/Dest [${second} /Fit]`) })),
      untagged,
    ),
  "a bookmark with an action that leads to a tag": () =>
    one(
      [1],
      [{ code: "bookmarks_removed", count: 1 }, removed("StructTreeRoot")],
      withTags(tagOf, ({ second }, parts) => ({ catalog: bookmark(parts, `/A << /S /GoTo /D [${second} /Fit] >>`) })),
      untagged,
    ),
  "a bookmark for a tag that lists only its parts": () =>
    one(
      [1],
      [{ code: "bookmarks_removed", count: 1 }, removed("StructTreeRoot")],
      withTags(
        (page) => `<< /Type /StructElem /S /P /K [<< /Type /MCR /Pg ${page} /MCID 0 >>] /ActualText (${SECRET}) >>`,
        ({ second }, parts) => ({ catalog: bookmark(parts, `/SE ${second}`) }),
      ),
      untagged,
    ),
  "a bookmark for the tag of a link, which names no page": () =>
    one(
      [1],
      [{ code: "bookmarks_removed", count: 1 }, removed("StructTreeRoot")],
      write((parts) => {
        const link = parts.add("<< /Type /Annot /Subtype /Link /Rect [9 9 20 20] /A << /S /URI /URI (https://example.com/) >> >>");
        const first = parts.add(`<< /Type /StructElem /S /P /Pg ${parts.pages[0]} /K 0 /ActualText (${KEPT}) >>`);
        const tag = parts.add(`<< /Type /StructElem /S /Link /K << /Type /OBJR /Obj ${link} >> /Alt (${SECRET}) >>`);
        return {
          annotations: [[], [link]],
          catalog: `/StructTreeRoot << /Type /StructTreeRoot /K [${first} ${tag}] >> ${bookmark(parts, `/SE ${tag}`)}`,
        };
      }),
      untagged,
    ),
  "a named place that leads to a tag": () =>
    one(
      [1],
      [{ code: "bookmarks_removed", count: 1 }, { code: "destinations_removed", count: 1 }, removed("StructTreeRoot")],
      withTags(tagOf, ({ second }, parts) => ({
        catalog: `/Names << /Dests << /Names [(${SECRET} place) [${second} /Fit]] >> >> ${bookmark(parts, `/Dest (${SECRET} place)`)}`,
      })),
      untagged,
    ),
  "a bookmark for a tag of a page that stays": () =>
    one(
      [1],
      [removed("StructTreeRoot")],
      withTags(tagOf, ({ first }, parts) => ({ catalog: bookmark(parts, `/SE ${first}`) })),
      { has: [`${SECRET} title`], lacks: [KEPT, "/SE"] },
    ),
  "a bookmark for a tag with another one behind two references": () =>
    one(
      [1],
      [removed("StructTreeRoot")],
      write((parts) => {
        const { add, pages } = parts;
        const second = add(add(tagOf(pages[1])));
        const first = add(`<< /Type /StructElem /S /P /Pg ${pages[0]} /K [${second}] /ActualText (${KEPT}) >>`);
        return { catalog: `/StructTreeRoot << /Type /StructTreeRoot /K ${first} >> ${bookmark(parts, `/SE ${first}`)}` };
      }),
      { has: [`${SECRET} title`], lacks: [KEPT, "/SE"] },
    ),
  // Nobody writes this. The notice names the bookmark, and no browser runs out of room for so many levels.
  "a bookmark for a tag whose page stands 2,000 levels below": () =>
    one(
      [1],
      [{ code: "bookmarks_removed", count: 1 }, removed("StructTreeRoot")],
      write((parts) => {
        const last = parts.add(`<< /S /P /Pg ${parts.pages[0]} /K 0 /ActualText (${KEPT}) >>`);
        const top = Array.from({ length: 2000 }).reduce<string>((inner) => parts.add(`<< /S /P /K ${inner} >>`), last);
        return { catalog: `/StructTreeRoot << /Type /StructTreeRoot /K ${top} >> ${bookmark(parts, `/SE ${top}`)}` };
      }),
      untagged,
    ),
  "a tag in the place of the action of a link": () =>
    one(
      [1],
      [removed("Annot.A"), removed("StructTreeRoot")],
      write(({ add, pages }) => {
        const tag = add(`<< /S /P /Pg ${pages[0]} /ActualText (${KEPT}) >>`);
        return {
          annotations: [[`<< /Type /Annot /Subtype /Link /Rect [9 9 20 20] /A ${tag} >>`], []],
          catalog: `/StructTreeRoot << /Type /StructTreeRoot /K ${tag} >>`,
        };
      }),
      untagged,
    ),
  "an answer to a comment without a kind and a place": () =>
    refused(
      write(({ add }) => {
        const other = add(`<< /Contents (${SECRET}) >>`);
        return { annotations: [[add(comment(`/IRT ${other}`))], [other]] };
      }),
    ),
  "an answer to a comment behind two references": () =>
    refused(
      write(({ add }) => {
        const other = add(comment(`/Contents (${SECRET})`));
        return { annotations: [[add(comment(`/IRT ${add(other)}`))], [other]] };
      }),
    ),
  "a field with one place that is not in a list": () =>
    refused(
      write(({ add }) => {
        const place = add("<< /Type /Annot /Subtype /Widget /Rect [9 9 20 20] >>");
        return {
          annotations: [[], [place]],
          catalog: `/AcroForm << /Fields [${add(`<< /FT /Tx /T (${SECRET}) /V (${SECRET}) /Kids ${place} >>`)}] >>`,
        };
      }),
    ),
  "a bookmark that switches a layer of another page": () =>
    one(
      [1],
      [],
      write((parts) => {
        const hidden = layer(parts, KEPT);
        return {
          content: DRAWN,
          resources: ["", `/Properties << /Mine ${hidden} >>`],
          catalog: `/OCProperties << /OCGs [${hidden}] /D << /ON [${hidden}] >> >> ${bookmark(parts, `/A << /S /SetOCGState /State [/OFF ${hidden}] >>`)}`,
        };
      }),
      { has: [KEPT] },
    ),
  "a layer that only a view names": () =>
    refused(
      write((parts) => {
        const [shown, hidden] = [layer(parts, "shown"), layer(parts, "hidden")];
        return {
          content: DRAWN,
          resources: [`/Properties << /Mine ${hidden} >>`, ""],
          catalog: `/OCProperties << /OCGs [${shown}] /D << /OFF [${hidden}] >> >>`,
        };
      }),
    ),
  "a group of layers that the document does not list": () =>
    one(
      [1],
      [{ code: "layers_removed", count: 1, layers: ["listed"] }],
      write((parts) => {
        const rule = parts.add(`<< /Type /OCMD /OCGs [${layer(parts, "other")}] /P /AllOff >>`);
        return {
          content: DRAWN,
          resources: [`/Properties << /Mine ${rule} >>`, ""],
          catalog: `/OCProperties << /OCGs [${layer(parts, "listed")}] /D << >> >>`,
        };
      }),
      { has: ["/OCProperties", "(other)"], lacks: ["(listed)"] },
    ),
  "a layer that is the title of a group": () =>
    one(
      [1],
      [{ code: "layers_removed", count: 4, layers: ["A", "A1", "C", "C1"] }],
      write((parts) => {
        const [a, a1, b, b1, c, c1] = ["A", "A1", "B", "B1", "C", "C1"].map((name) => layer(parts, name)) as [
          string,
          string,
          string,
          string,
          string,
          string,
        ];
        return {
          content: DRAWN,
          resources: [`/Properties << /Mine ${b1} >>`, ""],
          catalog: `/OCProperties << /OCGs [${a} ${a1} ${b} ${b1} ${c} ${c1}] /D << /Order [${a} [${a1}] ${b} [${b1}] ${c} [${c1}]] /OFF [${b} ${c}] >> >>`,
        };
      }),
      { has: ["(B)", "(B1)"], lacks: ["(A)", "(A1)", "(C)", "(C1)"] },
    ),
  "a group of layers behind one that goes": () =>
    one(
      [1],
      [{ code: "layers_removed", count: 2, layers: ["B", "B1"] }],
      write((parts) => {
        const [a, b, b1, c] = ["A", "B", "B1", "C"].map((name) => layer(parts, name)) as [string, string, string, string];
        return {
          content: `${DRAWN} ${DRAWN.replace("Mine", "Other")}`,
          resources: [`/Properties << /Mine ${a} /Other ${c} >>`, ""],
          catalog: `/OCProperties << /OCGs [${a} ${b} ${b1} ${c}] /D << /Order [${a} ${b} [${b1}] [${c}]] >> >>`,
        };
      }),
      { has: ["(A)", "(C)"], lacks: ["(B)", "(B1)"] },
    ),
  "the font of a text on a page, which another page has as well": () =>
    one(
      [1],
      [],
      write(({ add }) => {
        const font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Courier-Bold >>");
        return {
          annotations: [[add(`<< /Type /Annot /Subtype /FreeText /Rect [9 9 99 30] /DA (/Mine 9 Tf 0 g) /Contents (text) >>`)], []],
          fonts: ["", `/Mine ${font}`],
          catalog: `/AcroForm << /Fields [] /DR << /Font << /Mine ${font} >> >> >>`,
        };
      }),
      { has: ["/Courier-Bold"] },
    ),
  ...Object.fromEntries(
    ["[PICTURE]", "/Odd"].map((value) => [
      `${value} in the place of the pictures of a page`,
      () => refused(write(({ add }) => ({ resources: [`/XObject ${value.replace("PICTURE", add("<< >>"))}`, ""] }))),
    ]),
  ),
  "a drawing with its content in another file": () =>
    refused(
      write(({ draft }) => {
        const drawing = draft.pdf.stream("/Type /XObject /Subtype /Form /BBox [0 0 9 9] /F (content.txt)", " ");
        return { content: "/Mine Do", resources: [`/XObject << /Mine ${drawing} 0 R >>`, ""] };
      }),
    ),
  "a list in the place of the fonts of a drawing": () =>
    refused(
      write(({ draft }) => {
        const look = draft.pdf.stream(`/Type /XObject /Subtype /Form /BBox [0 0 9 9] /Resources << /Font [${draft.font} 0 R] >>`, " ");
        return { content: "/Mine Do", resources: [`/XObject << /Mine ${look} 0 R >>`, ""] };
      }),
    ),
  "the window of a comment on another page": () =>
    one(
      [1],
      [removed("Annot.Parent")],
      write(({ add }) => {
        const other = add(comment(`/Contents (${SECRET})`));
        return { annotations: [[add(`<< /Type /Annot /Subtype /Popup /Rect [9 9 20 20] /Parent ${other} >>`)], [other]] };
      }),
      { lacks: [SECRET] },
    ),
  ...Object.fromEntries(
    Object.entries({
      "a mask": (mask: string) => ({
        content: "/Mine gs 0 0 90 90 re f",
        resources: `/ExtGState << /Mine << /SMask << /S /Luminosity /G ${mask} >> >> >>`,
      }),
      "a mask of a pattern": (mask: string) => ({
        content: "/Pattern cs /Mine scn 0 0 90 90 re f",
        resources: `/Pattern << /Mine << /PatternType 2 /Shading << /ShadingType 2 /ColorSpace /DeviceGray /Coords [0 0 9 9] /Function << /FunctionType 2 /Domain [0 1] /N 1 >> >> /ExtGState << /SMask << /S /Luminosity /G ${mask} >> >> >> >>`,
      }),
      "a letter of a font that a state chooses": (_: string, letter: string) => ({
        content: "/Mine gs BT (a) Tj ET",
        resources: `/ExtGState << /Mine << /Font [<< /Type /Font /Subtype /Type3 /FontBBox [0 0 9 9] /FontMatrix [1 0 0 1 0 0] /FirstChar 97 /LastChar 97 /Widths [9] /Encoding << /Differences [97 /a] >> /CharProcs << /a ${letter} >> >> 9] >> >>`,
      }),
    }).map(([kind, place]) => [
      `${kind} takes its picture from the page`,
      () =>
        one(
          [1],
          [],
          write(({ draft }) => {
            const form = "/Type /XObject /Subtype /Form /BBox [0 0 99 99] /Group << /S /Transparency /CS /DeviceGray >>";
            const [mask, letter] = [draft.pdf.stream(form, "/Inner Do"), draft.pdf.stream("", "9 0 d0 /Inner Do")];
            const inner = draft.pdf.stream(form, `% ${KEPT}`);
            const { content, resources } = place(`${mask} 0 R`, `${letter} 0 R`);
            return { content, resources: [`${resources} /XObject << /Inner ${inner} 0 R >>`, ""] };
          }),
          { has: [KEPT] },
        ),
    ]),
  ),
};

const SITE = "https://example.com/next";
/** The ways to write what an action starts next. Each of them must run, also when the action before it lost its page. */
const NEXT: Record<string, (parts: Parts) => string> = {
  "written directly": () => `<< /S /URI /URI (${SITE}) >>`,
  "an object of its own": ({ add }) => add(`<< /S /URI /URI (${SITE}) >>`),
  "a list": ({ add }) => `[${add(`<< /S /URI /URI (${SITE}) >>`)}]`,
  "a list of all kinds": ({ add, pages }) =>
    add(
      `[<< /S /GoTo /D [${pages[1]} /Fit] >> null << /S /Named /N /NextPage >> ${add(`<< /S /GoTo /D [${pages[1]} /Fit] /Next ${add(`<< /S /URI /URI (${SITE}) >>`)} >>`)}]`,
    ),
  "a script in a stream": ({ draft }) => `<< /S /JavaScript /JS ${draft.pdf.stream("", `app.launchURL("${SITE}")`)} 0 R >>`,
  "a chain": ({ add, pages }) =>
    add(
      `<< /S /GoTo /D [${pages[1]} /Fit] /Next << /S /GoTo /D [${pages[1]} /XYZ 1 2 3] /Next [${add(`<< /S /URI /URI (${SITE}) >>`)}] >> >>`,
    ),
};
const LOST: Record<string, (parts: Parts, other: string) => string> = {
  "a jump": ({ pages }) => `/S /GoTo /D [${pages[1]} /Fit]`,
  "an action for a comment": (_, other) => `/S /Hide /T ${other}`,
};
const STARTS: Record<string, (action: string) => Written> = {
  "a link": (action) => ({ annotations: [[`<< /Type /Annot /Subtype /Link /Rect [9 9 20 20] /A ${action} >>`], []] }),
  "a comment that gets the focus": (action) => ({
    annotations: [[`<< /Type /Annot /Subtype /Screen /Rect [9 9 20 20] /AA << /Fo ${action} >> >>`], []],
  }),
  "a field": (action) => ({
    annotations: [
      ["<< /Type /Annot /Subtype /Widget /Rect [9 9 20 20] /FT /Tx /T (field) /AA << /K ACTION >> >>".replace("ACTION", action)],
      [],
    ],
  }),
  "a page": (action) => ({ page: [`/AA << /O ${action} >>`, ""] }),
  "the document": (action) => ({ catalog: `/AA << /WC ${action} >>` }),
  "the start of the document": (action) => ({ catalog: `/OpenAction ${action}` }),
};
for (const [next, follow] of Object.entries(NEXT))
  for (const [start, place] of Object.entries(STARTS))
    for (const [kind, lost] of Object.entries(LOST))
      ODD[`${start} starts ${kind} of a page that is left out, and then ${next}`] = () =>
        one(
          [1],
          [{ code: "links_removed", count: next === "a list of all kinds" || next === "a chain" ? 3 : 1 }],
          write((parts) => {
            const other = parts.add(comment(`/Contents (${SECRET})`));
            const written = place(parts.add(`<< ${lost(parts, other)} /Next ${follow(parts)} >>`));
            return { ...written, annotations: [written.annotations?.[0] ?? [], [other]] };
          }),
          { has: [SITE], lacks: [SECRET] },
        );

/** Where the list with a font stands, and what names the font: in the field above, in its place on the page, or in the form. */
const STYLE = "/DA (/Mono 24 Tf 0 g)";
const FONTS: Record<string, { form?: string; above?: string; place?: string; look?: boolean }> = {
  "list above, text style in the place": { above: "DR", place: STYLE },
  "list in the place, text style above": { above: STYLE, place: "DR" },
  "list above, text style in the form": { form: STYLE, above: "DR" },
  "list in the place, text style in the form": { form: STYLE, place: "DR" },
  "list in the form, text style in the place": { form: "DR", place: STYLE },
  "list in the form, text style above": { form: "DR", above: STYLE },
  "list above, look below without a list": { above: "DR", look: true },
  "list and text style in the place": { place: `DR ${STYLE}` },
};
for (const [kind, { form = "", above = "", place = "", look }] of Object.entries(FONTS))
  ODD[`the font of a field that another page lists: ${kind}`] = () =>
    one(
      [1],
      [],
      write(({ draft, add }) => {
        const font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Courier-Bold >>");
        const list = (text: string) => text.replace("DR", `/DR << /Font << /Mono ${font} >> >>`);
        const field = draft.pdf.reserve();
        const drawn = look
          ? `/AP << /N ${draft.pdf.stream("/Type /XObject /Subtype /Form /BBox [0 0 90 20]", "/Tx BMC BT /Mono 9 Tf (a) Tj ET EMC")} 0 R >>`
          : "";
        const widget = add(`<< /Type /Annot /Subtype /Widget /Rect [9 9 99 30] /Parent ${field} 0 R ${list(place)} ${drawn} >>`);
        draft.pdf.set(field, `<< /FT /Tx /T (field) /V (hello) /Kids [${widget}] ${list(above)} >>`);
        return {
          annotations: [[widget], []],
          fonts: ["", `/Mono ${font}`],
          catalog: `/AcroForm << /Fields [${field} 0 R] ${list(form)} >>`,
        };
      }),
      { has: ["/Courier-Bold"] },
    );

/** A picture that only page 2 draws, and something of the result that names it. */
const HIDDEN: Record<string, (picture: string, list: string, parts: Parts) => Written> = {
  ...Object.fromEntries(
    ["FreeText", "Stamp", "Square"].map((kind) => [
      `the list of a ${kind}`,
      (_: string, list: string) => ({
        annotations: [[`<< /Type /Annot /Subtype /${kind} /Rect [9 9 99 30] /Contents (text) /DR ${list} >>`], []],
      }),
    ]),
  ),
  "the list of a comment in an object of its own": (picture, _, { add }) => ({
    annotations: [[add(`<< /Type /Annot /Subtype /FreeText /Rect [9 9 99 30] /DR << /XObject << /Other ${picture} >> >> >>`)], []],
  }),
  "the list of a comment that answers one": (_, list, { add }) => ({
    annotations: [[comment(`/IRT ${add(comment(`/DR ${list}`))}`)], []],
  }),
  "the list of the form": (picture) => ({ catalog: `/AcroForm << /Fields [] /DR << /XObject << /Pic ${picture} >> >> >>` }),
  "the list of a field": (_, list) => ({
    annotations: [[`<< /Type /Annot /Subtype /Widget /Rect [9 9 99 30] /FT /Tx /T (a) /DR ${list} >>`], []],
  }),
};
/** How page 2 draws it. */
const DRAWS: Record<string, (picture: string, draft: Draft) => Written> = {
  itself: () => ({ page: ["", ""] }),
  "in another drawing": (picture, { pdf }) => {
    const outer = pdf.stream(`/Type /XObject /Subtype /Form /BBox [0 0 99 99] /Resources << /XObject << /In ${picture} >> >>`, "/In Do");
    return { resources: ["", `/XObject << /Outer ${outer} 0 R >>`] };
  },
  "in the look of a comment": (picture, { pdf }) => {
    const look = pdf.stream(`/Type /XObject /Subtype /Form /BBox [0 0 99 99] /Resources << /XObject << /In ${picture} >> >>`, "/In Do");
    return { annotations: [[], [`<< /Type /Annot /Subtype /Stamp /Rect [9 9 99 30] /AP << /N ${look} 0 R >> >>`]] };
  },
};
for (const [kind, name] of Object.entries(HIDDEN))
  for (const [way, draw] of Object.entries(DRAWS))
    ODD[`a picture that page 2 draws ${way}, in ${kind}`] = () =>
      one(
        [1],
        [],
        write((parts) => {
          const { draft, add } = parts;
          const picture = `${draft.pdf.stream("/Type /XObject /Subtype /Form /BBox [0 0 9 9]", `% ${SECRET}`)} 0 R`;
          const list = add(`<< /Font << /F1 ${draft.font} 0 R >> /XObject << /Pic ${picture} >> >>`);
          const [first, second] = [name(picture, list, parts), draw(picture, draft)];
          return {
            resources: way === "itself" ? ["", `/XObject << /Pic ${picture} >>`] : second.resources,
            annotations: [first.annotations?.[0] ?? [], second.annotations?.[1] ?? []],
            catalog: first.catalog,
          };
        }),
        { lacks: [SECRET] },
      );
/** What nobody names in the list of the form. It stays unless only a page that is left out has it. */
const IN_FORM: Record<string, { stays: boolean; list: (parts: Parts) => Written & { entry: string } }> = {
  "a font that only the form has": {
    stays: true,
    list: ({ add }) => ({ entry: `/Font << /Mine ${add("<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>")} >>` }),
  },
  "a font that page 1 has as well": { stays: true, list: ({ draft }) => ({ entry: `/Font << /Mine ${draft.font} 0 R >>` }) },
  "a font that page 2 has as well": {
    stays: false,
    list: ({ add }) => {
      const font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>");
      return { entry: `/Font << /Mine ${font} >>`, fonts: ["", `/Mine ${font}`] };
    },
  },
  "a color that readers use on their own": {
    stays: true,
    list: ({ add }) => {
      const color = add("[/CalRGB << /WhitePoint [0.95 1 1.09] /Mine true >>]");
      return { entry: `/ColorSpace << /DefaultRGB ${color} >>`, resources: ["", `/ColorSpace << /DefaultRGB ${color} >>`] };
    },
  },
};
for (const [kind, { stays, list }] of Object.entries(IN_FORM))
  ODD[`the form lists ${kind}`] = () =>
    one(
      [1],
      [],
      write((parts) => {
        const { entry, ...rest } = list(parts);
        const field = parts.add("<< /Type /Annot /Subtype /Widget /Rect [9 9 60 30] /FT /Tx /T (field) >>");
        return { ...rest, annotations: [[field], []], catalog: `/AcroForm << /Fields [${field}] /DR << ${entry} >> >>` };
      }),
      stays ? { has: ["/Mine"] } : { lacks: ["/Mine"] },
    );
ODD["the label of a page with a kind, a start and a text"] = () =>
  one(
    [2],
    [],
    write(() => ({ catalog: `/PageLabels << /Nums [0 << /S /D /P (${KEPT}) >> 1 << /S /r /St 4 /P (${SECRET}) >>] >>` })),
    { has: ["/S /r", "/St 4", SECRET], lacks: [KEPT, "/S /D"] },
  );
/** No page lists this comment, so nobody compares its list with what the pages use. */
ODD["a comment in the action at the start, with a list that page 2 uses"] = () =>
  one(
    [1],
    [removed("Annot.DR")],
    write(({ draft }) => {
      const hidden = `${draft.pdf.stream("/Type /XObject /Subtype /Form /BBox [0 0 9 9]", `% ${SECRET}`)} 0 R`;
      const list = `<< /XObject << /Pic ${hidden} >> >>`;
      return {
        resources: ["", `/XObject << /Pic ${hidden} >>`],
        catalog: `/OpenAction << /S /Hide /T << /Type /Annot /Subtype /Square /Rect [0 0 9 9] /DR ${list} >> >>`,
      };
    }),
    { lacks: [SECRET] },
  );
/** The window of a comment as Acrobat and macOS write it: without a place. */
for (const listed of [true, false])
  ODD[`the window of a comment without a place, ${listed ? "listed on its page" : "which only the comment names"}`] = () =>
    one(
      [1],
      [],
      write(({ draft }) => {
        const window = (text: string) => {
          const [note, popup] = [draft.pdf.reserve(), draft.pdf.reserve()];
          draft.pdf.set(note, comment(`/Contents (${text}) /Popup ${popup} 0 R`));
          draft.pdf.set(popup, `<< /Type /Annot /Subtype /Popup /Open false /Mine (${text} window) /Parent ${note} 0 R >>`);
          return listed ? [`${note} 0 R`, `${popup} 0 R`] : [`${note} 0 R`];
        };
        return { annotations: [window(KEPT), window(SECRET)] };
      }),
      { has: [KEPT, `${KEPT} window`], lacks: [SECRET] },
    );
for (const key of ["Kids", "Parent", "P", "Pg"])
  ODD[`${key} of a border that names a comment of another page`] = () =>
    one(
      [1],
      [removed(`Object.${key}`)],
      write(({ add }) => {
        const other = add(comment(`/Contents (${SECRET})`));
        return { annotations: [[add(comment(`/BS << /W 1 /${key} ${other} >>`))], [other]] };
      }),
      { lacks: [SECRET] },
    );

/** Buttons of one field on both pages, with a text for each in the order of the buttons. */
for (const [kind, flags] of [
  ["radio buttons", 49152],
  ["a check box", 0],
] as const)
  for (const chosen of [0, 1])
    ODD[`${kind} on both pages with a text for each, and the one on page ${chosen + 1} is chosen`] = () =>
      one(
        [2],
        chosen === 1 ? [] : [removed("Annot.V")],
        write(({ add, draft }) => {
          const field = draft.pdf.reserve();
          const look = `${draft.pdf.stream("/Type /XObject /Subtype /Form /BBox [0 0 9 9]", "% look")} 0 R`;
          const places = [0, 1].map((at) =>
            add(
              `<< /Type /Annot /Subtype /Widget /Rect [9 9 20 20] /Parent ${field} 0 R /AS /${at === chosen ? at : "Off"} /AP << /N << /${at} ${look} /Off ${look} >> >> >>`,
            ),
          );
          draft.pdf.set(
            field,
            `<< /FT /Btn /Ff ${flags} /T (choice) /V /${chosen} /Opt [(${KEPT}) (${SECRET})] /Kids [${places.join(" ")}] >>`,
          );
          return { annotations: [[places[0]!], [places[1]!]], catalog: `/AcroForm << /Fields [${field} 0 R] >>` };
        }),
        { has: [`/Opt [ (${SECRET}) ]`, chosen === 1 ? "/V /1" : "/V /Off"], lacks: [KEPT] },
      );
/** The options of a choice are for every place that shows it. */
ODD["a choice on both pages with its options"] = () =>
  one(
    [1],
    [],
    write(({ add, draft }) => {
      const field = draft.pdf.reserve();
      const places = [0, 1].map(() => add(`<< /Type /Annot /Subtype /Widget /Rect [9 9 20 20] /Parent ${field} 0 R >>`));
      draft.pdf.set(field, `<< /FT /Ch /T (choice) /V (second) /Opt [(first) (second)] /Kids [${places.join(" ")}] >>`);
      return { annotations: [[places[0]!], [places[1]!]], catalog: `/AcroForm << /Fields [${field} 0 R] >>` };
    }),
    { has: ["(first)", "/V (second)"] },
  );
ODD["texts of buttons that stand above two fields"] = () =>
  refused(
    write(({ add, draft }) => {
      const [group, ...fields] = [draft.pdf.reserve(), draft.pdf.reserve(), draft.pdf.reserve()];
      const places = fields.map((field) => {
        const place = add(`<< /Type /Annot /Subtype /Widget /Rect [9 9 20 20] /Parent ${field} 0 R /AS /Off >>`);
        draft.pdf.set(field, `<< /T (field ${field}) /Parent ${group} 0 R /Kids [${place}] >>`);
        return place;
      });
      draft.pdf.set(group!, `<< /FT /Btn /T (group) /Opt [(${SECRET})] /Kids [${fields.map((field) => `${field} 0 R`).join(" ")}] >>`);
      return { annotations: [[places[0]!], [places[1]!]], catalog: `/AcroForm << /Fields [${group} 0 R] >>` };
    }),
  );
/** The document names a comment of page 2 where something else belongs. */
const GAPS: Record<string, { entry: string; make: (comment: string, pages: readonly string[]) => Written }> = {
  "in the list of attached files": { entry: "AF", make: (comment) => ({ catalog: `/AF [${comment}]` }) },
  "in the names of attached files": {
    entry: "Names.EmbeddedFiles",
    make: (comment) => ({ catalog: `/Names << /EmbeddedFiles << /Names [(name) ${comment}] >> >>` }),
  },
};
for (const [place, { entry, make }] of Object.entries(GAPS))
  ODD[`a comment of the other page ${place}`] = () =>
    one(
      [1],
      [removed(entry)],
      write(({ add, pages }) => {
        const own = add(comment(`/Contents (${SECRET})`));
        return { ...make(own, pages), annotations: [[], [own]] };
      }),
      { lacks: [SECRET] },
    );
ODD["another page in the list of comments"] = () =>
  one(
    [1],
    [removed("Page.Annots"), removed("Private")],
    write(({ pages }) => ({ page: ["", `/Subtype /Text /Rect [9 9 20 20] /Mine (${SECRET})`], annotations: [[pages[1]], []] })),
    { lacks: [SECRET] },
  );
/** Trees that no program should write. They go like any other, and never stop the rest. */
const STRANGE: Record<string, (tag: string, parts: Parts) => string> = {
  "a tag behind two references": (tag, { add }) => `<< /K [${add(tag)}] >>`,
  "a tag with its page behind two references": (_, { add, pages }) => `<< /K << /S /P /Pg ${add(pages[0])} /K 0 >> >>`,
  "a list of names without names": (tag, { add }) => `<< /K ${tag} /IDTree << /Dests ${add("<< >>")} >> >>`,
  "two tags of the same name": (tag) => `<< /K [${tag} << /S /P /ID (name) >> << /S /P /ID (name) >>] >>`,
  "a tag that stands in itself": (_, { draft }) => {
    const own = draft.pdf.reserve();
    draft.pdf.set(own, `<< /S /P /K [${own} 0 R] >>`);
    return `<< /K ${own} 0 R >>`;
  },
  "10,000 tags, each inside the one before": (tag, { add }) =>
    `<< /K ${Array.from({ length: 10_000 }).reduce<string>((inner) => add(`<< /S /P /K ${inner} >>`), tag)} >>`,
  "a list in the place of the tree": (tag) => `[${tag}]`,
  "a number in the place of the tree": () => "5",
  "a page in the place of the tree": (_, { pages }) => pages[1],
};
for (const [kind, make] of Object.entries(STRANGE))
  ODD[`tags: ${kind}`] = () =>
    one(
      [1],
      [removed("StructTreeRoot")],
      write((parts) => {
        const tag = parts.add(`<< /Type /StructElem /S /P /Pg ${parts.pages[1]} /K 0 /Alt (${SECRET}) >>`);
        return { catalog: `/StructTreeRoot ${parts.add(make(tag, parts))} /MarkInfo << /Marked true >>` };
      }),
      untagged,
    );
/** Something of page 2 in the tree. What leads to it from page 1 looks like a part of a tag. */
const FOREIGN: Record<string, (parts: Parts) => { object: string; root: (page: string) => string }> = {
  "an action that names a field, in the place of a tag": ({ add }) => {
    const object = add(`<< /S /Hide /T (${SECRET}) >>`);
    return { object, root: () => `/K [${object}]` };
  },
  "data of a program, in the place of a tag": ({ add }) => {
    const object = add(`<< /S /P /T (${SECRET}) >>`);
    return { object, root: () => `/K [${object}]` };
  },
  "a tag of page 2 as attributes": ({ add, pages }) => {
    const object = add(`<< /S /P /Pg ${pages[1]} /K 0 /ActualText (${SECRET}) >>`);
    return { object, root: (page) => `/K [<< /S /P /Pg ${page} /K 0 /A ${object} >> ${object}]` };
  },
  "a tag of page 2 as shared attributes": ({ add, pages }) => {
    const object = add(`<< /S /P /Pg ${pages[1]} /K 0 /ActualText (${SECRET}) >>`);
    return { object, root: (page) => `/K [<< /S /P /Pg ${page} /K 0 /C /Mine >> ${object}] /ClassMap << /Mine ${object} >>` };
  },
};
for (const [kind, make] of Object.entries(FOREIGN))
  ODD[`tags: ${kind}`] = () =>
    one(
      [1],
      [removed("StructTreeRoot")],
      write((parts) => {
        const { object, root } = make(parts);
        return {
          page: ["", `/PieceInfo << /Mine << /Private ${object} >> >>`],
          catalog: `/StructTreeRoot << /Type /StructTreeRoot ${root(parts.pages[0])} >>`,
        };
      }),
      untagged,
    );
ODD["everything that leads into the tags"] = () =>
  one(
    [1],
    [{ code: "links_removed", count: 1 }, removed("StructTreeRoot")],
    withTags(tagOf, ({ first }, { draft, pages }) => {
      const jump = (entries: string) =>
        `<< /Type /Annot /Subtype /Link /Rect [9 9 20 20] /StructParent 2 /A << /S /GoTo ${entries} /SD [${first} /Fit] >> >>`;
      const drawing = draft.pdf.stream("/Type /XObject /Subtype /Form /BBox [0 0 9 9] /StructParents 3 /StructParent 4", "% look");
      return {
        content: "/Mine Do",
        resources: [`/XObject << /Mine ${drawing} 0 R >>`, ""],
        annotations: [[jump(`/D [${pages[0]} /Fit]`), jump("")], []],
        catalog: "/MarkInfo << /Marked true /Suspects true /UserProperties true /Mine (own) >>",
      };
    }),
    { has: ["/D [", "(own)"], lacks: [...untagged.lacks, "/SD", "/Suspects", "/UserProperties"] },
  );
/** The tags are wrong here, and the comment is not. */
const NO_TAG: Record<string, (tag: string, comment: string) => string> = {
  "in the tree": (tag, comment) => `/K [${tag} ${comment}]`,
  "in the list by number": (tag, comment) => `/K [${tag}] /ParentTree << /Nums [0 [${tag}] 1 ${comment}] >>`,
  "in the list by number, among tags": (tag, comment) => `/K [${tag}] /ParentTree << /Nums [0 [${tag} ${comment}]] >>`,
  "in the list by name": (tag, comment) => `/K [${tag}] /IDTree << /Names [(name) ${comment}] >>`,
};
for (const [place, make] of Object.entries(NO_TAG))
  ODD[`a comment in the place of a tag, ${place}`] = () =>
    one(
      [1],
      [removed("StructTreeRoot")],
      write(({ add, pages }) => {
        const own = add(comment(`/Contents (${KEPT})`));
        const tag = add(`<< /Type /StructElem /S /P /Pg ${pages[0]} /K 0 /Alt (${SECRET}) >>`);
        return { annotations: [[own], []], catalog: `/StructTreeRoot << /Type /StructTreeRoot ${make(tag, own)} >>` };
      }),
      secret,
    );
ODD["a layer in the place of a tag, which a bookmark switches"] = () =>
  one(
    [1],
    [removed("StructTreeRoot")],
    write((parts) => {
      const { draft, add, pages } = parts;
      const own = layer(parts, KEPT);
      const root = draft.pdf.reserve();
      const mark = add(`<< /Title (switch) /Parent ${root} 0 R /A << /S /SetOCGState /State [/ON ${own}] >> >>`);
      draft.pdf.set(root, `<< /Type /Outlines /First ${mark} /Last ${mark} /Count 1 >>`);
      const tag = add(`<< /Type /StructElem /S /P /Pg ${pages[0]} /K ${own} /Alt (${SECRET}) >>`);
      return {
        catalog: `/Outlines ${root} 0 R /OCProperties << /OCGs [${own}] /D << >> >> /StructTreeRoot << /Type /StructTreeRoot /K [${tag}] >>`,
      };
    }),
    secret,
  );
/**
 * A program deleted a button and left its place in the list. The other buttons keep their texts, also when all pages stay. A value that
 * was the position of the lost button names none any more.
 */
for (const empty of ["null", "9999 0 R"])
  for (const chosen of [0, 1])
    for (const flags of [0, 49152])
      for (const pages of [[1], [1, 2], [3]])
        ODD[`${flags ? "radio buttons" : "a check box"} with the empty place ${empty}, value ${chosen}, pages ${pages}`] = () =>
          one(
            pages,
            chosen === 1 && pages[0] === 1 ? [] : [removed("Annot.V")],
            withThreePages(({ add, draft }) => {
              const field = draft.pdf.reserve();
              const look = `${draft.pdf.stream("/Type /XObject /Subtype /Form /BBox [0 0 9 9]", "% look")} 0 R`;
              const button = (at: number) =>
                add(
                  `<< /Type /Annot /Subtype /Widget /Rect [9 9 20 20] /Parent ${field} 0 R /AS /${at === chosen ? at : "Off"} /AP << /N << /${at} ${look} /Off ${look} >> >> >>`,
                );
              const places = [button(1), button(2)];
              draft.pdf.set(
                field,
                `<< /FT /Btn /Ff ${flags} /T (choice) /V /${chosen} /Opt [(no) (yes) (maybe)] /Kids [${empty} ${places.join(" ")}] >>`,
              );
              return { annotations: [[places[0]!], [], [places[1]!]], catalog: `/AcroForm << /Fields [${field} 0 R] >>` };
            }),
            {
              has: [
                pages[0] === 3
                  ? "/Opt [ (maybe) ]"
                  : pages.length === 1 || !pages.includes(3)
                    ? "/Opt [ (yes) ]"
                    : "/Opt [ (yes) (maybe) ]",
              ],
              lacks: ["(no)"],
            },
          );
/** A button without a text of its own. Readers take the number of its state for a position in the list, which gets shorter. */
type Buttons = { texts: string; states: [string, string, string]; value: string; pages: number[]; empty?: boolean };
const buttons = ({ texts, states, value, pages, empty = false }: Buttons, flags: number, expected: Odd["expected"], has: string[] = []) =>
  one(
    pages,
    expected,
    withThreePages(({ add, draft }) => {
      const field = draft.pdf.reserve();
      const look = `${draft.pdf.stream("/Type /XObject /Subtype /Form /BBox [0 0 9 9]", "% look")} 0 R`;
      const places = states.map((state) =>
        add(
          `<< /Type /Annot /Subtype /Widget /Rect [9 9 20 20] /Parent ${field} 0 R /AS /${state === value ? state : "Off"} /AP << /N << /${state} ${look} /Off ${look} >> >> >>`,
        ),
      );
      const listed = empty ? ["null", ...places.slice(1)] : places;
      draft.pdf.set(field, `<< /FT /Btn /Ff ${flags} /T (choice) /V /${value} /Opt ${texts} /Kids [${listed.join(" ")}] >>`);
      return {
        annotations: places.map((place, at) => (empty && at === 0 ? [] : [place])),
        catalog: `/AcroForm << /Fields [${field} 0 R] >>`,
      };
    }),
    { has: [`/V /${value}`, ...has] },
  );
const NUMBERS: Buttons["states"] = ["0", "1", "2"];
for (const [kind, flags] of [
  ["radio buttons", 49152],
  ["a check box", 0],
] as const) {
  for (const gap of ["null", "9999 0 R", "5"]) {
    const texts = `[(no) ${gap} (maybe)]`;
    const named = `${kind} with ${gap} in the place of a text`;
    ODD[`${named}, and the button before it goes`] = () =>
      buttons({ texts, states: NUMBERS, value: "1", pages: [2, 3] }, flags, "UNSUPPORTED");
    ODD[`${named}, and the button behind it goes`] = () => buttons({ texts, states: NUMBERS, value: "1", pages: [1, 2] }, flags, []);
    ODD[`${named}, and names as states`] = () => buttons({ texts, states: ["A", "B", "C"], value: "B", pages: [2, 3] }, flags, []);
    ODD[`${named}, behind an empty place for a button`] = () =>
      buttons({ texts, states: NUMBERS, value: "1", pages: [1, 2, 3], empty: true }, flags, [removed("Annot.Opt"), removed("Annot.V")]);
  }
  ODD[`${kind} with fewer texts than buttons`] = () =>
    buttons({ texts: "[(no) (yes)]", states: ["0", "2", "1"], value: "1", pages: [2, 3] }, flags, "UNSUPPORTED");
  ODD[`${kind} without a text, in the same state as a button that goes`] = () =>
    buttons({ texts: "[(no) null (maybe)]", states: ["A", "A", "C"], value: "A", pages: [2, 3] }, flags, "UNSUPPORTED");
  ODD[`${kind} in the same state with other texts, and the first one goes`] = () =>
    buttons({ texts: "[(no) (yes) (maybe)]", states: ["A", "A", "C"], value: "A", pages: [2, 3] }, flags, [removed("Annot.V")]);
  ODD[`${kind} with a text for each, and numbers as states in another order`] = () =>
    buttons({ texts: "[(no) (yes) (maybe)]", states: ["2", "0", "1"], value: "1", pages: [2, 3] }, flags, [], ["/Opt [ (yes) (maybe) ]"]);
}
/** The position of a comment on its page says in which attached file the jump goes on. */
for (const [kind, target, expected] of [
  ["the second comment", 1, []],
  ["the empty place", 0, [{ code: "links_removed", count: 1 }]],
] as const)
  ODD[`a jump into the attached file of ${kind} of a page, behind an empty place`] = () =>
    one(
      [2, 1],
      [...expected],
      write(({ draft, pages }) => {
        const file = draft.file("inner.pdf", "inner");
        const jump = `<< /Type /Annot /Subtype /Link /Rect [9 9 20 20] /A << /S /GoToE /D [0 /Fit] /T << /R /C /P 1 /A ${target} >> >> /P ${pages[0]} >>`;
        return { annotations: [[jump], ["null", `<< /Type /Annot /Subtype /FileAttachment /Rect [9 9 20 20] /FS ${file} 0 R >>`]] };
      }),
      target === 1 ? { has: ["/P 0", "/A 0"] } : { lacks: ["/GoToE"] },
    );
ODD["a button that its field does not list, with texts for the buttons"] = () =>
  refused(
    write(({ add, draft }) => {
      const field = draft.pdf.reserve();
      const places = [0, 1].map(() => add(`<< /Type /Annot /Subtype /Widget /Rect [9 9 20 20] /Parent ${field} 0 R /AS /Off >>`));
      draft.pdf.set(field, `<< /FT /Btn /T (choice) /Opt [(${SECRET}) (${KEPT})] /Kids [${places[1]}] >>`);
      return { annotations: [[places[0]!], [places[1]!]], catalog: `/AcroForm << /Fields [${field} 0 R] >>` };
    }),
  );
ODD["an empty place among the buttons of a field below the one with the texts"] = () =>
  refused(
    write(({ add, draft }) => {
      const [group, field] = [draft.pdf.reserve(), draft.pdf.reserve()];
      const place = add(`<< /Type /Annot /Subtype /Widget /Rect [9 9 20 20] /Parent ${field} 0 R /AS /Off >>`);
      draft.pdf.set(field, `<< /T (choice) /Parent ${group} 0 R /Kids [null ${place}] >>`);
      draft.pdf.set(group, `<< /FT /Btn /T (group) /Opt [(no) (yes)] /Kids [${field} 0 R] >>`);
      return { annotations: [[place], []], catalog: `/AcroForm << /Fields [${group} 0 R] >>` };
    }),
  );
