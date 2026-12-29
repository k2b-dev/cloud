import { reviewedActs } from "./acts";
import { Draft, invoiceXmp, type Sample } from "./collection";
import { hex, latin1, type RawOptions } from "./raw-pdf";

/**
 * Files for `append`. Each of them is fine alone, and has something that two files can have in different ways: the same name for
 * different things, or an entry that a document has only once.
 */

/**
 * A file with something of everything that a document can have. Two of them use the same names for all of it, and `title` tells
 * apart what each name leads to. `old`: the named places stand in the list that PDF 1.1 had.
 */
export const everything = (title: string, { form = false, old = false, options = {} as RawOptions } = {}) => {
  const draft = new Draft(title);
  const { pdf } = draft;
  const place = old ? "/place" : "(place)";
  const [one, two, three] = [pdf.reserve(), pdf.reserve(), pdf.reserve()];
  const picture = pdf.stream(
    "/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8",
    new Uint8Array([title.length * 9, 90, title.charCodeAt(0)]),
  );
  const [shown, hidden] = ["shown", "hidden"].map((state) => `${pdf.add(`<< /Type /OCG /Name (${state} layer of ${title}) >>`)} 0 R`);
  const group = `${pdf.add(`<< /Type /OCMD /OCGs [${hidden}] >>`)} 0 R`;
  const data = draft.file("data.csv", `data of ${title}`);
  const pinned = draft.file("pinned.txt", `pinned to a page of ${title}`);
  const link = (y: number, entries: string) =>
    `${pdf.add(`<< /Type /Annot /Subtype /Link /Border [0 0 0] /F 4 /Rect [20 ${y} 60 ${y + 10}] ${entries} >>`)} 0 R`;
  const pin = `${pdf.add(
    `<< /Type /Annot /Subtype /FileAttachment /Rect [200 200 220 220] /F 4 /FS ${pinned} 0 R /Contents (pin of ${title}) /AP << /N ${draft.look("pin", 20, 20)} 0 R >> >>`,
  )} 0 R`;
  const field = pdf.add(
    `<< /Type /Annot /Subtype /Widget /F 4 /Rect [20 350 140 368] /FT /Tx /T (field) /V (value of ${title}) /DA (/Helv 10 Tf 0 g) /AP << /N ${draft.look(`value of ${title}`)} 0 R >> >>`,
  );
  const links = [
    link(300, `/Dest ${place}`),
    link(280, `/Dest [${three} 0 R /Fit]`),
    link(270, "/Dest [1 /Fit]"),
    link(260, `/A << /S /GoTo /D ${place} >>`),
    link(250, `/A << /S /GoToE /T << /R /C /N (data.csv) >> /D (words of ${title}) >>`),
    link(240, `/A << /S /GoToE /T << /R /C /P 1 /A 0 >> /D (page of ${title}) >>`),
    link(230, "/A << /S /URI /URI (https://example.org/whole) >>"),
    link(220, `/A << /S /SetOCGState /State [/Toggle ${hidden}] >>`),
    link(210, `/A << /S /JavaScript /JS (app.alert("a link of ${title}")) >>`),
  ];
  const [tags, tag] = [pdf.reserve(), pdf.reserve()];
  pdf.set(tag, `<< /Type /StructElem /S /P /P ${tags} 0 R /Pg ${one} 0 R /K 0 /ActualText (words in the tags of ${title}) >>`);
  pdf.set(tags, `<< /Type /StructTreeRoot /K ${tag} 0 R /ParentTree << /Nums [0 [${tag} 0 R]] >> >>`);
  const [thread, bead] = [pdf.reserve(), pdf.reserve()];
  pdf.set(thread, `<< /Type /Thread /F ${bead} 0 R /I << /Title (article of ${title}) >> >>`);
  pdf.set(bead, `<< /Type /Bead /T ${thread} 0 R /N ${bead} 0 R /V ${bead} 0 R /P ${one} 0 R /R [0 0 9 9] >>`);
  const content =
    "/P << /MCID 0 >> BDC BT /F1 10 Tf 25 100 Td (tagged) Tj ET EMC q 30 0 0 30 220 20 cm /Im1 Do Q /OC /Shown BDC 1 0 0 rg 150 20 20 20 re f EMC /OC /Hidden BDC 0 0 1 rg 180 20 20 20 re f EMC";
  const lists = `/Resources << /Properties << /Shown ${shown} /Hidden ${group} >> /XObject << /Im1 ${picture} 0 R >>`;
  const page = (number: number, entries: string, annotations: string[]) => {
    draft.page({ entries, annotations, content }, number);
    const object = pdf.objects[number]!;
    object.body = object.body.replace("/Resources <<", lists);
  };
  page(one, `/StructParents 0 /B [${bead} 0 R]`, [...links, ...(form ? [`${field} 0 R`] : [])]);
  page(two, "/Rotate 90", [pin]);
  page(three, "", []);
  const [root, chapter, section] = [pdf.reserve(), pdf.reserve(), pdf.reserve()];
  pdf.set(
    chapter,
    `<< /Title (Chapter of ${title}) /Parent ${root} 0 R /Dest ${place} /First ${section} 0 R /Last ${section} 0 R /Count 1 >>`,
  );
  pdf.set(section, `<< /Title (Section of ${title}) /Parent ${chapter} 0 R /A << /S /GoTo /D ${place} >> >>`);
  pdf.set(root, `<< /Type /Outlines /First ${chapter} 0 R /Last ${chapter} 0 R /Count 2 >>`);
  const script = (text: string) => `<< /S /JavaScript /JS (var text = "${text} of ${title}") >>`;
  const info = pdf.add(`<< /Title (${title}) /Author (author of ${title}) >>`);
  const metadata = pdf.stream("/Type /Metadata /Subtype /XML", invoiceXmp.replace("INVOICE", title));
  return draft.build(
    [
      `/Lang (${title.length % 2 ? "de" : "en"}) /PageLayout ${title.length % 2 ? "/OneColumn" : "/TwoColumnLeft"} /PageMode /UseOutlines`,
      `/ViewerPreferences << /DisplayDocTitle true /Duplex ${title.length % 2 ? "/Simplex" : "/DuplexFlipLongEdge"} >>`,
      `/OpenAction [${two} 0 R /Fit] /AA << /WC ${script("closing")} >> /Metadata ${metadata} 0 R`,
      `/OutputIntents [<< /Type /OutputIntent /S /GTS_PDFX /OutputConditionIdentifier (colors of ${title}) >>]`,
      `/PieceInfo << /Program << /Private (data of a program about ${title}) >> >>`,
      `/Outlines ${root} 0 R /PageLabels << /Nums [0 << /S /r /P (${title} ) >> 2 << /S /D /St 5 >>] >>`,
      old ? `/Dests << /place [${three} 0 R /Fit] /other [${two} 0 R /Fit] >>` : "",
      `/Names << ${old ? "" : `/Dests << /Names [(place) [${three} 0 R /Fit]] >>`} /EmbeddedFiles << /Names [(data.csv) ${data} 0 R] >>`,
      `/JavaScript << /Names [(start) ${script("start")}] >> >> /AF [${data} 0 R]`,
      `/OCProperties << /OCGs [${shown} ${hidden}] /D << /Name (view of ${title}) /Order [${shown} [${hidden}]] /OFF [${hidden}] >> >>`,
      `/StructTreeRoot ${tags} 0 R /MarkInfo << /Marked true >> /Threads [${thread} 0 R]`,
      form ? `/AcroForm << /Fields [${field} 0 R] /DR << /Font << /Helv ${draft.font} 0 R >> >> /DA (/Helv 0 Tf 0 g) >>` : "",
    ].join(" "),
    { ...options, trailer: `/Info ${info} 0 R /ID [<${hex(latin1(title.padEnd(16, "x")))}> <${hex(latin1(title.padEnd(16, "y")))}>]` },
  );
};

