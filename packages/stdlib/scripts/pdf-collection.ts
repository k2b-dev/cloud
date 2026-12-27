/**
 * Runs every function of `@k2b/stdlib/pdf` on the whole collection and opens every result with pdf.js and Poppler.
 *
 *   bun scripts/pdf-collection.ts                 made-up files, invoices of this package and public samples
 *   bun scripts/pdf-collection.ts a.pdf b.pdf     only these files
 *   bun scripts/pdf-collection.ts --quick ...     without Poppler
 *   bun scripts/pdf-collection.ts --help          this text
 *
 * Needs Poppler (`pdfinfo`, `pdftotext`, `pdftoppm`, `pdfdetach`, `pdfsig`), `openssl`, and network access on the first
 * run. When Poppler runs in a container, set POPPLER, for example to "docker exec -i ci-poppler". Exit code 1 means that
 * something was lost without a word, or that a file was not refused as expected.
 */
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { cpus, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { invoice as invoiceInput } from "../examples/einvoice";
import { einvoice } from "../src/finance";
import { type PdfNotice, pdf } from "../src/pdf";
import { invoice, large, readable, type Sample, signed } from "../test/pdf/collection";
import { type Change, changes, expected, remainingFiles } from "../test/pdf/compare";
import { png } from "../test/pdf/pictures";
import { placesFor, wrongAround, wrongInside } from "../test/pdf/placed";
import { checkSignatures, distance, type PopplerPdf, readPoppler, turned } from "../test/pdf/poppler";
import { drawPdfjs, type ReadPdf, readInstructions, readPdfjs, wrongInstructions } from "../test/pdf/readers";
import sourceList from "./pdf-collection-sources.json";

type PublicSample = { name: string; url: string; sha256: string; license: string; refused?: string };
const sources: PublicSample[] = sourceList;

/**
 * Pages that were not turned must look the same, dot by dot. A turned page is drawn anew, and the edges of small letters
 * come out differently. Its blocks may differ this much, and turned back it must look the same dot by dot.
 */
const TURNED_TOLERANCE = 0.2;

const args = process.argv.slice(2);
if (args.includes("--help")) {
  console.log(
    (await Bun.file(import.meta.path).text())
      .split("*/")[0]!
      .replace(/^\/?\*+ ?| \* ?/gm, "")
      .trim(),
  );
  process.exit();
}
const quick = args.includes("--quick");
/** Set by this script only: it starts itself once for each part of the collection. */
const shard = args
  .find((arg) => arg.startsWith("--shard="))
  ?.slice(8)
  .split("/")
  .map(Number);
const own = args.filter((arg) => !arg.startsWith("--"));

const cache = join(tmpdir(), "stdlib-pdf-collection");
const download = async (source: PublicSample): Promise<Sample> => {
  const file = join(cache, `${source.sha256}.pdf`);
  const hash = (bytes: Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
  if (await Bun.file(file).exists()) {
    const bytes = await Bun.file(file).bytes();
    if (hash(bytes) === source.sha256) return { name: source.name, bytes };
  }
  const response = await fetch(source.url, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`Download failed: ${source.url}: ${response.status}`);
  const bytes = await response.bytes();
  if (hash(bytes) !== source.sha256) throw new Error(`Download integrity failure: ${source.name}`);
  await Bun.write(file, bytes);
  return { name: source.name, bytes };
};

type Row = { name: string; pages: number; result: string; problems: string[]; notices: string[]; distance: number };
const rows: Row[] = [];

const problemsOf = async (
  change: Change,
  bytes: Uint8Array,
  notices: PdfNotice[],
  original: PopplerPdf | undefined,
  row: Row,
  file: Uint8Array,
) => {
  const problems: string[] = [];
  const got = await readPdfjs(bytes);
  const want = expected(change, notices, got);
  const compare = (label: string, a: unknown, b: unknown) => {
    if (!isDeepStrictEqual(a, b))
      problems.push(`pdf.js: ${label}: ${JSON.stringify(a)?.slice(0, 300)} became ${JSON.stringify(b)?.slice(0, 300)}`);
  };
  for (const key of ["attachments", "bookmarks", "labels", "layers", "fields"] as const) compare(key, want[key], got[key]);
  compare("number of pages", want.pages.length, got.pages.length);
  for (const [index, page] of want.pages.entries()) {
    const found = got.pages[index];
    for (const key of ["text", "width", "height", "rotation", "drawn"] as const)
      compare(`page ${index + 1} ${key}`, page[key], found?.[key]);
    compare(`page ${index + 1} number of annotations`, page.annotations.length, found?.annotations.length);
    for (const [at, annotation] of page.annotations.entries())
      compare(`page ${index + 1} annotation ${at + 1}`, annotation, found?.annotations[at]);
  }
  if (!original) return problems;
  const drawn = await readPoppler(bytes);
  if (drawn.pages.length !== change.picks.length) return [...problems, `Poppler: ${drawn.pages.length} pages`];
  // Poppler lists the files of the document and those that lie on its pages.
  const { source } = change;
  const all = [
    ...source.attachments.map((entry) => entry.replace(/: \w+$/, "")),
    ...source.pages.flatMap(({ annotations }) => annotations.flatMap(({ file }) => (file === undefined ? [] : [file]))),
  ];
  const files = remainingFiles(all.sort(), notices, drawn.attachments);
  if (!isDeepStrictEqual(drawn.attachments, files)) problems.push(`Poppler: attachments ${files} became ${drawn.attachments}`);
  const named = new Set(notices.flatMap((notice) => (notice.code === "attachments_removed" ? notice.files : [])));
  for (const file of new Set(original.attachments))
    if (!drawn.attachments.includes(file) && !named.has(file)) problems.push(`${file} is gone without a notice`);
  // The sign of a comment stays upright on a turned page, so such pages are compared without comments and fields.
  const upright = change.picks.map(([index, turn]) => turn !== 0 && source.pages[index]!.annotations.some(({ kind }) => kind === "Text"));
  const bare = upright.includes(true) && (await Promise.all([file, bytes].map((content) => readPoppler(content, { annotations: false }))));
  const back = await turnedBack(change, bytes);
  for (const [position, [index, turn]] of change.picks.entries()) {
    const [before, after] =
      bare && upright[position] ? [bare[0]!.pages[index]!, bare[1]!.pages[position]!] : [original.pages[index]!, drawn.pages[position]!];
    if (back && distance(original.pages[index]!.picture, back.pages[position]!.picture) > 0)
      problems.push(`Poppler: page ${position + 1} looks different after turning it back`);
    if (before.size !== after.size) problems.push(`Poppler: page ${position + 1} size ${before.size} became ${after.size}`);
    if ((((before.rotation + turn) % 360) + 360) % 360 !== ((after.rotation % 360) + 360) % 360)
      problems.push(`Poppler: page ${position + 1} rotation`);
    if (turn === 0 && before.words !== after.words)
      problems.push(`Poppler: page ${position + 1} text: ${before.words.slice(0, 150)} became ${after.words.slice(0, 150)}`);
    const far = distance(turned(before.picture, turn), after.picture);
    row.distance = Math.max(row.distance, far);
    if (far > (turn === 0 ? 0 : TURNED_TOLERANCE)) problems.push(`Poppler: page ${position + 1} looks different (${far.toFixed(3)})`);
  }
  return problems;
};

/** The result with every page turned back. It must look exactly like the original. */
const turnedBack = async ({ picks }: Change, bytes: Uint8Array): Promise<PopplerPdf | undefined> => {
  const turn = Math.max(...picks.map(([, turn]) => turn)) as 0 | 90 | 180 | 270;
  if (turn === 0) return undefined;
  const pages = picks.flatMap(([, turn], position) => (turn === 0 ? [] : [position + 1]));
  const result = await pdf.rotatePages(bytes, { degrees: (360 - turn) as 90 | 180 | 270, pages });
  if (!result.ok) throw new Error(result.error.message);
  return readPoppler(result.data.bytes);
};

/** Puts a picture on every page. Outside of it every dot must stay, and readers must find everything else as before. */
const pictureProblems = async (bytes: Uint8Array, read: ReadPdf, seen: PopplerPdf | undefined, codes: Set<string>) => {
  const problems: string[] = [];
  const info = await pdf.inspect(bytes);
  if (!info.ok || info.data.protection === "password") return ["inspect refused"];
  const { pages, signatures } = info.data;
  const places = placesFor(pages);
  const result = await pdf.placePicture(bytes, png(), places);
  if (!result.ok) return [`${result.error.code}: ${result.error.message}`];
  for (const { code } of result.data.notices) codes.add(code);
  const undrawn = (file: ReadPdf) => ({ ...file, pages: file.pages.map((page) => ({ ...page, drawn: "" })) });
  if (!isDeepStrictEqual(undrawn(read), undrawn(await readPdfjs(result.data.bytes)))) problems.push("pdf.js finds something else");
  const [old, now] = [await readInstructions(bytes), await readInstructions(result.data.bytes)];
  for (const [index, page] of old.entries())
    for (const problem of wrongInstructions(page, now[index]!)) problems.push(`pdf.js: page ${index + 1}: ${problem}`);
  // One public file has pages of 1.4 mm. A picture of a few dots shows no quarters, so only the dots around it count.
  const inside: typeof wrongInside = (before, after, page, places, options) => {
    const scale = after.width / page.width;
    const visible = places.filter(({ width, height }) => Math.min(width, height) * scale > 8);
    return wrongInside(before, after, page, visible, options);
  };
  type Pictures = PopplerPdf["pages"][number]["picture"][];
  const compare = async (reader: string, before: Pictures, after: Pictures, bare: (file: Uint8Array) => Promise<Pictures>) => {
    const wrong = (check: typeof wrongInside, before: Pictures, after: Pictures) =>
      pages.flatMap((page, index) =>
        check(before[index]!, after[index]!, page, [places[index]!], { hole: true }).map(
          (problem) => `${reader}: page ${index + 1} of ${page.width} x ${page.height}: ${problem}`,
        ),
      );
    problems.push(...wrong(wrongAround, before, after));
    // Comments and form fields lie above the picture and can hide it. Without them it must be there.
    if (wrong(inside, before, after).length > 0) problems.push(...wrong(inside, await bare(bytes), await bare(result.data.bytes)));
  };
  await compare("pdf.js", await drawPdfjs(bytes), await drawPdfjs(result.data.bytes), (file) => drawPdfjs(file, { annotations: false }));
  if (!seen) return problems;
  const after = await readPoppler(result.data.bytes);
  const pictures = (file: PopplerPdf) => file.pages.map(({ picture }) => picture);
  await compare("Poppler", pictures(seen), pictures(after), async (file) => pictures(await readPoppler(file, { annotations: false })));
  const rest = ({ pages, attachments }: PopplerPdf) => [attachments, pages.map(({ picture, ...page }) => page)];
  if (!isDeepStrictEqual(rest(seen), rest(after))) problems.push("Poppler finds something else");
  const said = result.data.notices.flatMap((notice) => (notice.code === "signature_invalidated" ? [notice.field] : []));
  if (!isDeepStrictEqual(said, signatures)) problems.push(`signatures: ${signatures}, and the notices name ${said}`);
  if (signatures.length > 0 && (await checkSignatures(result.data.bytes)).includes(VALID))
    problems.push("pdfsig still finds a valid signature");
  return problems;
};

const VALID = "Signature is Valid.";
/** Signs a made-up file with a key of its own, so that a second program finds a valid signature before the change. */
const checkSigned = async () => {
  const row: Row = { name: "signed with OpenSSL", pages: 2, result: "", problems: [], notices: [], distance: 0 };
  rows.push(row);
  const folder = await mkdtemp(join(tmpdir(), "stdlib-pdf-signed-"));
  try {
    const [key, certificate, content] = ["key.pem", "certificate.pem", "content"].map((file) => join(folder, file)) as [
      string,
      string,
      string,
    ];
    const openssl = async (...command: string[]) => {
      const child = Bun.spawn(["openssl", ...command], { stdout: "pipe", stderr: "pipe" });
      const [out, errors] = await Promise.all([new Response(child.stdout).bytes(), new Response(child.stderr).text()]);
      if ((await child.exited) !== 0) throw new Error(`openssl failed: ${errors.trim().split("\n")[0]}`);
      return out;
    };
    await openssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=Example Signer", "-keyout", key, "-out", certificate);
    const room = 8192;
    const draft = Buffer.from(signed("really signed", { room, range: `[0 ${"0".repeat(10)} ${"0".repeat(10)} ${"0".repeat(10)}]` }));
    const from = draft.indexOf("/Contents <3082") + "/Contents ".length;
    const to = from + room + 2;
    const range = [from, to, draft.length - to].map((value) => String(value).padStart(10, "0")).join(" ");
    draft.write(`/ByteRange [0 ${range}]`, draft.indexOf("/ByteRange"), "latin1");
    await Bun.write(content, Buffer.concat([draft.subarray(0, from), draft.subarray(to)]));
    const command = ["cms", "-sign", "-binary", "-in", content, "-signer", certificate, "-inkey", key, "-outform", "DER"];
    const signature = Buffer.from(await openssl(...command)).toString("hex");
    draft.write(signature.padEnd(room, "0"), from + 1, "latin1");
    const bytes = new Uint8Array(draft);
    const before = await checkSignatures(bytes);
    if (!isDeepStrictEqual(before, [VALID])) row.problems.push(`pdfsig says before the change: ${before}`);
    const result = await pdf.placePicture(bytes, png(), [{ page: 1, x: 20, y: 20, width: 100 }]);
    if (!result.ok) throw new Error(result.error.message);
    const after = await checkSignatures(result.data.bytes);
    if (after.length !== 1 || after.includes(VALID)) row.problems.push(`pdfsig says after the change: ${after}`);
    row.notices = result.data.notices.map(({ code }) => code);
    if (!isDeepStrictEqual(row.notices, ["signature_invalidated"])) row.problems.push("the notice is missing");
    row.result = `pdfsig before: ${before} After: ${after}`;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
};

const check = async ({ name, bytes }: Sample, refusal?: string) => {
  const row: Row = { name, pages: 0, result: "", problems: [], notices: [], distance: 0 };
  rows.push(row);
  const before = bytes.slice();
  const start = performance.now();
  const info = await pdf.inspect(bytes);
  const attempt = await pdf.rotatePages(bytes, { degrees: 90 });
  if (!attempt.ok) {
    row.result = `refused: ${attempt.error.code}${own.length ? ` (${attempt.error.message})` : ""}`;
    if (!own.length && refusal !== attempt.error.code) row.problems.push(`not expected: ${attempt.error.message}`);
    return;
  }
  if (refusal) row.problems.push(`expected ${refusal}`);
  let read: ReadPdf;
  let seen: PopplerPdf | undefined;
  try {
    read = await readPdfjs(bytes);
    if (!quick) seen = await readPoppler(bytes);
  } catch (error) {
    row.result = `a reader cannot open the original: ${(error as Error).message}`;
    if (!own.length) row.problems.push(row.result);
    return;
  }
  row.pages = read.pages.length;
  if (info.ok && info.data.protection !== "password") {
    const sizes = info.data.pages.map((page) => [page.width, page.height, page.rotation]);
    if (
      sizes.length !== read.pages.length ||
      sizes.some(
        ([w, h, r], i) =>
          Math.abs(w! - read.pages[i]!.width) > 0.02 || Math.abs(h! - read.pages[i]!.height) > 0.02 || r !== read.pages[i]!.rotation,
      )
    )
      row.problems.push("inspect: size or rotation");
  } else row.problems.push("inspect refused");
  const codes = new Set<string>();
  const list = changes(bytes, read);
  for (const change of list) {
    try {
      const result = await change.run();
      for (const notice of result.notices) codes.add(notice.code);
      row.problems.push(
        ...(await problemsOf(change, result.bytes, result.notices, seen, row, bytes)).map((problem) => `${change.name}: ${problem}`),
      );
    } catch (error) {
      row.problems.push(`${change.name}: ${(error as Error).message}`);
    }
  }
  row.problems.push(...(await pictureProblems(bytes, read, seen, codes)).map((problem) => `put a picture on it: ${problem}`));
  if (!isDeepStrictEqual(before, bytes)) row.problems.push("the input was changed");
  row.notices = [...codes].sort();
  row.result = `${list.length + 1} results`;
  if (own.length && performance.now() - start > 10_000) row.result += `, slow: ${Math.round((performance.now() - start) / 1000)} s`;
};

if (shard) {
  const [index, count] = shard as [number, number];
  const xml = einvoice.serialize(invoiceInput, { format: "zugferd-2.5-en16931" });
  if (!xml.ok) throw new Error("The invoice for the collection is not valid.");
  const jobs: (() => Promise<void>)[] = own.length
    ? own.map((path) => async () => check({ name: basename(path), bytes: await Bun.file(path).bytes() }))
    : [
        () => check(large()),
        ...sources.map((source) => async () => check(await download(source), source.refused)),
        () => check({ name: "invoice", bytes: invoice("invoice", xml.data.xml) }),
        ...readable().map((sample) => () => check(sample)),
        ...(quick ? [] : [checkSigned]),
      ];
  for (const [position, job] of jobs.entries()) if (position % count === index) await job();
  console.log(`\nROWS ${JSON.stringify(rows)}`);
  process.exit();
}

await mkdir(cache, { recursive: true });
const count = Math.min(4, Math.max(1, Math.floor(cpus().length / 2)));
const all = (
  await Promise.all(
    Array.from({ length: count }, async (_, index) => {
      const child = Bun.spawn([process.execPath, import.meta.path, ...args, `--shard=${index}/${count}`], {
        stdout: "pipe",
        stderr: "pipe",
      });
      const [out, errors] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
      const line = out.split("\n").find((entry) => entry.startsWith("ROWS "));
      if ((await child.exited) !== 0 || !line)
        throw new Error(`Part ${index + 1} stopped: ${errors.trim().split("\n").slice(-8).join("\n")}`);
      return JSON.parse(line.slice(5)) as Row[];
    }),
  )
).flat();
all.sort((a, b) => a.name.localeCompare(b.name));
console.log("| File | Pages | Result | Largest difference of a page | Reported |\n| --- | --- | --- | --- | --- |");
for (const row of all)
  console.log(
    `| ${row.name} | ${row.pages || ""} | ${row.problems.length ? "PROBLEM" : row.result} | ${row.pages && !quick ? row.distance.toFixed(3) : ""} | ${row.notices.join(", ")} |`,
  );
const bad = all.filter((row) => row.problems.length > 0);
for (const row of bad)
  console.log(
    `\n${row.name}\n${row.problems
      .slice(0, 6)
      .map((problem) => `  - ${problem}`)
      .join("\n")}`,
  );
const passed = all.filter((row) => /results|pdfsig/.test(row.result) && row.problems.length === 0).length;
console.log(
  `\n${all.length} files: ${passed} pass, ${all.filter((row) => row.result.startsWith("refused") && row.problems.length === 0).length} refused, ${bad.length} with problems.`,
);
if (bad.length > 0) process.exitCode = 1;
