import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Draft } from "../../test/pdf/collection";
import { asAppended } from "../../test/pdf/compare";
import { readPdfjs } from "../../test/pdf/readers";
import { WORDS } from "../../test/pdf/words";
import type { Result } from "../result";
import { type PdfAppendError, type PdfAppendedFile, type PdfAppendNotice, pdf } from ".";

setDefaultTimeout(60_000);

const plain = (pages: number) => {
  const draft = new Draft("plain");
  for (let page = 0; page < pages; page++) draft.page();
  return draft.build();
};
const [one, three] = [plain(1), plain(3)];
const data = <T>(result: Result<T, PdfAppendError>): T => {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.data;
};
/** The file joined behind another one and with itself. A file with form fields cannot stand there. */
const behind = async (file: Uint8Array): Promise<Record<string, PdfAppendedFile>> => ({
  second: data(await pdf.append([three, file])),
  twice: data(await pdf.append([file, file])),
});
/** The file as the only one or in front. */
const alone = async (file: Uint8Array): Promise<Record<string, PdfAppendedFile>> => ({
  first: data(await pdf.append([file, one])),
  moved: asAppended(data(await pdf.reorderPages(file, [2, 1]))),
  turned: asAppended(data(await pdf.rotatePages(file, { degrees: 90 }))),
});
/** Every function that writes a file, in each place that the file can have. */
const results = async (file: Uint8Array) => ({ ...(await alone(file)), ...(await behind(file)) });
const textOf = (file: PdfAppendedFile) => Buffer.from(file.bytes).toString("latin1");

