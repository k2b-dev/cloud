import { hex, latin1, type RawOptions, RawPdf, revise, unicode } from "./raw-pdf";

/**
 * The collection of difficult files. Everything is made in code, with invented content, so no file is stored in Git.
 * `scripts/pdf-collection.ts` adds public files by address.
 */

export type Sample = { name: string; bytes: Uint8Array };

type PageOptions = {
  /** Entries for the page dictionary, such as `/Rotate 90`. */
  entries?: string;
  annotations?: string[];
  content?: string;
  box?: string;
};

const COLORS = ["0.8 0.1 0.1", "0.1 0.5 0.1", "0.1 0.2 0.8", "0.7 0.4 0", "0.5 0 0.5"];

/** A document under construction: catalog 1, page tree 2, font 3. */
export class Draft {
  readonly pdf = new RawPdf();
  readonly catalog = this.pdf.reserve();
  readonly tree = this.pdf.reserve();
  readonly font = this.pdf.add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  readonly pages: number[] = [];
  constructor(readonly title: string) {}

  page({ entries = "", annotations = [], content = "", box = "[0 0 300 400]" }: PageOptions = {}, number = this.pdf.reserve()) {
    const index = this.pages.length + 1;
    const text = `${COLORS[index % COLORS.length]} rg 20 20 ${30 + ((index * 7) % 90)} 25 re f 0 g BT /F1 14 Tf 25 60 Td (${this.title} page ${index}) Tj ET\n${content}`;
    const stream = this.pdf.stream("", text, index % 2 === 0);
    const list = annotations.length ? `/Annots [${annotations.join(" ")}]` : "";
    this.pdf.set(
      number,
      `<< /Type /Page /Parent ${this.tree} 0 R ${box && `/MediaBox ${box}`} /Resources << /Font << /F1 ${this.font} 0 R >> >> /Contents ${stream} 0 R ${list} ${entries} >>`,
    );
    this.pages.push(number);
    return number;
  }
  build(catalog = "", options?: RawOptions, tree = "") {
    this.pdf.set(
      this.tree,
      `<< /Type /Pages /Count ${this.pages.length} /Kids [${this.pages.map((page) => `${page} 0 R`).join(" ")}] ${tree} >>`,
    );
    this.pdf.set(this.catalog, `<< /Type /Catalog /Pages ${this.tree} 0 R ${catalog} >>`);
    return this.pdf.build(this.catalog, options);
  }
  /** An attached file and its description. */
  file(name: string, data: Uint8Array | string, { entries = "", key = `(${name})`, deflate = true } = {}) {
    const stream = this.pdf.stream("/Type /EmbeddedFile /Subtype /text#2Fplain", data, deflate);
    return this.pdf.add(`<< /Type /Filespec /F ${key} /UF ${key} /EF << /F ${stream} 0 R /UF ${stream} 0 R >> ${entries} >>`);
  }
  /** The look of a form field. */
  look(text: string, width = 120, height = 18, font = "Helv", target = this.font) {
    return this.pdf.stream(
      `/Type /XObject /Subtype /Form /BBox [0 0 ${width} ${height}] /Resources << /Font << /${font} ${target} 0 R >> >>`,
      `/Tx BMC q 0.9 0.95 1 rg 0 0 ${width} ${height} re f 0 g BT /${font} 10 Tf 3 5 Td (${text}) Tj ET Q EMC`,
    );
  }
}

const plain = (title: string, pages: number, options?: RawOptions) => {
  const draft = new Draft(title);
  for (let i = 0; i < pages; i++) draft.page();
  return draft.build("", options);
};

const mixedSizes = () => {
  const draft = new Draft("sizes");
  for (const box of [
    "[0 0 595.28 841.89]",
    "[0 0 841.89 595.28]",
    "[0 0 612 792]",
    "[0 0 200 90]",
    "[0 0 1684 2384]",
    "[0 0 297.5 420.25]",
  ])
    draft.page({ box });
  return draft.build();
};
const rotated = () => {
  const draft = new Draft("rotated");
  for (const turn of [0, 90, 180, 270, -90, 450]) draft.page({ entries: `/Rotate ${turn}` });
  return draft.build();
};
const boxes = () => {
  const draft = new Draft("boxes");
  draft.page({ entries: "/CropBox [10 10 200 150]" });
  draft.page({ box: "[-50 -40 250 360]", entries: "/Rotate 90" });
  draft.page({ box: "[300 400 0 0]" });
  draft.page({ entries: "/UserUnit 2" });
  draft.page({ entries: "/CropBox [-100 -100 900 900] /TrimBox [10 10 290 390] /BleedBox [5 5 295 395] /ArtBox [20 20 280 380]" });
  draft.page({ box: "[10.5 20.25 310.75 420.5]", entries: "/CropBox [15 25 215 325] /Rotate 270" });
  return draft.build();
};
/** Three levels of page tree; size, font, crop and rotation come from the levels above. */
const inherited = () => {
  const draft = new Draft("inherited");
  const { pdf } = draft;
  const [left, right, inner] = [pdf.reserve(), pdf.reserve(), pdf.reserve()];
  const page = (parent: number, text: string, entries = "") => {
    const content = pdf.stream("", `0.2 0.6 0.4 rg 15 15 60 30 re f 0 g BT /F1 14 Tf 20 60 Td (${text}) Tj ET`);
    return pdf.add(`<< /Type /Page /Parent ${parent} 0 R /Contents [${content} 0 R] ${entries} >>`);
  };
  const [a, b, c, d] = [
    page(left, "inherited one"),
    page(inner, "inherited two"),
    page(inner, "inherited three", "/Rotate 0"),
    page(right, "inherited four", "/MediaBox [0 0 500 250]"),
  ];
  pdf.set(left, `<< /Type /Pages /Parent ${draft.tree} 0 R /Count 1 /Kids [${a} 0 R] >>`);
  pdf.set(inner, `<< /Type /Pages /Parent ${right} 0 R /Count 2 /Kids [${b} 0 R ${c} 0 R] /CropBox [5 5 250 200] >>`);
  pdf.set(right, `<< /Type /Pages /Parent ${draft.tree} 0 R /Count 3 /Kids [${inner} 0 R ${d} 0 R] /Rotate 90 >>`);
  pdf.set(
    draft.tree,
    `<< /Type /Pages /Count 4 /Kids [${left} 0 R ${right} 0 R] /MediaBox [0 0 300 400] /Resources << /Font << /F1 ${draft.font} 0 R >> >> >>`,
  );
  pdf.set(draft.catalog, `<< /Type /Catalog /Pages ${draft.tree} 0 R >>`);
  return pdf.build(draft.catalog);
};

/** Text, nested, checkbox, radio and choice fields. Page 2 has the second radio button and the second widget of "customer". */
const form = (title: string, value: string) => {
  const draft = new Draft(title);
  const { pdf } = draft;
  const [one, two, three] = [pdf.reserve(), pdf.reserve(), pdf.reserve()];
  const helv = pdf.add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  const widget = (page: number, y: number, look: number, entries: string) =>
    pdf.add(`<< /Type /Annot /Subtype /Widget /F 4 /P ${page} 0 R /Rect [20 ${y} 140 ${y + 18}] /AP << /N ${look} 0 R >> ${entries} >>`);
  const look = draft.look(value, 120, 18, "Helv", helv);
  const customer = pdf.reserve();
  const kids = [widget(one, 300, look, `/Parent ${customer} 0 R`), widget(two, 300, look, `/Parent ${customer} 0 R`)];
  pdf.set(customer, `<< /FT /Tx /T (customer) /V (${value}) /DA (/Helv 10 Tf 0 g) /Kids [${kids.join(" 0 R ")} 0 R] >>`);
  const address = pdf.reserve();
  const city = widget(
    one,
    270,
    draft.look(`${value} city`, 120, 18, "Helv", helv),
    `/FT /Tx /T (city) /V (${value} city) /DA (/Helv 10 Tf 0 g) /Parent ${address} 0 R`,
  );
  const only = widget(
    three,
    270,
    draft.look(`${value} note`, 120, 18, "Helv", helv),
    `/FT /Tx /T (note) /V (${value} note) /DA (/Helv 10 Tf 0 g) /Parent ${address} 0 R`,
  );
  pdf.set(address, `<< /T (address) /Kids [${city} 0 R ${only} 0 R] >>`);
  const mark = (on: boolean) =>
    pdf.stream("/Type /XObject /Subtype /Form /BBox [0 0 18 18]", `0 G 1 1 16 16 re S${on ? " 0 g 5 5 8 8 re f" : ""}`);
  const [yes, off] = [mark(true), mark(false)];
  const agreed = pdf.add(
    `<< /Type /Annot /Subtype /Widget /F 4 /P ${one} 0 R /Rect [20 240 38 258] /FT /Btn /T (agreed) /V /Yes /AS /Yes /AP << /N << /Yes ${yes} 0 R /Off ${off} 0 R >> >> >>`,
  );
  const choice = pdf.reserve();
  const button = (page: number, name: string, on: boolean) =>
    pdf.add(
      `<< /Type /Annot /Subtype /Widget /F 4 /P ${page} 0 R /Parent ${choice} 0 R /Rect [60 240 78 258] /AS /${on ? name : "Off"} /AP << /N << /${name} ${yes} 0 R /Off ${off} 0 R >> >> >>`,
    );
  const buttons = [button(one, "A", false), button(two, "B", true)];
  pdf.set(choice, `<< /FT /Btn /Ff 49152 /T (delivery) /V /B /Kids [${buttons.join(" 0 R ")} 0 R] >>`);
  const country = widget(
    two,
    210,
    draft.look("Austria", 120, 18, "Helv", helv),
    "/FT /Ch /Ff 131072 /T (country) /V (Austria) /Opt [(Austria) (Belgium)] /DA (/Helv 10 Tf 0 g)" +
      ` /DR << /Font << /Helv ${helv} 0 R >> >>`,
  );
  const refs = (...numbers: number[]) => numbers.map((number) => `${number} 0 R`);
  draft.page({ annotations: refs(kids[0]!, city, agreed, buttons[0]!) }, one);
  draft.page({ annotations: refs(kids[1]!, buttons[1]!, country) }, two);
  draft.page({ annotations: refs(only) }, three);
  return draft.build(
    `/AcroForm << /Fields [${refs(customer, address, agreed, choice, country).join(" ")}] /DR << /Font << /Helv ${helv} 0 R >> >> /DA (/Helv 0 Tf 0 g) /CO [${only} 0 R ${country} 0 R] >>`,
  );
};

