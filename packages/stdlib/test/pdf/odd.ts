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
  listed = (tag: string, _: Parts) => tag,
) =>
  write((parts) => {
    const { add, pages } = parts;
    const first = add(`<< /Type /StructElem /S /P /Pg ${pages[0]} /K 0 /ActualText (${KEPT}) >>`);
    const other = add(second(pages[1], parts));
    const written = more({ first, second: other }, parts);
    return {
      ...written,
      page: ["/StructParents 0", "/StructParents 1"],
      catalog: `/StructTreeRoot << /Type /StructTreeRoot /K [${first} ${other}] /ParentTree << /Nums [0 [${first}] 1 [${listed(other, parts)}]] >> >> ${written.catalog ?? ""}`,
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
const refused = (bytes: Uint8Array) => one([1], "UNSUPPORTED", bytes);
/** Nobody knows the page of this tag, so it goes. */
const placeless = (second: Parameters<typeof withTags>[0]) =>
  one([1], [{ code: "document_entry_removed", entry: "StructElem.K" }], withTags(second), secret);

/** Something in these tags is written in a way that no table knows. All tags go, and the rest stays. */
const untagged = (bytes: Uint8Array, lacks = [SECRET]) => one([1], [removed("StructTreeRoot")], bytes, { lacks });

export const ODD: Record<string, () => Odd> = {
  "a bookmark that leads to a tag": () =>
    one(
      [1],
      [{ code: "bookmarks_removed", count: 1 }],
      withTags(tagOf, ({ second }, parts) => ({ catalog: bookmark(parts, `/Dest [${second} /Fit]`) })),
      secret,
    ),
  "a bookmark with an action that leads to a tag": () =>
    one(
      [1],
      [{ code: "bookmarks_removed", count: 1 }],
      withTags(tagOf, ({ second }, parts) => ({ catalog: bookmark(parts, `/A << /S /GoTo /D [${second} /Fit] >>`) })),
      secret,
    ),
  "a bookmark for a tag that lists only its parts": () =>
    one(
      [1],
      [{ code: "bookmarks_removed", count: 1 }],
      withTags(
        (page) => `<< /Type /StructElem /S /P /K [<< /Type /MCR /Pg ${page} /MCID 0 >>] /ActualText (${SECRET}) >>`,
        ({ second }, parts) => ({ catalog: bookmark(parts, `/SE ${second}`) }),
      ),
      secret,
    ),
  "a bookmark for the tag of a link, which names no page": () =>
    one(
      [1],
      [{ code: "bookmarks_removed", count: 1 }],
      write((parts) => {
        const link = parts.add("<< /Type /Annot /Subtype /Link /Rect [9 9 20 20] /A << /S /URI /URI (https://example.com/) >> >>");
        const first = parts.add(`<< /Type /StructElem /S /P /Pg ${parts.pages[0]} /K 0 /ActualText (${KEPT}) >>`);
        const tag = parts.add(`<< /Type /StructElem /S /Link /K << /Type /OBJR /Obj ${link} >> /Alt (${SECRET}) >>`);
        return {
          annotations: [[], [link]],
          catalog: `/StructTreeRoot << /Type /StructTreeRoot /K [${first} ${tag}] >> ${bookmark(parts, `/SE ${tag}`)}`,
        };
      }),
      secret,
    ),
  "a named place that leads to a tag": () =>
    one(
      [1],
      [
        { code: "bookmarks_removed", count: 1 },
        { code: "destinations_removed", count: 1 },
      ],
      withTags(tagOf, ({ second }, parts) => ({
        catalog: `/Names << /Dests << /Names [(${SECRET} place) [${second} /Fit]] >> >> ${bookmark(parts, `/Dest (${SECRET} place)`)}`,
      })),
      secret,
    ),
  "a bookmark that leads to a tag of a page that stays": () =>
    one(
      [1],
      [],
      withTags(tagOf, ({ first }, parts) => ({ catalog: bookmark(parts, `/Dest [${first} /Fit]`) })),
      {
        has: [KEPT, `${SECRET} title`],
      },
    ),
  "a tag that does not say what it is": () =>
    untagged(withTags((page) => `<< /Type /StructElem /Pg ${page} /K 0 /ActualText (${SECRET}) >>`)),
  "a tag behind two references": () => refused(withTags(tagOf, undefined, (tag, { add }) => add(tag))),
  "a tag with its page behind two references": () => refused(withTags((page, { add }) => tagOf(add(page)))),
  "a tag that names a font as its page": () =>
    untagged(
      withTags((_, { draft }) => tagOf(`${draft.font} 0 R`)),
      [SECRET, KEPT],
    ),
  "a tag that names a page that is not in the file": () => placeless(() => tagOf("999 0 R")),
  "a tag without a page": () => placeless(() => `<< /Type /StructElem /S /P /K 0 /ActualText (${SECRET}) >>`),
  "a tag with content that names its page and with other content": () =>
    one(
      [1],
      [
        { code: "document_entry_removed", entry: "StructElem.K" },
        { code: "tag_texts_kept", count: 1 },
      ],
      write(({ pages }) => {
        const tag = `<< /Type /StructElem /S /P /K [<< /Type /MCR /Pg ${pages[0]} /MCID 0 >> 5 << /Type /MCR /MCID 7 >>] /Alt (${KEPT}) >>`;
        return { catalog: `/StructTreeRoot << /Type /StructTreeRoot /K [${tag}] >>` };
      }),
      { has: [KEPT], lacks: ["/MCID 7"] },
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
  "a tag for a link that names another page": () =>
    one(
      [1],
      [],
      write(({ add, draft, pages }) => {
        const link = add(
          "<< /Type /Annot /Subtype /Link /Rect [9 9 20 20] /StructParent 0 /A << /S /URI /URI (https://example.com/) >> >>",
        );
        const tag = draft.pdf.reserve();
        draft.pdf.set(tag, `<< /Type /StructElem /S /Link /Pg ${pages[1]} /K << /Type /OBJR /Obj ${link} >> /Alt (${KEPT}) >>`);
        return {
          annotations: [[link], []],
          catalog: `/StructTreeRoot << /Type /StructTreeRoot /K [${tag} 0 R] /ParentTree << /Nums [0 ${tag} 0 R] >> >>`,
        };
      }),
      { has: [KEPT] },
    ),
  "a tag for a comment that no page lists": () =>
    one(
      [1],
      [],
      write(({ add, pages }) => {
        const lost = add(comment(`/P ${pages[1]} /Contents (${SECRET})`));
        const first = add(`<< /Type /StructElem /S /P /Pg ${pages[0]} /K 0 /ActualText (${KEPT}) >>`);
        const second = add(`<< /Type /StructElem /S /Annot /Pg ${pages[0]} /K << /Type /OBJR /Obj ${lost} >> /ActualText (${SECRET}) >>`);
        return { catalog: `/StructTreeRoot << /Type /StructTreeRoot /K [${first} ${second}] >>` };
      }),
      secret,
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
/** A tag of page 1 with a picture. Its page draws it, or only the other one does. */
const PARTS: Record<string, (picture: string, page: string) => string> = {
  "an object": (picture, page) => `<< /Type /OBJR /Pg ${page} /Obj ${picture} >>`,
  "a part of its content": (picture, page) => `<< /Type /MCR /Pg ${page} /Stm ${picture} /MCID 0 >>`,
};
for (const [kind, part] of Object.entries(PARTS))
  for (const shown of [true, false])
    for (const single of [true, false])
      ODD[`${single ? "a tag" : "one part of a tag"} names a picture as ${kind}, and its page ${shown ? "shows it" : "does not"}`] = () =>
        one(
          [1],
          shown ? [] : [removed("StructElem.K")],
          write(({ add, draft, pages }) => {
            const picture = `${draft.pdf.stream("/Type /XObject /Subtype /Form /BBox [0 0 9 9]", `% ${shown ? "drawn here" : SECRET}`)} 0 R`;
            const own = part(picture, pages[0]);
            const tag = add(`<< /Type /StructElem /S /Figure /Pg ${pages[0]} /K ${single ? own : `[0 ${own}]`} /Alt (${KEPT}) >>`);
            const list = `/XObject << /Pic ${picture} >>`;
            return {
              content: shown ? "/Pic Do" : "",
              resources: shown ? [list, ""] : ["", list],
              catalog: `/StructTreeRoot << /Type /StructTreeRoot /K [${tag}] >>`,
            };
          }),
          { has: [KEPT, ...(shown ? ["drawn here"] : [])], lacks: [SECRET] },
        );

/** Ways to say that a tag has nothing on its page. */
const EMPTY: Record<string, (parts: Parts) => string> = {
  "no list": () => "",
  "an empty list": () => "/K []",
  "an empty place": () => "/K [null]",
  "a lost object": () => "/K [999 0 R]",
  "a lost link": () => "/K << /Type /OBJR /Obj 999 0 R >>",
  "a lost link in a list": () => "/K [<< /Type /OBJR /Obj 999 0 R >>]",
  "a list in an object of its own": ({ add }) => `/K ${add("[]")}`,
};
for (const [kind, empty] of Object.entries(EMPTY))
  for (const [where, at] of [
    ["of page 1 behind one of page 2", 0],
    ["of page 2 behind one of page 1", 1],
  ] as const)
    for (const own of [true, false])
      ODD[`an empty tag ${where}, with ${kind}, ${own ? "which names its page" : "in one that names the page"}`] = () =>
        one(
          [1],
          [],
          write((parts) => {
            const { add, pages } = parts;
            const text = (index: number) => add(`<< /Type /StructElem /S /P /Pg ${pages[index]} /K 0 >>`);
            const page = `/Pg ${pages[at]}`;
            const figure = add(`<< /Type /StructElem /S /Figure ${own ? page : ""} ${empty(parts)} /Alt (${at === 0 ? KEPT : SECRET}) >>`);
            const placed = own ? figure : add(`<< /Type /StructElem /S /Sect ${page} /K [${figure}] >>`);
            const tags = at === 0 ? [text(0), text(1), placed, text(1)] : [text(0), placed, text(1)];
            return { catalog: `/StructTreeRoot << /Type /StructTreeRoot /K [${tags.join(" ")}] >>` };
          }),
          at === 0 ? { has: [KEPT] } : { lacks: [SECRET] },
        );

/** Where a cell of a table can name its heading. */
const CELLS: Record<string, { cell: (add: Parts["add"], own: string) => string; root?: string }> = {
  "in its attributes": { cell: (_, headers) => `/A << /O /Table ${headers} >>` },
  "in a list of attributes": { cell: (add, headers) => `/A [${add(`<< /O /Table ${headers} >>`)} 0]` },
  "in a class": { cell: () => "/C /Cell", root: "/ClassMap << /Cell << /O /Table HEADERS >> >>" },
};
for (const [kind, { cell, root = "" }] of Object.entries(CELLS))
  for (const stays of [true, false])
    ODD[`a cell names its heading ${kind}, on ${stays ? "the same page" : "a page that is left out"}`] = () =>
      one(
        [1],
        stays ? [] : [removed("StructElem.Headers")],
        write(({ add, pages }) => {
          const headers = "/Headers [(heading one) (heading two)]";
          const heading = (text: string, page: string) =>
            add(`<< /Type /StructElem /S /TH /Pg ${page} /K 0 /ID (${text}) /A << /O /Table /Scope /Column >> >>`);
          const [one, two] = [heading("heading one", pages[0]), heading("heading two", pages[stays ? 0 : 1])];
          const other = add(`<< /Type /StructElem /S /TD /Pg ${pages[0]} /K 1 ${cell(add, headers)} >>`);
          const ids = `/IDTree << /Names [(heading one) ${one} (heading two) ${two}] >>`;
          return {
            catalog: `/StructTreeRoot << /Type /StructTreeRoot /K [${one} ${two} ${other}] ${ids} ${root.replace("HEADERS", headers)} >>`,
          };
        }),
        { has: ["(heading one)", ...(stays ? ["(heading two)"] : [])], lacks: stays ? [] : ["(heading two)"] },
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
ODD["the number of page 1 leads to a tag of page 2"] = () =>
  one(
    [1],
    [removed("StructTreeRoot.ParentTree")],
    write(({ add, pages }) => {
      const [first, second] = pages.map((page) => add(`<< /Type /StructElem /S /P /Pg ${page} /K 0 >>`));
      return {
        page: ["/StructParents 0", "/StructParents 1"],
        catalog: `/StructTreeRoot << /Type /StructTreeRoot /K [${first} ${second}] /ParentTree << /Nums [0 [${first} ${second}] 1 [${second}]] >> >>`,
      };
    }),
  );
/** The bookmark leads to the tag before the pages are copied. */
ODD["a bookmark for a cell that names a heading of another page"] = () =>
  one(
    [1],
    [removed("StructElem.Headers")],
    write((parts) => {
      const { add, pages } = parts;
      const heading = add(`<< /Type /StructElem /S /TH /Pg ${pages[1]} /K 0 /ID (lost heading) >>`);
      const cell = add(`<< /Type /StructElem /S /TD /Pg ${pages[0]} /K 1 /A << /O /Table /Headers [(lost heading)] >> >>`);
      return { catalog: `/StructTreeRoot << /Type /StructTreeRoot /K [${cell} ${heading}] >> ${bookmark(parts, `/SE ${cell}`)}` };
    }),
    { lacks: ["lost heading"] },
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
/** Where a tag can have a text for people. */
const SAID: Record<string, (text: string, add: Parts["add"]) => [entry: string, root?: string]> = {
  ...Object.fromEntries(["ActualText", "Alt", "E", "T", "Phoneme"].map((key) => [key, (text: string) => [`/${key} ${text}`]])),
  "a summary": (text) => [`/A << /O /Table /Summary ${text} >>`],
  "a short name in a list": (text, add) => [`/A [${add(`<< /O /Table /Short ${add(text)} >>`)} 0]`],
  "a property": (text) => [`/A << /O /UserProperties /P [<< /N (kind) /V ${text} >>] >>`],
  "a shared summary": (text) => ["/C /Wide", `/ClassMap << /Wide << /O /Table /Summary ${text} >> >>`],
  "one of several shared summaries": (text) => ["/C [/Other 0 /Wide 1]", `/ClassMap << /Wide [<< /O /Table /Summary ${text} >> 0] >>`],
};
for (const [key, said] of Object.entries(SAID))
  ODD[`${key} of a tag that covers both pages`] = () =>
    one(
      [1],
      [{ code: "tag_texts_kept", count: 1 }],
      write(({ add, pages }) => {
        const parts = pages.map((page) => `<< /Type /MCR /Pg ${page} /MCID 0 >>`);
        const inner = add(`<< /Type /StructElem /S /Span /K [${parts.join(" ")}] >>`);
        const [entry, root = ""] = said(`(${KEPT} and ${SECRET})`, add);
        const tag = add(`<< /Type /StructElem /S /P /K [${inner}] ${entry} >>`);
        return { catalog: `/StructTreeRoot << /Type /StructTreeRoot /K [${tag}] ${root} >>` };
      }),
      { has: [`${KEPT} and ${SECRET}`] },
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

ODD["shared attributes that only a tag of page 2 uses, or none"] = () =>
  one(
    [1],
    [],
    write(({ add, pages }) => {
      const tags = pages.map((page, index) => add(`<< /Type /StructElem /S /Table /Pg ${page} /K 0 /C /Class${index} >>`));
      const shared = [KEPT, SECRET, `${SECRET} unused`].map((text, index) => `/Class${index} << /O /Table /Summary (${text}) >>`);
      return { catalog: `/StructTreeRoot << /Type /StructTreeRoot /K [${tags.join(" ")}] /ClassMap << ${shared.join(" ")} >> >>` };
    }),
    secret,
  );
ODD["a list that goes on with one of page 2"] = () =>
  one(
    [1],
    [removed("StructElem.ContinuedFrom")],
    write(({ add, pages }) => {
      const list = (page: string, entries: string) => add(`<< /Type /StructElem /S /L /Pg ${page} /K 0 ${entries} >>`);
      const tags = [
        list(pages[0], "/A << /O /List /ListNumbering /Decimal /ContinuedFrom (lost list) >>"),
        list(pages[1], "/ID (lost list)"),
      ];
      return { catalog: `/StructTreeRoot << /Type /StructTreeRoot /K [${tags.join(" ")}] >>` };
    }),
    { lacks: ["lost list"] },
  );
ODD["a text without a page below a tag that goes with page 2"] = () =>
  one(
    [1],
    [removed("StructElem.K")],
    write(({ add, pages }) => {
      const first = add(`<< /Type /StructElem /S /P /Pg ${pages[0]} /K 0 /Alt (${KEPT}) >>`);
      const inside = add(`<< /Type /StructElem /S /P /Pg ${pages[1]} /K 0 >>`);
      const figure = add(`<< /Type /StructElem /S /Figure /Alt (${SECRET}) >>`);
      const part = add(`<< /Type /StructElem /S /Sect /K [${inside} ${figure}] >>`);
      return { catalog: `/StructTreeRoot << /Type /StructTreeRoot /K [${first} ${part}] >>` };
    }),
    secret,
  );
/** Something in the tree that no program should write there, with a picture of page 2 in it. All tags go. */
const BESIDE: Record<string, (hidden: string, parts: Parts) => { tag?: string; root?: string; kid?: string }> = {
  "an object of a tag itself": (hidden) => ({ tag: `/Obj ${hidden}` }),
  "the content of a tag itself": (hidden) => ({ tag: `/Stm ${hidden} /StmOwn ${hidden}` }),
  "an entry that nobody knows": (hidden) => ({ tag: `/Mine ${hidden}` }),
  "a text that is a picture": (hidden) => ({ tag: `/Alt ${hidden}` }),
  "attributes that lead on": (hidden) => ({ tag: `/A << /O /Layout /Mine << /Inside ${hidden} >> >>` }),
  "attributes with a picture in a list": (hidden) => ({ tag: `/A [<< /O /Layout /Mine [0 ${hidden}] >> 0]` }),
  "shared attributes that lead on": (hidden) => ({ root: `/ClassMap << /Mine << /O /Layout /Mine ${hidden} >> >>` }),
  "an entry of the tree that nobody knows": (hidden) => ({ root: `/Mine ${hidden}` }),
  "a name that stands for a picture": (hidden) => ({ root: `/RoleMap << /Mine ${hidden} >>` }),
  "a tag that only another tag names": (hidden, { add }) => ({
    tag: `/Ref ${add(`<< /Type /StructElem /S /P /K << /Type /OBJR /Obj ${hidden} >> /Alt (${SECRET}) >>`)}`,
  }),
  "itself below it": (_, { add, draft }) => {
    const twice = draft.pdf.reserve();
    draft.pdf.set(twice, `<< /Type /StructElem /S /Span /K [${twice} 0 R] >>`);
    return { kid: `<< /Type /StructElem /S /Sect /K [${twice} 0 R ${add("null")}] >>` };
  },
  "a name for a tag that only the list of names has": (_, { pages }) => ({
    tag: "/A << /O /Table /Headers [(heading)] >>",
    kid: `<< /Type /StructElem /S /TH /Pg ${pages[1]} /K 0 >>`,
  }),
  "a page that stands in the tag": (hidden, { pages }) => ({
    tag: "/Alt (text)",
    kid: `<< /Type /StructElem /S /P /Pg << /Type /Page /Mine (${SECRET}) /Inside ${hidden} >> /K [<< /Type /MCR /Pg ${pages[0]} /MCID 5 >>] >>`,
  }),
  "an object that only says that it is a page": (_, { add, pages }) => ({
    kid: `<< /Type /StructElem /S /P /Pg ${add(`<< /Type /Page /Mine (${SECRET}) >>`)} /K [<< /Type /MCR /Pg ${pages[0]} /MCID 5 >>] >>`,
  }),
  "a list of tags for one name": (_, { pages }) => ({
    tag: "/A << /O /Table /Headers [(heading)] >>",
    kid: `<< /Type /StructElem /S /TD /Pg ${pages[1]} /K 0 >>`,
  }),
  "two tags of the same name": (_, { pages, add }) => ({
    tag: "/A << /O /Table /Headers [(heading)] >>",
    kid: `<< /Type /StructElem /S /TR /K [${add(`<< /Type /StructElem /S /TD /ID (heading) /Pg ${pages[0]} /K 0 >>`)} << /Type /StructElem /S /TD /ID (heading) /Pg ${pages[1]} /K 0 >>] >>`,
  }),
};
for (const [kind, make] of Object.entries(BESIDE))
  ODD[`tags with ${kind}`] = () =>
    untagged(
      write((parts) => {
        const { add, draft, pages } = parts;
        const hidden = `${draft.pdf.stream("/Type /XObject /Subtype /Form /BBox [0 0 9 9]", `% ${SECRET}`)} 0 R`;
        const { tag = "", root = "", kid } = make(hidden, parts);
        const other = kid ? add(kid) : "";
        const first = add(`<< /Type /StructElem /S /Figure /Pg ${pages[0]} /K 0 ${tag} >>`);
        const target = kid?.includes("/S /TH") ? other : kid?.includes("/S /TD /Pg") ? `[${other}]` : "";
        const ids = target ? `/IDTree << /Names [(heading) ${target}] >>` : "";
        return {
          resources: ["", `/XObject << /Pic ${hidden} >>`],
          catalog: `/StructTreeRoot << /Type /StructTreeRoot /K [${first} ${other}] ${ids} ${root} >>`,
        };
      }),
      [SECRET, "(heading)"],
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
ODD["what Acrobat says about the file that a part came from, and a font in the attributes"] = () =>
  one(
    [1],
    [removed("StructElem.Info"), removed("StructElem.Metadata"), removed("StructElem.ADBE_FT"), removed("StructElem.font-family")],
    write(({ add, draft, pages }) => {
      const about = `<< /Title (${SECRET}) >>`;
      const metadata = `${draft.pdf.stream("/Type /Metadata /Subtype /XML", `<x>${SECRET}</x>`)} 0 R`;
      const style = `/A << /O /ADBE_FT-Style /font-family ${draft.font} 0 R /font-weight 400 >>`;
      const inner = add(`<< /Type /StructElem /S /P /Pg ${pages[0]} /K 0 /Alt (${KEPT}) ${style} >>`);
      const part = add(`<< /Type /StructElem /S /Part /K [${inner}] /Info ${about} /Metadata ${metadata} /ADBE_FT ${about} >>`);
      return { catalog: `/StructTreeRoot << /Type /StructTreeRoot /K [${part}] >>` };
    }),
    { has: [KEPT, "/font-weight 400"], lacks: [SECRET, "/font-family"] },
  );

/** Something that belongs to page 2, and a tag of page 1 that leads to it. What it looks like fits, but it is not the tag's own. */
const FOREIGN: Record<
  string,
  (parts: Parts) => { object: string; on: "annotations" | "entries" | "layers"; tag?: string; root?: string; file?: string }
> = {
  "a comment as attributes": ({ add }) => {
    const object = add(comment(`/O /Table /Summary (${SECRET})`));
    return { object, on: "annotations", tag: `/A ${object}` };
  },
  "a comment as shared attributes": ({ add }) => {
    const object = add(comment(`/O /Table /Summary (${SECRET})`));
    return { object, on: "annotations", tag: "/C /Mine", root: `/ClassMap << /Mine ${object} >>` };
  },
  "a layer as attributes": (parts) => {
    const object = layer(parts, SECRET);
    return { object, on: "layers", tag: `/A [${object}]` };
  },
  "a layer as shared attributes": (parts) => {
    const object = layer(parts, SECRET);
    return { object, on: "layers", tag: "/C [/Mine 0]", root: `/ClassMap << /Mine [${object}] >>` };
  },
  "data that only a program knows as attributes": ({ add }) => {
    const object = add(`<< /O /Table /Summary (${SECRET}) >>`);
    return { object, on: "entries", tag: `/A ${object}` };
  },
  "a text of a program": ({ add }) => {
    const object = add(`(${SECRET})`);
    return { object, on: "entries", tag: `/Alt ${object}` };
  },
  "a list of a program in the attributes": ({ add }) => {
    const object = add(`[(${SECRET})]`);
    return { object, on: "entries", tag: `/A << /O /Layout /Mine ${object} >>` };
  },
  "names of a program for the kinds of tags": ({ add }) => {
    const object = add(`<< /${SECRET.replaceAll(" ", "")} /P >>`);
    return { object, on: "entries", root: `/RoleMap ${object}` };
  },
  "a comment as an attached file": ({ add }) => {
    const object = add(comment(`/F 4 /Contents (${SECRET})`));
    return { object, on: "annotations", tag: `/AF [${object}]` };
  },
  "a comment with the name of a file as an attached file": ({ add }) => {
    const object = add(comment(`/F (name) /Contents (${SECRET})`));
    return { object, on: "annotations", tag: `/AF ${object}` };
  },
  "a comment that has a file as an attached file": ({ draft, add }) => {
    const file = `${draft.pdf.stream("/Type /EmbeddedFile", SECRET)} 0 R`;
    const object = add(comment(`/F (name) /EF << /F ${file} >> /Contents (${SECRET})`));
    return { object, on: "annotations", tag: `/AF ${object}`, file: "name" };
  },
  "data with the name of a file as an attached file": ({ add }) => {
    const object = add(`<< /F (name) /Mine (${SECRET}) >>`);
    return { object, on: "entries", tag: `/AF ${object}` };
  },
};
for (const [kind, make] of Object.entries(FOREIGN))
  ODD[`tags with ${kind}`] = () => {
    let isLayer = false;
    let lost: string | undefined;
    const bytes = write((parts) => {
      const { object, on, tag = "", root = "", file } = make(parts);
      lost = file;
      isLayer = on === "layers";
      const first = parts.add(`<< /Type /StructElem /S /P /Pg ${parts.pages[0]} /K 0 ${tag} >>`);
      return {
        ...(on === "annotations" ? { annotations: [[], [object]] as [string[], string[]] } : {}),
        ...(on === "entries" ? { page: ["", `/PieceInfo << /Mine << /Private ${object} >> >>`] as [string, string] } : {}),
        resources: ["", on === "layers" ? `/Properties << /Mine ${object} >>` : ""],
        catalog: `${on === "layers" ? `/OCProperties << /OCGs [${object}] /D << >> >>` : ""} /StructTreeRoot << /Type /StructTreeRoot /K [${first}] ${root} >>`,
      };
    });
    const layers = isLayer ? [{ code: "layers_removed", count: 1, layers: [SECRET] }] : [];
    const files = lost === undefined ? [] : [{ code: "attachments_removed", count: 1, files: [lost] }];
    return one([1], [...files, removed("StructTreeRoot"), ...layers], bytes, { lacks: [SECRET, SECRET.replaceAll(" ", "")] });
  };
/** What a part of a tag names must be in the result without the tag. If it is not, this part goes. */
const UNSEEN: Record<
  string,
  (parts: Parts) => { object: string; annotations?: string[]; resources?: string; fonts?: string; as?: string }
> = {
  "a font": ({ draft, add }) => {
    const file = `${draft.pdf.stream("", SECRET)} 0 R`;
    const object = add(
      `<< /Type /Font /Subtype /TrueType /BaseFont /Mine /FontDescriptor << /Type /FontDescriptor /FontName /Mine /FontFile2 ${file} >> >>`,
    );
    return { object, fonts: `/Mine ${object}` };
  },
  "the window of a comment": ({ draft, add }) => {
    const own = draft.pdf.reserve();
    const object = add(`<< /Type /Annot /Subtype /Popup /Rect [9 9 60 30] /Parent ${own} 0 R /Mine (${SECRET}) >>`);
    draft.pdf.set(own, comment(`/Popup ${object}`));
    return { object, annotations: [`${own} 0 R`] };
  },
  "a measure": ({ add }) => {
    const object = add(`<< /Type /Measure /Subtype /RL /R (${SECRET}) >>`);
    return { object, annotations: [comment(`/Measure ${object}`)] };
  },
  "more about a color": ({ add }) => {
    const object = add(`<< /Subtype /NChannel /Mine (${SECRET}) >>`);
    return {
      object,
      resources: `/ColorSpace << /Mine [/DeviceN [/Spot] /DeviceGray << /FunctionType 2 /N 1 /Domain [0 1] >> ${object}] >>`,
    };
  },
  "a comment that no page lists": ({ add }) => ({ object: add(comment(`/Contents (${SECRET})`)) }),
  "a picture that owns the content": ({ draft }) => {
    const object = `${draft.pdf.stream("/Type /XObject /Subtype /Form /BBox [0 0 9 9]", `% ${SECRET}`)} 0 R`;
    return { object, resources: `/XObject << /Pic ${object} >>`, as: "/Type /MCR /MCID 0 /StmOwn" };
  },
};
for (const [kind, make] of Object.entries(UNSEEN))
  ODD[`a part of a tag that is ${kind}`] = () =>
    one(
      [1],
      [removed("StructElem.K")],
      write((parts) => {
        const { object, annotations = [], resources = "", fonts = "", as = "/Type /OBJR /Obj" } = make(parts);
        const first = parts.add(
          `<< /Type /StructElem /S /P /Pg ${parts.pages[0]} /K [0 << ${as} ${object} /Pg ${parts.pages[0]} >>] /Alt (${KEPT}) >>`,
        );
        return {
          annotations: [[], annotations],
          resources: ["", resources],
          fonts: ["", fonts],
          catalog: `/StructTreeRoot << /Type /StructTreeRoot /K [${first}] >>`,
        };
      }),
      secret,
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
/** Every entry that ISO 32000-2 has for tags. If the table lacks one of them, the tags of this file are gone. */
ODD["tags with every entry of the standard"] = () =>
  one(
    [1],
    [],
    write(({ draft, add, pages }) => {
      const look = `${draft.pdf.stream("/Type /XObject /Subtype /Form /BBox [0 0 9 9]", "% look")} 0 R`;
      const stamp = add(`<< /Type /Annot /Subtype /Stamp /Rect [9 9 20 20] /AP << /N ${look} >> /StructParent 1 >>`);
      const file = (text: string) => draft.file(text, text);
      const space = add(
        `<< /Type /Namespace /NS (space) /Schema ${file("schema")} 0 R /RoleMapNS << /Own /P /Other [/P ${add("<< /Type /Namespace /NS (standard) >>")}] >> >>`,
      );
      const [root, tag, other] = [draft.pdf.reserve(), draft.pdf.reserve(), draft.pdf.reserve()];
      const drawing = `<< /Type /MCR /Pg ${pages[0]} /Stm ${look} /StmOwn ${stamp} /MCID 0 >>`;
      const content = `<< /Type /MCR /Pg ${pages[0]} /MCID 1 >>`;
      draft.pdf.set(
        tag,
        `<< /Type /StructElem /S /TD /P ${root} 0 R /ID (cell) /Ref [${other} 0 R] /Pg ${pages[0]} /K [0 ${drawing} ${content} << /Type /OBJR /Pg ${pages[0]} /Obj ${stamp} >>] /A [<< /O /Table /Headers [(heading)] /Summary (summary) /Short (short) >> 0 << /O /NSO /NS ${space} /Own (own) >>] /C [/Shared 0] /R 1 /T (title) /Lang (en) /Alt (${KEPT}) /E (long form) /ActualText (actual) /AF [${file("formula")} 0 R] /NS ${space} /PhoneticAlphabet /ipa /Phoneme (phoneme) >>`,
      );
      draft.pdf.set(
        other,
        `<< /Type /StructElem /S /TH /P ${root} 0 R /ID (heading) /Pg ${pages[0]} /K 2 /A << /O /List /ListNumbering /Decimal /ContinuedList true /ContinuedFrom (cell) >> >>`,
      );
      const shared = "<< /O /UserProperties /P [<< /N (property) /V 1 /F (one) /H false >>] >>";
      draft.pdf.set(
        root,
        `<< /Type /StructTreeRoot /K [${tag} 0 R ${other} 0 R] /IDTree << /Names [(cell) ${tag} 0 R (heading) ${other} 0 R] >> /ParentTree << /Nums [0 [${tag} 0 R ${tag} 0 R ${other} 0 R] 1 ${tag} 0 R] >> /ParentTreeNextKey 2 /RoleMap << /Headline /H1 >> /ClassMap << /Shared ${shared} >> /Namespaces [${space}] /PronunciationLexicon [${file("lexicon")} 0 R] /AF [${file("source")} 0 R] >>`,
      );
      return { page: ["/StructParents 0", ""], annotations: [[stamp], []], catalog: `/StructTreeRoot ${root} 0 R` };
    }),
    {
      has: [
        "/StmOwn",
        "/PhoneticAlphabet",
        "/ContinuedFrom",
        "/RoleMapNS",
        "/ClassMap",
        "/PronunciationLexicon",
        "/ParentTreeNextKey",
        KEPT,
      ],
      lacks: [],
    },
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