/** Types of parts that the code knows, of others, and one that means nothing. */
const TYPES = [
  ...["Page", "Pages", "Catalog", "Outlines", "StructTreeRoot", "StructElem", "Thread", "Bead", "DPart", "DPartRoot"],
  ...["Annot", "Action", "Filespec", "XObject", "OCG", "MCR", "Mine"],
];
/** Every kind of object that a file can have, each with entries that only a program knows. Gives the names of the objects. */
const withOwn = (type: string, form: boolean) => {
  const draft = new Draft("own");
  const { pdf: raw } = draft;
  const holders: string[] = [];
  /** Inside the object, as an object of its own, and in a list. In turns, one of the three has all words of the code. */
  const own = (holder: string) => {
    holders.push(holder);
    const value = (place: string, turn: number) => {
      const words = (holders.length + turn) % 3 ? [] : ["/Full (full)", ...WORDS.map((key) => `/${key} (word)`)];
      return `<< /Type /${type} /Mark (kept ${holder} ${place}.) ${words.join(" ")} /Below << /Type /${type} /SE (deep) >> >>`;
    };
    return `/ACME_Data ${value("inside", 0)} /ACME_Object ${raw.add(value("object", 1))} 0 R /ACME_List [${raw.add(value("list", 2))} 0 R]`;
  };
  const add = (entries: string) => `${raw.add(`<< ${entries} >>`)} 0 R`;
  const stream = (entries: string, content = "") => `${raw.stream(entries, content)} 0 R`;
  const [first, second, root, bead, thread] = [raw.reserve(), raw.reserve(), raw.reserve(), raw.reserve(), raw.reserve()];
  const [letters, letter, comment, outlines] = [raw.reserve(), raw.reserve(), raw.reserve(), raw.reserve()];

  const embedded = stream(`/Type /EmbeddedFile /Params << /Size 4 ${own("size of a file")} >> ${own("content of a file")}`, "file");
  const file = (name: string) =>
    add(`/Type /Filespec /F (${name}) /UF (${name}) /EF << /F ${embedded} ${own(`${name} versions`)} >> ${own(name)}`);
  const layer = add(`/Type /OCG /Name (layer) /Usage << /Print << /PrintState /ON ${own("use")} >> >> ${own("layer")}`);
  const font = add(
    `/Type /Font /Subtype /TrueType /BaseFont /Mark /FontDescriptor << /Type /FontDescriptor /FontName /Mark /Flags 32 ${own("descriptor")} >> ${own("font")}`,
  );
  const picture = stream(
    `/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /OC ${layer} ${own("picture")}`,
    "x",
  );
  const drawing = (holder: string) =>
    stream(
      `/Type /XObject /Subtype /Form /BBox [0 0 9 9] /Group << /S /Transparency ${own(`${holder} group`)} >> /Resources << /XObject << /Im ${picture} >> ${own(`${holder} resources`)} >> ${own(holder)}`,
      "/Im Do",
    );
  const state = add(`/Type /ExtGState /SMask << /S /Alpha /G ${drawing("mask drawing")} ${own("mask")} >> ${own("state")}`);
  const pattern = stream(
    `/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 9 9] /XStep 9 /YStep 9 /Resources << >> ${own("pattern")}`,
  );
  const action = (holder: string, next = "") => `<< /S /GoTo /D [${second} 0 R /Fit] ${next} ${own(holder)} >>`;
  const look = `/AP << /N ${drawing("look")} ${own("looks")} >> /BS << /W 1 ${own("border")} >> /MK << /BG [1] ${own("colors")} >>`;
  raw.set(
    comment,
    `<< /Type /Annot /Subtype /Square /Rect [0 0 9 9] /P ${first} 0 R ${look} /AA << /E ${action("event")} >> /AF [${file("comment.txt")}] ${own("comment")} >>`,
  );
  const annotations = [
    `${comment} 0 R`,
    add(`/Type /Annot /Subtype /Link /Rect [0 0 9 9] /A ${action("action", `/Next [${action("next action")}]`)} ${own("link")}`),
    add(`/Type /Annot /Subtype /Link /Rect [0 0 9 9] /Dest [${second} 0 R /Fit] ${own("old link")}`),
    add(`/Type /Annot /Subtype /Popup /Rect [0 0 9 9] /Parent ${comment} 0 R ${own("popup")}`),
    add(`/Type /Annot /Subtype /FileAttachment /Rect [0 0 9 9] /FS ${file("pin.txt")} ${own("pin")}`),
  ];
  const parent = raw.reserve();
  const widget = `${raw.add(`<< /Type /Annot /Subtype /Widget /Rect [0 0 9 9] /Parent ${parent} 0 R ${form ? own("widget") : ""} >>`)} 0 R`;
  raw.set(parent, `<< /FT /Tx /T (field) /V (value) /Kids [${widget}] ${form ? own("field") : ""} >>`);
  if (form) annotations.push(widget);
  draft.page(
    {
      annotations,
      entries: `/B [${bead} 0 R] /DPart ${letter} 0 R /Trans << /S /Fade ${own("transition")} >> /VP [<< /Type /Viewport /BBox [0 0 9 9] ${own("viewport")} >>] /Metadata ${stream(`/Type /Metadata /Subtype /XML ${own("page metadata")}`, "<x/>")} ${own("page")}`,
      content: "/Mine Do",
    },
    first,
  );
  const page = raw.objects[first]!;
  page.body = page.body.replace(
    "/Font <<",
    `/XObject << /Mine ${drawing("drawing")} >> /ExtGState << /Mine ${state} >> /Pattern << /Mine ${pattern} >> /Properties << /Mine ${layer} >> ${own("resources")} /Font << /Mine ${font}`,
  );
  draft.page({}, second);

  const tag = add(
    `/Type /StructElem /S /P /P ${root} 0 R /Pg ${first} 0 R /K [0 << /Type /MCR /MCID 1 ${own("part of a tag")} >> << /Type /OBJR /Obj ${comment} 0 R ${own("object of a tag")} >>] ${own("tag")}`,
  );
  raw.set(
    root,
    `<< /Type /StructTreeRoot /K [${tag} << /S /Span /P ${root} 0 R ${own("tag without a type")} >>] /ParentTree << /Nums [0 [${tag}]] ${own("tree of tags")} >> ${own("tags")} >>`,
  );
  raw.set(thread, `<< /Type /Thread /F ${bead} 0 R /I << /Title (article) >> ${own("article")} >>`);
  raw.set(bead, `<< /Type /Bead /T ${thread} 0 R /N ${bead} 0 R /V ${bead} 0 R /P ${first} 0 R /R [0 0 9 9] ${own("bead")} >>`);
  const mailing = add(`/Type /DPartRoot /DPartRootNode ${letters} 0 R ${own("mailing")}`);
  raw.set(letters, `<< /Type /DPart /Parent ${mailing} /DParts [[${letter} 0 R]] ${own("letters")} >>`);
  raw.set(letter, `<< /Type /DPart /Parent ${letters} 0 R /Start ${first} 0 R /End ${second} 0 R ${own("letter")} >>`);
  const bookmark = add(`/Title (bookmark) /Parent ${outlines} 0 R /A ${action("action of a bookmark")} ${own("bookmark")}`);
  raw.set(outlines, `<< /Type /Outlines /First ${bookmark} /Last ${bookmark} /Count 1 ${own("bookmarks")} >>`);
  const places = `/Kids [<< /Names [(place) << /D [${second} 0 R /Fit] ${own("place")} >> (number) << /D [1 /Fit] ${own("place by number")} >>] /Limits [(number) (place)] ${own("some places")} >>] ${own("places")}`;
  const catalog = [
    `/StructTreeRoot ${root} 0 R /MarkInfo << /Marked true ${own("mark")} >> /Threads [${thread} 0 R] /DPartRoot ${mailing} /Outlines ${outlines} 0 R`,
    `/Names << /Dests << ${places} >> /EmbeddedFiles << /Names [(a.txt) ${file("a.txt")}] ${own("files")} >> ${own("names")} >>`,
    `/PageLabels << /Nums [0 << /S /D ${own("label")} >>] ${own("labels")} >>`,
    `/OCProperties << /OCGs [${layer}] /D << /ON [${layer}] /AS [<< /Event /Print /Category [/Print] /OCGs [${layer}] ${own("use of layers")} >>] ${own("view of layers")} >> ${own("layers")} >>`,
    `/ViewerPreferences << /DisplayDocTitle true ${own("preferences")} >>`,
    `/URI << /Base (https://example.com/) ${own("addresses")} >>`,
    `/OutputIntents [<< /Type /OutputIntent /S /GTS_PDFX /OutputConditionIdentifier (mark) ${own("intent")} >>]`,
    `/Metadata ${stream(`/Type /Metadata /Subtype /XML ${own("metadata")}`, "<x/>")}`,
    form ? `/AcroForm << /Fields [${parent} 0 R] ${own("form")} >>` : "",
    own("catalog"),
  ];
  const info = add("/Title (own)");
  return { file: draft.build(catalog.join(" "), { trailer: `/Info ${info} ${own("trailer")}` }, own("level of pages")), holders };
};
/** The notices that name a loss: `entry` of `document_entry_removed`, or another code. In every other object the data stays. */
const NAMED: Record<string, string> = {
  page: "Page.ACME_*",
  catalog: "ACME_*",
  names: "Names.ACME_*",
  form: "AcroForm.ACME_*",
  trailer: "Trailer.ACME_*",
  "level of pages": "Pages.ACME_*",
  bookmarks: "Outlines.ACME_*",
  places: "Names.Dests.ACME_*",
  "some places": "Names.Dests.ACME_*",
  files: "Names.EmbeddedFiles.ACME_*",
  label: "PageLabels.ACME_*",
  labels: "PageLabels.ACME_*",
  layers: "OCProperties.ACME_*",
  "view of layers": "OCProperties.D.ACME_*",
  addresses: "URI.ACME_*",
  article: "Threads",
  bead: "Threads",
  mailing: "DPartRoot",
  letters: "DPartRoot",
  letter: "DPartRoot",
  preferences: "ViewerPreferences",
  intent: "OutputIntents",
  metadata: "metadata_removed",
  ...Object.fromEntries(
    ["tag", "tag without a type", "part of a tag", "object of a tag", "tree of tags", "tags", "mark"].map((part) => [part, "tags_removed"]),
  ),
};
/** Parts that go only from another file than the first, or only when pages move or files come together. */
const ONLY_SECOND = ["bookmarks", "layers", "view of layers", "article", "bead", "preferences", "intent", "metadata"];
const namesLoss = (notices: readonly PdfAppendNotice[], loss: string) =>
  ["Data", "Object", "List"].every((entry) =>
    notices.some((notice) =>
      notice.code === "document_entry_removed" ? notice.entry === loss.replace("*", entry) : (notice.code as string) === loss,
    ),
  );