/** Forms as damaged or careless programs write them. Readers still show every field. */
const oddForm = (title: string, value: string) => {
  const draft = new Draft(title);
  const { pdf } = draft;
  const [one, two] = [pdf.reserve(), pdf.reserve()];
  const widget = (page: number, y: number, entries: string, number = pdf.reserve()) =>
    pdf.set(
      number,
      `<< /Type /Annot /Subtype /Widget /F 4 /P ${page} 0 R /Rect [20 ${y} 140 ${y + 18}] /DA (/Helv 10 Tf 0 g) /AP << /N ${draft.look(value)} 0 R >> ${entries} >>`,
    );
  const text = (field: string) => `/FT /Tx /T (${field}) /V (${value})`;
  // Two fields with one name, one without a name, and a dot in a name.
  const same = [widget(one, 300, text("same")), widget(two, 300, text("same"))];
  const unnamed = widget(one, 270, text(""));
  const dotted = widget(two, 270, text("hour.00"));
  // One place shown on both pages.
  const shared = widget(one, 240, text("shared"));
  // The form lists both levels of one field.
  const upper = pdf.reserve();
  const lower = widget(two, 210, `${text("same")} /Parent ${upper} 0 R`);
  pdf.set(upper, `<< /T (both) /Kids [${lower} 0 R] >>`);
  // A place on page 1 is also the level above a place on page 2.
  const [base, below] = [pdf.reserve(), pdf.reserve()];
  widget(one, 150, `${text("base")} /Kids [${below} 0 R]`, base);
  widget(two, 150, `/FT /Tx /T (below) /V (${value} below) /Parent ${base} 0 R`, below);
  // The lower level does not say what is above it.
  const twin = widget(two, 120, text("twin"));
  const twins = pdf.add(`<< /T (twin) /Kids [${twin} 0 R] >>`);
  // The page shows a field that the form does not list.
  const loose = pdf.reserve();
  const unlisted = widget(one, 210, `/Parent ${loose} 0 R`);
  pdf.set(loose, `<< ${text("loose")} /Kids [${unlisted} 0 R] >>`);
  // A place that points back to another field, a place in the list that is no field, and one that the list lacks.
  const choice = pdf.reserve();
  const back = widget(one, 180, `/Parent ${choice} 0 R /Kids [${same[0]} 0 R]`);
  const forgotten = widget(two, 180, `/Parent ${choice} 0 R`);
  pdf.set(choice, `<< ${text("choice")} /Kids [${back} 0 R (nothing)] >>`);
  const list = (...numbers: number[]) => numbers.map((number) => `${number} 0 R`);
  draft.page({ annotations: list(same[0]!, unnamed, shared, unlisted, back, base) }, one);
  draft.page({ annotations: list(same[1]!, dotted, shared, forgotten, lower, below, twin) }, two);
  return draft.build(
    `/AcroForm << /Fields [${list(...same, unnamed, dotted, shared, choice, upper, lower, base, twins).join(" ")} (nothing)] /DR << /Font << /Helv ${draft.font} 0 R >> >> >>`,
  );
};

const attachments = (title: string, options?: RawOptions) => {
  const draft = new Draft(title);
  const note = draft.file("memo.txt", `memo on a page of ${title}`);
  const pin = draft.pdf.add(
    `<< /Type /Annot /Subtype /FileAttachment /Rect [200 200 220 220] /F 4 /FS ${note} 0 R /Contents (pinned) /AP << /N ${draft.look("pin", 20, 20)} 0 R >> >>`,
  );
  draft.page();
  draft.page({ annotations: [`${pin} 0 R`] });
  draft.page();
  const list = draft.file("list.csv", `a;b\n1;${title}\n`);
  const umlaut = draft.file("Übersicht 2026 – Größe.txt", `overview ${title}`, { key: unicode("Übersicht 2026 – Größe.txt") });
  // A whole PDF that is not compressed: its own "endstream" must not end the attachment.
  const nested = draft.file("inner.pdf", plain(`${title} inner`, 1), { deflate: false });
  const [first, second] = [
    draft.pdf.add(`<< /Limits [(inner.pdf) (list.csv)] /Names [(inner.pdf) ${nested} 0 R (list.csv) ${list} 0 R] >>`),
    draft.pdf.add(
      `<< /Limits [${unicode("Übersicht 2026 – Größe.txt")} ${unicode("Übersicht 2026 – Größe.txt")}] /Names [${unicode("Übersicht 2026 – Größe.txt")} ${umlaut} 0 R] >>`,
    ),
  ];
  return draft.build(`/Names << /EmbeddedFiles << /Kids [${first} 0 R ${second} 0 R] >> >> /AF [${list} 0 R]`, options);
};

export const invoiceXmp = `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/"><pdfaid:part>3</pdfaid:part><pdfaid:conformance>B</pdfaid:conformance></rdf:Description><rdf:Description rdf:about="" xmlns:fx="urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#"><fx:DocumentType>INVOICE</fx:DocumentType><fx:DocumentFileName>factur-x.xml</fx:DocumentFileName><fx:Version>1.0</fx:Version><fx:ConformanceLevel>EN 16931</fx:ConformanceLevel></rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>`;
/** A PDF with an electronic invoice attached, as ZUGFeRD and Factur-X do it. `xml` comes from this package. */
export const invoice = (title: string, xml: string) => {
  const draft = new Draft(title);
  draft.page();
  draft.page();
  const file = draft.file("factur-x.xml", new TextEncoder().encode(xml), { entries: "/AFRelationship /Alternative /Desc (invoice data)" });
  const metadata = draft.pdf.stream("/Type /Metadata /Subtype /XML", invoiceXmp);
  return draft.build(`/Names << /EmbeddedFiles << /Names [(factur-x.xml) ${file} 0 R] >> >> /AF [${file} 0 R] /Metadata ${metadata} 0 R`);
};

/** A signature field with a value. The bytes of the signature are invented; only its structure matters here. */
const signed = (title: string, { certified = false, listed = true } = {}) => {
  const draft = new Draft(title);
  const { pdf } = draft;
  const page = pdf.reserve();
  const value = pdf.add(
    // It locks the fields of the document, so it names the catalog.
    `<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached /ByteRange [0 100 2148 500] /Contents <${"3082".padEnd(2048, "0")}> /M (D:20260301120000Z) /Name (Example Signer) /Reference [<< /Type /SigRef /TransformMethod /FieldMDP /DigestMethod /SHA256 /Data ${draft.catalog} 0 R /TransformParams << /Type /TransformParams /V /1.2 /Action /All >> >>] >>`,
  );
  const field = pdf.add(
    `<< /Type /Annot /Subtype /Widget /F 132 /P ${page} 0 R /Rect [20 100 140 118] /FT /Sig /T (Signature1) /V ${value} 0 R /AP << /N ${draft.look("signed")} 0 R >> >>`,
  );
  draft.page({ annotations: [`${field} 0 R`] }, page);
  draft.page();
  return draft.build(
    `/AcroForm << /Fields [${listed ? `${field} 0 R` : ""}] /SigFlags 3 >> ${certified ? `/Perms << /DocMDP ${value} 0 R >>` : ""}`,
  );
};

/** Nested bookmarks, named destinations of both kinds, and links to pages, names and an address. */
const bookmarks = (title: string) => {
  const draft = new Draft(title);
  const { pdf } = draft;
  const pages = Array.from({ length: 4 }, () => pdf.reserve());
  const link = (y: number, target: string) =>
    pdf.add(`<< /Type /Annot /Subtype /Link /Border [0 0 1] /Rect [20 ${y} 140 ${y + 15}] ${target} >>`);
  const links = [
    link(300, `/Dest [${pages[2]} 0 R /XYZ 0 400 0]`),
    link(280, "/A << /S /GoTo /D (chapter two) >>"),
    link(260, "/Dest /OldName"),
    link(240, "/A << /S /URI /URI (https://example.com/) >>"),
  ].map((number) => `${number} 0 R`);
  draft.page({ annotations: links }, pages[0]);
  for (const page of pages.slice(1)) draft.page({}, page);
  const [root, one, oneA, oneB, deep, two] = Array.from({ length: 6 }, () => pdf.reserve()) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  pdf.set(root, `<< /Type /Outlines /First ${one} 0 R /Last ${two} 0 R /Count 4 >>`);
  pdf.set(
    one,
    `<< /Title (${title} one) /Parent ${root} 0 R /Next ${two} 0 R /First ${oneA} 0 R /Last ${oneB} 0 R /Count 2 /Dest [${pages[0]} 0 R /Fit] >>`,
  );
  pdf.set(oneA, `<< /Title (${title} one a) /Parent ${one} 0 R /Next ${oneB} 0 R /Dest (chapter two) >>`);
  pdf.set(
    oneB,
    `<< /Title ${unicode(`${title} öne b`)} /Parent ${one} 0 R /Prev ${oneA} 0 R /First ${deep} 0 R /Last ${deep} 0 R /Count -1 /A << /S /GoTo /D [${pages[2]} 0 R /XYZ 0 200 null] >> /C [1 0 0] /F 2 >>`,
  );
  pdf.set(deep, `<< /Title (${title} deep) /Parent ${oneB} 0 R /Dest [${pages[3]} 0 R /FitH 300] >>`);
  pdf.set(two, `<< /Title (${title} two) /Parent ${root} 0 R /Prev ${one} 0 R /A << /S /URI /URI (https://example.com/two) >> >>`);
  return draft.build(
    `/Outlines ${root} 0 R /PageMode /UseOutlines /Dests << /OldName [${pages[3]} 0 R /Fit] >> /Names << /Dests << /Names [(chapter one) [${pages[0]} 0 R /Fit] (chapter two) << /D [${pages[1]} 0 R /XYZ 10 300 1] >>] >> >> /PageLabels << /Nums [0 << /S /r >> 2 << /S /D /P (A-) /St 5 >>] >>`,
  );
};

/** The first two pages have no label, because the list starts at the third one. */
const lateLabels = () => {
  const draft = new Draft("labels");
  for (let i = 0; i < 4; i++) draft.page();
  return draft.build("/PageLabels << /Nums [2 << /S /A /P (Annex ) >>] >>");
};

/** Two layers; the second one is switched off and must stay invisible. `view`: the file says which layers are on. */
const layers = (title: string, view = true) => {
  const draft = new Draft(title);
  const { pdf } = draft;
  const [on, off] = [pdf.add(`<< /Type /OCG /Name (${title} shown) >>`), pdf.add(`<< /Type /OCG /Name (${title} hidden) >>`)];
  const content = "/OC /Shown BDC 0 0.6 0 rg 150 200 60 60 re f EMC /OC /Hidden BDC 1 0 0 rg 60 200 60 60 re f EMC";
  const resources = `/Resources << /Font << /F1 ${draft.font} 0 R >> /Properties << /Shown ${on} 0 R /Hidden ${off} 0 R >> >>`;
  for (let i = 0; i < 2; i++) {
    const page = draft.page({ content });
    const object = pdf.objects[page]!;
    object.body = object.body.replace(/\/Resources << \/Font << [^>]*>> >>/, resources);
  }
  return draft.build(
    `/OCProperties << /OCGs [${on} 0 R ${off} 0 R] ${view ? `/D << /Name (default) /Order [${on} 0 R ${off} 0 R] /OFF [${off} 0 R] >>` : ""} >>`,
  );
};

/** Tags for screen readers. */
const tagged = (title: string) => {
  const draft = new Draft(title);
  const { pdf } = draft;
  const root = pdf.reserve();
  const document = pdf.reserve();
  const pages = Array.from({ length: 3 }, (_, i) =>
    draft.page({
      entries: `/StructParents ${i} /Tabs /S`,
      content: `/P << /MCID 0 >> BDC BT /F1 12 Tf 25 200 Td (tagged text ${i + 1}) Tj ET EMC`,
    }),
  );
  const elements = pages.map((page, i) =>
    pdf.add(`<< /Type /StructElem /S /P /P ${document} 0 R /Pg ${page} 0 R /K 0 /ActualText (tagged text ${i + 1}) /ID (id${i}) >>`),
  );
  pdf.set(document, `<< /Type /StructElem /S /Document /P ${root} 0 R /K [${elements.map((e) => `${e} 0 R`).join(" ")}] >>`);
  pdf.set(
    root,
    `<< /Type /StructTreeRoot /K ${document} 0 R /ParentTree << /Nums [${elements.map((e, i) => `${i} [${e} 0 R]`).join(" ")}] >> /ParentTreeNextKey 3 /IDTree << /Names [${elements.map((e, i) => `(id${i}) ${e} 0 R`).join(" ")}] >> >>`,
  );
  // This bookmark points to a tag and not to a page.
  const [outlines, mark] = [pdf.reserve(), pdf.reserve()];
  pdf.set(outlines, `<< /Type /Outlines /First ${mark} 0 R /Last ${mark} 0 R /Count 1 >>`);
  pdf.set(mark, `<< /Title (${title} two) /Parent ${outlines} 0 R /SE ${elements[1]} 0 R >>`);
  return draft.build(
    `/Outlines ${outlines} 0 R /StructTreeRoot ${root} 0 R /MarkInfo << /Marked true >> /Lang (en-GB) /ViewerPreferences << /DisplayDocTitle true >>`,
  );
};

