import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { deflateSync } from "node:zlib";

/**
 * Writes PDF files byte by byte for the collection. It uses no PDF library on purpose: a file made by the library
 * under test would only show that the library reads itself.
 */

export type RawObject = { body: string; data?: Uint8Array };
export type RawEncryption = { method: "rc4-128" | "aes-128" | "aes-256"; user: string; owner: string };
export type RawOptions = {
  version?: string;
  /** Cross-reference stream and compressed objects instead of the classic table. */
  compressed?: boolean;
  /** Both: old programs read the table, new ones find the compressed objects through `/XRefStm`. */
  hybrid?: boolean;
  /** No space between the compressed objects. */
  tight?: boolean;
  /** The place at which a compressed object starts is given wrong by this much. */
  moved?: ReadonlyMap<number, number>;
  encryption?: RawEncryption;
  /** Further trailer entries, such as `/Info 7 0 R`. */
  trailer?: string;
};

export const latin1 = (text: string) => Uint8Array.from(text, (char) => char.charCodeAt(0) & 0xff);
export const concat = (parts: readonly Uint8Array[]) => new Uint8Array(Buffer.concat(parts));
export const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
/** A text string as UTF-16BE with byte order mark, in hexadecimal. */
export const unicode = (text: string) => `<FEFF${hex(Buffer.from(text, "utf16le").swap16())}>`;

const PADDING = Buffer.from("28BF4E5E4E758A4164004E56FFFA01082E2E00B6D0683E802F0CA9FE6453697A", "hex");
const md5 = (...parts: Uint8Array[]) => createHash("md5").update(Buffer.concat(parts)).digest();
const rc4 = (key: Uint8Array, data: Uint8Array) => {
  const state = Uint8Array.from({ length: 256 }, (_, i) => i);
  for (let i = 0, j = 0; i < 256; i++) {
    j = (j + state[i]! + key[i % key.length]!) & 255;
    [state[i], state[j]] = [state[j]!, state[i]!];
  }
  const out = new Uint8Array(data.length);
  for (let n = 0, i = 0, j = 0; n < data.length; n++) {
    i = (i + 1) & 255;
    j = (j + state[i]!) & 255;
    [state[i], state[j]] = [state[j]!, state[i]!];
    out[n] = data[n]! ^ state[(state[i]! + state[j]!) & 255]!;
  }
  return out;
};
const aes = (bits: 128 | 256, key: Uint8Array, data: Uint8Array) => {
  const iv = randomBytes(16);
  const cipher = createCipheriv(`aes-${bits}-cbc`, key, iv);
  return new Uint8Array(Buffer.concat([iv, cipher.update(data), cipher.final()]));
};

/** The hash of PDF 2.0 (ISO 32000-2, algorithm 2.B). */
const hash2B = (password: Uint8Array, salt: Uint8Array, user = new Uint8Array()) => {
  let key: Uint8Array = createHash("sha256")
    .update(Buffer.concat([password, salt, user]))
    .digest();
  for (let round = 0, last = 0; round < 64 || last > round - 32; round++) {
    const block = Buffer.concat([password, key, user]);
    const cipher = createCipheriv("aes-128-cbc", key.subarray(0, 16), key.subarray(16, 32)).setAutoPadding(false);
    const encrypted = cipher.update(Buffer.concat(Array.from({ length: 64 }, () => block)));
    const remainder = encrypted.subarray(0, 16).reduce((sum, byte) => sum + byte, 0) % 3;
    key = createHash(["sha256", "sha384", "sha512"][remainder]!).update(encrypted).digest();
    last = encrypted[encrypted.length - 1]!;
  }
  return key.subarray(0, 32);
};