describe("what a program adds to any object stays, or a notice names it", () => {
  for (const form of [false, true])
    for (const type of TYPES)
      test(`data of the type ${type}${form ? ", with a form" : ""}`, async () => {
        const { file, holders } = withOwn(type, form);
        expect(holders.length).toBeGreaterThan(60);
        for (const [place, result] of Object.entries(await (form ? alone(file) : behind(file)))) {
          const written = textOf(result);
          let kept = 0;
          for (const holder of holders)
            for (const part of ["inside", "object", "list"]) {
              if (written.includes(`(kept ${holder} ${part}.)`)) {
                kept++;
                continue;
              }
              const loss = NAMED[holder] ?? "none";
              expect({ place, holder, part, loss, named: namesLoss(result.notices, loss) }).toMatchObject({ named: true });
              if (place !== "second") expect(ONLY_SECOND).not.toContain(holder);
              // Only new trees and lists cannot have such entries after a rotation.
              if (place === "turned") expect(loss).toMatch(/^(Trailer|Pages|PageLabels|Names\.\w+)\./);
            }
          const count = (text: string) => written.split(text).length - 1;
          // Some objects stand twice in a result, and each of them is complete.
          expect({ place, words: count("(word)") / WORDS.length, deep: count("(deep)") }).toEqual({
            place,
            words: count("(full)"),
            deep: count("(kept "),
          });
          expect(count("(full)")).toBeGreaterThan(place === "second" ? 20 : 40);
          expect(kept).toBeGreaterThan(place === "second" ? 100 : 150);
        }
      });
});

