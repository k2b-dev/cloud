import { type PDFContext, type PDFHeader, type PDFObject, PDFObjectStream, type PDFRef, PDFStream } from "@cantoo/pdf-lib";
import { type Pace, Refusal } from "./source";

type Writable = { sizeInBytes(): number; copyBytesInto(buffer: Uint8Array, offset: number): number };
const bytesOf = (part: Writable) => {
  const bytes = new Uint8Array(part.sizeInBytes());
  part.copyBytesInto(bytes, 0);
  return bytes;
};
const PACK = 50;

/**
 * Writes all objects of `out`. The library has writers too, but the one for packed files searches its whole list for
 * each object, and neither of them can be stopped.
 *
 * `limit` is for the size of all objects before they are packed. The copy of each file counts what it takes over and stops
 * earlier. This holds for everything, wherever it comes from.
 */
export const writeFile = async (
  out: PDFContext,
  header: PDFHeader,
  packed: boolean,
  limit: number,
  pace: Pace,
): Promise<Uint8Array<ArrayBuffer>> => {
  const pieces: Uint8Array[] = [];
  let size = 0;
  const push = (piece: Uint8Array | string) => {
    const bytes = typeof piece === "string" ? new TextEncoder().encode(piece) : piece;
    pieces.push(bytes);
    size += bytes.length;
  };
  /** Where each object is: at an offset, or in a pack at a position. Numbers without an object stay free. */
  const rows: ({ at: number } | { pack: number; position: number } | undefined)[] = [];
  const put = (number: number, object: PDFObject) => {
    rows[number] = { at: size };
    push(`${number} 0 obj\n`);
    push(bytesOf(object));
    push("\nendobj\n");
  };

  push(bytesOf(header));
  push("\n");
  const small: [PDFRef, PDFObject][] = [];
  let written = 0;
  for (const entry of out.enumerateIndirectObjects()) {
    const [ref, object] = entry;
    written += object.sizeInBytes();
    if (written > limit) throw new Refusal("TOO_LARGE", "The result would be too large.");
    if (packed && !(object instanceof PDFStream)) small.push(entry);
    else put(ref.objectNumber, object);
    if (pace.due) await pace.pause();
  }
  for (let from = 0; from < small.length; from += PACK) {
    const group = small.slice(from, from + PACK);
    const pack = out.nextRef().objectNumber;
    for (const [position, [ref]] of group.entries()) rows[ref.objectNumber] = { pack, position };
    put(pack, PDFObjectStream.withContextAndObjects(out, group));
    if (pace.due) await pace.pause();
  }

  const { Root, Info, ID } = out.trailerInfo;
  const start = size;
  if (packed) {
    const number = out.nextRef().objectNumber;
    rows[number] = { at: start };
    const table = new DataView(new ArrayBuffer((number + 1) * 7));
    for (let index = 0; index <= number; index++) {
      const row = rows[index];
      const [kind, a, b] = !row ? [0, 0, index === 0 ? 65535 : 0] : "at" in row ? [1, row.at, 0] : [2, row.pack, row.position];
      table.setUint8(index * 7, kind);
      table.setUint32(index * 7 + 1, a);
      table.setUint16(index * 7 + 5, b);
    }
    put(number, out.flateStream(new Uint8Array(table.buffer), { Type: "XRef", W: [1, 4, 2], Size: number + 1, Root, Info, ID }));
  } else {
    const count = out.largestObjectNumber + 1;
    const lines: string[] = [`xref\n0 ${count}\n`];
    for (let index = 0; index < count; index++) {
      const row = rows[index];
      lines.push(row && "at" in row ? `${String(row.at).padStart(10, "0")} 00000 n \n` : "0000000000 65535 f \n");
    }
    push(lines.join(""));
    push("trailer\n");
    push(bytesOf(out.obj({ Size: count, Root, Info, ID })));
    push("\n");
  }
  push(`startxref\n${start}\n%%EOF\n`);

  const bytes = new Uint8Array(size);
  let at = 0;
  for (const piece of pieces) {
    bytes.set(piece, at);
    at += piece.length;
  }
  return bytes;
};