const encryption = ({ method, user, owner }: RawEncryption, id: Uint8Array) => {
  const permissions = -3904; // everything forbidden, reserved bits set
  const p = Buffer.alloc(4);
  p.writeInt32LE(permissions);
  if (method === "aes-256") {
    const key = randomBytes(32);
    const wrap = (secret: Uint8Array) => {
      const cipher = createCipheriv("aes-256-cbc", secret, Buffer.alloc(16)).setAutoPadding(false);
      return cipher.update(key);
    };
    const userSalt = randomBytes(16);
    const u = Buffer.concat([hash2B(latin1(user), userSalt.subarray(0, 8)), userSalt]);
    const ue = wrap(hash2B(latin1(user), userSalt.subarray(8)));
    const ownerSalt = randomBytes(16);
    const o = Buffer.concat([hash2B(latin1(owner), ownerSalt.subarray(0, 8), u), ownerSalt]);
    const oe = wrap(hash2B(latin1(owner), ownerSalt.subarray(8), u));
    const perms = createCipheriv("aes-256-ecb", key, null).setAutoPadding(false);
    const sealed = perms.update(Buffer.concat([p, Buffer.from([255, 255, 255, 255]), Buffer.from("Tadb"), randomBytes(4)]));
    return {
      dictionary: `<< /Filter /Standard /V 5 /R 6 /Length 256 /P ${permissions} /O <${hex(o)}> /U <${hex(u)}> /OE <${hex(oe)}> /UE <${hex(ue)}> /Perms <${hex(sealed)}> /CF << /StdCF << /CFM /AESV3 /AuthEvent /DocOpen /Length 32 >> >> /StmF /StdCF /StrF /StdCF >>`,
      seal: (_number: number, data: Uint8Array) => aes(256, key, data),
    };
  }
  const pad = (text: string) => Buffer.concat([latin1(text), PADDING]).subarray(0, 32);
  const rounds = (key: Uint8Array, data: Uint8Array) => {
    for (let i = 0; i < 20; i++)
      data = rc4(
        key.map((byte) => byte ^ i),
        data,
      );
    return data;
  };
  let ownerKey = md5(pad(owner || user));
  for (let i = 0; i < 50; i++) ownerKey = md5(ownerKey);
  const o = rounds(ownerKey, pad(user));
  let key = md5(pad(user), o, p, id);
  for (let i = 0; i < 50; i++) key = md5(key);
  const u = Buffer.concat([rounds(key, md5(PADDING, id)), Buffer.alloc(16)]);
  const aes128 = method === "aes-128";
  const filters = aes128 ? "/CF << /StdCF << /CFM /AESV2 /AuthEvent /DocOpen /Length 16 >> >> /StmF /StdCF /StrF /StdCF" : "";
  return {
    dictionary: `<< /Filter /Standard /V ${aes128 ? 4 : 2} /R ${aes128 ? 4 : 3} /Length 128 /P ${permissions} /O <${hex(o)}> /U <${hex(u)}> ${filters} >>`,
    seal: (number: number, data: Uint8Array) => {
      const suffix = Uint8Array.of(number & 255, (number >> 8) & 255, (number >> 16) & 255, 0, 0);
      const objectKey = aes128 ? md5(key, suffix, latin1("sAlT")) : md5(key, suffix);
      return aes128 ? aes(128, objectKey, data) : rc4(objectKey, data);
    },
  };
};

export class RawPdf {
  readonly objects: (RawObject | undefined)[] = [undefined];

  /** Reserves a number, for objects that point at each other. */
  reserve() {
    this.objects.push(undefined);
    return this.objects.length - 1;
  }
  set(number: number, body: string, data?: Uint8Array) {
    this.objects[number] = { body, data };
    return number;
  }
  add(body: string, data?: Uint8Array) {
    return this.set(this.reserve(), body, data);
  }
  /** A stream. `body` holds the entries of its dictionary without the brackets. */
  stream(body: string, data: Uint8Array | string, deflate = false) {
    const raw = typeof data === "string" ? latin1(data) : data;
    return this.add(`${body}${deflate ? " /Filter /FlateDecode" : ""}`, deflate ? new Uint8Array(deflateSync(raw)) : raw);
  }