describe("a link stays a link, whatever else names it", () => {
  /**
   * Each entry names one link once more, as something that has no meaning for links. A page or a document can have an entry
   * only once, so there are several sets.
   */
  const LISTS = ["Properties", "ColorSpace", "Font", "XObject", "Pattern", "ExtGState", "Shading"];
  const PLACES: { page?: string[]; resources?: string[]; catalog?: string[]; trailer?: string[] }[] = [
    {
      page: ["/PieceInfo LINK", "/Group << /S /Transparency /I LINK >>", "/ACME_Data LINK", "/Metadata LINK", "/Thumb LINK"],
      resources: LISTS.map((list) => `/${list} LINK`),
      catalog: [
        ...["Dests", "PieceInfo", "Extensions", "MarkInfo", "Legal", "Collection", "SpiderInfo", "ACME_Data"].map((key) => `/${key} LINK`),
        "/StructTreeRoot << /Type /StructTreeRoot /ClassMap LINK >>",
        "/Threads [<< /Type /Thread /I LINK >>]",
        "/DPartRoot << /Type /DPartRoot /DPartRootNode << /Type /DPart /DPM LINK >> >>",
      ],
      trailer: ["/Info LINK"],
    },
    {
      page: ["/PieceInfo << /Mine << /Private LINK >> >>", "/ACME_Data [LINK]"],
      resources: LISTS.map((list) => `/${list} << /Mine LINK >>`),
      catalog: ["/StructTreeRoot << /Type /StructTreeRoot /RoleMap LINK >>"],
    },
    { catalog: ["/StructTreeRoot << /Type /StructTreeRoot /K << /S /P /A LINK >> >>"] },
  ];
  /** What a link does, with further entries that make it look like something else. */
  const LINKS: Record<string, { entries: string; target: (page: number) => number | string }> = {
    "a view": { entries: "/Dest [1 /Fit]", target: (page) => page },
    "a jump": { entries: "/A << /S /GoTo /D [1 /Fit] >>", target: (page) => page },
    "a jump, with the kind of a tag": { entries: "/P PAGE /S /D /A << /S /GoTo /D [1 /Fit] >>", target: (page) => page },
    "a jump with entries of a tag": { entries: "/P PAGE /A << /S /GoTo /D [1 /Fit] /P 0 /K 0 /Pg 0 >>", target: (page) => page },
    "a jump of another type": { entries: "/A << /Type /StructElem /S /GoTo /D [1 /Fit] >>", target: (page) => page },
    "an address": { entries: "/S /D /A << /S /URI /URI (page.html) >>", target: () => "https://example.com/docs/page.html" },
  };
  // A picture that names a page is damage, and the file is refused.
  for (const [set, { page: own = [], resources = [], catalog = [], trailer = [] }] of PLACES.entries())
    for (const [kind, { entries, target }] of Object.entries(LINKS))
      test(`${kind}, set ${set + 1} of the places`, async () => {
        const draft = new Draft("link");
        const page = draft.pdf.reserve();
        const link = () => draft.pdf.add(`<< /Subtype /Link /Rect [0 0 90 90] ${entries.replace("PAGE", `${page} 0 R`)} >>`);
        // The first link has no other place. Each place has a link of its own.
        const annotations = [`${link()} 0 R`];
        const places = ["nothing"];
        const write = (list: readonly string[]) =>
          list
            .map((entry) => {
              const one = `${link()} 0 R`;
              annotations.push(one);
              places.push(entry);
              return entry.replace("LINK", one);
            })
            .join(" ");
        const [onPage, inResources, inCatalog, inTrailer] = [own, resources, catalog, trailer].map(write);
        draft.page({ annotations, entries: onPage }, page);
        const object = draft.pdf.objects[page]!;
        const body = resources.length ? object.body.replace(/\/Font << .*? >>/, "") : object.body;
        object.body = body.replace("/Resources <<", `/Resources << ${inResources}`);
        draft.page();
        const file = draft.build(`/URI << /Base (https://example.com/docs/) >> ${inCatalog}`, { trailer: inTrailer });
        for (const [where, result] of Object.entries(await results(file))) {
          const { pages } = await readPdfjs(result.bytes);
          const [at, goal] = { second: [4, 5], moved: [2, 1] }[where] ?? [1, 2];
          const found = pages[at! - 1]!.annotations.map((annotation, index) => [places[index], annotation.target]);
          expect({ where, found }).toEqual({ where, found: places.map((place) => [place, target(goal!)]) });
          expect(result.notices.map(({ code }) => code)).not.toContain("links_removed");
        }
      });
  test("the script of a link that looks like a tag is reported", async () => {
    const draft = new Draft("script");
    draft.page({ annotations: [`<< /Subtype /Link /Rect [0 0 9 9] /P 0 /S /D /A << /S /JavaScript /JS (go\\(\\)) >> >>`] });
    draft.page();
    const { first, second } = await results(draft.build());
    for (const [document, result] of [first, second].entries())
      expect(result!.notices).toContainEqual({ code: "document_entry_shared", document, entry: "JavaScript" });
  });
});