const extras = () => {
  const draft = new Draft("extras");
  const { pdf } = draft;
  const [one, two] = [pdf.reserve(), pdf.reserve()];
  const note = pdf.reserve();
  const popup = pdf.add(`<< /Type /Annot /Subtype /Popup /Rect [150 250 250 300] /Parent ${note} 0 R >>`);
  const reply = pdf.add(`<< /Type /Annot /Subtype /Text /Rect [180 300 200 320] /T (Example Author) /Contents (reply) /IRT ${note} 0 R >>`);
  pdf.set(note, `<< /Type /Annot /Subtype /Text /Rect [150 300 170 320] /Contents (first note) /Popup ${popup} 0 R /P ${one} 0 R >>`);
  draft.page(
    { annotations: [note, popup, reply].map((n) => `${n} 0 R`), entries: "/AA << /O << /S /JavaScript /JS (var a = 1;) >> >>" },
    one,
  );
  draft.page({}, two);
  const info = pdf.add("<< /Title (Extras) /Author (Example Author) /CreationDate (D:20260102030405Z) >>");
  return draft.build(
    `/OpenAction [${two} 0 R /Fit] /Names << /JavaScript << /Names [(start) << /S /JavaScript /JS (var b = 2;) >>] >> >> /AA << /WC << /S /JavaScript /JS (var c = 3;) >> >>`,
    { trailer: `/Info ${info} 0 R` },
  );
};
const xfa = (dynamic: boolean) => {
  const draft = new Draft(dynamic ? "xfa dynamic" : "xfa static");
  const page = draft.pdf.reserve();
  const field = draft.pdf.add(
    `<< /Type /Annot /Subtype /Widget /F 4 /P ${page} 0 R /Rect [20 100 140 118] /FT /Tx /T (name) /V (xfa value) /DA (/Helv 10 Tf 0 g) /AP << /N ${draft.look("xfa value")} 0 R >> >>`,
  );
  draft.page({ annotations: [`${field} 0 R`] }, page);
  draft.page();
  const packet = draft.pdf.stream("", `<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/"><template/></xdp:xdp>`);
  return draft.build(
    `${dynamic ? "/NeedsRendering true" : ""} /AcroForm << /Fields [${field} 0 R] /XFA ${packet} 0 R /DR << /Font << /Helv ${draft.font} 0 R >> >> >>`,
  );
};
/** The same page stands twice in the page tree. */
const samePageTwice = () => {
  const draft = new Draft("twice");
  const page = draft.page();
  draft.page();
  draft.pages.push(page);
  return draft.build();
};
/** The second revision replaces page 2 and adds a page. */
const revised = () => {
  const draft = new Draft("revised");
  for (let i = 0; i < 3; i++) draft.page();
  const file = draft.build();
  const size = draft.pdf.objects.length;
  const [one, two, three] = draft.pages as [number, number, number];
  const page = (box: string) =>
    `<< /Type /Page /Parent ${draft.tree} 0 R /MediaBox ${box} /Resources << /Font << /F1 ${draft.font} 0 R >> >> /Contents ${three + 1} 0 R >>`;
  return revise(
    file,
    draft.catalog,
    new Map([
      [draft.tree, `<< /Type /Pages /Count 4 /Kids [${one} 0 R ${two} 0 R ${three} 0 R ${size} 0 R] >>`],
      [two, page("[0 0 222 333]")],
      [size, page("[0 0 111 222]")],
    ]),
    size + 1,
  );
};
/**
 * A file with a table for old programs and a hidden one for new programs, changed later. The new trailer names the old hidden
 * table again, as Microsoft Word files get it, so that one still has the old page, link and note. `left`: the page still
 * names the note, although it was deleted. Poppler then searches the whole file for it, so this is no file for the collection.
 */
export const revisedHybrid = (left = false) => {
  const draft = new Draft("hybrid");
  const { pdf } = draft;
  const [link, note] = [
    pdf.add("<< /Type /Annot /Subtype /Link /Border [0 0 1] /Rect [20 300 140 315] /A << /S /URI /URI (https://example.com/old) >> >>"),
    pdf.add("<< /Type /Annot /Subtype /Square /Contents (deleted) /Rect [20 200 60 240] >>"),
  ];
  const page = draft.page({ annotations: [`${link} 0 R`, `${note} 0 R`] });
  draft.page();
  const file = draft.build("", { hybrid: true });
  const hidden = /\/XRefStm (\d+)/.exec(Buffer.from(file).toString("latin1"))![1];
  const size = pdf.objects.length + 10;
  const text = "BT /F1 14 Tf 25 60 Td (Amount 900 new) Tj ET";
  const changes = new Map([
    [
      page,
      `<< /Type /Page /Parent ${draft.tree} 0 R /MediaBox [0 0 500 600] /Resources << /Font << /F1 ${draft.font} 0 R >> >> /Contents ${size} 0 R /Annots [${link} 0 R${left ? ` ${note} 0 R` : ""}] >>`,
    ],
    [link, "<< /Type /Annot /Subtype /Link /Border [0 0 1] /Rect [20 300 140 315] /A << /S /URI /URI (https://example.com/new) >> >>"],
    [note, undefined],
    [size, `<< /Length ${text.length} >>\nstream\n${text}\nendstream`],
  ]);
  return revise(file, draft.catalog, changes, size + 1, `/XRefStm ${hidden}`);
};
/** Two numbers that stand side by side without a space between them, as packed objects can. */
const tight = () => {
  const draft = new Draft("tight");
  const [width, height] = [draft.pdf.add("300"), draft.pdf.add("400")];
  draft.page({ box: `[0 0 ${width} 0 R ${height} 0 R]` });
  return draft.build("", { compressed: true, tight: true });
};
/** Saved a second time: everything but the content of the pages stands in the newer part, and the table of the older one. */
const resaved = () => {
  const draft = new Draft("resaved");
  draft.page();
  draft.page();
  const file = draft.build();
  const numbers = [draft.catalog, draft.tree, draft.font, ...draft.pages];
  return revise(file, draft.catalog, new Map(numbers.map((number) => [number, draft.pdf.objects[number]!.body])), draft.pdf.objects.length);
};
const portfolio = () => {
  const draft = new Draft("portfolio");
  draft.page();
  const file = draft.file("inside.txt", "inside the portfolio");
  return draft.build(`/Collection << /Type /Collection /View /D >> /Names << /EmbeddedFiles << /Names [(inside.txt) ${file} 0 R] >> >>`);
};

/** Files that belong to pages, a tab order, and jumps to a name that the file does not know. */
const pageFiles = () => {
  const draft = new Draft("page files");
  const { pdf } = draft;
  const [shared, alone] = [draft.file("shared.txt", "for two pages"), draft.file("alone.txt", "for one page")];
  const [link, root, item] = [pdf.reserve(), pdf.reserve(), pdf.reserve()];
  pdf.set(link, "<< /Type /Annot /Subtype /Link /Border [0 0 1] /Rect [20 300 140 315] /A << /S /GoTo /D (chapter two) >> >>");
  pdf.set(root, `<< /Type /Outlines /First ${item} 0 R /Last ${item} 0 R /Count 1 >>`);
  pdf.set(item, `<< /Title (leads nowhere) /Parent ${root} 0 R /Dest (chapter two) >>`);
  draft.page({ annotations: [`${link} 0 R`], entries: `/AF [${shared} 0 R] /Tabs /R` });
  draft.page({ entries: `/AF [${shared} 0 R]` });
  draft.page({ entries: `/AF [${alone} 0 R]` });
  const metadata = pdf.stream(
    "/Type /Metadata /Subtype /XML",
    `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:pdfuaid="http://www.aiim.org/pdfua/ns/id/" pdfuaid:part="1"/></rdf:RDF></x:xmpmeta>`,
  );
  return draft.build(`/Outlines ${root} 0 R /Metadata ${metadata} 0 R`);
};

/**
 * A PDF/A-3 file. The standard asks the document for a list of all attached files, so it also names those that a comment
 * shows: the same description, another one of the same content, or one that a tag has as well.
 */
const listedPageFiles = () => {
  const draft = new Draft("listed files");
  const { pdf } = draft;
  const marks = [1, 2, 3].map(markOf);
  const content = (text: string) => pdf.stream("/Type /EmbeddedFile /Subtype /text#2Fplain", text);
  const describe = (file: string, stream: number) =>
    `<< /Type /Filespec /AFRelationship /Data /F (${file}) /UF (${file}) /EF << /F ${stream} 0 R >> >>`;
  const [one, two, three] = marks.map((mark) => content(`${mark} in a file`)) as [number, number, number];
  const shared = pdf.add(describe("two pages.txt", content("a file of two pages")));
  const whole = pdf.add(describe("document.txt", content("a file of the document")));
  const same = pdf.add(describe(`${marks[0]}.txt`, one));
  const again = pdf.add(describe(`${marks[1]}.txt`, two));
  const tagged = pdf.add(describe(`${marks[2]}.txt`, three));
  const pin = draft.look("pin", 20, 20);
  const comment = (file: string, x: number) =>
    pdf.add(`<< /Type /Annot /Subtype /FileAttachment /F 4 /Rect [${x} 200 ${x + 20} 220] /FS ${file} /AP << /N ${pin} 0 R >> >>`);
  const shown = [`${same} 0 R`, describe(`${marks[1]}.txt`, two), `${tagged} 0 R`];
  const pages = shown.map((file, index) =>
    draft.page({
      annotations: [comment(file, 50), ...(index === 1 ? [] : [comment(`${shared} 0 R`, 100)])].map((number) => `${number} 0 R`),
      content: "/P << /MCID 0 >> BDC EMC",
      entries: `/StructParents ${index}`,
    }),
  );
  const root = pdf.reserve();
  const tags = pages.map((page, index) =>
    pdf.add(`<< /Type /StructElem /S /P /P ${root} 0 R /Pg ${page} 0 R /K 0 ${index === 2 ? `/AF [${tagged} 0 R]` : ""} >>`),
  );
  pdf.set(
    root,
    `<< /Type /StructTreeRoot /K [${tags.map((tag) => `${tag} 0 R`).join(" ")}] /ParentTree << /Nums [${tags.map((tag, index) => `${index} [${tag} 0 R]`).join(" ")}] >> >>`,
  );
  const metadata = pdf.stream("/Type /Metadata /Subtype /XML", invoiceXmp);
  const all = [same, again, tagged, shared, whole];
  return draft.build(
    `/AF [${all.map((file) => `${file} 0 R`).join(" ")}] /Names << /EmbeddedFiles << /Names [(document) ${whole} 0 R (one) ${same} 0 R] >> >> /StructTreeRoot ${root} 0 R /MarkInfo << /Marked true >> /Metadata ${metadata} 0 R`,
    { version: "1.7" },
  );
};