export const labels = (list: string) => {
  const draft = new Draft("odd labels");
  for (let i = 0; i < 2; i++) draft.page();
  return draft.build(`/PageLabels << /Nums [${list}] >>`);
};

/** What content can name instead of a layer. `group` is a reference to one. */
export const MEMBERSHIPS = {
  layer: (group: string) => group,
  default: (group: string) => `<< /Type /OCMD /OCGs [${group}] >>`,
  single: (group: string) => `<< /Type /OCMD /OCGs ${group} >>`,
  AllOn: (group: string) => `<< /Type /OCMD /OCGs [${group}] /P /AllOn >>`,
  Or: (group: string) => `<< /Type /OCMD /VE [/Or ${group}] >>`,
  And: (group: string) => `<< /Type /OCMD /VE [/And ${group} [/Or ${group}]] >>`,
};
/** What some programs write for a header that is only printed. It counts only when the document switches layers. */
export const PRINTED = "/Usage << /View << /ViewState /OFF >> /Print << /PrintState /ON >> >>";
/** These show something only while a layer is off. */
export const REVERSED = {
  AnyOff: (group: string) => `<< /Type /OCMD /OCGs [${group}] /P /AnyOff >>`,
  AllOff: (group: string) => `<< /Type /OCMD /OCGs [${group}] /P /AllOff >>`,
  Not: (group: string) => `<< /Type /OCMD /VE [/Not ${group}] >>`,
};
/**
 * Everything on the page belongs to a layer: marked content, a form, a comment and a pattern, each with a layer of its own.
 * `catalog` gets the references to these layers. Without a list there, viewers show all of it.
 */