describe("a page that was taken out never comes back without a notice", () => {
  const PARENTS = { "the page tree": "/Parent TREE", "a level that is gone": "/Parent 999 0 R", nothing: "" };
  const LOOKS = {
    "a type and a size": "/Type /Page /MediaBox [0 0 9 9]",
    "a type": "/Type /Page",
    "a type and drawings": "/Type /Page /Resources << >>",
    "no type": "/MediaBox [0 0 9 9]",
  };
  const PLACES = ["/PieceInfo << /App << /Private << /T OLD >> >> >>", "/PieceInfo << /App << /Private [OLD] >> >>", "/ACME_Data OLD"];
  const pagesOf = (raw: Draft["pdf"], tree: string) =>
    Object.entries(PARENTS).flatMap(([parent, up]) =>
      Object.entries(LOOKS).map(([look, entries]) => {
        const content = `${raw.stream("", "(secret-text) Tj")} 0 R`;
        return {
          label: `${look}, under ${parent}`,
          body: `<< ${entries} ${up.replace("TREE", tree)} /Contents ${content} /Mark (secret) >>`,
        };
      }),
    );
  for (const [index, { label }] of pagesOf(new Draft("").pdf, "").entries())
    for (const inline of [false, true])
      test(`${label}${inline ? ", written inside the data" : ""}`, async () => {
        for (const place of PLACES)
          for (const holder of ["page", "comment", "tag"]) {
            const draft = new Draft("past");
            const { body } = pagesOf(draft.pdf, `${draft.tree} 0 R`)[index]!;
            const entry = place.replace("OLD", inline ? body : `${draft.pdf.add(body)} 0 R`);
            draft.page({
              entries: holder === "page" ? entry : "",
              annotations: [`<< /Subtype /Square /Rect [0 0 9 9] ${holder === "comment" ? entry : ""} >>`],
            });
            draft.page();
            const tags = draft.pdf.reserve();
            draft.pdf.set(
              tags,
              `<< /Type /StructTreeRoot /K << /Type /StructElem /S /P /P ${tags} 0 R ${holder === "tag" ? entry : ""} >> >>`,
            );
            for (const [where, { notices, ...result }] of Object.entries(await results(draft.build(`/StructTreeRoot ${tags} 0 R`)))) {
              const written = textOf({ notices, ...result });
              expect({ where, place, holder, secret: written.includes("secret") }).toEqual({ where, place, holder, secret: false });
              const named = notices.some(
                (notice) =>
                  (holder === "tag" && notice.code === "tags_removed") ||
                  (notice.code === "document_entry_removed" && ["Private", "Page.ACME_Data"].includes(notice.entry)),
              );
              expect({ where, place, holder, named }).toEqual({ where, place, holder, named: true });
            }
          }
      });
  test("an older state of the document is a part as well", async () => {
    for (const old of ["/Type /Catalog /Pages 999 0 R", "/Type /Pages /Kids [999 0 R]", "/Type /Outlines /First 999 0 R"]) {
      const draft = new Draft("past");
      draft.page({ entries: `/PieceInfo << /App << /Private ${draft.pdf.add(`<< ${old} /Mark (secret) >>`)} 0 R >> >>` });
      draft.page();
      for (const result of Object.values(await results(draft.build()))) expect(textOf(result)).not.toContain("secret");
    }
  });
});