/** Links on page 1 that go to page 2, play the video there and hide the comment there. Page 3 has such links to itself. */
const pageActions = () => {
  const draft = new Draft("actions");
  const { pdf } = draft;
  const pages = [pdf.reserve(), pdf.reserve(), pdf.reserve()];
  const parts = [2, 3].map((page) => {
    const look = draft.look(markOf(page), 120, 18);
    const place = (y: number) => `/F 4 /P ${pages[page - 1]} 0 R /Rect [20 ${y} 140 ${y + 18}] /AP << /N ${look} 0 R >>`;
    const video = pdf.add(`<< /Type /Annot /Subtype /Screen /T (${markOf(page)} video) ${place(300)} >>`);
    const comment = pdf.add(`<< /Type /Annot /Subtype /Square /NM (${markOf(page)} comment) /C [1 0 0] ${place(270)} >>`);
    const actions = [
      `/S /GoTo /D [${pages[page - 1]} 0 R /Fit]`,
      `/S /Rendition /OP 4 /AN ${video} 0 R`,
      `/S /Hide /T ${comment} 0 R /H true`,
    ];
    const links = actions.map((action, index) =>
      pdf.add(
        `<< /Type /Annot /Subtype /Link /Border [0 0 1] /Rect [160 ${300 - index * 30} 280 ${318 - index * 30}] /A << ${action} >> >>`,
      ),
    );
    return { shown: [video, comment], links };
  });
  const list = (numbers: readonly number[]) => numbers.map((number) => `${number} 0 R`);
  draft.page({ annotations: list(parts[0]!.links) }, pages[0]);
  draft.page({ annotations: list(parts[0]!.shown) }, pages[1]);
  draft.page({ annotations: list([...parts[1]!.shown, ...parts[1]!.links]) }, pages[2]);
  return draft.build("", { version: "1.7" });
};

/** What a page has, by object number or by name. */
type Target = Record<"page" | "comment" | "media" | "field" | "tag" | "bead" | "letter" | "file", number> & { mark: string };
/** Every kind of action that can name a page or something on it, and one that no standard knows. */
export const ACTIONS: Record<string, (target: Target) => string> = {
  "GoTo with a page": ({ page }) => `/S /GoTo /D [${page} 0 R /Fit]`,
  "GoTo with a name": ({ mark }) => `/S /GoTo /D (${mark})`,
  "GoTo with a tag": ({ tag }) => `/S /GoTo /SD [${tag} 0 R /Fit]`,
  "GoToE with a file on a page": ({ mark }) => `/S /GoToE /D [0 /Fit] /T << /R /C /P (${mark}) /A 0 >>`,
  GoToDp: ({ letter }) => `/S /GoToDp /Dp ${letter} 0 R`,
  Thread: ({ bead }) => `/S /Thread /D ${bead} 0 R /B ${bead} 0 R`,
  "Hide with a comment": ({ comment }) => `/S /Hide /T ${comment} 0 R`,
  "Hide with a name": ({ mark }) => `/S /Hide /T (${mark})`,
  "Hide with a list": ({ comment, mark }) => `/S /Hide /T [${comment} 0 R (${mark})]`,
  "Movie with a comment": ({ media }) => `/S /Movie /Annotation ${media} 0 R /Operation /Play`,
  "Movie with a title": ({ mark }) => `/S /Movie /T (${mark} video) /Operation /Play`,
  Rendition: ({ media }) => `/S /Rendition /OP 4 /AN ${media} 0 R`,
  GoTo3DView: ({ media }) => `/S /GoTo3DView /TA ${media} 0 R /V /F`,
  RichMediaExecute: ({ media }) => `/S /RichMediaExecute /TA ${media} 0 R /CMD << /C (play) >>`,
  "ResetForm with a field": ({ field }) => `/S /ResetForm /Fields [${field} 0 R]`,
  "SubmitForm with a name": ({ mark }) => `/S /SubmitForm /F (https://example.com) /Fields [(${mark})]`,
  "a kind that nobody knows": ({ comment }) => `/S /Example /What [<< /Shape ${comment} 0 R >>]`,
};
/** Where an action can stand. Each one puts it into page 1 or into the document. */
export const ACTION_PLACES = [
  "link",
  "link, in an object",
  "events of a comment",
  "events of the page",
  "events of a field",
  "events of the document",
  "start of the document",
  "bookmark",
  "next",
  "next, in a list",
  "next of next",
] as const;
/** Page 1 has an action that names something on `page`. The pages 2 and 3 have the same parts. */
export const withAction = (action: (target: Target) => string, place: (typeof ACTION_PLACES)[number], page: 2 | 3 = 2): Uint8Array => {
  const draft = new Draft("action");
  const { pdf } = draft;
  const pages = [pdf.reserve(), pdf.reserve(), pdf.reserve()];
  const [root, letters, threads] = [pdf.reserve(), pdf.reserve(), pdf.reserve()];
  const targets = [2, 3].map((number): Target & { thread: number } => {
    const mark = markOf(number);
    const annotation = (entries: string) => pdf.add(`<< /Type /Annot ${entries} /Rect [20 20 40 40] >>`);
    const at = pages[number - 1]!;
    const thread = pdf.reserve();
    const bead = pdf.add(`<< /Type /Bead /T ${thread} 0 R /P ${at} 0 R /R [0 0 9 9] >>`);
    pdf.set(thread, `<< /Type /Thread /F ${bead} 0 R >>`);
    return {
      mark,
      page: at,
      thread,
      bead,
      comment: annotation(`/Subtype /Square /NM (${mark} comment)`),
      media: annotation(`/Subtype /Movie /T (${mark} video)`),
      field: annotation(`/Subtype /Widget /FT /Tx /T (${mark})`),
      file: annotation(`/Subtype /FileAttachment /FS ${draft.file(`${mark}.txt`, mark)} 0 R`),
      tag: pdf.add(`<< /Type /StructElem /S /P /P ${root} 0 R /Pg ${at} 0 R /K 0 >>`),
      letter: pdf.add(`<< /Type /DPart /Parent ${letters} 0 R /Start ${at} 0 R >>`),
    };
  });
  const all = (key: Exclude<keyof Target, "mark"> | "thread") => targets.map((target) => `${target[key]} 0 R`).join(" ");
  pdf.set(root, `<< /Type /StructTreeRoot /K [${all("tag")}] >>`);
  pdf.set(letters, `<< /Type /DPart /DParts [[${all("letter")}]] >>`);
  pdf.set(threads, `[${all("thread")}]`);
  const body = `<< ${action(targets[page - 2]!)} >>`;
  const web = (next: string) => `<< /S /URI /URI (https://example.com) /Next ${next} >>`;
  const inLink: Partial<Record<typeof place, string>> = {
    link: body,
    "link, in an object": `${pdf.add(body)} 0 R`,
    next: web(body),
    "next, in a list": web(`[<< /S /Named /N /NextPage >> ${pdf.add(body)} 0 R]`),
    "next of next": web(web(body)),
  };
  const events = (where: typeof place, key: string) => (place === where ? `/AA << /${key} ${body} >>` : "");
  const link = `<< /Type /Annot /Subtype /Link /Rect [0 0 9 9] ${inLink[place] ? `/A ${inLink[place]}` : ""} ${events("events of a comment", "E")} >>`;
  const field = pdf.add(`<< /Type /Annot /Subtype /Widget /FT /Tx /T (first) /Rect [0 0 9 9] ${events("events of a field", "F")} >>`);
  draft.page({ annotations: [link, `${field} 0 R`], entries: events("events of the page", "O") }, pages[0]);
  for (const target of targets)
    draft.page({ annotations: [target.comment, target.media, target.field, target.file].map((number) => `${number} 0 R`) }, target.page);
  const outlines = pdf.reserve();
  const item = pdf.add(`<< /Title (bookmark) /Parent ${outlines} 0 R ${place === "bookmark" ? `/A ${body}` : ""} >>`);
  pdf.set(outlines, `<< /Type /Outlines /First ${item} 0 R /Last ${item} 0 R /Count 1 >>`);
  const mailing = pdf.add(`<< /Type /DPartRoot /DPartRootNode ${letters} 0 R >>`);
  return draft.build(
    `/Outlines ${outlines} 0 R /StructTreeRoot ${root} 0 R /DPartRoot ${mailing} 0 R /Threads ${threads} 0 R /AcroForm << /Fields [${field} 0 R ${all("field")}] >> /Names << /Dests << /Names [${targets.map((target) => `(${target.mark}) [${target.page} 0 R /Fit]`).join(" ")}] >> >> ${place === "start of the document" ? `/OpenAction ${body}` : ""} ${events("events of the document", "WC")}`,
    { version: "2.0" },
  );
};

/** A field that the page shows and no form lists. */
const unlisted = () => {
  const draft = new Draft("unlisted");
  const field = draft.pdf.add(
    `<< /Type /Annot /Subtype /Widget /F 4 /Rect [20 100 140 118] /FT /Tx /T (customer) /V (Unlisted) /DA (/Helv 10 Tf 0 g) /AP << /N ${draft.look("Unlisted")} 0 R >> >>`,
  );
  draft.page({ annotations: [`${field} 0 R`] });
  return draft.build();
};
/** Fields without a name: two places that a removed form left on page 1, and one field with two places on page 2. */
const nameless = () => {
  const draft = new Draft("nameless");
  const place = (y: number, entries = "") =>
    `${draft.pdf.add(`<< /Type /Annot /Subtype /Widget /F 4 /Rect [20 ${y} 140 ${y + 18}] /AP << /N ${draft.look("left")} 0 R >> ${entries} >>`)} 0 R`;
  draft.page({ annotations: [place(100), place(130)] });
  const field = draft.pdf.reserve();
  const places = [place(100, `/Parent ${field} 0 R`), place(130, `/Parent ${field} 0 R`)];
  draft.pdf.set(field, `<< /FT /Tx /V (left) /DA (/F1 10 Tf 0 g) /Kids [${places.join(" ")}] >>`);
  draft.page({ annotations: places });
  return draft.build(`/AcroForm << /Fields [${field} 0 R] /DR << /Font << /F1 ${draft.font} 0 R >> >> >>`);
};
/** A damaged form: the field on page 2 names the font of all pages as the level above it. */
const fontAbove = () => {
  const draft = new Draft("font above");
  const { pdf } = draft;
  const field = pdf.add(
    `<< /Type /Annot /Subtype /Widget /F 4 /Rect [20 100 140 118] /FT /Tx /T (alone) /V (value) /Parent ${draft.font} 0 R /DA (/F1 10 Tf 0 g) /AP << /N ${draft.look("value")} 0 R >> >>`,
  );
  draft.page();
  draft.page({ annotations: [`${field} 0 R`] });
  draft.page();
  return draft.build(`/AcroForm << /Fields [${field} 0 R] /DR << /Font << /F1 ${draft.font} 0 R >> >> >>`);
};
/** Links without the start of their address, which the catalog gives them. */
const relativeLinks = () => {
  const draft = new Draft("relative links");
  const links = ["page.html", "../up?a=1#b", "www.example.org", "https://example.org/full"].map((target, index) =>
    draft.pdf.add(
      `<< /Type /Annot /Subtype /Link /Border [0 0 1] /Rect [20 ${300 - index * 20} 140 ${315 - index * 20}] /A << /S /URI /URI (${target}) >> >>`,
    ),
  );
  draft.page({ annotations: links.map((number) => `${number} 0 R`) });
  return draft.build("/URI << /Base (https://example.com/one/) >>");
};
/** Links that open an attached file: one by its key, one by its place on page 2. */
const fileLinks = () => {
  const draft = new Draft("file links");
  const { pdf } = draft;
  const [table, note] = [draft.file("data.csv", "one;1"), draft.file("note.txt", "a note")];
  const pin = pdf.add(
    `<< /Type /Annot /Subtype /FileAttachment /Rect [200 200 220 220] /F 4 /FS ${note} 0 R /AP << /N ${draft.look("pin", 20, 20)} 0 R >> >>`,
  );
  const links = ["/N (data.csv)", "/P 1 /A 0"].map((target, index) =>
    pdf.add(
      `<< /Type /Annot /Subtype /Link /Border [0 0 1] /Rect [20 ${300 - index * 20} 140 ${315 - index * 20}] /A << /S /GoToE /D [0 /Fit] /T << /R /C ${target} >> >> >>`,
    ),
  );
  draft.page({ annotations: links.map((number) => `${number} 0 R`) });
  draft.page({ annotations: [`${pin} 0 R`] });
  return draft.build(`/Names << /EmbeddedFiles << /Names [(data.csv) ${table} 0 R] >> >>`);
};
/** The encodings that PDF knows. Each gives a text as it stands in the file. */
const ENCODINGS: Record<string, (text: string) => string> = {
  utf8: (text) => `<EFBBBF${hex(Buffer.from(text))}>`,
  utf16: unicode,
  "with-language": (text) => unicode(`\u001bdeDE\u001b${text}`),
};
/** Names of a place, an attached file and a field in each encoding. */
export const encodedNames = (): Sample[] =>
  Object.entries(ENCODINGS).map(([title, write]) => ({ name: `names-${title}`, bytes: namesIn(title, write) }));