export const layerPages = (
  title: string,
  catalog: (groups: readonly string[]) => string = () => "",
  { memberships = MEMBERSHIPS as Record<string, (group: string) => string>, pages = 1, usage = "" } = {},
) => {
  const draft = new Draft(title);
  const { pdf } = draft;
  const [group, ...others] = ["content", "form", "comment", "pattern"].map(
    (use) => `${pdf.add(`<< /Type /OCG /Name (${title} ${use}) ${usage} >>`)} 0 R`,
  );
  const [form, comment, pattern] = others.map((other) => `${pdf.add(MEMBERSHIPS.default(other))} 0 R`);
  const names = Object.keys(memberships);
  const content = names.map(
    (name, at) =>
      `/OC /${name} BDC 0.${at + 1} 0 0.4 rg 220 ${100 + at * 30} 30 20 re f BT /F1 12 Tf 25 ${100 + at * 30} Td (${name} text) Tj ET EMC`,
  );
  const box = "/BBox [0 0 40 40] /Resources << >>";
  const drawn = pdf.stream(`/Type /XObject /Subtype /Form ${box} /OC ${form}`, "0 0.5 0 rg 0 0 40 40 re f");
  const look = pdf.stream(`/Type /XObject /Subtype /Form ${box}`, "0 0 0.8 rg 0 0 40 40 re f");
  const tile = pdf.stream(
    `/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /XStep 10 /YStep 10 /BBox [0 0 10 10] /Resources << /Properties << /Own ${pattern} >> >>`,
    "/OC /Own BDC 0.9 0.6 0 rg 0 0 10 10 re f EMC",
  );
  const list = names.map((name) => `/${name} ${name === "layer" ? group : `${pdf.add(memberships[name]!(group!))} 0 R`}`);
  for (let i = 0; i < pages; i++) {
    const note = pdf.add(
      `<< /Type /Annot /Subtype /Square /Rect [20 300 60 340] /F 4 /AP << /N ${look} 0 R >> /OC ${comment} /Contents (a square) >>`,
    );
    const page =
      pdf.objects[
        draft.page({
          annotations: [`${note} 0 R`],
          content: `${content.join("\n")}\nq 1 0 0 1 100 300 cm /Drawn Do Q /Pattern cs /Tile scn 180 300 40 40 re f`,
        })
      ]!;
    page.body = page.body.replace(
      "/Resources <<",
      `/Resources << /Properties << ${list.join(" ")} >> /XObject << /Drawn ${drawn} 0 R >> /Pattern << /Tile ${tile} 0 R >>`,
    );
  }
  return draft.build(catalog([group!, ...others]));
};

