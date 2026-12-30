import { describe, expect, test } from "bun:test";
import { zstdCompressSync } from "node:zlib";
import { attachment, lines, multipart, noise, type Section, text } from "../../test/fixtures/built-messages";
import { generateMessages } from "../../test/fixtures/generated-messages";
import { attachmentsOf, sha256, storedFile } from "../../test/fixtures/stored-files";
import { putTogether, readCompactHead, type StoredFiles, takeApart } from "./compact-source";

const chunked = (raw: Uint8Array, size: number) =>
  async function* () {
    for (let from = 0; from < raw.byteLength; from += size) yield raw.subarray(from, from + size);
  };
const build = async (form: Iterable<Uint8Array>, files: StoredFiles) => {
  const chunks: Uint8Array[] = [];
  for await (const chunk of putTogether(form, files)) chunks.push(chunk);
  return Buffer.concat(chunks);
};
/** Takes a message apart as Mail would and expects the same bytes back. */
const roundTrip = async (raw: Buffer, files: StoredFiles, chunkSize = 1024 * 1024) => {
  const compact = await takeApart(chunked(raw, chunkSize), files);
  expect(compact.length).toBe(raw.length);
  expect(compact.sha256).toBe(sha256(raw));
  const built = await build(compact.pieces, files);
  // Buffer.equals, because a difference of two large buffers takes minutes to print.
  expect(built.equals(raw)).toBe(true);
  return compact;
};

const random = (seed: number) => {
  let state = seed;
  return (below: number) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
};

const file = noise(9001);
const body = lines(file);
const embedded = multipart([text, attachment(body)]).toString("latin1");
const forwarded = (message: string): Section => ({
  headers: ["Content-Type: message/rfc822", "Content-Disposition: inline"],
  body: message,
});