const namesIn = (title: string, write: (text: string) => string) => {
  const draft = new Draft(title);
  const { pdf } = draft;
  const page = pdf.reserve();
  const field = pdf.add(
    `<< /Type /Annot /Subtype /Widget /F 4 /P ${page} 0 R /Rect [20 100 140 118] /FT /Tx /T ${write("Größe")} /V (value) /DA (/Helv 10 Tf 0 g) /AP << /N ${draft.look("value")} 0 R >> >>`,
  );
  draft.page({ annotations: [`${field} 0 R`] }, page);
  const file = draft.file("Übersicht.txt", `overview of ${title}`, { key: write("Übersicht.txt") });
  const [root, item] = [pdf.reserve(), pdf.reserve()];
  pdf.set(root, `<< /Type /Outlines /First ${item} 0 R /Last ${item} 0 R /Count 1 >>`);
  pdf.set(item, `<< /Title ${write("Maße")} /Parent ${root} 0 R /Dest ${write("Größe")} >>`);
  return draft.build(
    `/Outlines ${root} 0 R /AcroForm << /Fields [${field} 0 R] /DR << /Font << /Helv ${draft.font} 0 R >> >> >> /Names << /EmbeddedFiles << /Names [${write("Übersicht.txt")} ${file} 0 R] >> /Dests << /Names [${write("Größe")} [${page} 0 R /Fit]] >> >>`,
  );
};

/** Marks what belongs to one page only. */
export const markOf = (page: number) => `mark-of-page-${page}-only`;
/** A picture whose dots are the mark of a page. Its dictionary is readable, and so is the mark. */
export const markedPicture = (draft: Draft, page: number, entries = "") => {
  const data = latin1(markOf(page));
  return draft.pdf.stream(
    `/Type /XObject /Subtype /Image /Width ${data.length} /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 ${entries}`,
    data,
  );
};
/**
 * Fonts, pictures and patterns with names that mean something as keys elsewhere, on a page and in the picture of a comment.
 * One comment has a state of such a name. The picture `P` has an attached file.
 */
const namesLikeKeys = () => {
  const draft = new Draft("names like keys");
  const { pdf } = draft;
  const names = ["SE", "StructParent", "P", "B", "EF", "JS", "S", "D", "Type"];
  const times = pdf.add("<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman /Encoding /WinAnsiEncoding >>");
  const pictures = names.map((name, index) =>
    markedPicture(draft, index + 1, name === "P" ? `/AF [${draft.file("picture.txt", "about the picture")} 0 R]` : ""),
  );
  const pattern = pdf.stream(
    "/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 9 9] /XStep 9 /YStep 9 /Resources << >>",
    "0.9 0.6 0.1 rg 0 0 5 5 re f",
  );
  const glyph = pdf.stream("", "60 0 0 0 60 60 d1 0 0 40 50 re f");
  const drawn = pdf.add(
    `<< /Type /Font /Subtype /Type3 /FontBBox [0 0 60 60] /FontMatrix [0.0166 0 0 0.0166 0 0] /CharProcs << /SE ${glyph} 0 R >> /Encoding << /Type /Encoding /Differences [97 /SE] >> /FirstChar 97 /LastChar 97 /Widths [60] /Resources << >> >>`,
  );
  const list = (objects: readonly number[]) => names.map((name, index) => `/${name} ${objects[index]} 0 R`).join(" ");
  const all = (object: number) => names.map(() => object);
  const resources = `/Resources << /Font << /F1 ${draft.font} 0 R /Drawn ${drawn} 0 R ${list(all(times))} >> /XObject << ${list(pictures)} >> /Pattern << ${list(all(pattern))} >> /ExtGState << ${list(all(pdf.add("<< /Type /ExtGState /ca 0.5 >>")))} >> /ColorSpace << ${list(all(pdf.add("[/CalGray << /WhitePoint [0.95 1 1.09] >>]")))} >> >>`;
  const content = names
    .map(
      (name, index) =>
        `BT /${name} 12 Tf 20 ${380 - index * 20} Td (font ${name}) Tj ET q 40 0 0 15 120 ${376 - index * 20} cm /${name} Do Q q /${name} gs /Pattern cs /${name} scn 180 ${376 - index * 20} 40 15 re f /${name} cs 0.4 sc 240 ${376 - index * 20} 40 15 re f Q`,
    )
    .join("\n");
  const look = pdf.stream(`/Type /XObject /Subtype /Form /BBox [0 0 300 400] ${resources}`, content);
  const comment = pdf.add(
    `<< /Type /Annot /Subtype /Stamp /F 4 /Rect [20 100 170 180] /AS /SE /AP << /N << /SE ${look} 0 R /Off ${draft.look("off")} 0 R >> >> >>`,
  );
  for (const page of [
    draft.page({ content: `${content}\nBT /Drawn 20 Tf 250 100 Td (a) Tj ET` }),
    draft.page({ annotations: [`${comment} 0 R`] }),
  ]) {
    const object = pdf.objects[page]!;
    object.body = object.body.replace(/\/Resources << \/Font << [^>]*>> >>/, resources);
  }
  return draft.build();
};
/**
 * All pages share one list of pictures, fonts and patterns, as LibreOffice writes it, and the form uses the same list.
 * Each page shows its own picture in another way: directly, in a picture without a list of its own, in a pattern, in a
 * font, through a mask, in a comment and in a field.
 */
const sharedList = () => {
  const draft = new Draft("shared list");
  const { pdf } = draft;
  const list = pdf.reserve();
  const pictures = Array.from({ length: 9 }, (_, index) => markedPicture(draft, index + 1));
  const show = (page: number) => `q 60 0 0 60 0 0 cm /Im${page} Do Q`;
  const form = (entries: string, content: string) =>
    pdf.stream(`/Type /XObject /Subtype /Form /BBox [0 0 60 60] ${entries}`, content, true);
  const inner = form("", show(2));
  const outer = form("", "/Inner Do");
  const pattern = pdf.stream(
    `/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 60 60] /XStep 70 /YStep 70 /Resources ${list} 0 R`,
    show(3),
  );
  const glyph = pdf.stream("", `60 0 0 0 60 60 d1 ${show(4).replace("60 0 0 60", "60 0 0 40")}`);
  const drawn = pdf.add(
    `<< /Type /Font /Subtype /Type3 /FontBBox [0 0 60 60] /FontMatrix [0.0166 0 0 0.0166 0 0] /CharProcs << /a ${glyph} 0 R >> /Encoding << /Type /Encoding /Differences [97 /a] >> /FirstChar 97 /LastChar 97 /Widths [60] >>`,
  );
  const mask = form(`/Group << /S /Transparency /CS /DeviceGray >> /Resources ${list} 0 R`, show(5));
  const state = pdf.add(`<< /Type /ExtGState /SMask << /S /Luminosity /G ${mask} 0 R >> >>`);
  pdf.set(
    list,
    `<< /ProcSet [/PDF /Text /ImageB] /Font << /F1 ${draft.font} 0 R /Drawn ${drawn} 0 R >> /Pattern << /P3 ${pattern} 0 R >> /ExtGState << /Mask ${state} 0 R >> /XObject << ${pictures.map((picture, index) => `/Im${index + 1} ${picture} 0 R`).join(" ")} /Inner ${inner} 0 R /Outer ${outer} 0 R >> >>`,
  );
  const comment = pdf.add(
    `<< /Type /Annot /Subtype /Stamp /F 4 /Rect [20 200 80 260] /AP << /N ${form(`/Resources ${list} 0 R`, show(6))} 0 R >> >>`,
  );
  const field = pdf.add(
    `<< /Type /Annot /Subtype /Widget /F 4 /Rect [20 200 80 260] /FT /Btn /Ff 65536 /T (push) /DA (/F1 10 Tf 0 g) /DR ${list} 0 R /AP << /N ${form(`/Resources ${list} 0 R`, show(7))} 0 R >> >>`,
  );
  const at = (content: string) => `q 1 0 0 1 20 200 cm ${content} Q`;
  const bodies: [content: string, annotations?: number[]][] = [
    [at(show(1))],
    [at("/Outer Do")],
    ["/Pattern cs /P3 scn 20 200 60 60 re f"],
    ["BT /Drawn 60 Tf 20 200 Td (a) Tj ET"],
    [at("/Mask gs 0 0 60 60 re f")],
    ["", [comment]],
    ["", [field]],
    // The name of the picture is written with a number for one letter.
    [at(show(8).replace("/Im8", "/#49m8"))],
    // Nothing on this page shows a picture, and no page shows picture 9.
    [""],
  ];
  for (const [content, annotations = []] of bodies) {
    const page = draft.page({ content, annotations: annotations.map((number) => `${number} 0 R`) });
    const object = pdf.objects[page]!;
    object.body = object.body.replace(/\/Resources << \/Font << [^>]*>> >>/, `/Resources ${list} 0 R`);
  }
  return draft.build(`/AcroForm << /Fields [${field} 0 R] /DR ${list} 0 R /DA (/F1 0 Tf 0 g) >>`);
};

/**
 * Everything else that a document keeps beside its pages, with something of each page in it. `tangled`: every object
 * refers to all of these parts in an entry that no standard knows, as a signature refers to the catalog.
 */