test("private data keeps what an old tag says, or a notice names it", async () => {
  for (const type of TYPES) {
    const draft = new Draft("tag");
    const [root, page] = [draft.pdf.reserve(), draft.pdf.reserve()];
    const old = draft.pdf.add(
      `<< /Type /StructElem /S /P /P ${root} 0 R /A << /O /X /Type /${type} /SE (se) /Dest (dest) /Mark (keep-mark) >> /ACME_Data << /Type /${type} /Mark (keep-own) >> >>`,
    );
    draft.page({ entries: `/PieceInfo << /App << /Private << /T ${old} 0 R >> >> >>` }, page);
    draft.page();
    draft.pdf.set(root, `<< /Type /StructTreeRoot /K << /Type /StructElem /S /P /P ${root} 0 R /Pg ${page} 0 R >> >>`);
    for (const [where, result] of Object.entries(await results(draft.build(`/StructTreeRoot ${root} 0 R`)))) {
      const kept = ["(se)", "(dest)", "(keep-mark)", "(keep-own)"].filter((mark) => textOf(result).includes(mark)).length;
      if (where === "second") expect(result.notices).toContainEqual({ code: "document_entry_removed", document: 1, entry: "Private" });
      else expect({ type, where, kept }).toEqual({ type, where, kept: 4 });
    }
  }
});

