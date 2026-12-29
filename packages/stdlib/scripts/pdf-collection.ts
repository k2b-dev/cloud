/**
 * Runs every function of `@k2b/stdlib/pdf` on the whole collection and opens every result with pdf.js and Poppler.
 * `append` puts each file before and behind a file that has something of everything.
 *
 *   bun scripts/pdf-collection.ts                 made-up files, invoices of this package and public samples
 *   bun scripts/pdf-collection.ts a.pdf b.pdf     only these files
 *   bun scripts/pdf-collection.ts --quick ...     without Poppler
 *   bun scripts/pdf-collection.ts --help          this text
 *
 * Needs Poppler (`pdfinfo`, `pdftotext`, `pdftoppm`, `pdfdetach`) and network access on the first run. When Poppler runs
 * in a container, set POPPLER, for example to "docker exec -i ci-poppler". Exit code 1 means that something was lost
 * without a word, or that a file was not refused as expected.
 */
import { mkdir } from "node:fs/promises";
import { cpus, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { invoice as invoiceInput } from "../examples/einvoice";
import { einvoice } from "../src/finance";
import { type PdfAppendNotice, type PdfLeftOutNotice, pdf } from "../src/pdf";
import { invoice, large, readable, type Sample } from "../test/pdf/collection";
import { type Change, changes, expected, expectedJoined, remainingFiles } from "../test/pdf/compare";
import { everything, joinable } from "../test/pdf/joinable";
import { distance, type PopplerPdf, readPoppler, turned } from "../test/pdf/poppler";
import { type ReadPdf, readPdfjs, withoutIds } from "../test/pdf/readers";
import { compareJoined, compareObjects } from "../test/pdf/walk";
import { download } from "./download";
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
const publicSample = async (source: PublicSample): Promise<Sample> => {
  const file = join(cache, `${source.sha256}.pdf`);
  const hash = (bytes: Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
  if (await Bun.file(file).exists()) {
    const bytes = await Bun.file(file).bytes();
    if (hash(bytes) === source.sha256) return { name: source.name, bytes };
  }
  const bytes = await download(source);
  await Bun.write(file, bytes);
  return { name: source.name, bytes };
};

/** The library that the comparison of objects reads with cannot read these files right. */
const UNCOMPARED: ReadonlySet<string> = new Set(["packed-without-space"]);

type Row = { name: string; pages: number; result: string; problems: string[]; notices: string[]; distance: number };
const rows: Row[] = [];

/** What pdf.js reads in the result, compared with what it must find. */
const differences = (want: ReadPdf, got: ReadPdf) => {
  const problems: string[] = [];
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
  return problems;
};

const problemsOf = async (
  change: Change,
  bytes: Uint8Array,
  notices: PdfLeftOutNotice[],
  original: PopplerPdf | undefined,
  row: Row,
  file: Uint8Array,
) => {
  const read = await readPdfjs(bytes);
  const problems = differences(expected(change, notices, read), withoutIds(read));
  const pages = change.picks.map(([index]) => index);
  if (!UNCOMPARED.has(row.name))
    for (const problem of await compareObjects(file, bytes, pages, notices)) problems.push(`objects: ${problem}`);
  if (!original) return problems;
  const drawn = await readPoppler(bytes);
  if (drawn.pages.length !== change.picks.length) return [...problems, `Poppler: ${drawn.pages.length} pages`];
  // Poppler lists the files of the document and those that lie on its pages.
  const { source } = change;
  const all = [
    ...source.attachments.map((entry) => entry.replace(/: \w+$/, "")),
    ...change.picks.flatMap(([index]) => source.pages[index]!.annotations.flatMap(({ file }) => (file === undefined ? [] : [file]))),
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

/** A file with everything that both readers find in it. */
type Known = { name: string; bytes: Uint8Array; read: ReadPdf; seen?: PopplerPdf };
/** Every page of every file must look and read as before, dot by dot. */
const problemsOfJoined = async (files: readonly Known[], bytes: Uint8Array, notices: readonly PdfAppendNotice[]) => {
  const read = await readPdfjs(bytes);
  const problems = differences(
    expectedJoined(
      files.map((file) => file.read),
      notices,
      read,
    ),
    withoutIds(read),
  );
  if (!files.some(({ name }) => UNCOMPARED.has(name))) {
    const inputs = files.map((file) => file.bytes);
    for (const problem of await compareJoined(inputs, bytes, notices)) problems.push(`objects: ${problem}`);
  }
  if (files.some(({ seen }) => !seen)) return problems;
  const drawn = await readPoppler(bytes);
  const pages = files.flatMap(({ seen }, document) => seen!.pages.map((page) => ({ page, document })));
  if (drawn.pages.length !== pages.length) return [...problems, `Poppler: ${drawn.pages.length} pages`];
  const attached = files.flatMap(({ seen }) => seen!.attachments).sort();
  const left = remainingFiles(attached, notices, drawn.attachments);
  if (!isDeepStrictEqual(drawn.attachments.toSorted(), left)) problems.push(`Poppler: attachments ${left} became ${drawn.attachments}`);
  for (const [index, { page, document }] of pages.entries()) {
    const now = drawn.pages[index]!;
    // A notice says that viewers may write a comment in another font, or that the list of layers had an entry that some viewers stop at.
    const isTold = notices.some(
      (notice) =>
        notice.document === document &&
        (notice.code === "comment_look_changed" || (notice.code === "document_entry_removed" && notice.entry === "OCProperties.OCGs")),
    );
    for (const key of ["size", "rotation", "words"] as const)
      if (page[key] !== now[key] && !(isTold && key === "words"))
        problems.push(`Poppler: page ${index + 1} ${key}: ${page[key]} became ${now[key]}`.slice(0, 300));
    if (!isTold && distance(page.picture, now.picture) > 0) problems.push(`Poppler: page ${index + 1} looks different`);
  }
  return problems;
};
const readKnown = async (name: string, bytes: Uint8Array): Promise<Known> => ({
  name,
  bytes,
  read: await readPdfjs(bytes),
  ...(quick ? {} : { seen: await readPoppler(bytes) }),
});
let partner: Promise<Known> | undefined;
/** The file as the first and as the later one. A later one with form fields must be refused. */
const checkAppend = async (file: Known, hasFields: boolean, row: Row, codes: Set<string>) => {
  partner ??= readKnown("partner", everything("partner"));
  const other = await partner;
  for (const files of [
    [file, other],
    [other, file],
  ]) {
    const from = `append, ${files[0] === file ? "first" : "later"}`;
    const result = await pdf.append(files.map(({ bytes }) => bytes));
    const isRefused = hasFields && files[1] === file;
    if (!result.ok) {
      const { code, message, document } = result.error;
      if (isRefused ? code !== "FORM_NOT_FIRST" || document !== 1 : refusedToMove.get(row) !== code)
        row.problems.push(`${from}: ${code}: ${message}`);
      continue;
    }
    if (isRefused) row.problems.push(`${from}: a later file with a form was taken`);
    for (const notice of result.data.notices) codes.add(notice.code);
    for (const problem of await problemsOfJoined(files, result.data.bytes, result.data.notices)) row.problems.push(`${from}: ${problem}`);
  }
};
/** Why a file is refused as soon as some of its pages are left out. */
const refusedToMove = new Map<Row, string>();

/** Files for `append` that no function takes. */
const REFUSED: Record<string, string> = { "turn-as-a-text": "DAMAGED", "bookmarks-as-a-list": "DAMAGED" };
/** `isForAppend`: the file is made for `append`, so only `append` runs on it. */
const check = async ({ name, bytes }: Sample, refusal?: string, isForAppend = false) => {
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
  const list = isForAppend ? [] : changes(bytes, read);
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
  const part = await pdf.extractPages(bytes, [1]);
  if (!part.ok) refusedToMove.set(row, part.error.code);
  const hasFields = info.ok && info.data.protection !== "password" && info.data.fields.length > 0;
  await checkAppend({ name, bytes, read, seen }, hasFields, row, codes);
  if (!isDeepStrictEqual(before, bytes)) row.problems.push("the input was changed");
  row.notices = [...codes].sort();
  row.result = `${list.length + 2} results`;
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
        ...sources.map((source) => async () => check(await publicSample(source), source.refused)),
        () => check({ name: "invoice", bytes: invoice("invoice", xml.data.xml) }),
        ...readable().map((sample) => () => check(sample)),
        ...joinable().map((sample) => () => check(sample, REFUSED[sample.name], true)),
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
const passed = all.filter((row) => /results/.test(row.result) && row.problems.length === 0).length;
console.log(
  `\n${all.length} files: ${passed} pass, ${all.filter((row) => row.result.startsWith("refused") && row.problems.length === 0).length} refused, ${bad.length} with problems.`,
);
if (bad.length > 0) process.exitCode = 1;