/** Text comments with a font of the form, with and without a stored look, and a form with another font of that name. */
export const comments = (): (Sample & { open?: boolean; form?: boolean })[] => {
  const one = (title: string, kind: string, { font = "", look = false } = {}) => {
    const draft = new Draft(title);
    const own = font && draft.pdf.add(`<< /Type /Font /Subtype /Type1 /BaseFont /${font} /Encoding /WinAnsiEncoding >>`);
    const note = draft.pdf.add(
      `<< /Type /Annot ${kind} /F 4 /Rect [20 100 240 118] /DA (/Helv 10 Tf 0 g) ${look ? `/AP << /N ${draft.look(title, 220)} 0 R >>` : ""} >>`,
    );
    draft.page({ annotations: [`${note} 0 R`] });
    const fields = kind.includes("/Widget") ? `${note} 0 R` : "";
    return { name: title, bytes: draft.build(font && `/AcroForm << /Fields [${fields}] /DR << /Font << /Helv ${own} 0 R >> >> >>`) };
  };
  const text = "/Subtype /FreeText /Contents (a comment)";
  return [
    { ...one("form in Courier", "/Subtype /Widget /FT /Tx /T (field) /V (value)", { font: "Courier", look: true }), form: true },
    { ...one("comment", text, { font: "Times-Roman" }), form: true, open: true },
    { ...one("comment without a form", text), open: true },
    { ...one("comment with a look", text, { font: "Times-Roman", look: true }), form: true },
    { ...one("mark for blackening", "/Subtype /Redact /OverlayText (gone)", { font: "Times-Bold" }), form: true, open: true },
  ];
};

/** A page whose only font and picture stand in a level of the page tree above it, beside a list of its own. */
const listAbove = () => {
  const draft = new Draft("list above");
  const { pdf } = draft;
  const picture = pdf.stream(
    "/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8",
    new Uint8Array([90]),
  );
  const number = draft.page({ content: "BT /Upper 20 Tf 25 200 Td (font of the level above) Tj ET q 50 0 0 50 25 300 cm /Dots Do Q" });
  pdf.objects[number]!.body = pdf.objects[number]!.body.replace(/\/Resources << \/Font << [^>]*>> >>/, "/Resources << >>");
  draft.page();
  return draft.build(
    "",
    {},
    `/Resources << /Font << /F1 ${draft.font} 0 R /Upper ${draft.font} 0 R >> /XObject << /Dots ${picture} 0 R >> >>`,
  );
};
/** An entry with a value of another kind than the standard has there. */
const oddEntry = (title: string, { page = "", catalog = "" }: { page?: string; catalog?: string }) => {
  const draft = new Draft(title);
  const file = draft.file("odd.txt", `attached to ${title}`);
  for (let index = 0; index < 2; index++) draft.page({ entries: page.replaceAll("FILE", `${file} 0 R`) });
  return draft.build(catalog.replaceAll("FILE", `${file} 0 R`).replaceAll("PAGE", `${draft.pages[1]} 0 R`));
};
/** Files with which a review found that something got lost without a word. */
export const reviewed = (): Sample[] => [
  { name: "list-above", bytes: listAbove() },
  { name: "one-file-in-place-of-a-list", bytes: oddEntry("one file", { catalog: "/AF FILE" }) },
  { name: "one-file-on-a-page", bytes: oddEntry("one file on a page", { page: "/AF FILE" }) },
  { name: "turn-as-a-text", bytes: oddEntry("turn as a text", { page: "/Rotate (90)" }) },
  { name: "bookmarks-as-a-list", bytes: oddEntry("bookmarks as a list", { catalog: "/Outlines [(first) PAGE]" }) },
];