const marked = (tangled = false) => {
  const draft = new Draft(tangled ? "tangled" : "marked");
  const { pdf } = draft;
  const numbers = [1, 2, 3];
  const pages = numbers.map(() => pdf.reserve());
  const list = (values: readonly number[]) => values.map((value) => `${value} 0 R`).join(" ");
  const [threads, parts, outlines, root] = [pdf.reserve(), pdf.reserve(), pdf.reserve(), pdf.reserve()];
  const layers = numbers.map((page) => pdf.add(`<< /Type /OCG /Name (${markOf(page)} layer) >>`));
  const beads = numbers.map((_, index) => pdf.add(`<< /Type /Bead /P ${pages[index]} 0 R /R [0 0 100 100] >>`));
  const articles = numbers.map((page, index) =>
    pdf.add(`<< /Type /Thread /F ${beads[index]} 0 R /I << /Title (${markOf(page)} article) >> >>`),
  );
  pdf.set(threads, `[${list(articles)}]`);
  const letters = numbers.map((page, index) =>
    pdf.add(
      `<< /Type /DPart /Parent ${parts} 0 R /Start ${pages[index]} 0 R /End ${pages[index]} 0 R /DPM << /Name (${markOf(page)} letter) >> >>`,
    ),
  );
  pdf.set(parts, `<< /Type /DPart /DParts [[${list(letters)}]] >>`);
  const items = numbers.map(() => pdf.reserve());
  for (const [index, item] of items.entries())
    pdf.set(
      item,
      `<< /Title (${markOf(index + 1)} title) /Parent ${outlines} 0 R /Dest (${markOf(index + 1)} place) ${index > 0 ? `/Prev ${items[index - 1]} 0 R` : ""} ${items[index + 1] ? `/Next ${items[index + 1]} 0 R` : ""} >>`,
    );
  pdf.set(outlines, `<< /Type /Outlines /First ${items[0]} 0 R /Last ${items[2]} 0 R /Count 3 >>`);
  const tags = numbers.map((page, index) => {
    const file = draft.file(`${markOf(page)}-tag.txt`, `${markOf(page)} in a tag`, { deflate: false });
    const section = pdf.reserve();
    const text = pdf.add(
      `<< /Type /StructElem /S /P /P ${section} 0 R /Pg ${pages[index]} 0 R /K 0 /ActualText (${markOf(page)} text) /AF [${file} 0 R] >>`,
    );
    const empty = pdf.add(`<< /Type /StructElem /S /P /P ${section} 0 R /T (${markOf(page)} empty) >>`);
    return {
      section: pdf.set(
        section,
        `<< /Type /StructElem /S /Sect /P ${root} 0 R /T (${markOf(page)} section) /K [${text} 0 R ${empty} 0 R] >>`,
      ),
      text,
      empty,
    };
  });
  const numbered = pdf.add(`<< /Nums [${tags.map(({ text }, index) => `${index} [${text} 0 R]`).join(" ")}] >>`);
  const parents = pdf.add(`<< /Kids [${numbered} 0 R] >>`);
  pdf.set(root, `<< /Type /StructTreeRoot /K [${list(tags.map(({ section }) => section))}] /ParentTree ${parents} 0 R >>`);
  for (const [index, number] of pages.entries()) {
    const page = index + 1;
    const mark = markOf(page);
    const file = (kind: string) => draft.file(`${mark}-${kind}.txt`, `${mark} in a file of a ${kind}`, { deflate: false });
    const media = file("media");
    const picture = markedPicture(draft, page, `/AF [${file("picture")} 0 R]`);
    const look = draft.look(mark, 120, 18);
    const annotations = [
      `<< /Type /Annot /Subtype /Stamp /F 4 /Rect [20 300 140 318] /Contents (${mark} comment) /AF [${file("comment")} 0 R] /AP << /N ${look} 0 R >> >>`,
      `<< /Type /Annot /Subtype /RichMedia /F 4 /Rect [20 270 140 288] /RichMediaContent << /Assets << /Names [(${mark}) ${media} 0 R] >> >> /AP << /N ${look} 0 R >> >>`,
      `<< /Type /Annot /Subtype /Widget /F 4 /Rect [20 240 140 258] /FT /Tx /T (${mark} field) /V (${mark} value) /DA (/F1 10 Tf 0 g) /AP << /N ${look} 0 R >> >>`,
      `<< /Type /Annot /Subtype /Widget /F 132 /Rect [20 210 140 228] /FT /Sig /T (${mark} signature) /V << /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached /ByteRange [0 1 2 3] /Contents <3082> /Name (${mark} signer) >> /AP << /N ${look} 0 R >> >>`,
      // The last two are fields that stand directly in the list of the page.
    ];
    draft.page(
      {
        annotations,
        content: `/P << /MCID 0 >> BDC BT /F1 12 Tf 25 180 Td (tagged) Tj ET EMC /OC /Layer BDC q 60 0 0 60 150 100 cm /Own Do Q EMC`,
        entries: `/StructParents ${index} /B [${beads[index]} 0 R] /DPart ${letters[index]} 0 R /AF [${file("page")} 0 R] /PieceInfo << /Example << /LastModified (D:20260101000000Z) /Private (${numbers.map(markOf).join(" ")}) >> >>`,
      },
      number,
    );
    const object = pdf.objects[number]!;
    object.body = object.body.replace(
      /\/Resources << \/Font << ([^>]*)>> >>/,
      `/Resources << /Font << $1 >> /XObject << /Own ${picture} 0 R >> /Properties << /Layer ${layers[index]} 0 R >> >>`,
    );
  }
  const part = (body: string) => pdf.add(body);
  const leaf = part(
    `<< /Limits [(${markOf(1)} place) (${markOf(3)} place)] /Names [${numbers.map((page, index) => `(${markOf(page)} place) [${pages[index]} 0 R /Fit]`).join(" ")}] >>`,
  );
  const places = part(`<< /Kids [${leaf} 0 R] >>`);
  const script = part("<< /Limits [(start) (start)] /Names [(start) << /S /JavaScript /JS (var kept = 1;) >>] >>");
  const scripts = part(`<< /Kids [${script} 0 R] >>`);
  const names = part(`<< /Dests ${places} 0 R /JavaScript ${scripts} 0 R >>`);
  const old = part(`<< ${numbers.map((page, index) => `/${markOf(page)} [${pages[index]} 0 R /Fit]`).join(" ")} >>`);
  const labels = part(`<< /Nums [${numbers.map((page, index) => `${index} << /P (${markOf(page)} label) >>`).join(" ")}] >>`);
  const view = part(
    `<< /Order [(All) ${layers.map((layer, index) => `[(${markOf(index + 1)} group) ${layer} 0 R]`).join(" ")}] /AS [<< /Event /View /Category [/View] /OCGs [${list(layers)}] >>] >>`,
  );
  const views = part(`<< /OCGs [${list(layers)}] /D ${view} 0 R >>`);
  const mailing = part(`<< /Type /DPartRoot /DPartRootNode ${parts} 0 R >>`);
  const form = part("<< /Fields [] >>");
  if (tangled) {
    // Page 9 was taken out before, and its catalog is older.
    const gone = part(
      `<< /Type /Page /Parent ${draft.tree} 0 R /MediaBox [0 0 9 9] /Contents ${pdf.stream("", `(${markOf(9)}) Tj`)} 0 R >>`,
    );
    const untyped = part(`<< /Parent ${draft.tree} 0 R /MediaBox [0 0 9 9] /Title (${markOf(9)}) >>`);
    const older = part(`<< /Type /Catalog /Pages ${draft.tree} 0 R /Title (${markOf(9)}) >>`);
    const frame = [draft.catalog, draft.tree, ...pages, threads, parts, outlines, root, ...beads, ...articles, ...letters, ...items].concat(
      tags.flatMap(({ section, text, empty }) => [section, text, empty]),
      [numbered, parents, leaf, places, script, scripts, names, old, labels, view, views, mailing, form, gone, untyped, older],
    );
    const top = new Set([draft.catalog, names, views, form, outlines, root, ...pages]);
    const pictures = pages.map((number) => Number(/\/Own (\d+)/.exec(pdf.objects[number]!.body)![1]));
    const all = `/Unknown [${list(frame)} << /Deeper [${list(frame)}] >>]`;
    // The parts themselves lead to the pictures of all pages.
    const inTop = `/Unlisted [${list(pictures)}]`;
    for (const [number, object] of [...pdf.objects.entries(), [draft.catalog, undefined] as const]) {
      if (!object || number === draft.font) continue;
      const entry = top.has(number) ? `${all} ${inTop}` : all;
      if (object.data) object.body += ` ${all}`;
      else if (object.body.startsWith("<<")) object.body = object.body.replace("<<", () => `<< ${entry}`);
      object.body = object.body
        .replaceAll("<< /Type /Annot", () => `<< /Type /Annot ${all}`)
        .replaceAll("<< /Type /Sig ", () => `<< /Type /Sig /Reference [<< /Type /SigRef /Data ${draft.catalog} 0 R >>] ${all} `);
    }
    return draft.build(
      `${all} ${inTop} /Outlines ${outlines} 0 R /Threads ${threads} 0 R /DPartRoot ${mailing} 0 R /Names ${names} 0 R /Dests ${old} 0 R /AcroForm ${form} 0 R /StructTreeRoot ${root} 0 R /MarkInfo << /Marked true >> /PageLabels ${labels} 0 R /OCProperties ${views} 0 R`,
      { version: "2.0" },
    );
  }
  return draft.build(
    `/Outlines ${outlines} 0 R /Threads ${threads} 0 R /DPartRoot ${mailing} 0 R /Names ${names} 0 R /StructTreeRoot ${root} 0 R /MarkInfo << /Marked true >> /PageLabels ${labels} 0 R /OCProperties ${views} 0 R`,
    { version: "2.0" },
  );
};
/** One long list of each kind that a PDF can hold. Its entries have the same name or lead to each other. */
export const longList = (kind: LongList, count: number, levels = 900): Uint8Array => {
  const draft = new Draft("long");
  const { pdf } = draft;
  const each = (write: (index: number) => string) => Array.from({ length: count }, (_, index) => write(index)).join(" ");
  const page = pdf.reserve();
  const chain = (write: (index: number) => string, length = count) => {
    const from = pdf.objects.length;
    for (let index = 0; index < length; index++) pdf.add(write(index));
    return from;
  };
  let catalog = "";
  let options: PageOptions = {};
  if (kind === "attached files") {
    const file = draft.file("a", "a");
    catalog = `/Names << /EmbeddedFiles << /Names [${each(() => `(a) ${file} 0 R`)}] >> >>`;
  }
  if (kind === "names") catalog = `/Names << /Dests << /Names [${each((i) => `(a${i % 7}) [${page} 0 R /Fit]`)}] >> >>`;
  if (kind === "links") {
    const from = chain(() => "<< /Type /Annot /Subtype /Link /Rect [0 0 1 1] /A << /S /GoTo /D (a) >> >>");
    options = { annotations: [each((i) => `${from + i} 0 R`)] };
    catalog = `/Names << /Dests << /Names [(a) [${page} 0 R /Fit]] >> >>`;
  }
  if (kind === "fields") {
    const from = chain(() => "<< /Type /Annot /Subtype /Widget /Rect [0 0 1 1] /FT /Tx /T (a) /V (b) >>");
    const list = each((i) => `${from + i} 0 R`);
    options = { annotations: [list] };
    catalog = `/AcroForm << /Fields [${list}] >>`;
  }
  if (kind === "levels") {
    // Many fields on a page below a long chain of levels.
    const from = chain((i) => `<< ${i > 0 ? `/Parent ${pdf.objects.length - 1} 0 R` : "/T (a)"} >>`, levels);
    const fields = chain(
      (i) => `<< /Type /Annot /Subtype /Widget /Rect [0 0 1 1] /FT /Tx /T (b${i}) /V (c) /Parent ${from + levels - 1} 0 R >>`,
    );
    options = { annotations: [each((i) => `${fields + i} 0 R`)] };
  }
  if (kind === "bookmarks") {
    // Each one points to the tag above all others, and only the last tag names a page.
    const from = pdf.objects.length;
    const tags = each((i) => `<< /S /P ${i === count - 1 ? `/Pg ${page} 0 R` : ""} >>`);
    const tag = from + count + 1;
    pdf.add(`<< /Type /Outlines /First ${from + 1} 0 R /Last ${from + count} 0 R /Count ${count} >>`);
    chain((i) => `<< /Title (a) /Parent ${from} 0 R /SE ${tag} 0 R ${i < count - 1 ? `/Next ${pdf.objects.length + 1} 0 R` : ""} >>`);
    pdf.add(`<< /S /Document /K [${tags}] >>`);
    catalog = `/Outlines ${from} 0 R /StructTreeRoot << /K ${tag} 0 R >>`;
  }
  if (kind === "layers") {
    const from = chain(() => "<< /Type /OCG /Name (a) >>");
    const list = each((i) => `${from + i} 0 R`);
    catalog = `/OCProperties << /OCGs [${list}] /D << /Order [${list}] /OFF [${list}] >> >>`;
  }
  if (kind === "page labels") catalog = `/PageLabels << /Nums [${each((i) => `${i} << /S /D >>`)}] >>`;
  draft.page(options, page);
  // Many pages, so that work for each page and each entry shows as well.
  for (let index = 0; index < (kind === "page labels" ? 1000 : 1); index++) draft.page();
  return draft.build(catalog, { compressed: true });
};
export const LONG_LISTS = ["attached files", "names", "fields", "levels", "links", "bookmarks", "layers", "page labels"] as const;
type LongList = (typeof LONG_LISTS)[number];