/** Name, message, and how many attachments leave it. */
const unusual: [string, Buffer, number][] = [
  ["a usual attachment", multipart([text, attachment(body)]), 1],
  ["a boundary that the header does not name", Buffer.from(embedded.replaceAll("\r\n--=_frontier", "\r\n--=_other")), 0],
  ["a missing last boundary", multipart([text, attachment(body)], { close: false }), 1],
  ["no boundary at all", Buffer.from(embedded.replaceAll("--=_frontier", "")), 0],
  [
    "a boundary inside an attachment",
    multipart([text, attachment(`${body.slice(0, 78 * 80)}--=_frontier\r\n\r\n${body.slice(78 * 80)}`)]),
    1,
  ],
  ["lines of 1,000 characters", multipart([text, attachment(lines(file, 1000))]), 1],
  ["lines of 75 characters", multipart([text, attachment(lines(file, 75))]), 1],
  ["lines of three characters", multipart([text, attachment(lines(file, 3))]), 0],
  ["one line", multipart([text, attachment(lines(file, 100_000))]), 1],
  ["a full last line", multipart([text, attachment(lines(noise(57 * 300)))]), 1],
  ["a full last line at the end of a block", multipart([text, attachment(lines(noise(48 * 1024 * 2), 64))]), 1],
  ["only LF", Buffer.from(embedded.replaceAll("\r\n", "\n")), 1],
  ["mixed line ends in an attachment", multipart([text, attachment(body.replace("\r\n", "\n"))]), 0],
  ["mixed line ends around an attachment", multipart([text, attachment(body.replaceAll("\r\n", "\n"))]), 1],
  ["a line that ends with two CR", multipart([text, attachment(body.replaceAll("\r\n", "\r\r\n"))]), 0],
  ["a last line without an end", Buffer.from(embedded.slice(0, embedded.lastIndexOf("\r\n--=_frontier"))), 1],
  ["a last byte that is a CR", Buffer.from(`${embedded.slice(0, embedded.lastIndexOf("\r\n--=_frontier"))}\r`), 0],
  ["spaces at the ends of lines", multipart([text, attachment(body.replaceAll("\r\n", " \r\n"))]), 0],
  ["a blank line in the Base64", multipart([text, attachment(body.replace("\r\n", "\r\n\r\n"))]), 0],
  ["blank lines around the Base64", multipart([text, attachment(`\r\n\r\n${body}\r\n\r\n`)]), 1],
  ["a missing padding", multipart([text, attachment(body.replace(/=+$/, ""))]), 0],
  ["a padding too much", multipart([text, attachment(`${body}=`)]), 0],
  ["a padding in the middle", multipart([text, attachment(`${lines(noise(10_000))}\r\n${lines(noise(10_000))}`)]), 0],
  ["bits after the last byte", multipart([text, attachment(lines(noise(4999)).replace(/.=$/, "/="))]), 0],
  ["a part that says Base64 and is not", multipart([text, attachment("This is plain text, whatever the header says.\r\n".repeat(400))]), 0],
  ["two equal attachments", multipart([attachment(body), attachment(body, "base64", "copy.bin")]), 2],
  ["an attachment of 0 bytes", multipart([text, attachment("")]), 0],
  ["a small attachment", multipart([text, attachment(lines(noise(4095)))]), 0],
  ["the smallest attachment that leaves", multipart([text, attachment(lines(noise(4096)))]), 1],
  [
    "a message in a message in a message",
    multipart([text, forwarded(multipart([text, forwarded(embedded)], { boundary: "=_middle" }).toString("latin1"))], {
      boundary: "=_outer",
    }),
    1,
  ],
  [
    "a signed message (S/MIME)",
    multipart(
      [
        text,
        {
          headers: ['Content-Type: application/pkcs7-signature; name="smime.p7s"', "Content-Transfer-Encoding: base64"],
          body: lines(noise(6000)),
        },
      ],
      { type: 'signed; protocol="application/pkcs7-signature"; micalg=sha-256' },
    ),
    1,
  ],
  [
    "an encrypted message (S/MIME)",
    Buffer.from(
      `Subject: secret\r\nContent-Type: application/pkcs7-mime; smime-type=enveloped-data; name="smime.p7m"\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; filename="smime.p7m"\r\n\r\n${lines(noise(9000), 64)}\r\n`,
    ),
    1,
  ],
  [
    "a signed message (PGP)",
    multipart([
      text,
      {
        headers: ['Content-Type: application/pgp-signature; name="signature.asc"'],
        body: `-----BEGIN PGP SIGNATURE-----\r\n\r\n${lines(noise(500), 64)}\r\n=abcd\r\n-----END PGP SIGNATURE-----`,
      },
    ]),
    0,
  ],
  [
    "an encrypted message (PGP)",
    multipart(
      [
        { headers: ["Content-Type: application/pgp-encrypted"], body: "Version: 1" },
        {
          headers: ['Content-Type: application/octet-stream; name="encrypted.asc"'],
          body: `-----BEGIN PGP MESSAGE-----\r\n\r\n${lines(noise(9000), 64)}\r\n=abcd\r\n-----END PGP MESSAGE-----`,
        },
      ],
      { type: 'encrypted; protocol="application/pgp-encrypted"' },
    ),
    0,
  ],
  ["Base64 in capitals", multipart([text, attachment(body, "BASE64")]), 1],
  ["Base64 with a comment and spaces", multipart([text, attachment(body, "  Base64 (as usual) ")]), 1],
  ["8-bit headers", Buffer.concat([Buffer.from("Subject: Gr\xfc\xdfe \xe4\xf6\r\n", "latin1"), multipart([text, attachment(body)])]), 1],
  ["a NUL byte", multipart([{ ...text, body: "before\0after" }, attachment(body)]), 1],
  ["an empty message", Buffer.alloc(0), 0],
  ["only a blank line", Buffer.from("\r\n"), 0],
  ["a header block without an end", Buffer.from(`Subject: ${"never ending ".repeat(2000)}`), 0],
  [
    "uuencoded text",
    Buffer.from(
      `Subject: old\r\n\r\nbegin 644 plan.bin\r\n${"M".concat('4&5S="!D871A(&9O<B!T:&4@=&5S="!O9B!U=65N8V]D960@=&5X="!D'.slice(0, 60), "\r\n").repeat(200)}\`\r\nend\r\n`,
    ),
    0,
  ],
];