describe("a file belongs to what names it, whatever the entry is called", () => {
  const picture = (entries: string) => `/Type /XObject /Subtype /Form /BBox [0 0 9 9] ${entries}`;
  for (const [label, entries] of Object.entries({
    "a picture that stands for a page of another file": "/Ref << /F FILE /Page 0 >>",
    "the same with an unknown entry": "/Reff << /F FILE /Page 0 >>",
    "a program behind an entry with the name of another one": "/ACME_Data << /Parent << /P [<< /Pg FILE /B FILE >>] >> >>",
    "another version for printers": "/OPI << /2.0 << /Type /OPI /Version 2.0 /F FILE >> >>",
  }))
    test(label, async () => {
      for (const place of ["page", "comment", "picture"]) {
        const draft = new Draft("target");
        const file = `${draft.file("target.pdf", "target")} 0 R`;
        const drawn = `${draft.pdf.stream(picture(entries.replaceAll("FILE", file)), "")} 0 R`;
        const inner =
          place === "picture" ? `${draft.pdf.stream(picture(`/Resources << /XObject << /In ${drawn} >> >>`), "/In Do")} 0 R` : drawn;
        const page = draft.page({
          annotations: place === "comment" ? [`<< /Subtype /Stamp /Rect [0 0 9 9] /AP << /N ${drawn} >> >>`] : [],
        });
        const object = draft.pdf.objects[page]!;
        if (place !== "comment") object.body = object.body.replace("/Resources <<", `/Resources << /XObject << /Pic ${inner} >>`);
        draft.page();
        const bytes = draft.build();
        expect(data(await pdf.inspect(bytes))).toMatchObject({ attachments: [{ name: "target.pdf", page: 1 }] });
        for (const result of Object.values(await results(bytes))) {
          expect(result.notices).toEqual([]);
          const info = data(await pdf.inspect(result.bytes));
          expect(info.protection !== "password" && info.attachments[0]?.name).toBe("target.pdf");
        }
      }
    });
});

test("what programs write at the top of the page tree stays if no page moves", async () => {
  const draft = new Draft("levels");
  const [page, level] = [draft.pdf.reserve(), draft.pdf.reserve()];
  draft.page({}, page);
  draft.page();
  const file = (inner: string) => {
    // The first page stands one level deeper.
    draft.pdf.set(level, `<< /Type /Pages /Parent ${draft.tree} 0 R /Count 1 /Kids [${page} 0 R] ${inner} >>`);
    draft.pdf.objects[page]!.body = draft.pdf.objects[page]!.body.replace(/\/Parent \d+/, `/Parent ${level}`);
    draft.pages[0] = level;
    return draft.build("", undefined, "/ProcSet [/PDF /Text] /ITXT (top)");
  };
  const removed = (document: number, ...entries: string[]) =>
    entries.map((entry) => ({ code: "document_entry_removed", document, entry: `Pages.${entry}` }));
  const plainLevel = await results(file(""));
  expect(textOf(plainLevel.turned!)).toMatch(/\/ProcSet \[ ?\/PDF \/Text ?\]/);
  expect(textOf(plainLevel.turned!)).toContain("/ITXT (top)");
  expect(plainLevel.turned!.notices).toEqual([]);
  for (const [place, document] of [
    ["first", 0],
    ["second", 1],
    ["moved", 0],
  ] as const) {
    expect(plainLevel[place]!.notices).toEqual(expect.arrayContaining(removed(document, "ProcSet", "ITXT")));
    expect(textOf(plainLevel[place]!)).not.toContain("(top)");
  }
  // A level below the top is written anew.
  expect((await results(file("/Below (gone)"))).turned!.notices).toEqual(removed(0, "Below") as PdfAppendNotice[]);
});