/** Actions that start with the document, as programs write them. Many put them into the catalog itself. */
export const STARTS: Record<string, string> = {
  view: "[PAGE /Fit]",
  number: "[1 /XYZ 0 100 2]",
  jump: "<< /S /GoTo /D [PAGE /FitH 200] >>",
  name: "<< /S /GoTo /D (place) >>",
  script: '<< /S /JavaScript /JS (app.alert\\("start"\\)) >>',
  print: "<< /S /Named /N /Print >>",
  "last page": "<< /S /Named /N /LastPage /Next << /S /Named /N /FirstPage >> >>",
};
/** Two pages and a bookmark, with these entries in the catalog, the list of bookmarks, and actions of links on the first page. */
export const small = (
  title: string,
  { catalog = "", outlines, actions = [] }: { catalog?: string; outlines?: string; actions?: readonly string[] },
  options?: RawOptions,
) => {
  const draft = new Draft(title);
  const { pdf } = draft;
  const link = (action: string, at: number) =>
    `<< /Type /Annot /Subtype /Link /F 4 /Rect [20 ${at * 20} 60 ${at * 20 + 10}] /A ${action} >>`;
  draft.page({ annotations: actions.map(link) });
  const page = `${draft.page()} 0 R`;
  if (outlines === undefined) return draft.build(catalog.replaceAll("PAGE", page), options);
  const root = pdf.reserve();
  const [one, two] = [pdf.reserve(), pdf.reserve()];
  pdf.set(one, `<< /Title (one of ${title}) /Parent ${root} 0 R /Next ${two} 0 R /A << /S /Named /N /LastPage >> >>`);
  pdf.set(two, `<< /Title (two of ${title}) /Parent ${root} 0 R /Prev ${one} 0 R /A << /S /Named /N /FirstPage >> >>`);
  pdf.set(root, `<< /Type /Outlines /First ${one} 0 R /Last ${two} 0 R /Count 2 ${outlines} >>`);
  return draft.build(`${catalog.replaceAll("PAGE", page)} /Outlines ${root} 0 R`, options);
};
/** What a review of `append` found to go without a word, or to mean something else beside another file. */
export const reviewedJoined = (): Sample[] => {
  const single = new Draft("one direct file");
  single.page();
  const stream = single.pdf.stream("/Type /EmbeddedFile", "the only file");
  const places = "/Dests << /place [PAGE /Fit] >>";
  return [
    ...Object.entries(STARTS).map(([kind, start]) => ({
      name: `start-${kind.replace(" ", "-")}`,
      bytes: small(`start with a ${kind}`, { catalog: `/OpenAction ${start} ${places}` }),
    })),
    { name: "one-direct-file", bytes: single.build(`/AF << /Type /Filespec /F (a.txt) /EF << /F ${stream} 0 R >> >>`) },
    { name: "bookmarks-with-more", bytes: small("more", { outlines: "/Example (words beside the bookmarks)" }) },
    { name: "fields-without-a-field", bytes: small("no field", { catalog: "/AcroForm << /Fields [42] /SigFlags 3 >>" }) },
    {
      name: "first-and-last-page",
      bytes: small("named", {
        actions: ["<< /S /Named /N /FirstPage >>", "<< /S /Named /N /LastPage >>", "<< /S /Named /N /NextPage >>"],
      }),
    },
    { name: "layers-hidden-by-their-use", bytes: layerPages("use", undefined, { usage: "/Usage << /View << /ViewState /OFF >> >>" }) },
  ];
};

/** Every file that only `append` needs. */
export const joinable = (): Sample[] => [
  { name: "everything", bytes: everything("first file") },
  { name: "everything-packed", bytes: everything("second file", { options: { compressed: true } }) },
  { name: "everything-with-old-names", bytes: everything("third file", { old: true }) },
  { name: "everything-with-form", bytes: everything("file with a form", { form: true }) },
  { name: "labels-between-pages", bytes: labels("-1 << /S /r >> 0 << /S /D >> 0.5 << /S /D >>") },
  { name: "labels-from-zero", bytes: labels("0 << /S /D /St 0 >>") },
  { name: "layers-unlisted", bytes: layerPages("unlisted layers") },
  { name: "layers-only-printed", bytes: layerPages("printed", undefined, { usage: PRINTED }) },
  { name: "layers-empty-view", bytes: layerPages("empty view", () => "/OCProperties << /D << >> >>") },
  { name: "layers-only-listed", bytes: layerPages("no view", (groups) => `/OCProperties << /OCGs [${groups.join(" ")}] >>`) },
  {
    name: "layers-off-by-default",
    bytes: layerPages(
      "off",
      (groups) => `/OCProperties << /OCGs [${groups.join(" ")}] /D << /BaseState /OFF /ON [${groups[0]} ${groups[1]}] >> >>`,
    ),
  },
  {
    name: "layers-with-a-gap",
    bytes: layerPages("gap", (groups) => `/OCProperties << /OCGs [null ${groups.join(" ")}] /D << >> >>`),
  },
  {
    name: "layers-with-a-gap-and-one-off",
    bytes: layerPages("gap", (groups) => `/OCProperties << /OCGs [null ${groups.join(" ")}] /D << /OFF [${groups[2]}] >> >>`),
  },
  ...comments(),
  ...reviewed(),
  ...reviewedJoined(),
  ...reviewedActs(),
];