describe("the compact form of a message", () => {
  for (const [name, raw, parts] of unusual) {
    test(`gives back the same bytes for ${name}`, async () => {
      const files = await attachmentsOf(raw);
      const compact = await roundTrip(raw, files);
      expect(compact.parts).toBe(parts);
      // A line end, a boundary or a group of four characters may fall on the border of two chunks.
      for (const size of [1, 4096]) expect((await roundTrip(raw, files, size)).parts).toBe(parts);
      if (parts > 0) expect(compact.pieces.reduce((sum, piece) => sum + piece.byteLength, 0)).toBeLessThan(raw.length * 0.7);
    });
  }

  test("gives back 200 messages with random damage", async () => {
    let left = 0;
    for (let seed = 1; seed <= 200; seed += 1) {
      const next = random(seed);
      const raw = Buffer.from(
        multipart([text, attachment(body), forwarded(embedded), attachment(lines(noise(9000, seed), [76, 72, 60][seed % 3]))]),
      );
      const files = new Map(await attachmentsOf(raw));
      let damaged = raw;
      for (let count = next(4) + 1; count > 0; count -= 1) {
        const at = next(damaged.length);
        const length = next(200) + 1;
        const kind = next(5);
        if (kind === 0) damaged = Buffer.concat([damaged.subarray(0, at), damaged.subarray(at + length)]);
        else if (kind === 1) damaged = Buffer.concat([damaged.subarray(0, at), noise(length, seed), damaged.subarray(at)]);
        else if (kind === 2) damaged = Buffer.concat([damaged.subarray(0, at + length), damaged.subarray(at)]);
        else if (kind === 3) damaged = damaged.subarray(0, Math.max(at, 1000));
        else damaged = Buffer.concat([damaged.subarray(0, at), Buffer.from("\r\n\r\n"), damaged.subarray(at)]);
      }
      for (const [hash, stored] of await attachmentsOf(damaged)) files.set(hash, stored);
      left += (await roundTrip(damaged, files, next(5000) + 1)).parts;
    }
    // The damage is spread over the message, so many attachments are still whole.
    expect(left).toBeGreaterThan(200);
  }, 30_000);

  test("gives back generated messages of an office and newsletters", async () => {
    for (const mix of ["office", "newsletters"] as const) {
      for (const { raw } of generateMessages(mix, 60)) await roundTrip(raw, await attachmentsOf(raw));
    }
  }, 60_000);

  test("keeps every part when a stored attachment was changed or is gone", async () => {
    const raw = multipart([text, attachment(body)]);
    const [[hash] = [""]] = await attachmentsOf(raw);
    const changed = new Map([[hash, storedFile(noise(file.length, 2))]]);
    const compact = await takeApart(chunked(raw, 5000), changed);
    expect(compact.parts).toBe(0);
    expect((await build(compact.pieces, new Map())).equals(raw)).toBe(true);
  });

  test("passes on that the storage does not answer instead of keeping the parts", async () => {
    const raw = multipart([text, attachment(body)]);
    const [[hash] = [""]] = await attachmentsOf(raw);
    const outage = Object.assign(new Error("later"), { code: "MAIL_STORAGE_UNAVAILABLE" });
    const files: StoredFiles = new Map([
      [
        hash,
        {
          size: file.length,
          read: async function* () {
            yield await Promise.reject(outage);
          },
        },
      ],
    ]);
    await expect(takeApart(chunked(raw, 5000), files)).rejects.toBe(outage);
  });
});

