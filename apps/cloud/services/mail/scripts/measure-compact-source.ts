import { createCipheriv } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { putTogether, type StoredFiles, takeApart } from "../src/service/compact-source";
import { MAX_IMAP_LITERAL_BYTES } from "../src/service/connectors/source-limits";
import { generateMessages, type MixName, type Sentences } from "../test/fixtures/generated-messages";
import { attachmentsOf, sha256 } from "../test/fixtures/stored-files";

const HELP = `Usage: bun apps/cloud/services/mail/scripts/measure-compact-source.ts [options]

Measures the compact form of messages (src/service/compact-source.ts) without a database:
- takes generated messages of an office and newsletters apart, puts them together again, compares every byte, and adds up the sizes;
- does the same with messages of the largest size that Mail accepts, each in a process of its own, and reports the highest memory of it.

--count <n>       messages of each kind (default 1000)
--seeds <list>    each seed gives other messages (default 1). One set says little: a few long newsletters move the sum.
--german <file>   sentences for the texts, one in each line. Lines under 20 characters are skipped, because they are no sentences.
--english <file>  the same in English. Without both files, the few built-in sentences repeat.
--skip-large      only the generated messages`;

const { values: options } = parseArgs({
  args: Bun.argv.slice(2),
  options: {
    help: { type: "boolean" },
    count: { type: "string", default: "1000" },
    seeds: { type: "string", default: "1" },
    german: { type: "string" },
    english: { type: "string" },
    "skip-large": { type: "boolean" },
    child: { type: "string" },
    folder: { type: "string" },
  },
});
const MIB = 1024 * 1024;
const megabytes = (bytes: number) => +(bytes / 1e6).toFixed(2);
const mebibytes = (bytes: number) => Math.round(bytes / MIB);
const memory = async (name: "VmRSS" | "VmHWM") =>
  Number(new RegExp(`${name}:\\s+(\\d+) kB`).exec(await readFile("/proc/self/status", "utf8"))?.[1]) * 1024;

const sizes = async (mix: MixName, count: number, seed: number, sentences?: Sentences) => {
  const sum = { messages: 0, original: 0, compact: 0, partsTaken: 0, takeApartMs: 0, putTogetherMs: 0 };
  for (const { raw } of generateMessages(mix, count, sentences, seed)) {
    const files = await attachmentsOf(raw);
    let started = performance.now();
    const form = await takeApart(async function* () {
      yield raw;
    }, files);
    sum.takeApartMs += performance.now() - started;
    started = performance.now();
    const built: Uint8Array[] = [];
    for await (const chunk of putTogether(form.pieces, files)) built.push(chunk);
    sum.putTogetherMs += performance.now() - started;
    if (!Buffer.concat(built).equals(raw)) throw new Error(`Message ${sum.messages} of ${mix} did not come back`);
    sum.messages += 1;
    sum.original += raw.length;
    sum.compact += form.pieces.reduce((bytes, piece) => bytes + piece.byteLength, 0);
    sum.partsTaken += form.parts;
  }
  return {
    mix,
    seed,
    messages: sum.messages,
    originalMB: megabytes(sum.original),
    compactMB: megabytes(sum.compact),
    partsTaken: sum.partsTaken,
    takeApartMs: +(sum.takeApartMs / count).toFixed(2),
    putTogetherMs: +(sum.putTogetherMs / count).toFixed(2),
  };
};

const read = (path: string) => createReadStream(path, { highWaterMark: MIB }) as AsyncIterable<Uint8Array>;
/** One job in a process of its own, so its highest memory is that of the job. */
const child = async (job: string, folder: string) => {
  const file = Bun.file(join(folder, "attachment"));
  const hash = await readFile(join(folder, "attachment.sha256"), "utf8");
  const files: StoredFiles = new Map([[hash, { size: file.size, read: () => read(join(folder, "attachment")) }]]);
  const before = await memory("VmRSS");
  const started = performance.now();
  let bytes = 0;
  if (job === "take apart") {
    const form = await takeApart(() => read(join(folder, "message")), files);
    bytes = form.pieces.reduce((sum, piece) => sum + piece.byteLength, 0);
    const ms = performance.now() - started;
    const result = { job, seconds: +(ms / 1000).toFixed(2), beforeMiB: mebibytes(before), highestMiB: mebibytes(await memory("VmHWM")) };
    await writeFile(join(folder, "form"), Buffer.concat(form.pieces));
    console.log(JSON.stringify({ ...result, compactMB: megabytes(bytes), partsTaken: form.parts }));
  } else {
    for await (const chunk of putTogether(read(join(folder, "form")), files)) bytes += chunk.byteLength;
    const ms = performance.now() - started;
    console.log(
      JSON.stringify({
        job,
        seconds: +(ms / 1000).toFixed(2),
        beforeMiB: mebibytes(before),
        highestMiB: mebibytes(await memory("VmHWM")),
        originalMB: megabytes(bytes),
      }),
    );
  }
};

const large = async (kind: string, width: number) => {
  const folder = await mkdtemp(join(tmpdir(), "compact-source-"));
  try {
    const head = Buffer.from(
      "Subject: large\r\nContent-Type: application/octet-stream\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment\r\n\r\n",
    );
    const lines = Math.floor((MAX_IMAP_LITERAL_BYTES - head.length) / 78);
    // Without compression it is as large as a file can be: nothing about it repeats.
    const file = createCipheriv("aes-256-ctr", Buffer.alloc(32, 7), Buffer.alloc(16)).update(Buffer.alloc(lines * 57));
    const text = Buffer.from(file.toString("base64"), "latin1");
    const raw = Buffer.alloc(head.length + lines * 78);
    head.copy(raw);
    raw.fill("\r\n", head.length);
    for (let line = 0; line < lines; line += 1) text.copy(raw, head.length + line * 78, line * 76, (line + 1) * 76);
    // A line of another length keeps the whole attachment in the form.
    if (width !== 76) raw.write("\r\n", head.length + 78 + width, "latin1");
    await Promise.all([
      writeFile(join(folder, "message"), raw),
      writeFile(join(folder, "attachment"), file),
      writeFile(join(folder, "attachment.sha256"), sha256(file)),
    ]);
    for (const job of ["take apart", "put together"]) {
      const run = Bun.spawn([process.execPath, import.meta.path, "--child", job, "--folder", folder], {
        stdout: "pipe",
        stderr: "inherit",
      });
      const output = await new Response(run.stdout).text();
      if ((await run.exited) !== 0) throw new Error(`${job} failed`);
      console.log(JSON.stringify({ message: kind, ...JSON.parse(output) }));
    }
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
};

if (options.help) console.log(HELP);
else if (options.child && options.folder) await child(options.child, options.folder);
else {
  const lines = async (path: string) => (await readFile(path, "utf8")).split("\n").filter((line) => line.length >= 20);
  const sentences =
    options.german && options.english ? { german: await lines(options.german), english: await lines(options.english) } : undefined;
  for (const seed of options.seeds.split(",").map(Number))
    for (const mix of ["office", "newsletters"] as const)
      console.log(JSON.stringify(await sizes(mix, Number(options.count), seed, sentences)));
  if (!options["skip-large"]) {
    await large("128 MiB, the attachment leaves", 76);
    await large("128 MiB, the attachment stays", 40);
  }
}