/** Small files that repeat one part so often that the result would not fit into the memory. */
export const repeating = (): Sample[] => {
  const many = (write: (draft: Draft) => { list: string; page: string }) => {
    const draft = new Draft("repeating");
    const { list, page } = write(draft);
    const shared = draft.pdf.add(list);
    for (let index = 0; index < 2000; index++) draft.page({ entries: `${page} ${shared} 0 R` });
    return draft.build("", { compressed: true });
  };
  return [
    {
      name: "one long list of comments on every page",
      bytes: many((draft) => {
        const link = draft.pdf.add("<< /Type /Annot /Subtype /Link /Rect [0 0 1 1] >>");
        return { list: `[${`${link} 0 R `.repeat(50_000)}]`, page: "/Annots" };
      }),
    },
    {
      name: "one long list of files on every page",
      bytes: many((draft) => {
        const file = draft.file("a", "a");
        return { list: `[${`${file} 0 R `.repeat(50_000)}]`, page: "/AF" };
      }),
    },
  ];
};

/** Many small objects: `count` links on 300 pages. */
export const manyLinks = (count: number): Uint8Array => {
  const draft = new Draft("links");
  const pages = 300;
  for (let page = 0; page < pages; page++)
    draft.page({
      annotations: Array.from(
        { length: count / pages },
        (_, i) =>
          `${draft.pdf.add(`<< /Type /Annot /Subtype /Link /Border [0 0 0] /Rect [${i % 290} 300 ${(i % 290) + 5} 305] /A << /S /URI /URI (https://example.com/${page}/${i}) >> >>`)} 0 R`,
      ),
    });
  return draft.build("", { compressed: true });
};

/**
 * A picture with a list of its own that lacks what it draws, and one more inside it. Some readers then look in the list
 * of the page, for each kind of entry.
 */
const nestedLists = () => {
  const draft = new Draft("nested lists");
  const { pdf } = draft;
  const black = "<< /FunctionType 2 /Domain [0 1] /C0 [0 0 0] /C1 [0.4 0 0.4] /N 1 >>";
  const shading = pdf.add(`<< /ShadingType 2 /ColorSpace /Base /Coords [0 0 60 0] /Function ${black} >>`);
  const pattern = pdf.stream(
    "/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 9 9] /XStep 10 /YStep 10 /Resources << >>",
    "0 0.5 0.5 rg 0 0 6 6 re f",
  );
  const picture = pdf.stream(
    "/Type /XObject /Subtype /Image /Width 3 /Height 1 /ColorSpace /Colors /BitsPerComponent 8",
    new Uint8Array([0, 1, 0]),
  );
  const layer = pdf.add("<< /Type /OCG /Name (nested layer) >>");
  const state = pdf.add("<< /Type /ExtGState /ca 0.5 >>");
  // Its own list has something of each kind, but nothing that it needs.
  const other = `/Resources << /Font << /Other ${draft.font} 0 R >> /XObject << /Other ${picture} 0 R >> /ExtGState << /Other ${state} 0 R >> /Pattern << /Other ${pattern} 0 R >> /Shading << /Other ${shading} 0 R >> /ColorSpace << /Other /DeviceGray >> /Properties << /Other ${layer} 0 R >> >>`;
  const inner = pdf.stream(
    `/Type /XObject /Subtype /Form /BBox [0 0 250 200] ${other}`,
    "BT /F9 14 Tf 5 5 Td (deep inside the form) Tj ET",
  );
  const outer = pdf.stream(
    `/Type /XObject /Subtype /Form /BBox [0 0 250 250] ${other.replace("/XObject <<", `/XObject << /Inner ${inner} 0 R`)}`,
    "q /State gs BT /F9 14 Tf 5 30 Td (inside the form) Tj ET Q /Inner Do q 60 0 0 60 5 50 cm /Dots Do Q /Pattern cs /Tiles scn 70 50 60 60 re f q 1 0 0 1 140 50 cm 0 0 60 60 re W n /Blend sh Q /Colors cs 1 sc 5 120 60 60 re f /OC /Layer BDC 0 0 1 rg 70 120 60 60 re f EMC",
  );
  const bold = pdf.add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
  const first = draft.page({ content: "q 1 0 0 1 20 100 cm /Outer Do Q" });
  pdf.objects[first]!.body = pdf.objects[first]!.body.replace(
    /\/Resources << \/Font << ([^>]*)>> >>/,
    `/Resources << /Font << $1 /F9 ${bold} 0 R >> /XObject << /Outer ${outer} 0 R /Dots ${picture} 0 R >> /ExtGState << /State ${state} 0 R >> /Pattern << /Tiles ${pattern} 0 R >> /Shading << /Blend ${shading} 0 R >> /ColorSpace << /Base /DeviceRGB /Colors [/Indexed /Base 1 <ff8800008800>] >> /Properties << /Layer ${layer} 0 R >> >>`,
  );
  draft.page();
  return draft.build(`/OCProperties << /OCGs [${layer} 0 R] /D << /Order [${layer} 0 R] >> >>`);
};

/** A long document with `each` parts of one kind on every page. */
export const manyPages = (kind: ManyPages, count: number, each: number): Uint8Array => {
  const draft = new Draft("many");
  const { pdf } = draft;
  const pages = Array.from({ length: count }, () => pdf.reserve());
  const list = (numbers: readonly number[]) => numbers.map((number) => `${number} 0 R`).join(" ");
  const onEach = <T>(write: (page: number, part: number, index: number) => T) =>
    pages.map((page, index) => Array.from({ length: each }, (_, part) => write(page, part, index)));
  const link = (target: string) => pdf.add(`<< /Type /Annot /Subtype /Link /Border [0 0 0] /Rect [0 0 9 9] /Dest ${target} >>`);
  let catalog = "";
  let annotations: number[][] = [];
  let content = "";
  if (kind === "tags") {
    const [root, top] = [pdf.reserve(), pdf.reserve()];
    // Rows of a table, each with a cell that has text and one that is empty.
    const rows = onEach((page, part, index) => {
      const row = pdf.reserve();
      const full = pdf.add(
        `<< /Type /StructElem /S /TD /P ${row} 0 R /Pg ${page} 0 R /K ${part} /ID (cell ${index} ${part}) /ActualText (${markOf(index + 1)} ${part}) >>`,
      );
      const empty = pdf.add(`<< /Type /StructElem /S /TD /P ${row} 0 R >>`);
      return { row: pdf.set(row, `<< /Type /StructElem /S /TR /P ${top} 0 R /K [${list([full, empty])}] >>`), full };
    });
    const cells = rows.map((parts) => parts.map(({ full }) => full));
    pdf.set(top, `<< /Type /StructElem /S /Table /P ${root} 0 R /K [${list(rows.flat().map(({ row }) => row))}] >>`);
    pdf.set(
      root,
      `<< /Type /StructTreeRoot /K ${top} 0 R /ParentTree << /Nums [${cells.map((parts, index) => `${index} [${list(parts)}]`).join(" ")}] >> /IDTree << /Names [${cells.flatMap((parts, index) => parts.map((cell, part) => `(cell ${index} ${part}) ${cell} 0 R`)).join(" ")}] >> >>`,
    );
    catalog = `/StructTreeRoot ${root} 0 R /MarkInfo << /Marked true >>`;
    content = Array.from({ length: each }, (_, part) => `/TD << /MCID ${part} >> BDC EMC`).join(" ");
  }
  if (kind === "links") annotations = onEach((_, part, index) => link(`[${pages[(index + part) % count]} 0 R /Fit]`));
  if (kind === "named places") {
    annotations = onEach((_, part, index) => link(`(place ${index} ${part})`));
    catalog = `/Names << /Dests << /Names [${onEach((page, part, index) => `(place ${index} ${part}) [${page} 0 R /XYZ 0 ${part} 0]`)
      .flat()
      .join(" ")}] >> >>`;
  }
  if (kind === "fields") {
    annotations = onEach((page, part, index) =>
      pdf.add(`<< /Type /Annot /Subtype /Widget /FT /Tx /T (field ${index} ${part}) /V (a) /P ${page} 0 R /Rect [0 0 9 9] >>`),
    );
    catalog = `/AcroForm << /Fields [${list(annotations.flat())}] >>`;
  }
  if (kind === "bookmarks") {
    const root = pdf.reserve();
    const items = onEach(() => pdf.reserve()).flat();
    for (const [index, item] of items.entries())
      pdf.set(
        item,
        `<< /Title (bookmark ${index}) /Parent ${root} 0 R ${index > 0 ? `/Prev ${items[index - 1]} 0 R` : ""} ${items[index + 1] ? `/Next ${items[index + 1]} 0 R` : ""} /Dest [${pages[Math.floor(index / each)]} 0 R /Fit] >>`,
      );
    pdf.set(root, `<< /Type /Outlines /First ${items[0]} 0 R /Last ${items.at(-1)} 0 R /Count ${items.length} >>`);
    catalog = `/Outlines ${root} 0 R`;
  }
  if (kind === "layers") {
    const layers = onEach((_, part, index) => pdf.add(`<< /Type /OCG /Name (layer ${index} ${part}) >>`));
    annotations = onEach((_, part, index) => pdf.add(`<< /Type /Annot /Subtype /Link /Rect [0 0 9 9] /OC ${layers[index]![part]} 0 R >>`));
    catalog = `/OCProperties << /OCGs [${list(layers.flat())}] /D << /Order [${list(layers.flat())}] >> >>`;
  }
  if (kind === "attached files") {
    const files = onEach((_, part, index) => draft.file(`file ${index} ${part}`, "a", { deflate: false }));
    annotations = onEach((_, part, index) =>
      pdf.add(`<< /Type /Annot /Subtype /FileAttachment /Rect [0 0 9 9] /FS ${files[index]![part]} 0 R >>`),
    );
    catalog = `/AF [${list(files.flat())}]`;
  }
  for (const [index, page] of pages.entries())
    draft.page(
      {
        annotations: annotations[index]?.map((number) => `${number} 0 R`),
        content,
        entries: kind === "tags" ? `/StructParents ${index}` : "",
      },
      page,
    );
  return draft.build(catalog, { compressed: true });
};
export const MANY_PAGES = ["tags", "links", "named places", "fields", "bookmarks", "layers", "attached files"] as const;
type ManyPages = (typeof MANY_PAGES)[number];

/** Files that can be read without a password. Every function must pass all of them or refuse with a named error. */
export const readable = (): Sample[] => [
  { name: "plain", bytes: plain("plain", 5) },
  { name: "plain-compressed", bytes: plain("compressed", 5, { compressed: true, version: "1.5" }) },
  { name: "plain-hybrid", bytes: plain("hybrid", 5, { hybrid: true, version: "1.4" }) },
  { name: "one-page", bytes: plain("single", 1, { version: "1.3" }) },
  { name: "mixed-sizes", bytes: mixedSizes() },
  { name: "rotated", bytes: rotated() },
  { name: "page-boxes", bytes: boxes() },
  { name: "inherited", bytes: inherited() },
  { name: "form", bytes: form("form", "Ada") },
  { name: "form-odd", bytes: oddForm("odd form", "Ada") },
  { name: "attachments", bytes: attachments("files") },
  { name: "portfolio", bytes: portfolio() },
  { name: "page-files", bytes: pageFiles() },
  { name: "page-files-listed", bytes: listedPageFiles() },
  { name: "page-actions", bytes: pageActions() },
  { name: "signed", bytes: signed("signed") },
  { name: "certified", bytes: signed("certified", { certified: true }) },
  { name: "signed-unlisted", bytes: signed("signed unlisted", { listed: false }) },
  { name: "field-unlisted", bytes: unlisted() },
  { name: "field-below-font", bytes: fontAbove() },
  { name: "file-links", bytes: fileLinks() },
  { name: "relative-links", bytes: relativeLinks() },
  ...encodedNames(),
  { name: "shared-list", bytes: sharedList() },
  { name: "names-like-keys", bytes: namesLikeKeys() },
  { name: "nested-lists", bytes: nestedLists() },
  { name: "marked", bytes: marked() },
  { name: "tangled", bytes: marked(true) },
  { name: "bookmarks", bytes: bookmarks("book") },
  { name: "labels-start-late", bytes: lateLabels() },
  { name: "fields-without-a-name", bytes: nameless() },
  { name: "layers", bytes: layers("layers") },
  { name: "layers-without-view", bytes: layers("all layers", false) },
  { name: "tagged", bytes: tagged("tagged") },
  { name: "tagged-many-pages", bytes: manyPages("tags", 12, 6) },
  { name: "notes-and-scripts", bytes: extras() },
  { name: "xfa-static", bytes: xfa(false) },
  { name: "same-page-twice", bytes: samePageTwice() },
  { name: "revised", bytes: revised() },
  { name: "resaved", bytes: resaved() },
  { name: "hybrid-revised", bytes: revisedHybrid() },
  { name: "packed-without-space", bytes: tight() },
];
/** One page with a value in an entry of its own. */
export const withValue = (value: string): Uint8Array => {
  const draft = new Draft("value");
  draft.page({ entries: `/Extra ${value}` });
  return draft.build();
};
export const large = (): Sample => ({ name: "pages-500", bytes: plain("large", 500) });

export const PASSWORD = "secret";
/** Protected files: `open` needs a password to read, `restricted` only to change. */
export const protectedFiles = (): (Sample & { protection: "open" | "restricted"; pages: number })[] =>
  [false, true].flatMap((compressed) =>
    (["rc4-128", "aes-128", "aes-256"] as const).flatMap((method) =>
      (["open", "restricted"] as const).map((protection) => ({
        name: `${method}-${protection}${compressed ? "-compressed" : ""}`,
        protection,
        pages: 3,
        bytes: attachments("protected", {
          compressed,
          version: method === "aes-256" ? "2.0" : "1.6",
          encryption: { method, user: protection === "open" ? PASSWORD : "", owner: "owner" },
        }),
      })),
    ),
  );

const edit = (file: Uint8Array, change: (text: string) => string) => latin1(change(Buffer.from(file).toString("latin1")));
const loop = (kind: "tree" | "parent" | "length") => {
  const draft = new Draft("loop");
  draft.page();
  const file = Buffer.from(draft.build()).toString("latin1");
  if (kind === "tree") return latin1(file.replace(/\/Kids \[4 0 R\]/, "/Kids [2 0 R]"));
  if (kind === "parent") return latin1(file.replace(/\/MediaBox \[0 0 300 400\]/, "/Parent 4 0 R").padEnd(file.length));
  return latin1(file.replace(/\/Length \d+/, "/Length 5 0 R"));
};
/** A healthy file whose trailer names one more object. */
const withTrailer = (key: string, body: string) => {
  const draft = new Draft("trailer");
  for (let i = 0; i < 5; i++) draft.page();
  const object = draft.pdf.add(body);
  const text = Buffer.from(draft.build()).toString("latin1");
  return latin1(key === "/ID" ? text.replace(/\/ID \[.*?\]/, `/ID ${object} 0 R`) : text.replace("/Root", `${key} ${object} 0 R /Root`));
};
const deep = () => {
  const draft = new Draft("deep");
  draft.page({ entries: `/Deep ${"[".repeat(100_000)}${"]".repeat(100_000)}` });
  return draft.build();
};

/** A small file whose packed objects are 140 MB of spaces. It must end quickly and without that much memory. */
export const bomb = (protect: boolean): Uint8Array => {
  const draft = new Draft("bomb");
  draft.page();
  draft.pdf.add(`<< /Filler 1 ${" ".repeat(140 * 1024 * 1024)} >>`);
  return draft.build("", { compressed: true, ...(protect ? { encryption: { method: "aes-128", user: "", owner: "owner" } } : {}) });
};

/** Files that no function may change: each one ends with a named error and never with a result. */
export const damaged = (): Sample[] => {
  const file = plain("broken", 5);
  const compressed = plain("broken", 5, { compressed: true });
  const files = attachments("broken");
  const cut = (source: Uint8Array, share: number) => source.slice(0, Math.floor(source.length * share));
  return [
    { name: "empty", bytes: new Uint8Array() },
    { name: "text", bytes: latin1("This is not a PDF.\n") },
    { name: "header-only", bytes: latin1("%PDF-1.7\n") },
    { name: "cut-at-30", bytes: cut(file, 0.3) },
    { name: "cut-at-60", bytes: cut(file, 0.6) },
    { name: "cut-at-95", bytes: cut(file, 0.95) },
    { name: "cut-compressed-70", bytes: cut(compressed, 0.7) },
    { name: "cut-in-attachment", bytes: cut(files, 0.5) },
    { name: "without-end", bytes: file.slice(0, file.length - 30) },
    { name: "hole-in-the-middle", bytes: file.map((byte, i) => (i > 900 && i < 1500 ? 0 : byte)) },
    { name: "wrong-length", bytes: edit(file, (text) => text.replace(/\/Length (\d+)/, (_, length) => `/Length ${Number(length) - 9}`)) },
    { name: "unknown-packing", bytes: edit(compressed, (text) => text.replace(/(\/Type \/ObjStm.*?)\/FlateDecode/, "$1/BrotliDecode")) },
    { name: "unknown-prediction", bytes: edit(compressed, (text) => text.replace("/Predictor 12", "/Predictor 2 ")) },
    { name: "missing-page", bytes: edit(file, (text) => text.replace(/\n6 0 obj/, "\n6 0 xxx")) },
    { name: "no-catalog", bytes: edit(file, (text) => text.replace("/Type /Catalog", "/Type /Cutalog")) },
    { name: "no-pages", bytes: edit(file, (text) => text.replace("/Kids [", "/Sids [")) },
    { name: "root-points-nowhere", bytes: edit(file, (text) => text.replace("/Root 1 0 R", "/Root 9 9 R")) },
    {
      name: "bad-compressed-objects",
      bytes: compressed.map((byte, i) => (i > compressed.length * 0.8 && i < compressed.length * 0.8 + 40 ? 255 : byte)),
    },
    { name: "page-tree-loop", bytes: loop("tree") },
    { name: "length-loop", bytes: loop("length") },
    { name: "deep-nesting", bytes: deep() },
    { name: "xfa-dynamic", bytes: xfa(true) },
    { name: "key-without-slash", bytes: edit(file, (text) => text.replace("/Type /Page /Parent", " Type /Page /Parent")) },
    {
      name: "bookmark-without-bracket",
      bytes: edit(bookmarks("broken"), (text) => text.replace("<< /Title (broken one a)", "<  /Title (broken one a)")),
    },
    { name: "stream-without-line", bytes: edit(file, (text) => text.replace("stream\n", "stream)")) },
    { name: "wrong-generation", bytes: edit(file, (text) => text.replace("\n6 0 obj", "\n6 9 obj")) },
    { name: "wrong-reference", bytes: edit(file, (text) => text.replace(/\/Contents (\d+) 0 R/, "/Contents $1 9 R")) },
    { name: "contents-without-slash", bytes: edit(file, (text) => text.replace("/Contents", "xContents")) },
    // The link to the older part of a file, in all ways that a changed letter leaves.
    ...["/Prev /234", "/Prev 1234 0 R", "/Prev null", "/Prev (1234)", "/Prev -1", "/Prev 12.5", "/Prxv 1234", "/Prev 9999999"].map(
      (link) => ({
        name: `older-part ${link}`,
        bytes: edit(resaved(), (text) => text.replace(/\/Prev \d+/, link)),
      }),
    ),
    ...["/Size (9)", "/Root 1", "/Info 5", "/Encrypt 5", "/XRefStm /5"].map((entry) => ({
      name: `trailer ${entry}`,
      bytes: edit(file, (text) =>
        entry.startsWith("/Size") || entry.startsWith("/Root")
          ? text.replace(entry.startsWith("/Size") ? /(trailer.*)\/Size \d+/s : /(trailer.*)\/Root 1 0 R/s, `$1${entry}`)
          : text.replace(/(trailer\s*<<)/, `$1 ${entry}`),
      ),
    })),
    ...["/W [1 4]", "/W [1 4 /2]", "/W 7", "/W [1 4 2] /Index [0]", "/W [1 4 2] /Index [0 (9)]", "/W [1 4 2] /Index [0 3]"].map(
      (entry) => ({
        name: `table ${entry}`,
        bytes: edit(compressed, (text) => text.replace("/W [1 4 2]", entry)),
      }),
    ),
    { name: "table without a size", bytes: edit(compressed, (text) => text.replace(/(\/XRef .*)\/Size/, "$1/Sixe")) },
    { name: "font-as-a-page", bytes: edit(file, (text) => text.replace(/\/Kids \[\d+/, `/Kids [${/\/F1 (\d+)/.exec(text)?.[1]}`)) },
    { name: "missing-content", bytes: edit(file, (text) => text.replace(/\/Contents \d+/, (link) => link.replace(/\d/g, "0"))) },
    { name: "text-behind-an-object", bytes: edit(file, (text) => text.replace("endobj\n", "endobj)")) },
    { name: "wrong-number-of-pages", bytes: edit(file, (text) => text.replace("/Count 5", "/Count 6")) },
    { name: "no-number-of-pages", bytes: edit(file, (text) => text.replace("/Count 5", "/Cou9t 5")) },
    { name: "page-box-with-a-word", bytes: edit(file, (text) => text.replace("/MediaBox [0 0 300", "/MediaBox [0 0 30/")) },
    { name: "page-box-with-five-numbers", bytes: edit(file, (text) => text.replace("/MediaBox [0 0 300", "/MediaBox [0 0 3 0")) },
    { name: "box of a comment", bytes: edit(attachments("broken"), (text) => text.replaceAll("/BBox [0 0", "/BBox [0 /")) },
    { name: "level without a parent", bytes: edit(inherited(), (text) => text.replaceAll("/Parent", "/Pare8t")) },
    { name: "label without a key", bytes: edit(lateLabels(), (text) => text.replace("/Nums [2 <<", "/Nums [2/<<")) },
    { name: "label without a list", bytes: edit(lateLabels(), (text) => text.replace("/Nums", "/Nuns")) },
    {
      name: "bookmark behind a wrong one",
      bytes: edit(bookmarks("broken"), (text) =>
        text.replace(/\/Prev (\d+)( 0 R \/A <<)/, (_, one, rest) => `/Prev ${Number(one) + 1}${rest}`),
      ),
    },
    {
      name: "bookmark behind the last one",
      bytes: edit(bookmarks("broken"), (text) => text.replace(/\/First (\d+) 0 R \/Last \d+/, "/First $1 0 R /Last $1")),
    },
    { name: "certificate", bytes: withTrailer("/Encrypt", "<< /Filter /Adobe.PubSec /V 4 /SubFilter /adbe.pkcs7.s5 >>") },
  ];
};

/** Files whose pages are fine, but the entry of the trailer that has the title or the ID is damaged. */
export const brokenTrailers = (): Sample[] => [
  { name: "bad-info", bytes: withTrailer("/Info", "<< /Title (never closed >>") },
  { name: "bad-id", bytes: withTrailer("/ID", "[ }{ ]") },
];
