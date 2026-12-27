import { deflateSync } from "node:zlib";
import { PDFDocument, PDFHexString, PDFName, PDFString, rgb, StandardFonts } from "@cantoo/pdf-lib";

/**
 * The PDF files the tests open. They are made here from nothing but made-up words and drawn shapes, so no file of
 * anybody's is in the repository.
 */

export const A4: [number, number] = [595, 842];

/** A PDF with one page per word, each word large on its page. */
export async function words(pages: readonly string[], sizes: readonly [number, number][] = [A4]) {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  for (const [index, word] of pages.entries()) {
    const size = sizes[index % sizes.length]!;
    const page = doc.addPage(size);
    page.drawRectangle({ x: 24, y: size[1] - 90, width: size[0] - 48, height: 50, color: rgb(0.76, 0.25, 0.05) });
    page.drawText(word, { x: 40, y: size[1] / 2, size: 54, font });
    for (let line = 0; line < 8; line++)
      page.drawRectangle({
        x: 40,
        y: size[1] / 2 - 60 - line * 24,
        width: size[0] - 80 - (line % 3) * 60,
        height: 8,
        color: rgb(0.7, 0.7, 0.72),
      });
  }
  return doc.save();
}

export async function form(word: string) {
  const doc = await PDFDocument.load(await words([word]));
  const field = doc.getForm().createTextField(`${word}.name`);
  field.setText("Muster");
  field.addToPage(doc.getPage(0), { x: 40, y: 120, width: 240, height: 28 });
  return doc.save();
}

/** A page with an attached XML file, as an electronic invoice has. */
export async function invoice() {
  const doc = await PDFDocument.load(await words(["INVOICE"]));
  await doc.attach(new TextEncoder().encode("<invoice>made up</invoice>"), "factur-x.xml", { mimeType: "text/xml" });
  return doc.save();
}

/** Three pages, and on the first one a link to the last. */
export async function linked() {
  const doc = await PDFDocument.load(await words(["A1", "A2", "A3"]));
  const [first, , last] = doc.getPages();
  const link = { Type: "Annot", Subtype: "Link", Rect: [40, 400, 200, 480], Dest: [last!.ref, "Fit"] };
  first!.node.addAnnot(doc.context.register(doc.context.obj(link)));
  return doc.save();
}

/** Two pages with a signed field, and the rights that the signature gives. The signature itself is made up. */
export async function signed(field = "Signature") {
  const doc = await PDFDocument.load(await words(["SIGNED", "SECOND"]));
  const { context } = doc;
  const page = doc.getPage(0);
  const signature = context.register(
    context.obj({
      Type: "Sig",
      Filter: "Adobe.PPKLite",
      SubFilter: "adbe.pkcs7.detached",
      ByteRange: [0, 1, 2, 3],
      Contents: PDFHexString.of("00"),
    }),
  );
  const widget = context.register(
    context.obj({
      Type: "Annot",
      Subtype: "Widget",
      FT: "Sig",
      T: PDFString.of(field),
      V: signature,
      Rect: [40, 60, 240, 100],
      P: page.ref,
    }),
  );
  page.node.addAnnot(widget);
  doc.catalog.set(PDFName.of("AcroForm"), context.obj({ Fields: [widget], SigFlags: 3 }));
  doc.catalog.set(PDFName.of("Perms"), context.obj({ DocMDP: signature }));
  return doc.save({ updateFieldAppearances: false });
}

export async function protectedByPassword() {
  const doc = await PDFDocument.load(await words(["SECRET"]));
  await doc.encrypt({ userPassword: "made-up", ownerPassword: "made-up-owner" });
  return doc.save();
}

export async function cutOff() {
  const bytes = await words(["CUT"]);
  return bytes.slice(0, Math.floor(bytes.length / 2));
}