describe("a stored compact form is data", () => {
  const raw = multipart([text, attachment(body)]);
  const whole = async () => {
    const files = await attachmentsOf(raw);
    const { pieces } = await takeApart(chunked(raw, 5000), files);
    return { files, form: Buffer.concat(pieces) };
  };
  const refused = { code: "MESSAGE_SOURCE_UNBUILDABLE" };
  /** Writes a form with any head, as the documented format says. */
  const forge = (head: unknown, rest: Uint8Array = raw) => {
    const bytes = Buffer.from(typeof head === "string" ? head : JSON.stringify(head));
    const prelude = Buffer.from([0x4d, 0x43, 0x53, 1, 0, 0, 0, 0]);
    prelude.writeUInt32LE(bytes.length, 4);
    return [prelude, bytes, zstdCompressSync(rest)];
  };
  const head = { length: raw.length, sha256: sha256(raw), parts: [] as unknown[] };

  test("reads a form that was written by the documented format alone", async () => {
    expect((await build(forge(head), new Map())).equals(raw)).toBe(true);
    const at = raw.indexOf(body);
    const part = [at, body.length, 76, 2, file.length, sha256(file)];
    const rest = Buffer.concat([raw.subarray(0, at), raw.subarray(at + body.length)]);
    const form = forge({ ...head, parts: [part] }, rest);
    expect((await build(form, new Map([[sha256(file), storedFile(file)]]))).equals(raw)).toBe(true);
    expect(await readCompactHead(form)).toMatchObject({ length: raw.length, sha256: sha256(raw), parts: [{ start: at }] });
  });

  test("refuses another version, another file and a damaged form", async () => {
    const { files, form } = await whole();
    const version = Buffer.from(form);
    version[3] = 2;
    await expect(build([version], files)).rejects.toMatchObject({ ...refused, message: expect.stringContaining("version 2") });
    await expect(readCompactHead([version])).rejects.toMatchObject(refused);
    await expect(build([Buffer.from("From: ada")], files)).rejects.toMatchObject(refused);
    await expect(build([], files)).rejects.toMatchObject(refused);
    /** A missing last byte or a flipped bit can mean nothing. Other bytes than the original never come out. */
    const originalOrRefused = async (damaged: Uint8Array) => {
      const built = await build([damaged], files).catch((error) => error);
      if (Buffer.isBuffer(built)) expect(built.equals(raw)).toBe(true);
      else expect(built).toMatchObject(refused);
      return Buffer.isBuffer(built);
    };
    for (const length of [2, 7, 60, 200, form.length - 200, form.length - 50])
      expect(await originalOrRefused(form.subarray(0, length))).toBe(false);
    await originalOrRefused(form.subarray(0, form.length - 1));
    const next = random(5);
    let harmless = 0;
    for (let count = 0; count < 300; count += 1) {
      const damaged = Buffer.from(form);
      damaged[next(form.length)]! ^= 1 << next(8);
      if (await originalOrRefused(damaged)) harmless += 1;
    }
    expect(harmless).toBeLessThan(30);
  });

  test("refuses heads that do not fit together", async () => {
    const part = [10, 5464, 5464, 2, 4096, sha256(file)];
    for (const bad of [
      "no JSON",
      { ...head, length: -1 },
      { ...head, length: 2 ** 40 },
      { ...head, sha256: "ABC" },
      { ...head, parts: undefined },
      { ...head, parts: [[...part.slice(0, 1), 5000, ...part.slice(2)]] },
      { ...head, parts: [part, part] },
      { ...head, parts: [[raw.length, ...part.slice(1)]] },
      { ...head, parts: [[10, 5464, 0, 2, 4096, sha256(file)]] },
      { ...head, parts: [[10, 5464, 5464, 3, 4096, sha256(file)]] },
    ])
      await expect(build(forge(bad), new Map([[sha256(file), storedFile(file)]]))).rejects.toMatchObject(refused);
  });

  test("notices a missing and a changed attachment, at the latest at the end of the attachment", async () => {
    const { files, form } = await whole();
    await expect(build([form], new Map())).rejects.toMatchObject(refused);
    const [hash = ""] = files.keys();
    for (const wrong of [noise(file.length, 2), noise(file.length + 1), file.subarray(1), Buffer.concat([file, file])]) {
      let bytes = 0;
      const reading = (async () => {
        for await (const chunk of putTogether([form], new Map([[hash, { ...storedFile(wrong), size: file.length }]])))
          bytes += chunk.byteLength;
      })();
      await expect(reading).rejects.toMatchObject(refused);
      expect(bytes).toBeLessThanOrEqual(raw.indexOf(body) + body.length);
    }
  });

  test("stops as soon as the form unpacks to more than it says", async () => {
    const bomb = forge(head, Buffer.concat([raw, Buffer.alloc(200 * 1024 * 1024)]));
    let bytes = 0;
    const started = process.memoryUsage.rss();
    const reading = (async () => {
      for await (const chunk of putTogether(bomb, new Map())) bytes += chunk.byteLength;
    })();
    await expect(reading).rejects.toMatchObject(refused);
    expect(bytes).toBeLessThanOrEqual(raw.length);
    expect(process.memoryUsage.rss() - started).toBeLessThan(50 * 1024 * 1024);
  });

  test("stops when the reader stops or the request ends", async () => {
    const { files, form } = await whole();
    let closed = 0;
    async function* pieces() {
      try {
        yield form;
      } finally {
        closed += 1;
      }
    }
    for await (const _chunk of putTogether(pieces(), files)) break;
    expect(closed).toBe(1);
    const abort = new AbortController();
    const reading = (async () => {
      for await (const _chunk of putTogether(pieces(), files, abort.signal)) abort.abort(new Error("left"));
    })();
    await expect(reading).rejects.toThrow("left");
    expect(closed).toBe(2);
  });
});
