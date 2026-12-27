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
    refused(withTags((page) => `<< /Type /StructElem /Pg ${page} /K 0 /ActualText (${SECRET}) >>`)),
  "a tag behind two references": () => refused(withTags(tagOf, undefined, (tag, { add }) => add(tag))),
  "a tag with its page behind two references": () => refused(withTags((page, { add }) => tagOf(add(page)))),
  "a tag that names a font as its page": () => refused(withTags((_, { draft }) => tagOf(`${draft.font} 0 R`))),
  "a tag without a page": () => refused(withTags(() => `<< /Type /StructElem /S /P /K 0 /ActualText (${SECRET}) >>`)),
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
      [{ code: "layers_removed", layers: ["listed"] }],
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
      [{ code: "layers_removed", layers: ["A", "A1", "C", "C1"] }],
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
      [{ code: "layers_removed", layers: ["B", "B1"] }],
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