/** An RGB PNG of soft noise and bands, so that each picture page costs something to draw. */
function png(width: number, height: number, seed: number) {
  const rows = Buffer.alloc(height * (width * 3 + 1));
  let random = seed * 2654435761;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      random = (random * 1103515245 + 12345) >>> 0;
      const at = y * (width * 3 + 1) + 1 + x * 3;
      rows[at] = (y >> 1) + (random >>> 27);
      rows[at + 1] = (x >> 1) + seed * 30;
      rows[at + 2] = 200 - (y >> 2) + (random >>> 28);
    }
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length);
    head.write(type, 4);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(Bun.hash.crc32(Buffer.concat([head.subarray(4), data])) >>> 0);
    return Buffer.concat([head, data, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header.set([8, 2], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * A page whose upper half is text in an embedded font (four glyphs of the icon font in `ttf`, taken by number) and whose
 * lower half is a picture.
 */
export async function embedded(ttf: Uint8Array) {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const { context } = doc;
  const fontFile = context.register(context.flateStream(ttf, { Length1: ttf.length }));
  const descriptor = context.register(
    context.obj({
      Type: "FontDescriptor",
      FontName: "Icons",
      Flags: 4,
      FontBBox: [0, -200, 1000, 1000],
      ItalicAngle: 0,
      Ascent: 1000,
      Descent: -200,
      CapHeight: 1000,
      StemV: 80,
      FontFile2: fontFile,
    }),
  );
  const descendant = context.register(
    context.obj({
      Type: "Font",
      Subtype: "CIDFontType2",
      BaseFont: "Icons",
      CIDSystemInfo: { Registry: PDFString.of("Adobe"), Ordering: PDFString.of("Identity"), Supplement: 0 },
      FontDescriptor: descriptor,
      DW: 1000,
      CIDToGIDMap: "Identity",
    }),
  );
  const font = context.register(
    context.obj({ Type: "Font", Subtype: "Type0", BaseFont: "Icons", Encoding: "Identity-H", DescendantFonts: [descendant] }),
  );
  const page = doc.addPage([300, 300]);
  page.drawImage(await doc.embedPng(png(300, 150, 1)), { x: 0, y: 0, width: 300, height: 150 });
  page.node.setFontDictionary(PDFName.of("Icons"), font);
  page.node.addContentStream(context.register(context.stream("0 g BT /Icons 70 Tf 10 190 Td <0064006500660067> Tj ET")));
  return doc.save();
}

/** A long document as a scanner makes it: a picture on every page. */
export async function pictures(count: number) {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  const images = [];
  for (let seed = 0; seed < 8; seed++) images.push(await doc.embedPng(png(600, 848, seed)));
  for (let number = 1; number <= count; number++) {
    const page = doc.addPage(A4);
    page.drawImage(images[number % images.length]!, { x: 0, y: 0, width: A4[0], height: A4[1] });
    page.drawText(String(number), { x: 240, y: 400, size: 80, font });
  }
  return doc.save();
}

/**
 * A scanned page in JBIG2, which pdf.js decodes with WebAssembly: a black bar down the middle, coded by hand. The first
 * line is white 16, black 32, white 16; every further line repeats it.
 */
export async function scanned() {
  const [width, height] = [64, 64];
  const bits = `001${"101010"}${"000001101010"}1${"111".repeat(height - 1)}`;
  const data = Buffer.from((bits.padEnd(Math.ceil(bits.length / 8) * 8, "0").match(/.{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2)));
  const number = (value: number) => {
    const bytes = Buffer.alloc(4);
    bytes.writeUInt32BE(value);
    return bytes;
  };
  const segment = (index: number, type: number, body: Buffer) =>
    Buffer.concat([number(index), Buffer.from([type, 0, 1]), number(body.length), body]);
  const info = Buffer.concat([number(width), number(height), number(0), number(0), Buffer.from([0, 0, 0])]);
  const region = Buffer.concat([number(width), number(height), number(0), number(0), Buffer.from([0, 1]), data]);
  const stream = Buffer.concat([segment(0, 48, info), segment(1, 38, region)]);
  const doc = await PDFDocument.create({ updateMetadata: false });
  const image = doc.context.register(
    doc.context.stream(stream, {
      Type: "XObject",
      Subtype: "Image",
      Width: width,
      Height: height,
      ColorSpace: "DeviceGray",
      BitsPerComponent: 1,
      Filter: "JBIG2Decode",
    }),
  );
  const page = doc.addPage([300, 300]);
  page.node.setXObject(PDFName.of("Scan"), image);
  page.node.addContentStream(doc.context.register(doc.context.stream("q 300 0 0 300 0 0 cm /Scan Do Q")));
  return doc.save();
}

/**
 * A page that is quick to read and takes minutes to paint: one stroked path of very many wide curves. The numbers come
 * from a fixed seed, so the file is the same every time.
 */
export async function endlessDrawing({ curves = 300_000, pages = 1, plain = 0 } = {}) {
  let seed = 1;
  const next = () => {
    seed = (seed * 48271) % 2147483647;
    return seed % 600;
  };
  const path = Array.from({ length: curves }, () => `${next()} ${next()} ${next()} ${next()} ${next()} ${next()} c`);
  const doc = await PDFDocument.create({ updateMetadata: false });
  const drawing = doc.context.register(doc.context.flateStream(`20 w 0 0 m\n${path.join("\n")}\nS`));
  for (let page = 0; page < pages; page++) doc.addPage([600, 600]).node.addContentStream(drawing);
  for (let page = 0; page < plain; page++) doc.addPage([600, 600]).drawRectangle({ x: 100, y: 100, width: 400, height: 80 });
  return doc.save();
}

/** A file made to cause harm: very many tiny objects in a list the functions have to walk. */
export function harmful(objects = 700_000) {
  const head =
    "%PDF-1.7\n1 0 obj<</Type/Catalog/Pages 2 0 R/Junk 4 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\n";
  const parts: string[] = [head];
  const offsets = [head.indexOf("1 0 obj"), head.indexOf("2 0 obj"), head.indexOf("3 0 obj")];
  let length = head.length;
  const add = (text: string) => {
    offsets.push(length);
    parts.push(text);
    length += text.length;
  };
  add(`4 0 obj[${Array.from({ length: objects }, (_, index) => `${index + 5} 0 R`).join(" ")}]endobj\n`);
  for (let index = 0; index < objects; index++) add(`${index + 5} 0 obj<<>>endobj\n`);
  const table = `xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}`;
  parts.push(`${table}trailer<</Size ${offsets.length + 1}/Root 1 0 R>>\nstartxref\n${length}\n%%EOF\n`);
  return Buffer.from(parts.join(""), "latin1");
}