  build(
    root: number,
    { version = "1.7", hybrid, compressed = hybrid, tight, moved, encryption: protect, trailer = "" }: RawOptions = {},
  ): Uint8Array {
    const space = tight ? "" : "\n";
    const id = createHash("md5").update(`${root} ${this.objects.length}`).digest();
    const cipher = protect && encryption(protect, id);
    const parts: Uint8Array[] = [];
    let length = 0;
    const write = (part: Uint8Array | string) => {
      const bytes = typeof part === "string" ? latin1(part) : part;
      parts.push(bytes);
      length += bytes.length;
    };
    // Strings are only written encrypted where they matter for a test: simple literals and hexadecimal strings.
    const strings = (number: number, body: string) =>
      cipher
        ? body.replace(/\((?:[^()\\]|\\.)*\)|(?<!<)<[0-9A-Fa-f]*>(?!>)/g, (text) => {
            const plain = text.startsWith("(")
              ? latin1(text.slice(1, -1).replace(/\\(.)/g, "$1"))
              : new Uint8Array(Buffer.from(text.slice(1, -1), "hex"));
            return `<${hex(cipher.seal(number, plain))}>`;
          })
        : body;
    write(`%PDF-${version}\n%\xe2\xe3\xcf\xd3\n`);
    const rows: [type: number, a: number, b: number][] = [[0, 0, 65535]];
    const packed: [number, string][] = [];
    for (const [number, object] of this.objects.entries()) {
      if (number === 0) continue;
      if (!object) {
        rows[number] = [0, 0, 0];
        continue;
      }
      if (compressed && !object.data) {
        packed.push([number, object.body]);
        continue;
      }
      rows[number] = [1, length, 0];
      write(`${number} 0 obj\n`);
      if (object.data) {
        const data = cipher ? cipher.seal(number, object.data) : object.data;
        write(`<< ${strings(number, object.body)} /Length ${data.length} >>\nstream\n`);
        write(data);
        write("\nendstream");
      } else write(strings(number, object.body));
      write("\nendobj\n");
    }
    let next = this.objects.length;
    let encrypt = "";
    if (cipher) {
      rows[next] = [1, length, 0];
      write(`${next} 0 obj\n${cipher.dictionary}\nendobj\n`);
      encrypt = ` /Encrypt ${next++} 0 R`;
    }
    const row = (used: boolean, a: number, b: number) =>
      `${String(used ? a : 0).padStart(10, "0")} ${String(b).padStart(5, "0")} ${used ? "n" : "f"} \n`;
    const ids = ` /ID [<${hex(id)}> <${hex(id)}>]`;
    if (!compressed) {
      const start = length;
      write(`xref\n0 ${next}\n`);
      for (let number = 0; number < next; number++) {
        const [type, a, b] = rows[number]!;
        write(row(type !== 0, a, b));
      }
      write(`trailer\n<< /Size ${next} /Root ${root} 0 R${ids}${encrypt} ${trailer} >>\nstartxref\n${start}\n%%EOF\n`);
      return concat(parts);
    }
    for (let from = 0; from < packed.length; from += 100) {
      const group = packed.slice(from, from + 100);
      let offset = 0;
      const head = group.map(([number, body]) => {
        const entry = `${number} ${offset + (moved?.get(number) ?? 0)}`;
        offset += body.length + space.length;
        return entry;
      });
      const first = `${head.join(" ")}\n`;
      const plain = new Uint8Array(deflateSync(latin1(`${first}${group.map(([, body]) => body).join(space)}\n`)));
      // The strings inside are not encrypted one by one, because the whole group is.
      const data = cipher ? cipher.seal(next, plain) : plain;
      for (const [index, [number]] of group.entries()) rows[number] = [2, next, index];
      rows[next] = [1, length, 0];
      write(
        `${next++} 0 obj\n<< /Type /ObjStm /N ${group.length} /First ${first.length} /Filter /FlateDecode /Length ${data.length} >>\nstream\n`,
      );
      write(data);
      write("\nendstream\nendobj\n");
    }
    const start = length;
    rows[next] = [1, start, 0];
    const table = Buffer.alloc((next + 1) * 7);
    for (let number = 0; number <= next; number++) {
      const [type, a, b] = rows[number]!;
      table.writeUInt8(type, number * 7);
      table.writeUInt32BE(a, number * 7 + 1);
      table.writeUInt16BE(b, number * 7 + 5);
    }
    // Each row holds the difference to the row above it, as most programs write it.
    const filtered = Buffer.alloc((next + 1) * 8, 2);
    for (let i = 0; i < table.length; i++) filtered[Math.floor(i / 7) * 8 + 1 + (i % 7)] = table[i]! - (table[i - 7] ?? 0);
    const data = deflateSync(filtered);
    write(
      `${next} 0 obj\n<< /Type /XRef /W [1 4 2] /Size ${next + 1} /Root ${root} 0 R${ids}${encrypt} ${trailer} /Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 7 >> /Length ${data.length} >>\nstream\n`,
    );
    write(data);
    write("\nendstream\nendobj\n");
    if (!hybrid) write(`startxref\n${start}\n%%EOF\n`);
    else {
      const table = length;
      write("xref\n");
      for (const [number, [type, a, b]] of rows.entries()) if (type !== 2) write(`${number} 1\n${row(type === 1, a, b)}`);
      write(
        `trailer\n<< /Size ${next + 1} /Root ${root} 0 R${ids}${encrypt} ${trailer} /XRefStm ${start} >>\nstartxref\n${table}\n%%EOF\n`,
      );
    }
    return concat(parts);
  }
}

/**
 * Adds a second revision after the end of a file, as programs do when they save without writing the file anew. An object
 * without a body is deleted.
 */
export const revise = (file: Uint8Array, root: number, changes: ReadonlyMap<number, string | undefined>, size: number, trailer = "") => {
  const previous = Number(/startxref\s+(\d+)\s+%%EOF\s*$/.exec(Buffer.from(file.subarray(-64)).toString("latin1"))![1]);
  let text = "";
  const sections: string[] = [];
  for (const [number, body] of [...changes].sort(([a], [b]) => a - b)) {
    if (body === undefined) {
      sections.push(`${number} 1\n0000000000 00001 f \n`);
      continue;
    }
    sections.push(`${number} 1\n${String(file.length + text.length).padStart(10, "0")} 00000 n \n`);
    text += `${number} 0 obj\n${body}\nendobj\n`;
  }
  const start = file.length + text.length;
  text += `xref\n${sections.join("")}trailer\n<< /Size ${size} /Root ${root} 0 R /Prev ${previous} ${trailer} >>\nstartxref\n${start}\n%%EOF\n`;
  return concat([file, latin1(text)]);
};
