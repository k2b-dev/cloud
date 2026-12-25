import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";

/**
 * A small, valid PDF built in memory: `pages` A4 pages, each with "Page N" and `lines` lines of Helvetica text. Every
 * `landscapeEvery`-th page is landscape, so tests can mix page widths. Many lines in small type make a text-heavy
 * document, such as a contract, whose text layer has hundreds of spans per page.
 */
export const pdfFixture = (pages: number, landscapeEvery = 0, lines = 6): Uint8Array => {
  const objects: string[] = [];
  const pageIds = Array.from({ length: pages }, (_, index) => 4 + index * 2);
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages} >>`;
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
  for (let index = 0; index < pages; index++) {
    const landscape = landscapeEvery > 0 && (index + 1) % landscapeEvery === 0;
    const [width, height] = landscape ? [842, 595] : [595, 842];
    const text = [`BT /F1 32 Tf 72 ${height - 100} Td (Page ${index + 1}) Tj ET`];
    // Six lines fit in 12 pt; more lines get smaller type and two runs each, the way a dense contract has them.
    const size = lines <= 6 ? 12 : 7;
    const step = lines <= 6 ? 18 : 9;
    for (let line = 0; line < lines; line++) {
      const y = height - 160 - line * step;
      text.push(`BT /F1 ${size} Tf 72 ${y} Td (Line ${line + 1} of page ${index + 1}) Tj ET`);
      if (lines > 6) text.push(`BT /F1 ${size} Tf 200 ${y} Td (the parties agree on clause ${line + 1}.) Tj ET`);
    }
    const stream = text.join("\n");
    objects[4 + index * 2] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + index * 2} 0 R >>`;
    objects[5 + index * 2] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  }
  return pdfFile(objects);
};

/** Joins numbered objects into a file. A stream inside them is a Latin-1 string, so it can hold bytes. */
const pdfFile = (objects: string[]): Uint8Array => {
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (let id = 1; id < objects.length; id++) {
    offsets[id] = body.length;
    body += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xref = body.length;
  body += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id++) body += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(body, "latin1"));
};

/**
 * Synthetic, image-only A4 PDFs, compressed for the repository. Each scan has seven black bars on white.
 * The blank-then-oversized fixture has a truly blank first page followed by a 5200 × 7400 px Flate scan.
 */
export const scanFixture = (name: string) => gunzipSync(readFileSync(new URL(`./media/scan-${name}.pdf.gz`, import.meta.url)));

/** One A4 page without any content. */
export const emptyPageFixture = (): Uint8Array =>
  pdfFile([
    "",
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << >> >>",
  ]);

/** The scan of a white sheet: one A4 page that holds a white JPEG of 4960 × 7016 px, as large as the largest scan above. */
export const whiteScanFixture = (): Uint8Array => {
  const [width, height] = [4960, 7016];
  const bytes = (...values: number[]) => String.fromCharCode(...values);
  const jpeg = [
    bytes(0xff, 0xd8),
    // one table that divides every coefficient by 255
    bytes(0xff, 0xdb, 0, 67, 0) + bytes(255).repeat(64),
    // 8 bits, one gray channel
    bytes(0xff, 0xc0, 0, 11, 8, height >> 8, height & 255, width >> 8, width & 255, 1, 1, 0x11, 0),
    // brightness: code 0 means "as the block before", code 10 a change of three bits; detail: code 0 means "none"
    bytes(0xff, 0xc4, 0, 21, 0x00, 1, 1, ...Array<number>(14).fill(0), 0, 3),
    bytes(0xff, 0xc4, 0, 20, 0x10, 1, ...Array<number>(15).fill(0), 0),
    bytes(0xff, 0xda, 0, 8, 1, 1, 0x00, 0, 63, 0),
    // the first block turns white (10, then 100 for +4, then 0); all the others are two 0 bits each
    bytes(0b10100000) + bytes(0).repeat(Math.ceil((Math.ceil(width / 8) * Math.ceil(height / 8)) / 4)),
    bytes(0xff, 0xd9),
  ].join("");
  const content = "595 0 0 842 0 0 cm /Scan Do";
  return pdfFile([
    "",
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Scan 4 0 R >> >> /Contents 5 0 R >>",
    `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n${jpeg}\nendstream`,
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ]);
};
