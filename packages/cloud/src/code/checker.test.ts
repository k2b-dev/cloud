import { afterAll, beforeAll, expect, jest, setDefaultTimeout, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmod, copyFile, cp, mkdir, mkdtemp, readdir, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import { chatCapabilities } from "../../../../apps/cloud/services/chat/src/capabilities";
import { aiDecisionQuery } from "../../../../apps/cloud/services/core/src/ai-decision-capability";
import { aiGenerationQuery } from "../../../../apps/cloud/services/core/src/ai-generation-capability";
import { aiCapabilities } from "../../../../apps/cloud/services/core/src/capabilities";
import codeCli from "../../../../apps/cloud/services/core/src/cli/code";
import {
  CODE_INITIAL_SOURCE,
  CODE_PROJECT_TSCONFIG,
  codeAuthoringContracts,
  codeInitialFiles,
} from "../../../../apps/cloud/services/core/src/code/authoring-contracts";
import { generatedFileQueries } from "../../../../apps/cloud/services/core/src/code/files/capabilities";
import { readCodeCheckLimits } from "../../../../apps/cloud/services/core/src/code/runner-jobs";
import { CODE_SETTINGS, codeSettings } from "../../../../apps/cloud/services/core/src/code/settings";
import { inventoryReadme, inventorySource } from "../../../../apps/cloud/services/grids/src/v2/templates/inventory-source";
import { invoiceReadme, invoiceSource } from "../../../../apps/cloud/services/grids/src/v2/templates/invoice-source";
import { receiptReadme, receiptSource } from "../../../../apps/cloud/services/grids/src/v2/templates/receipt-source";
import { mailCapabilities } from "../../../../apps/cloud/services/mail/src/capabilities";
import { CHECKER_TEST_TIMEOUT, getCheckerIsolate } from "../../../../scripts/fixtures/checker-isolate";
import { buildCodeStdlib, codeStdlibDeclarationNames } from "../../scripts/code-check-stdlib";
import { capabilityHash } from "../_internal/capability-schemas";
import { compileCapabilityManifest } from "../capabilities/testing";
import type { CloudCliContext } from "../cli";
import { CapabilityManifestSchema } from "../contracts/capabilities";
import { CodeCheckedVersionManifestSchema } from "../contracts/code-version";
import { requireCodeCapabilityDeclared } from "./capability-set";
import { type CodeCheckHost, checkCode } from "./checker";
import { CODE_CHECK_LIMITS, type CodeCheckRequest, CodeVersionManifestSchema } from "./checker-contract";
import { fileImportManifest } from "./file-ref.test-fixture";
import { importGenerated } from "./generated-module.test-fixture";
import { generateCodeSdk } from "./generator";
import { sdkFixture } from "./sdk.test-fixture";
import type { CodeSdkInvocation } from "./types";

setDefaultTimeout(CHECKER_TEST_TIMEOUT);
const isolate = await getCheckerIsolate();
let directory = "";
let host: Extract<CodeCheckHost, { bun: string }>;
const sdk = generateCodeSdk([sdkFixture()], {
  mode: "resource",
  owner: { kind: "resource", ref: { type: "work-shop.workshop", id: "owner-shop" } },
});
const base: Omit<CodeCheckRequest, "files" | "entry"> = { sdk, aiOperations: [] };
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "cloud-c16-test-"));
  host = {
    isolate,
    compiler: join(
      dirname(
        Bun.resolveSync(
          `@typescript/typescript-${process.platform}-${process.arch}/package.json`,
          dirname(Bun.resolveSync("typescript/package.json", import.meta.dir)),
        ),
      ),
      "lib/tsc",
    ),
    worker: resolve(import.meta.dir, "../../scripts/code-check-worker.ts"),
    bun: process.execPath,
    stdlib: join(directory, "image/code-stdlib"),
  };
  const image = join(directory, "image");
  await mkdir(join(image, "node_modules/@typescript"), { recursive: true });
  await buildCodeStdlib(host.stdlib!);
  for (const [entry, outfile] of [
    ["code-check.ts", "checker.js"],
    ["code-check-worker.ts", "check-worker.js"],
    ["code-check-analysis.ts", "check-analysis.js"],
  ]) {
    const built = await Bun.build({
      entrypoints: [resolve(import.meta.dir, "../../scripts", entry!)],
      target: "bun",
      external: ["@typescript/typescript6"],
    });
    expect(built.success).toBe(true);
    await writeFile(join(image, outfile!), await built.outputs[0]!.text());
  }
  await cp(
    dirname(Bun.resolveSync("@typescript/typescript6/package.json", import.meta.dir)),
    join(image, "node_modules/@typescript/typescript6"),
    { recursive: true },
  );
  await cp(
    dirname(
      Bun.resolveSync("@typescript/old/package.json", dirname(Bun.resolveSync("@typescript/typescript6/package.json", import.meta.dir))),
    ),
    join(image, "node_modules/@typescript/old"),
    { recursive: true },
  );
  await cp(dirname(host.compiler), join(image, "compiler"), { recursive: true });
  await copyFile(host.isolate, join(image, "checker-isolate"));
  await chmod(join(image, "compiler/tsc"), 0o755);
  await chmod(join(image, "checker-isolate"), 0o755);
}, 60_000);
afterAll(async () => {
  async function clean(path: string): Promise<void> {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      const child = join(path, entry.name);
      if (entry.isDirectory()) await clean(child);
      else await unlink(child);
    }
    await rmdir(path);
  }
  if (directory) await clean(directory);
});
const check = (source: string, extra: Partial<CodeCheckRequest> = {}) =>
  checkCode({ ...base, entry: "code.ts", files: { "code.ts": source }, ...extra }, host);

test.each([
  ["en", "[]"],
  ["en", '["invoice-preparers"]'],
  ["de", '["invoice-preparers"]'],
])("the shipped invoice template checks against the Grids owner contract (%s, %s)", async (locale, audience) => {
  // Load the app through its own tsconfig; validate its public manifest at this boundary.
  const fixture: unknown = await import(
    new URL("../../../../apps/cloud/services/grids/src/code-acceptance.test-fixture.ts", import.meta.url).href
  );
  const { provider } = z.object({ provider: z.object({ manifest: CapabilityManifestSchema }) }).parse(fixture);
  const sdk = generateCodeSdk([compileCapabilityManifest("core", aiCapabilities), provider.manifest], {
    mode: "resource",
    owner: { kind: "resource", ref: { type: "grids.base", id: "11111111-1111-4111-8111-111111111111" } },
  });
  const source = invoiceSource(locale).replace("const allowedGroupIds: string[] = [];", `const allowedGroupIds: string[] = ${audience};`);
  const request = { ...base, entry: "code.ts", files: { "code.ts": source, "README.md": invoiceReadme(locale) }, sdk, locale };
  const result = await checkCode(request, { ...host, worker: join(directory, "image/check-worker.js") });
  if (!result.ok) throw new Error(JSON.stringify({ locale, audience, diagnostics: result.diagnostics }));
  expect(result.manifest.entrypoints.find((entry) => entry.kind === "event")?.title).toBe(
    locale === "de" ? "USt berechnen" : "Calculate VAT",
  );
  expect(
    result.manifest.entrypoints.filter((entry) => entry.kind === "route").map(({ entrypoint, title }) => ({ entrypoint, title })),
  ).toEqual([
    { entrypoint: "route:GET:/", title: locale === "de" ? "Rechnungen vorbereiten" : "Prepare invoices" },
    { entrypoint: "route:GET:/invoices/:record", title: locale === "de" ? "Rechnung" : "Invoice" },
    { entrypoint: "route:POST:/invoices/:record", title: locale === "de" ? "Rechnung vorbereiten" : "Prepare invoice" },
    { entrypoint: "route:GET:/mahnliste", title: locale === "de" ? "Mahnliste" : "Overdue invoices" },
  ]);
  expect(result.permissions.map((permission) => permission.operation)).toContain("grids.record.update");
  expect(result.permissions.some((permission) => permission.operation === "grids.record.finalize")).toBe(false);
});
const schedule = (body: string) =>
  `import { app, owner, work_shop } from "@sdk";\napp.schedule({ cron: "0 8 * * 1", name: "weekly" }, async () => {\n${body}\n});\nexport default app;`;

test.each(["en", "de"])("the shipped inventory template checks with separate page audiences (%s)", async (locale) => {
  expect(inventoryReadme(locale)).not.toMatch(/borrowerGroupIds|deskGroupIds/);
  const fixture: unknown = await import(
    new URL("../../../../apps/cloud/services/grids/src/code-acceptance.test-fixture.ts", import.meta.url).href
  );
  const { provider } = z.object({ provider: z.object({ manifest: CapabilityManifestSchema }) }).parse(fixture);
  const sdk = generateCodeSdk([compileCapabilityManifest("core", aiCapabilities), provider.manifest], {
    mode: "resource",
    owner: { kind: "resource", ref: { type: "grids.base", id: "11111111-1111-4111-8111-111111111111" } },
  });
  const source = inventorySource(locale)
    .replace("const borrowerGroupIds: string[] = [];", 'const borrowerGroupIds: string[] = ["borrowers"];')
    .replace("const deskGroupIds: string[] = [];", 'const deskGroupIds: string[] = ["return-desk"];');
  const result = await checkCode(
    { ...base, entry: "code.ts", files: { "code.ts": source, "README.md": inventoryReadme(locale) }, sdk, locale },
    { ...host, worker: join(directory, "image/check-worker.js") },
  );
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  expect(
    result.manifest.entrypoints.filter((entry) => entry.kind === "route").map(({ entrypoint, title }) => ({ entrypoint, title })),
  ).toEqual([
    { entrypoint: "route:GET:/", title: locale === "de" ? "Meine Ausleihen" : "My loans" },
    { entrypoint: "route:POST:/borrow", title: locale === "de" ? "Gegenstand ausleihen" : "Borrow an item" },
    { entrypoint: "route:GET:/returns", title: locale === "de" ? "Rückgabe an der Theke" : "Return desk" },
    { entrypoint: "route:POST:/returns/:record", title: locale === "de" ? "Rückgabe erfassen" : "Record return" },
  ]);
  expect([...new Set(result.permissions.map((permission) => permission.operation))].sort()).toEqual(
    ["grids.record.create", "grids.record.read", "grids.record.update", "grids.records.list"].sort(),
  );
});

test.each([
  ["de", "[]"],
  ["de", '["bookkeepers"]'],
  ["en", '["bookkeepers"]'],
])("the shipped receipt export checks against the Grids owner contract (%s, %s)", async (locale, audience) => {
  const fixture: unknown = await import(
    new URL("../../../../apps/cloud/services/grids/src/code-acceptance.test-fixture.ts", import.meta.url).href
  );
  const { provider } = z.object({ provider: z.object({ manifest: CapabilityManifestSchema }) }).parse(fixture);
  const sdk = generateCodeSdk([provider.manifest], {
    mode: "resource",
    owner: { kind: "resource", ref: { type: "grids.base", id: "11111111-1111-4111-8111-111111111111" } },
  });
  const source = receiptSource(locale).replace("const allowedGroupIds: string[] = [];", `const allowedGroupIds: string[] = ${audience};`);
  const result = await checkCode(
    { sdk, entry: "code.ts", files: { "code.ts": source, "README.md": receiptReadme(locale) }, aiOperations: [], locale },
    { ...host, worker: join(directory, "image/check-worker.js") },
  );
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  expect(result.manifest.entrypoints.map(({ entrypoint, title }) => ({ entrypoint, title }))).toEqual([
    { entrypoint: "route:GET:/", title: locale === "de" ? "Belege exportieren" : "Export receipts" },
    { entrypoint: "route:GET:/receipts/:record", title: locale === "de" ? "Buchung vorbereiten" : "Prepare posting" },
    { entrypoint: "route:POST:/receipts/:record/export.csv", title: locale === "de" ? "DATEV-Datei erstellen" : "Create DATEV file" },
  ]);
  expect([...new Set(result.permissions.map((permission) => permission.operation))].sort()).toEqual([
    "grids.record.read",
    "grids.records.list",
  ]);
});

const textFileSdk = () =>
  generateCodeSdk(
    [
      compileCapabilityManifest("core", {
        protocolVersion: 2,
        queries: {
          "file.text.from-text.v1": generatedFileQueries["file.text.from-text.v1"],
          "file.text.from-pieces.v1": generatedFileQueries["file.text.from-pieces.v1"],
          "file.sheet.rows-to-csv.v1": generatedFileQueries["file.sheet.rows-to-csv.v1"],
        },
      }),
      fileImportManifest(),
    ],
    { mode: "personal" },
  );

test("text generation typechecks as a branded FileRef accepted by a receiving Action", async () => {
  const result = await check(
    `import { app, core, imports, type FileRef } from "@sdk";
app.get("/", async c => {
  const file: FileRef = await core.file.text.fromText.v1({ name: "invoice.xml", mediaType: "application/xml", text: "<invoice/>" });
  await imports.import({ file, idempotencyKey: "invoice:one" });
  return c.json({ size: file.size });
}); export default app;`,
    { sdk: textFileSdk() },
  );
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  expect(result.permissions.map((row) => row.operation)).toEqual(["core.file.text.from-text.v1", "imports.import"]);
});

test("text generation rejects binary input in the actual SDK typechecker", async () => {
  const result = await check(
    `import { app, core } from "@sdk";
app.get("/", async c => c.json(await core.file.text.fromText.v1({ name: "data.txt", mediaType: "text/plain", text: new Uint8Array([1, 2]) })));
export default app;`,
    { sdk: textFileSdk() },
  );
  expect(result).toMatchObject({ ok: false, diagnostics: expect.arrayContaining([expect.objectContaining({ code: "TS2322" })]) });
});

test("files in pieces accept a generator, an async generator and a list, and give the same FileRef", async () => {
  const result = await check(
    `import { app, core, files, imports, sheet, type FileRef } from "@sdk";
type Row = { article: string; stock: number; note?: string };
async function* rows(): AsyncGenerator<Row> { yield { article: "A", stock: 1 }; }
function* lines() { yield "a"; }
app.get("/", async c => {
  const made: FileRef[] = [
    await core.file.sheet.rowsToCsv.v1({ name: "a.csv", rows: rows(), columns: ["article", "stock", "note"], delimiter: ";" }),
    await sheet.rowsToCsv({ name: "b.csv", rows: [{ article: "A", stock: null }] }),
    await core.file.text.fromPieces.v1({ name: "a.txt", mediaType: "text/plain", pieces: lines() }),
    await files.fromPieces({ name: "b.txt", mediaType: "text/plain", pieces: ["a", "b"] }),
  ];
  for (const file of made) await imports.import({ file, idempotencyKey: file.id });
  return c.json({ size: made.length });
}); export default app;`,
    { sdk: textFileSdk() },
  );
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  expect([...new Set(result.permissions.map((row) => row.operation))].sort()).toEqual([
    "core.file.sheet.rows-to-csv.v1",
    "core.file.text.from-pieces.v1",
    "imports.import",
  ]);
});

test.each([
  ["bytes", 'core.file.text.fromPieces.v1({ name: "a.txt", mediaType: "text/plain", pieces: [new Uint8Array([1])] })'],
  [
    "a generator function that was not called",
    'core.file.text.fromPieces.v1({ name: "a.txt", mediaType: "text/plain", pieces: function* () { yield "a"; } })',
  ],
  ["a cell that is an object", 'core.file.sheet.rowsToCsv.v1({ name: "a.csv", rows: [{ a: { b: 1 } }] })'],
])("files in pieces refuse %s before the script runs", async (_name, call) => {
  const result = await check(`import { app, core } from "@sdk"; app.get("/", async c => c.json(await ${call})); export default app;`, {
    sdk: textFileSdk(),
  });
  expect(result).toMatchObject({ ok: false, diagnostics: expect.arrayContaining([expect.objectContaining({ code: "TS2322" })]) });
});

test("stdlib declaration staging rejects different sources for the same peer name", () => {
  const files = ["/image/types/index.d.ts", "/image/node_modules/zod/index.d.ts", "/image/node_modules/zod/v4/core.d.ts"];
  expect([...codeStdlibDeclarationNames(files, "/image/types").values()]).toEqual([
    "index.d.ts",
    "peers/zod/index.d.ts",
    "peers/zod/v4/core.d.ts",
  ]);
  expect(() => codeStdlibDeclarationNames([...files, "/other/node_modules/zod/v3/schema.d.ts"], "/image/types")).toThrow(
    "Conflicting library peer zod",
  );
  expect(() =>
    codeStdlibDeclarationNames(["/one/node_modules/@scope/peer/a.d.ts", "/two/node_modules/@scope/peer/b.d.ts"], "/image/types"),
  ).toThrow("Conflicting library peer @scope/peer");
});

test("the platform stdlib root is typed, bundled deterministically and charged to the bundle budget", async () => {
  const source = `import { app } from "@sdk";
import { money, decimal, encoding, dates } from "@k2b/stdlib";
app.get("/", c => c.json({
  tax: money.taxFromNet(money.fromMinor(10000, "EUR"), { percent: "19", rounding: "half-up" }),
  exact: decimal.toDecimal(decimal.fromDecimal("1.005"), { scale: 2, rounding: "half-up" }),
  bytes: encoding.toHex(new Uint8Array([0, 255])),
  day: dates.formatDate("2030-01-02", { locale: "en", timeZone: "UTC" }),
}));
export default app;`;
  const sdk = generateCodeSdk([], { mode: "personal" });
  const first = await check(source, { sdk });
  if (!first.ok) throw new Error(JSON.stringify(first.diagnostics));
  const second = await check(source, { sdk });
  if (!second.ok) throw new Error(JSON.stringify(second.diagnostics));
  expect(second.bundle).toBe(first.bundle);
  expect(second.manifest.hashes).toEqual(first.manifest.hashes);
  expect(first.manifest.permissions).toEqual([]);
  expect(first.bundle).not.toContain('from "@k2b/stdlib"');
  expect(Buffer.byteLength(first.bundle)).toBeLessThan(CODE_CHECK_LIMITS.bundleBytes);
  console.log(`Code stdlib root: ${Buffer.byteLength(first.bundle)} bundled bytes`);
  const checked = await import(`data:text/javascript;base64,${Buffer.from(first.bundle).toString("base64")}`);
  const response = await checked["route:GET:/"](
    { codeId: "stdlib-test", method: "GET", path: "/", query: "", params: {}, contentType: "text/plain", body: "", user: null },
    {
      call: async () => {
        throw new Error("Pure stdlib must not call the bridge");
      },
    },
  );
  expect(JSON.parse(response.body)).toMatchObject({ tax: { tax: { amount: 1900, currency: "EUR" } }, exact: "1.01", bytes: "00ff" });
  expect(await check(source, { sdk, limits: { ...CODE_CHECK_LIMITS, bundleBytes: Buffer.byteLength(first.bundle) - 1 } })).toMatchObject({
    ok: false,
    diagnostics: [{ code: "code_bundle_limit" }],
  });
}, 60_000);

test("stdlib finance runs with root money and includes the platform peer versions", async () => {
  const sdk = generateCodeSdk([], { mode: "personal" });
  const source = `import { app } from "@sdk";
import { money } from "@k2b/stdlib";
import { einvoice } from "@k2b/stdlib/finance";
app.get("/", c => c.json({
  tax: money.taxFromNet(money.fromMinor(10000, "EUR"), { percent: "19", rounding: "half-up" }),
  invoice: einvoice.calculate([{ id: "1", name: "Service", quantity: "1", unitCode: "C62", unitPrice: "100.00", taxRate: "19" }]),
})); export default app;`;
  const first = await check(source, { sdk });
  if (!first.ok) throw new Error(JSON.stringify(first.diagnostics));
  const second = await check(source, { sdk });
  if (!second.ok) throw new Error(JSON.stringify(second.diagnostics));
  expect(second.bundle).toBe(first.bundle);
  expect(second.manifest.hashes).toEqual(first.manifest.hashes);
  const checked = await import(`data:text/javascript;base64,${Buffer.from(first.bundle).toString("base64")}`);
  const response = await checked["route:GET:/"](
    { codeId: "stdlib-test", method: "GET", path: "/", query: "", params: {}, contentType: "text/plain", body: "", user: null },
    {
      call: async () => {
        throw new Error("No bridge expected");
      },
    },
  );
  expect(JSON.parse(response.body)).toMatchObject({
    tax: { tax: { amount: 1900, currency: "EUR" } },
    invoice: { ok: true, data: { netAmount: "100.00", taxAmount: "19.00", grossAmount: "119.00" } },
  });
  console.log(`Code stdlib with finance: ${Buffer.byteLength(first.bundle)} bundled bytes`);
  // Measured with scripts for Safari from 15.4 (#7493) on 2027-01-01. Keep reviewing growth against the unchanged 1 MiB budget.
  expect(Buffer.byteLength(first.bundle)).toBeLessThanOrEqual(986031);
  const oversized = await check(source, { sdk, limits: { ...CODE_CHECK_LIMITS, bundleBytes: Buffer.byteLength(first.bundle) - 1 } });
  expect(oversized.ok).toBe(false);
  if (oversized.ok) throw new Error("Expected bundle limit refusal");
  expect(oversized.diagnostics[0]).toMatchObject({ code: "code_bundle_limit" });
  expect(oversized.diagnostics[0]?.message).toContain(`${Buffer.byteLength(first.bundle)} bytes`);
  expect(oversized.diagnostics[0]?.message).toContain(`${Buffer.byteLength(first.bundle) - 1} bytes`);
  expect(oversized.diagnostics[0]?.message).toContain("@k2b/stdlib/finance:");
  expect(oversized.diagnostics[0]?.message).toContain("Remove unused imports or split");
  console.log(oversized.diagnostics[0]?.message);
}, 60_000);

test("stdlib declarations reject wrong argument types and missing exports", async () => {
  const sdk = generateCodeSdk([], { mode: "personal" });
  const invalid = await check(
    'import { app } from "@sdk"; import { money } from "@k2b/stdlib"; app.get("/", c => c.json(money.fromMinor("100", "EUR"))); export default app;',
    { sdk },
  );
  expect(invalid).toMatchObject({ ok: false, diagnostics: expect.arrayContaining([expect.objectContaining({ code: "TS2345" })]) });
  const missing = await check(
    'import { app } from "@sdk"; import { einvoice } from "@k2b/stdlib"; app.get("/", c => c.json(einvoice)); export default app;',
    { sdk },
  );
  expect(missing).toMatchObject({ ok: false });
});

// Every case starts a real isolated checker. Keep each in Bun's ordinary per-test budget.
test.each(["browser", "solid", "bun", "finance/validate", "qr", "src/index"])(
  "stdlib subpath @k2b/stdlib/%s remains forbidden",
  async (suffix) => {
    const result = await check(
      `import { app } from "@sdk"; import * as forbidden from "@k2b/stdlib/${suffix}"; app.get("/", c => c.json(forbidden)); export default app;`,
    );
    expect(result).toMatchObject({
      ok: false,
      diagnostics: expect.arrayContaining([expect.objectContaining({ code: "code_import_forbidden" })]),
    });
  },
);

test("dynamic stdlib imports remain forbidden", async () => {
  expect(
    await check('import { app } from "@sdk"; app.get("/", async c => c.json(await import("@k2b/stdlib"))); export default app;'),
  ).toMatchObject({ ok: false, diagnostics: expect.arrayContaining([expect.objectContaining({ code: "code_import_forbidden" })]) });
});

test("Mail content names typecheck, retain distinct results and produce matching runtime evidence", async () => {
  const sdk = generateCodeSdk([compileCapabilityManifest("mail", mailCapabilities)], { mode: "personal" });
  const result = await check(
    `import { app, mail, type FileRef } from "@sdk";
app.get("/", async c => {
  const message = await mail.message.content.read({ id: "Msg001" });
  const attachment = await mail.attachment.text.read({ id: "Att001" });
  const file: FileRef = await mail.attachment.content.read({ id: "Att001" });
  const text: string | null = message.data.text;
  const markdown: string | null = attachment.data.markdown;
  return c.json({ text, markdown, size: file.size });
});
export default app;`,
    { sdk },
  );
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  const expected = ["mail.message.content.read", "mail.attachment.text.read", "mail.attachment.content.read"];
  expect(result.manifest.entrypoints[0]?.route?.page).toBe(false);
  expect(result.permissions.map(({ operation }) => operation)).toEqual(expected);
  const calls: string[] = [];
  const module = await import(`data:text/javascript;base64,${Buffer.from(result.bundle).toString("base64")}`);
  const response = await module["route:GET:/"](
    { method: "GET", path: "/", query: "", params: {}, contentType: "text/plain", body: "", user: null },
    {
      call: async (_operation: string, invocation: CodeSdkInvocation) => {
        requireCodeCapabilityDeclared(invocation.call, result.permissions);
        calls.push(invocation.call.capability);
        if (invocation.call.capability === "mail.message.content.read") return { data: { text: "Message" } };
        if (invocation.call.capability === "mail.attachment.text.read") return { data: { markdown: "# Attachment" } };
        return { id: "file-ref", mediaType: "application/pdf", size: 42 };
      },
    },
  );
  expect(calls).toEqual(expected);
  expect(JSON.parse(response.body)).toEqual({ text: "Message", markdown: "# Attachment", size: 42 });
  for (const path of ["message.read_content", "attachment.read_content"]) {
    const old = await check(
      `import { app, mail } from "@sdk";
app.get("/", async c => c.json(await mail.${path}({ id: "Msg001" })));
export default app;`,
      { sdk },
    );
    expect(old.ok).toBe(false);
    expect(old.diagnostics).toContainEqual(expect.objectContaining({ code: "code_unresolved_call" }));
  }
}, 30_000);

test("the unchanged init template passes the real checker with default Core job limits", async () => {
  const settings = spyOn(codeSettings, "get").mockImplementation(async (key) => CODE_SETTINGS[key].default);
  try {
    const limits = await readCodeCheckLimits();
    // init without an owner creates personal Code. Both SDK pull and check use
    // createCodeCheckRequest's personal SDK, including its generated app typings.
    const initSdk = generateCodeSdk([], { mode: "personal" });
    expect(await check(CODE_INITIAL_SOURCE, { sdk: initSdk, limits })).toMatchObject({
      ok: true,
      diagnostics: [],
      manifest: {
        entrypoints: [{ kind: "schedule", entrypoint: "monday", cron: "0 8 * * 1", file: "code.ts", line: 3 }],
      },
    });
  } finally {
    settings.mockRestore();
  }
});

test("cld code init's html page passes cld code check and its generated editor tsconfig", async () => {
  const owner = { kind: "resource" as const, ref: { type: "work-shop.workshop", id: "owner-shop" } };
  const template = codeInitialFiles(owner);
  const config = { version: 1, codeId: "c_fixture", title: "Overview", owner, entry: template.entry, baseVersionId: null };
  const root = join(directory, "init-html");
  const project = join(root, "work-shop", "owner-shop");
  const outputs: unknown[] = [];
  const commands: string[] = [];
  let bundle = "";
  const context: CloudCliContext = {
    args: ["init"],
    flags: { title: "Overview", "owner-type": owner.ref.type, "owner-id": owner.ref.id, out: root },
    options: { profile: "fixture", server: "https://cloud.test", token: "fixture", output: "json", locale: "en" },
    getDefault: async () => undefined,
    setDefault: async () => {},
    createApiClient: () => {
      throw new Error("unused");
    },
    fetch: async (path, init) => {
      commands.push(path);
      if (path.endsWith("/init")) return Response.json({ version: 1, config, files: template.files });
      if (path.endsWith("/sdk"))
        return Response.json({
          version: 1,
          files: {
            "sdk/sdk.d.ts": sdk.declarations,
            "sdk/sdk.js": sdk.runtime,
            "tsconfig.json": JSON.stringify(CODE_PROJECT_TSCONFIG),
          },
        });
      expect(path).toBe("/api/code/authoring/check");
      const input = codeAuthoringContracts.check.input.parse(JSON.parse(String(init?.body)));
      expect(input).toEqual({ codeId: config.codeId, ...template });
      const result = await checkCode({ ...base, entry: input.entry, files: input.files }, host);
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
      expect(result.manifest.entrypoints).toMatchObject([
        { kind: "route", route: { method: "GET", path: "/", public: false } },
        { kind: "route", route: { method: "POST", path: "/orders", public: false } },
      ]);
      bundle = result.bundle;
      return Response.json({ version: 1, result, manifest: { ...result.manifest, entry: input.entry, policyRows: [] }, permissions: [] });
    },
    readJson: async (response) => response.json(),
    print: (value) => {
      outputs.push(value);
    },
    write: async (value) => {
      outputs.push(value);
    },
    error: (message) => {
      throw new Error(message);
    },
    json: (value) => {
      outputs.push(value);
    },
    jsonLine: (value) => {
      outputs.push(value);
    },
    table: () => {
      throw new Error("unused");
    },
  };
  expect(template.entry).toBe("code.ts");
  expect(await codeCli.run(context)).toBe(0);
  context.args = ["sdk", "pull", project];
  context.flags = {};
  expect(await codeCli.run(context)).toBe(0);
  context.args = ["check", project];
  expect(await codeCli.run(context)).toBe(0);
  expect(commands).toEqual(["/api/code/authoring/init", "/api/code/authoring/sdk", "/api/code/authoring/check"]);
  expect(outputs.at(-1)).toMatchObject({ result: { ok: true } });
  const types = Bun.spawn([host.compiler, "--checkers", "1", "--project", join(project, "tsconfig.json"), "--pretty", "false"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const [exit, stdout, stderr] = await Promise.all([types.exited, new Response(types.stdout).text(), new Response(types.stderr).text()]);
  expect({ exit, stdout, stderr }).toEqual({ exit: 0, stdout: "", stderr: "" });
  // Both routes deny access until an author fills the explicit group allowlist.
  const request = {
    method: "GET",
    path: "/",
    query: "",
    params: {},
    contentType: "text/plain",
    body: "",
    user: { id: "visitor", username: "visitor", groupIds: [], groupNames: [], kind: "user", name: "Visitor" },
  };
  for (const [entrypoint, method, path] of [
    ["route:GET:/", "GET", "/"],
    ["route:POST:/orders", "POST", "/orders"],
  ]) {
    const modulePath = join(directory, `init-${method}.mjs`);
    await writeFile(modulePath, bundle);
    const module = await import(modulePath);
    const response = await module[entrypoint!](
      { ...request, method, path },
      {
        call: async () => {
          throw new Error("denied handlers must not call capabilities");
        },
      },
    );
    expect(response).toEqual({ kind: "json", status: 403, body: JSON.stringify({ error: "forbidden" }) });
  }
}, 60_000);

test("core.ai.decide is AI in the generated SDK and mail triage checks category before urgency", async () => {
  const manifests = [compileCapabilityManifest("core", { protocolVersion: 2, queries: { "ai.decide": aiDecisionQuery } })];
  const sdk = generateCodeSdk(manifests, { mode: "code_run" });
  const docs = await Bun.file(resolve(import.meta.dir, "../../../../apps/cloud/docs/docs/en/platform/code-ai-examples.md")).text();
  // The Code authoring skill's own examples are checked by its examples test in apps/cloud/services/assistant.
  const snippet = (text: string) => text.split("<!-- ai1-mail-triage -->")[1]!.split("```ts\n")[1]!.split("```")[0]!.trim();
  const source = snippet(docs);
  const checked = await check(source, {
    sdk,
    aiOperations: sdk.manifest.operations.filter((op) => op.capability.startsWith("core.ai.")).map((op) => op.capability),
  });
  expect(checked).toMatchObject({ ok: true });
  if (!checked.ok) throw new Error(JSON.stringify(checked.diagnostics));
  expect(checked.manifest.ai).toBe(true);
  expect(checked.permissions).toMatchObject([{ operation: "core.ai.decide", target: null }]);
  const response = (choice: string) => ({
    answers: {
      category: {
        type: "choice",
        choice,
        confidence: 0.99,
        probabilities: { support: choice === "support" ? 0.99 : 0.01, spam: choice === "spam" ? 0.99 : 0.01 },
      },
      urgent: { type: "noul", probability: 0.99, value: true },
    },
  });
  for (const category of ["spam", "support"]) {
    // Each runner execution gets its own module and binds the bridge only once.
    const path = join(directory, `triage-${category}.mjs`);
    await writeFile(path, checked.bundle);
    const triage = await import(path);
    const calls: string[] = [];
    expect(
      await triage.run(null, {
        call: async (operation: string) => {
          calls.push(operation);
          return { data: response(category) };
        },
      }),
    ).toBe(category === "support");
    expect(calls).toEqual(["core.ai.decide"]);
  }
  // Lasting Code can reuse the exact example as a helper in a void-returning schedule.
  const lasting = await check("", {
    sdk: generateCodeSdk(manifests, { mode: "personal" }),
    aiOperations: ["core.ai.decide"],
    files: {
      "code.ts": `import { app } from "@sdk";
import triage from "./triage";
app.schedule({ cron: "0 8 * * 1", name: "triage" }, async () => { await triage(); });
export default app;`,
      "triage.ts": source,
    },
  });
  expect(lasting).toMatchObject({ ok: true, manifest: { ai: true } });
  if (!lasting.ok) throw new Error(JSON.stringify(lasting.diagnostics));
  expect(lasting.permissions).toMatchObject([{ operation: "core.ai.decide", target: null }]);
});

test("the documented query loop checks against a third-party SDK with a bounded page budget", async () => {
  const docs = await Bun.file(resolve(import.meta.dir, "../../../../apps/cloud/docs/docs/en/platform/code-sdk.md")).text();
  const source = docs.split("<!-- code-query-pagination -->")[1]!.split("```ts\n")[1]!.split("```")[0]!.trim();
  const checked = await check(source, { sdk: generateCodeSdk([sdkFixture()], { mode: "code_run" }) });
  if (!checked.ok) throw new Error(JSON.stringify(checked.diagnostics));
  expect(checked.permissions.map((permission) => permission.operation)).toEqual(["work-shop.stock.list"]);
});

test("text and JSON generation SDK example passes the real checker as AI for one-off and lasting Code", async () => {
  const manifests = [compileCapabilityManifest("core", { protocolVersion: 2, queries: { "ai.generate": aiGenerationQuery } })];
  const docs = await Bun.file(resolve(import.meta.dir, "../../../../apps/cloud/docs/docs/en/platform/code-ai-examples.md")).text();
  const source = docs.split("<!-- gate-1a-generation -->")[1]!.split("```ts\n")[1]!.split("```")[0]!.trim();
  const aiOperations = ["core.ai.generate"];
  const checked = await check(source, { sdk: generateCodeSdk(manifests, { mode: "code_run" }), aiOperations });
  expect(checked).toMatchObject({ ok: true, manifest: { ai: true } });
  if (!checked.ok) throw new Error(JSON.stringify(checked.diagnostics));
  expect(checked.permissions.map((permission) => permission.operation)).toEqual(["core.ai.generate", "core.ai.generate"]);
  const lasting = await check("", {
    sdk: generateCodeSdk(manifests, { mode: "personal" }),
    aiOperations,
    files: {
      "code.ts":
        'import { app } from "@sdk"; import summarize from "./summary"; app.schedule({ cron: "0 8 * * 1", name: "summary" }, async () => { await summarize(); }); export default app;',
      "summary.ts": source,
    },
  });
  expect(lasting).toMatchObject({ ok: true, manifest: { ai: true } });
  if (!lasting.ok) throw new Error(JSON.stringify(lasting.diagnostics));
  expect(lasting.permissions.map((permission) => permission.operation)).toEqual(["core.ai.generate", "core.ai.generate"]);
}, 30_000);

test("checks imported literal constants, refs and finite unions, with source lines, new/existing status, AI and hashes", async () => {
  const result = await check("", {
    files: {
      "code.ts": `import { app, owner, work_shop } from "@sdk";\nimport { target } from "./ids";\nconst h = work_shop.workshop(target);\napp.schedule({ cron: "0 8 * * 1", name: "weekly" }, async () => {\nawait h.item.create({ title: "Hello", idempotencyKey: "weekly:fixed" });\nawait owner.item.move({ itemId: "item-one", destination: h });\n});\nexport default app;`,
      "ids.ts": 'export const target = "imported-shop";',
    },
    aiOperations: ["work-shop.item.create"],
    existingPermissions: [{ operation: "work-shop.item.create", target: { type: "work-shop.workshop", id: "imported-shop" } }],
  });
  expect(result).toMatchObject({ ok: true });
  if (!result.ok) return;
  expect(result.manifest.entrypoints).toEqual([{ kind: "schedule", entrypoint: "weekly", cron: "0 8 * * 1", file: "code.ts", line: 4 }]);
  expect(result.permissions).toEqual([
    {
      operation: "work-shop.item.create",
      target: { type: "work-shop.workshop", id: "imported-shop" },
      file: "code.ts",
      line: 5,
      entrypoints: ["weekly"],
      status: "existing",
    },
    {
      operation: "work-shop.item.move",
      target: { type: "work-shop.workshop", id: "owner-shop" },
      file: "code.ts",
      line: 6,
      entrypoints: ["weekly"],
      status: "new",
    },
    {
      operation: "work-shop.item.move",
      target: { type: "work-shop.workshop", id: "imported-shop" },
      file: "code.ts",
      line: 6,
      entrypoints: ["weekly"],
      status: "new",
    },
  ]);
  expect(result.manifest.ai).toBe(true);
  expect(CodeVersionManifestSchema.parse(result.manifest)).toEqual(result.manifest);
  expect(result.manifest.hashes.bundle).toBe(createHash("sha256").update(result.bundle).digest("hex"));
  // Execute only the successfully checked bundle in this test. The checker never executes it.
  await writeFile(join(directory, "bundle.mjs"), result.bundle);
  const module = await import(join(directory, "bundle.mjs"));
  const calls: Array<{ operation: string; input: unknown }> = [];
  await module.weekly(null, {
    call: async (operation: string, input: unknown) => {
      calls.push({ operation, input });
      return {};
    },
  });
  expect(calls.map((c) => c.operation)).toEqual(["work-shop.item.create", "work-shop.item.move"]);
  expect(calls[0]?.input).toMatchObject({ call: { target: { type: "work-shop.workshop", id: "imported-shop" } } });
});

test("each permission names the schedules whose handler makes the call, and never guesses", async () => {
  const result = await check("", {
    files: {
      "code.ts": [
        `import { app, owner } from "@sdk";`,
        `import { nightly } from "./jobs";`,
        `const helper = async () => { await owner.item.create({ title: "Helper", idempotencyKey: "helper" }); };`,
        `const shared = async () => { await owner.item.move({ itemId: "one", destination: owner }); };`,
        `let swappable = async () => { await owner.item.create({ title: "Swappable", idempotencyKey: "swap" }); };`,
        `app.schedule({ cron: "0 8 * * 1", name: "weekly" }, async () => { await owner.item.create({ title: "Weekly", idempotencyKey: "weekly" }); await helper(); });`,
        `app.schedule({ cron: "0 9 * * 1", name: "nightly" }, nightly);`,
        `app.schedule({ cron: "0 10 * * 1", name: "morning" }, shared);`,
        `app.schedule({ cron: "0 11 * * 1", name: "evening" }, shared);`,
        `app.schedule({ cron: "0 12 * * 1", name: "noon" }, swappable);`,
        `app.schedule({ cron: "0 14 * * 1", name: "nested" }, async () => { await Promise.all(["a"].map((key) => owner.item.create({ title: key, idempotencyKey: "nested" }))); });`,
        `export default app;`,
      ].join("\n"),
      "jobs.ts": `import { owner } from "@sdk";\nexport async function nightly() {\n  await owner.item.create({ title: "Nightly", idempotencyKey: "nightly" });\n}`,
    },
  });
  expect(result).toMatchObject({ ok: true });
  if (!result.ok) return;
  const placed = result.manifest.permissions.map((p) => [p.file, p.line, p.entrypoints ?? null]);
  expect(placed).toEqual([
    ["jobs.ts", 3, ["nightly"]],
    // A helper the handler calls, and a let binding that could change, are not attributed.
    ["code.ts", 3, null],
    // The move and its destination ref are two permissions from one call; both belong to the shared handler.
    ["code.ts", 4, ["evening", "morning"]],
    ["code.ts", 4, ["evening", "morning"]],
    ["code.ts", 5, null],
    ["code.ts", 6, ["weekly"]],
    // A nested callback runs when its caller decides, not because the handler runs.
    ["code.ts", 11, null],
  ]);
  expect(CodeVersionManifestSchema.parse(result.manifest)).toEqual(result.manifest);
});

test("a schedule's named function declaration cannot be swapped for another body", async () => {
  // Attribution relies on this: a declaration always runs its own body.
  const result = await check(
    `import { app, owner } from "@sdk";\nfunction weekly() {}\nweekly = async () => {};\napp.schedule({ cron: "0 8 * * 1", name: "weekly" }, weekly);\nexport default app;`,
  );
  expect(result).toMatchObject({ ok: false, diagnostics: [expect.objectContaining({ code: "TS2630", line: 3 })] });
});

test("enumerates const tuple targets and permits dynamic personal IDs", async () => {
  const result = await check(
    schedule('const targets = ["first", "second"] as const;\nfor (const id of targets) await work_shop.workshop(id).stock.list({});'),
  );
  expect(result).toMatchObject({ ok: true });
  if (result.ok) expect(result.manifest.permissions.map((p) => p.target?.id)).toEqual(["first", "second"]);
});

test("records a dynamic personal target without inventing a literal", async () => {
  const personal = generateCodeSdk([sdkFixture()], { mode: "personal" });
  const result = await check(
    schedule('const id: string = String("dynamic"); await work_shop.workshop(id).stock.list({});').replace(", owner,", ","),
    { sdk: personal },
  );
  expect(result).toMatchObject({ ok: true });
  if (result.ok) expect(result.manifest.permissions[0]?.target).toEqual({ type: "work-shop.workshop", id: null });
});

test("preserves named schedule order across imported modules and bundles nested entry paths", async () => {
  const result = await check("", {
    entry: "nested/code.ts",
    files: {
      "nested/code.ts": 'import "./first"; import { app } from "@sdk"; app.schedule({ name: "schedule-1", cron: "0 9 * * *" }, () => {});',
      "nested/first.ts": 'import { app } from "@sdk"; app.schedule({ name: "schedule-0", cron: "0 8 * * *" }, () => {});',
      "unused.ts": 'import { app } from "@sdk"; app.schedule({ name: "schedule-0", cron: "0 10 * * *" }, () => {});',
    },
  });
  expect(result).toMatchObject({ ok: true });
  if (result.ok)
    expect(result.manifest.entrypoints.map((e) => [e.entrypoint, e.cron])).toEqual([
      ["schedule-0", "0 8 * * *"],
      ["schedule-1", "0 9 * * *"],
    ]);
});

test("the built checker role runs with the exact image file layout and an empty environment", async () => {
  const child = Bun.spawn([host.bun, "--no-env-file", join(directory, "image/checker.js")], {
    cwd: directory,
    env: {},
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  child.stdin.write(
    JSON.stringify({
      ...base,
      entry: "code.ts",
      files: { "code.ts": 'import { money } from "@k2b/stdlib";\n' + schedule('money.fromMinor(100, "EUR"); await owner.stock.list({});') },
    }),
  );
  child.stdin.end();
  const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  expect({ exit, stderr }).toEqual({ exit: 0, stderr: "" });
  expect(JSON.parse(stdout)).toMatchObject({ ok: true, manifest: { entrypoints: [{ entrypoint: "weekly" }] } });
});

test("an entry imported back through a cycle is evaluated once", async () => {
  const result = await check("", {
    files: {
      "code.ts": 'import "./cycle"; import { app } from "@sdk"; app.schedule({ cron: "0 8 * * *", name: "cycle"}, () => {});',
      "cycle.ts": 'import "./code";',
    },
  });
  expect(result).toMatchObject({ ok: true });
  if (!result.ok) return;
  await writeFile(join(directory, "cycle.mjs"), result.bundle);
  const module = await import(join(directory, "cycle.mjs"));
  await module.cycle(null, { call: async () => null });
});

test.each(["jeden Montag", "61 8 * * *", "0 8 31 2 *"])("rejects invalid cron %s", async (cron) => {
  const result = await check(`import {app} from "@sdk"; app.schedule({ name: "schedule-0", cron: ${JSON.stringify(cron)} }, () => {});`);
  expect(result).toMatchObject({
    ok: false,
    diagnostics: expect.arrayContaining([expect.objectContaining({ code: "code_invalid_cron" })]),
  });
});

test("code_run requires a default function and produces a callable run export", async () => {
  const once = generateCodeSdk([sdkFixture()], { mode: "code_run" });
  const result = await check('import { work_shop } from "@sdk"; export default async () => work_shop.workshop("one").stock.list({});', {
    sdk: once,
  });
  expect(result).toMatchObject({ ok: true });
  if (!result.ok) return;
  await writeFile(join(directory, "once.mjs"), result.bundle);
  const module = await import(join(directory, "once.mjs"));
  expect(await module.run(null, { call: async () => ({ rows: [] }) })).toEqual({ rows: [] });
});

test("code_run rejects a missing default function", async () => {
  const once = generateCodeSdk([sdkFixture()], { mode: "code_run" });
  const result = await check("export default 42;", { sdk: once });
  expect(result).toMatchObject({
    ok: false,
    diagnostics: expect.arrayContaining([expect.objectContaining({ code: "code_run_entrypoint" })]),
  });
});

test("SDK hashes survive key reordering and source hashes bind the chosen entry", async () => {
  const files = { "code.ts": schedule("await (owner.stock.list)({});"), "other.ts": "export {};" };
  const reordered = { manifest: sdk.manifest, runtime: sdk.runtime, declarations: sdk.declarations };
  const result = await check("", { files, sdk: reordered });
  expect(result).toMatchObject({ ok: true });
  if (!result.ok) return;
  expect(result.manifest.hashes.sdk).toBe(capabilityHash(sdk));
  expect(result.manifest.hashes.source).toBe(
    createHash("sha256")
      .update(JSON.stringify({ entry: "code.ts", files: Object.entries(files) }))
      .digest("hex"),
  );
});

test("type-only imports do not reorder runtime schedule registration", async () => {
  const result = await check("", {
    files: {
      "code.ts": 'import type {T} from "./b"; import "./a"; import "./b"; const value:T = {};',
      "a.ts": 'import {app} from "@sdk"; app.schedule({ name: "schedule-0", cron: "0 8 * * *" }, () => {});',
      "b.ts": 'import {app} from "@sdk"; export interface T {} app.schedule({ name: "schedule-1", cron: "0 9 * * *" }, () => {});',
    },
  });
  expect(result).toMatchObject({ ok: true });
  if (!result.ok) return;
  expect(result.manifest.entrypoints.map((e) => [e.entrypoint, e.cron])).toEqual([
    ["schedule-0", "0 8 * * *"],
    ["schedule-1", "0 9 * * *"],
  ]);
  await writeFile(join(directory, "order.mjs"), result.bundle);
  const module = await import(join(directory, "order.mjs"));
  await module["schedule-0"](null, { call: async () => null });
});

test("unused value imports preserve schedule order even when a later module also imports the dependency", async () => {
  const result = await check("", {
    files: {
      "code.ts": 'import {x} from "./b"; import "./a"; import "./c";',
      "a.ts": 'import {app} from "@sdk"; app.schedule({ name: "schedule-0", cron: "0 8 * * *" }, () => {});',
      "b.ts": 'import {app} from "@sdk"; export const x = 1; app.schedule({ name: "schedule-1", cron: "0 9 * * *" }, () => {});',
      "c.ts": 'import "./b";',
    },
  });
  expect(result).toMatchObject({ ok: true });
  if (!result.ok) return;
  expect(result.manifest.entrypoints.map((e) => [e.entrypoint, e.cron])).toEqual([
    ["schedule-1", "0 9 * * *"],
    ["schedule-0", "0 8 * * *"],
  ]);
  await writeFile(join(directory, "unused-order.mjs"), result.bundle);
  const module = await import(join(directory, "unused-order.mjs"));
  await module["schedule-1"](null, { call: async () => null });
});

for (const [label, statement] of [
  ["empty import", 'import {} from "./b";'],
  ["inline type export", 'export {type X} from "./b";'],
  ["inline type import", 'import {type X} from "./b";'],
  ["typeof-only value import", 'import {x} from "./b"; type T = typeof x;'],
])
  test(`preserves module evaluation for ${label}`, async () => {
    const result = await check("", {
      files: {
        "code.ts": statement!,
        "b.ts":
          'import {app} from "@sdk"; export const x = 1; export interface X {} app.schedule({ name: "schedule-1", cron: "0 9 * * *" }, () => {});',
      },
    });
    expect(result).toMatchObject({ ok: true });
    if (!result.ok) return;
    await writeFile(join(directory, `${label}.mjs`), result.bundle);
    const module = await import(join(directory, `${label}.mjs`));
    await module["schedule-1"](null, { call: async () => null });
  });

test("types must use explicit import type so runtime modules stay predictable", async () => {
  const result = await check("", {
    sdk: generateCodeSdk([], { mode: "code_run" }),
    files: {
      "code.ts": 'import {Cfg} from "./types"; const value:Cfg = {}; export default () => value;',
      "types.ts": "export interface Cfg {}",
    },
  });
  expect(result).toMatchObject({
    ok: false,
    diagnostics: expect.arrayContaining([expect.objectContaining({ code: "TS1484" })]),
  });
});

test("regex literals cannot hide a real type-suppression comment", async () => {
  const result = await check(schedule('const r = /"/; // @ts-ignore\nconst n:number = "x";'));
  expect(result).toMatchObject({
    ok: false,
    diagnostics: expect.arrayContaining([expect.objectContaining({ code: "code_type_suppression" })]),
  });
});

test("strings containing type-suppression examples remain ordinary data", async () => {
  const result = await check(schedule('const example = "// @ts-ignore";'));
  expect(result).toMatchObject({ ok: true });
});

test("accepts dynamic resource targets and records their type as non-binding review evidence", async () => {
  const result = await check(
    schedule('const id: string = String("dynamic");\nawait work_shop.workshop(id).item.create({ title: "x", idempotencyKey: "k" });'),
  );
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.permissions).toContainEqual(expect.objectContaining({ target: { type: "work-shop.workshop", id: null } }));
});

test.each([["outside.change", "code_code_false"]])("rejects omitted operation %s", async (method, code) => {
  const result = await check(schedule(`await owner.${method}({});`));
  expect(result).toMatchObject({ ok: false, diagnostics: expect.arrayContaining([expect.objectContaining({ code })]) });
});

test("checked resource events and zoned schedules execute through the bundle registration fence", async () => {
  const manifest = sdkFixture();
  manifest.events![0]!.place = "workshop";
  const result = await check(
    `import { app, owner } from "@sdk";
app.get("/health", c => c.text("Ready"));
app.on("work-shop.changed", async event => { await owner.stock.list({ cursor: event.subject.id }); });
app.schedule({ name: "schedule-0", at: "2030-01-02T09:00:00Z", timeZone: "UTC" }, async () => { await owner.stock.list({ cursor: "once" }); });
app.schedule({ name: "schedule-1", cron: "0 9 * * *", timeZone: "Europe/Berlin" }, async () => { await owner.stock.list({ cursor: "daily" }); });
export default app;`,
    {
      sdk: generateCodeSdk([manifest], {
        mode: "resource",
        owner: { kind: "resource", ref: { type: "work-shop.workshop", id: "owner-shop" } },
      }),
    },
  );
  expect(result).toMatchObject({ ok: true });
  if (!result.ok) return;
  expect(result.manifest.entrypoints).toMatchObject([
    { kind: "route", entrypoint: "route:GET:/health", route: { method: "GET", path: "/health", public: false } },
    {
      kind: "event",
      entrypoint: "event:work-shop.changed@1",
      event: { type: "work-shop.changed", version: 1, place: { type: "work-shop.workshop", id: "owner-shop" } },
    },
    { kind: "schedule", entrypoint: "schedule-0", cron: null, at: "2030-01-02T09:00:00Z", timeZone: "UTC" },
    { kind: "schedule", entrypoint: "schedule-1", cron: "0 9 * * *", timeZone: "Europe/Berlin" },
  ]);
  const module = await importGenerated(directory, "event-bundle", result.bundle);
  const input = {
    id: "11111111-1111-4111-8111-111111111111",
    type: "work-shop.changed",
    version: 1,
    source: "work-shop",
    time: "2026-11-06T12:00:00Z",
    subject: { type: "work-shop.workshop", id: "item-a" },
    place: { type: "work-shop.workshop", id: "owner-shop" },
    data: { title: "fixture" },
  };
  // Each runner starts a fresh module with its own one-use bridge.
  const routeModule = await importGenerated(directory, "event-bundle", result.bundle);
  expect(
    await routeModule["route:GET:/health"](
      {
        method: "GET",
        path: "/health",
        query: "",
        contentType: "",
        params: {},
        user: { id: "visitor", username: "visitor", groupIds: [], groupNames: [], kind: "user", name: "Visitor" },
      },
      {
        call: async () => {
          throw new Error("unexpected_call");
        },
      },
    ),
  ).toEqual({ kind: "text", status: 200, body: "Ready" });
  const calls: unknown[] = [];
  await module["event:work-shop.changed@1"](input, {
    call: async (operation: string, value: unknown) => {
      calls.push({ operation, value });
      return { rows: [], next: null };
    },
  });
  expect(calls).toMatchObject([{ operation: "work-shop.stock.list", value: { call: { input: { cursor: "item-a" } } } }]);
  const onceModule = await importGenerated(directory, "event-bundle", result.bundle);
  const onceCalls: unknown[] = [];
  await onceModule["schedule-0"](null, {
    call: async (operation: string, value: unknown) => {
      onceCalls.push({ operation, value });
      return { rows: [], next: null };
    },
  });
  expect(onceCalls).toMatchObject([{ operation: "work-shop.stock.list", value: { call: { input: { cursor: "once" } } } }]);
  const dailyModule = await importGenerated(directory, "event-bundle", result.bundle);
  const dailyCalls: unknown[] = [];
  await dailyModule["schedule-1"](null, {
    call: async (operation: string, value: unknown) => {
      dailyCalls.push({ operation, value });
      return { rows: [], next: null };
    },
  });
  expect(dailyCalls).toMatchObject([{ operation: "work-shop.stock.list", value: { call: { input: { cursor: "daily" } } } }]);
}, 30_000);

test("rejects duplicate event/place subscriptions", async () => {
  const manifest = sdkFixture();
  manifest.events![0]!.place = "workshop";
  const result = await check(
    `import { app, owner, work_shop } from "@sdk";\napp.on("work-shop.changed", () => {});\napp.on(owner, "work-shop.changed", () => {});`,
    {
      sdk: generateCodeSdk([manifest], {
        mode: "resource",
        owner: { kind: "resource", ref: { type: "work-shop.workshop", id: "owner-shop" } },
      }),
    },
  );
  expect(result).toMatchObject({
    ok: false,
    diagnostics: expect.arrayContaining([expect.objectContaining({ code: "code_duplicate_on", line: 3 })]),
  });
});

test.each(["nav", "webhook", "fetch"])("rejects removed app.%s", async (method) => {
  const result = await check(`import { app as application } from "@sdk"; application.${method}("/", () => {});`);
  expect(result).toMatchObject({
    ok: false,
    diagnostics: expect.arrayContaining([expect.objectContaining({ code: "code_removed_api" })]),
  });
});

test.each([
  'import { sql } from "@k2b/cloud";',
  'import { sql } from "bun";',
  'export * from "node:fs";',
  "await import(" + '"bun");',
  '/// <reference path="/etc/passwd" />\nexport {};',
  'import { __codeSdk } from "@sdk";',
  'import * as sdk from "@sdk";',
  'type T = import("bun").SQL;',
  'import { owner } from "@sdk"; const create = owner.item.create; create({title: "x", idempotencyKey:"k"});',
  'import { owner } from "@sdk"; owner.item.create.call(null, {title: "x", idempotencyKey:"k"});',
  'import { owner } from "@sdk"; const h: any = owner; h.item.create({});',
  '// @ts-nocheck\nimport { owner } from "@sdk";',
])("rejects forbidden import or hidden call: %s", async (source) => {
  const result = await check(source);
  expect(result).toMatchObject({ ok: false });
  if (!result.ok) expect(result.diagnostics.some((d) => d.code.startsWith("code_"))).toBe(true);
});

test("tsgo rejects missing retry keys and ordinary type errors", async () => {
  const result = await check(schedule('await owner.item.create({ title: "missing key" });\nconst wrong: number = "text";'));
  expect(result).toMatchObject({ ok: false, diagnostics: expect.arrayContaining([expect.objectContaining({ code: "TS2322" })]) });
});

test("type bombs fail within the shared time/memory budget and never hang", async () => {
  const result = await check(schedule('type Bomb<T> = T extends string ? Bomb<T> : never;\ntype Explode = Bomb<"x">;'));
  expect(result).toMatchObject({ ok: false });
  if (!result.ok)
    expect(result.diagnostics.some((d) => ["TS2589", "code_check_time_limit", "code_check_memory_limit"].includes(d.code))).toBe(true);
});

test.each([
  ["sourceBytes", "code_source_limit"],
  ["bundleBytes", "code_bundle_limit"],
  ["checkMs", "code_check_time_limit"],
  ["memoryBytes", "code_check_memory_limit"],
  ["outputBytes", "code_check_output_limit"],
  ["requestBytes", "code_request_limit"],
] as const)("enforces budget %s", async (limit, code) => {
  const result = await check(schedule("await owner.stock.list({});"), { limits: { ...CODE_CHECK_LIMITS, [limit]: 1 } });
  expect(result).toMatchObject({ ok: false, diagnostics: [expect.objectContaining({ code })] });
});

test("cancellation has a visible result", async () => {
  const cancelled = await checkCode({ ...base, entry: "code.ts", files: { "code.ts": schedule("") } }, host, AbortSignal.abort());
  expect(cancelled).toMatchObject({ ok: false, diagnostics: [expect.objectContaining({ code: "code_check_cancelled" })] });
});

test.each(["exit", "signal"])("bundle child %s failures retain bounded private diagnostics", async (mode) => {
  const nativeSpawn = Bun.spawn;
  const stderr = "private-source-marker" + "x".repeat(5000) + "bundle-failure-tail";
  const output = spyOn(console, "error").mockImplementation(() => {});
  const spawn = spyOn(Bun, "spawn").mockImplementation((...args) => {
    const [command, options] = args;
    if (options !== undefined && (typeof options !== "object" || options === null)) throw new Error("Invalid spawn options");
    const request = Array.isArray(command) ? { ...options, cmd: command } : command;
    const program = `process.stderr.write(${JSON.stringify(stderr)}); ${mode === "exit" ? "process.exit(17)" : "process.kill(process.pid, 'SIGTERM')"};`;
    return nativeSpawn(
      request.cmd.includes("bundle") ? { ...request, cmd: [host.isolate, host.bun, "--no-env-file", "-e", program] } : request,
    );
  });
  try {
    const result = await checkCode({ ...base, entry: "code.ts", files: { "code.ts": schedule("") } }, host);
    expect(result).toMatchObject({ ok: false, diagnostics: [{ code: "code_bundle_failed" }] });
    expect(JSON.stringify(result)).not.toContain("bundle-failure-tail");
    expect(output).toHaveBeenCalledTimes(1);
    const [line] = output.mock.calls[0]!;
    if (typeof line !== "string") throw new Error("Expected structured bundle log");
    expect(JSON.parse(line)).toEqual({
      code: "code_bundle_failed",
      exitCode: mode === "exit" ? 17 : expect.any(Number),
      signal: mode === "exit" ? null : "SIGTERM",
      stderrTail: stderr.slice(-4096),
    });
    expect(line).not.toContain("private-source-marker");
  } finally {
    spawn.mockRestore();
    output.mockRestore();
  }
});

test.each(["analyze", "typecheck", "bundle"] as const)(
  "a checker deadline names the %s child without changing its diagnostic",
  async (role) => {
    const nativeSpawn = Bun.spawn;
    const started = Promise.withResolvers<number>();
    const output = spyOn(console, "error").mockImplementation(() => {});
    const spawn = spyOn(Bun, "spawn").mockImplementation((...args) => {
      const [command, options] = args;
      if (options !== undefined && (typeof options !== "object" || options === null)) throw new Error("Invalid spawn options");
      const request = Array.isArray(command) ? { ...options, cmd: command } : command;
      const selected = role === "typecheck" ? request.cmd.includes(host.compiler) : request.cmd.includes(role);
      // Hold the real sandbox child until its existing deadline; a fast exit must not race the assertion.
      const child = nativeSpawn(
        selected ? { ...request, cmd: [host.isolate, host.bun, "--no-env-file", "-e", "setInterval(() => {}, 1_000)"] } : request,
      );
      if (selected) started.resolve(child.pid);
      return child;
    });
    const controller = new AbortController();
    jest.useFakeTimers();
    const checking = checkCode({ ...base, entry: "code.ts", files: { "code.ts": schedule("") } }, host, controller.signal);
    try {
      const pid = await Promise.race([
        started.promise,
        checking.then(() => {
          throw new Error(`Checker returned before starting ${role}`);
        }),
      ]);
      jest.advanceTimersByTime(CODE_CHECK_LIMITS.checkMs);
      const result = await checking;
      expect(result).toEqual({
        ok: false,
        diagnostics: [
          {
            code: "code_check_time_limit",
            message: "The check reached its time limit. Simplify the types or ask an administrator to adjust the limit.",
            file: "code.ts",
            line: 1,
            column: 1,
          },
        ],
      });
      expect(output).toHaveBeenCalledTimes(1);
      const [line] = output.mock.calls[0]!;
      if (typeof line !== "string") throw new Error("Expected a structured timeout log");
      const diagnostic = JSON.parse(line);
      let previousMs = 0;
      for (const phase of diagnostic.phases) {
        expect(phase.elapsedMs).toBeGreaterThanOrEqual(previousMs);
        expect(phase.elapsedMs).toBeLessThanOrEqual(diagnostic.elapsedMs);
        previousMs = phase.elapsedMs;
      }
      expect(diagnostic).toMatchObject({
        code: "code_check_time_limit",
        phase: `${role}:run`,
        pid,
        elapsedMs: expect.any(Number),
        phases: expect.arrayContaining([
          { phase: "write-inputs", elapsedMs: 0 },
          { phase: `${role}:spawn`, elapsedMs: expect.any(Number) },
          { phase: `${role}:run`, elapsedMs: expect.any(Number), pid },
        ]),
      });
      expect(line).not.toContain(directory);
      expect(line).not.toContain("code.ts");
    } finally {
      controller.abort();
      jest.useRealTimers();
      try {
        await checking;
      } finally {
        spawn.mockRestore();
        output.mockRestore();
      }
    }
  },
);

test("cancels and reaps an in-flight checker child", async () => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30);
  try {
    const result = await checkCode({ ...base, entry: "code.ts", files: { "code.ts": schedule("") } }, host, controller.signal);
    expect(result).toMatchObject({ ok: false, diagnostics: [expect.objectContaining({ code: "code_check_cancelled" })] });
  } finally {
    clearTimeout(timer);
  }
});

test("checker children inherit neither secrets nor an IP network", async () => {
  await writeFile(
    join(directory, "probe.ts"),
    `console.log(JSON.stringify({ secret: process.env.C16_TEST_SECRET, network: await fetch("http://127.0.0.1:9").then(() => "open", () => "denied") }));`,
  );
  const child = Bun.spawn([host.isolate, host.bun, "--no-env-file", join(directory, "probe.ts")], {
    env: { C16_TEST_SECRET: "fictional" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [exit, stdout] = await Promise.all([child.exited, new Response(child.stdout).text()]);
  expect(exit).toBe(0);
  expect(JSON.parse(stdout)).toEqual({ network: "denied" });
});

test("HTTP and secret placeholders compile and mark internet use without granting a capability target", async () => {
  const result = await check(
    'import { app, http, secrets } from "@sdk";\napp.schedule({ cron: "0 8 * * 1", name: "weekly" }, async () => { await http.fetch("https://api.example/v1", { headers: { authorization: "Bearer " + secrets.API } }); });\nexport default app;',
  );
  expect(result).toMatchObject({ ok: true });
  if (result.ok) {
    expect(result.manifest.internet).toEqual(["https://api.example"]);
    expect(result.manifest.permissions).toEqual([]);
  }
});

test("HTTP methods cannot be detached to hide their internet use from checking", async () => {
  const result = await check(
    'import { app, http } from "@sdk"; const send = http.fetch; app.schedule({ name: "schedule-0", cron: "0 8 * * 1" }, async () => { await send("https://api.example/v1"); }); export default app;',
  );
  expect(result.ok).toBe(false);
  expect(result.diagnostics.some((diagnostic) => diagnostic.code === "code_detached_sdk_method")).toBe(true);
});

test("destructured HTTP methods retain internet evidence through their SDK signature", async () => {
  const result = await check(
    'import { app, http } from "@sdk"; const { fetch: send } = http; app.schedule({ name: "schedule-0", cron: "0 8 * * 1" }, async () => { await send("https://api.example/v1"); }); export default app;',
  );
  expect(result).toMatchObject({ ok: true });
  if (result.ok) expect(result.manifest.internet).toEqual(["https://api.example"]);
});

test("a titled schedule runs by its stable identifier and a title change changes version evidence", async () => {
  const source = schedule("return;").replace('name: "weekly"', 'name: "weekly", title: "  Weekly report  "');
  const result = await check(source);
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.manifest.entrypoints[0]).toMatchObject({ entrypoint: "weekly", title: "Weekly report" });
  const path = join(directory, "titled.mjs");
  await writeFile(path, result.bundle);
  const module = await import(path);
  expect(await module.weekly(null, { call: async () => null })).toBeUndefined();
  const changed = await check(source.replace("Weekly report", "Weekly summary"));
  expect(changed.ok).toBe(true);
  if (!changed.ok) return;
  expect(changed.manifest.entrypoints[0]?.title).toBe("Weekly summary");
  expect(changed.manifest.hashes.source).not.toBe(result.manifest.hashes.source);
  expect(changed.manifest.hashes.bundle).not.toBe(result.manifest.hashes.bundle);
});

test("one-time schedules coexist with routes through the real checker and bundle registration fence", async () => {
  const result = await check(
    `import { app } from "@sdk";
app.schedule({ at: "2026-12-01T09:15:30+01:00", timeZone: "Europe/Berlin", name: "reminder" }, async () => {});
app.get("/reminder", c => c.text("Scheduled"));
export default app;`,
    { limits: { ...CODE_CHECK_LIMITS, checkMs: 60_000 } },
  );
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  expect(result.ok).toBeTrue();
  expect(result.manifest.entrypoints[0]).toMatchObject({ cron: null, at: "2026-12-01T09:15:30+01:00", timeZone: "Europe/Berlin" });
  expect(result.manifest.entrypoints[1]).toMatchObject({ kind: "route", route: { method: "GET", path: "/reminder", public: false } });
  const loaded = await import(`data:text/javascript;base64,${Buffer.from(result.bundle).toString("base64")}`);
  await loaded.reminder(null, {
    async call() {
      throw new Error("No call expected");
    },
  });
}, 90_000);

test("titled route bundles keep their checked title through the registration fence and execute by path", async () => {
  const source = `import { app, html } from "@sdk";
app.get("/returns", { title: "  Rückgabe an der Theke  " }, () => html\`<h1>Rückgabe</h1>\`);
export default app;`;
  const result = await check(source);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  expect(result.manifest.entrypoints[0]).toMatchObject({ entrypoint: "route:GET:/returns", title: "Rückgabe an der Theke" });
  const module = await import(`data:text/javascript;base64,${Buffer.from(result.bundle).toString("base64")}`);
  expect(
    await module["route:GET:/returns"](
      { method: "GET", path: "/returns", query: "", params: {}, contentType: "text/plain", body: "", user: null },
      { call: async () => null },
    ),
  ).toMatchObject({ body: "<h1>Rückgabe</h1>" });
  const changed = await check(source.replace("Rückgabe an der Theke", "Meine Ausleihen"));
  if (!changed.ok) throw new Error(JSON.stringify(changed.diagnostics));
  expect(changed.manifest.entrypoints[0]?.title).toBe("Meine Ausleihen");
  expect(changed.manifest.hashes.bundle).not.toBe(result.manifest.hashes.bundle);
});

test("checked route bundles execute the selected request handler without a web framework", async () => {
  const result = await check(`import { app } from "@sdk";
app.get("/hello/:name", c => c.json({ person: c.user?.id ?? null, kind: c.user?.kind, username: c.user?.username, displayName: c.user?.name, name: c.req.param("name") }));
app.post("/save", c => c.redirect("/hello/saved"));`);
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  expect(result.manifest.entrypoints[0]).toMatchObject({ kind: "route", route: { method: "GET", path: "/hello/:name", public: false } });
  const module = await import(`data:text/javascript;base64,${Buffer.from(result.bundle).toString("base64")}`);
  expect(
    await module["route:GET:/hello/:name"](
      {
        method: "GET",
        path: "/hello/Valentin",
        query: "",
        params: { name: "Valentin" },
        contentType: "text/plain",
        body: "",
        user: { id: "visitor", username: "visitor", groupIds: [], groupNames: [], kind: "guest", name: "Visitor" },
      },
      { call: async () => null },
    ),
  ).toEqual({
    kind: "json",
    status: 200,
    body: JSON.stringify({ person: "visitor", kind: "guest", username: "visitor", displayName: "Visitor", name: "Valentin" }),
  });
  expect(result.bundle).not.toContain("hono");
}, 30_000);

test("an html page escapes every value, inserts html parts as they are and needs no framework bundle", async () => {
  const result = await checkCode(
    {
      ...base,
      entry: "code.ts",
      limits: { ...CODE_CHECK_LIMITS, checkMs: 30000 },
      files: {
        "code.ts": `import { app, html, raw, inlineJson } from "@sdk";
const items = [{ name: "<img src=x onerror=alert(1)>", count: 2 }, { name: "Tom & Jerry's \\"\\x60quote\\x60\\"", count: 0 }];
app.get("/", () => html\`<title>Items</title><ul>\${items.map(item => html\`<li title="\${item.name}">\${item.name}: \${item.count}</li>\`)}</ul>\${false}\${null}\${undefined}\${items.length > 5 && html\`<p>Many</p>\`}\${raw("<hr>")}<script type="module">const items = \${inlineJson(items)};</script>\`);
app.get("/object", () => html\`<p>\${{ count: 1 } as never}</p>\`);
app.get("/string", () => "<p>Not a page</p>" as never);
app.get("/large", () => html\`\${"x".repeat(200_000)}\`);
export default app;`,
      },
    },
    host,
  );
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  // A bundle binds its bridge once, as one run does: every route runs in a module of its own.
  const run = async (path: string) => {
    const module = await import(`data:text/javascript;base64,${Buffer.from(`${result.bundle}\n// ${path}`).toString("base64")}`);
    return module[`route:GET:${path}`](
      { method: "GET", path, query: "", params: {}, contentType: "text/plain", body: "", user: null },
      { call: async () => null },
    );
  };
  expect(result.manifest.entrypoints[0]?.route?.page).toBe(true);
  expect(await run("/")).toEqual({
    kind: "html",
    status: 200,
    body:
      '<title>Items</title><ul><li title="&lt;img src=x onerror=alert(1)&gt;">&lt;img src=x onerror=alert(1)&gt;: 2</li>' +
      '<li title="Tom &amp; Jerry&#39;s &quot;&#96;quote&#96;&quot;">Tom &amp; Jerry&#39;s &quot;&#96;quote&#96;&quot;: 0</li></ul><hr>' +
      '<script type="module">const items = [{"name":"\\u003cimg src=x onerror=alert(1)\\u003e","count":2},{"name":"Tom \\u0026 Jerry\'s \\"`quote`\\"","count":0}];</script>',
  });
  // A value that is no text is an error, never "[object Object]"; a string is no page; the envelope bounds the page.
  await expect(run("/object")).rejects.toMatchObject({ code: "code_html_value" });
  await expect(run("/string")).rejects.toMatchObject({ code: "code_invalid_response" });
  await expect(run("/large")).rejects.toMatchObject({ code: "code_page_limit" });
  for (const runtime of ["solid-js", "hono", "react/jsx-runtime"]) expect(result.bundle).not.toContain(runtime);
}, 30000);
test("the page example in the docs checks and builds an html page", async () => {
  const docs = await Bun.file(resolve(import.meta.dir, "../../../../apps/cloud/docs/docs/en/platform/code-files-and-pages.md")).text();
  const snippet = (text: string) => text.split("<!-- code-page-example -->")[1]!.split("```ts\n")[1]!.split("```")[0]!.trim();
  const source = snippet(docs);
  const result = await checkCode(
    { ...base, entry: "code.ts", limits: { ...CODE_CHECK_LIMITS, checkMs: 30000 }, files: { "code.ts": source } },
    host,
  );
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  const module = await import(`data:text/javascript;base64,${Buffer.from(result.bundle).toString("base64")}`);
  const response = await module["route:GET:/"](
    { method: "GET", path: "/", query: "", params: {}, contentType: "text/plain", body: "", user: null },
    { call: async () => null },
  );
  expect(response).toMatchObject({ kind: "html", status: 200 });
  expect(response.body).toContain("<title>");
}, 30000);
test("the survey template is identical in skill and Fibel and declares a public page in the visitor frame", async () => {
  const sources = await Promise.all(
    [
      "../../../../apps/cloud/docs/docs/en/platform/code-files-and-pages.md",
      "../../../../apps/cloud/services/assistant/src/skills/code-authoring/templates/survey.md",
    ].map((path) => Bun.file(resolve(import.meta.dir, path)).text()),
  );
  const snippet = (text: string) => text.split("<!-- code-survey-example -->")[1]!.split("```ts\n")[1]!.split("```")[0]!.trim();
  expect(snippet(sources[1]!)).toBe(snippet(sources[0]!));
  expect(snippet(sources[0]!).match(/\{ public: true \}/g)).toHaveLength(2);
  expect(snippet(sources[0]!)).not.toContain('layout: "plain"');
  // The page's own look on the visitor card (mockup core-besucherseiten-v2, 30): 24 px inside, the browser's choices in
  // the accent colour, a text field for a few lines; the frame's browser test pictures this very stylesheet.
  const style = snippet(sources[0]!).match(/<style>[\s\S]*?<\/style>/)?.[0] ?? "";
  for (const rule of [".page { padding: 24px 24px 28px; }", "accent-color: var(--k2-primary)", "textarea { min-height: 84px; }"])
    expect(style).toContain(rule);
  expect(snippet(sources[0]!)).toContain('type="radio" name="rating"');
});
test("the invoice template is identical in skill and Fibel, checks against the live Mail SDK and passes FileRefs", async () => {
  const sources = await Promise.all(
    [
      "../../../../apps/cloud/docs/docs/en/platform/code-files-and-pages.md",
      "../../../../apps/cloud/docs/docs/en/platform/capability-invocation.md",
      "../../../../apps/cloud/services/assistant/src/skills/code-authoring/templates/mail-invoices.md",
    ].map((path) => Bun.file(resolve(import.meta.dir, path)).text()),
  );
  const snippet = (text: string) => text.split("<!-- code-file-example -->")[1]!.split("```ts\n")[1]!.split("```")[0]!.trim();
  const source = snippet(sources[0]!);
  for (const text of sources) expect(snippet(text)).toBe(source);
  const mail = compileCapabilityManifest("mail", mailCapabilities);
  const sdk = generateCodeSdk([mail, fileImportManifest()], {
    mode: "resource",
    owner: { kind: "resource", ref: { type: "mail.mailbox", id: "Mb4g00" } },
  });
  const result = await checkCode(
    { ...base, sdk, files: { "code.ts": source }, entry: "code.ts", limits: { ...CODE_CHECK_LIMITS, checkMs: 30_000 } },
    host,
  );
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  const calls: CodeSdkInvocation[] = [];
  let hydrationReads = 0;
  const file = { id: "fake-file-ref", name: "invoice.pdf", mediaType: "application/pdf", size: 5_000_000 };
  const module = await import(`data:text/javascript;base64,${Buffer.from(result.bundle).toString("base64")}`);
  await module["event:mail.message.received@1"](
    {
      id: "11111111-1111-4111-8111-111111111111",
      type: "mail.message.received",
      version: 1,
      source: "mail",
      time: "2026-11-07T12:00:00.000Z",
      subject: { type: "mail.message", id: "Ms4g00" },
      place: { type: "mail.mailbox", id: "Mb4g00" },
      data: { receiptId: "22222222-2222-4222-8222-222222222222" },
    },
    {
      call: async (_operation: string, input: CodeSdkInvocation) => {
        calls.push(input);
        if (input.call.capability === "mail.message.read")
          return {
            data: {
              hydrationStatus: ++hydrationReads <= 5 ? "envelope" : "complete",
              attachmentsTruncated: false,
              conversationId: "Cv4g00",
              attachments: [{ id: "At4g00", contentType: "application/pdf" }],
            },
          };
        if (input.call.capability === "mail.attachment.content.read") return file;
        if (input.call.capability === "imports.import") return { imported: true };
        if (input.call.capability === "mail.conversation.read") return { data: { collaboration: { revision: 4 } } };
        return {};
      },
    },
  );
  expect(hydrationReads).toBe(6);
  for (const call of calls.slice(0, 6)) expect(call.call.input).toEqual({ id: "Ms4g00", waitForHydration: true });
  // Five pending replies did not spend five run attempts or perform an early effect.
  expect(calls.map((input) => input.call.capability)).toEqual([
    ...Array(6).fill("mail.message.read"),
    "mail.attachment.content.read",
    "imports.import",
    "mail.conversation.read",
    "mail.conversation.tag.update",
  ]);
  expect(calls[7]).toMatchObject({
    call: { input: { file } },
    metadata: { idempotencyKey: "invoice:22222222-2222-4222-8222-222222222222:At4g00" },
  });
  expect(calls[9]).toMatchObject({
    call: { target: { type: "mail.mailbox", id: "Mb4g00" }, input: { expectedRevision: 4, addTagIds: ["Tag123"] } },
  });
  const failedCalls: string[] = [];
  const failedModule = await import(
    `data:text/javascript;base64,${Buffer.from(`${result.bundle}\n// terminal fixture`).toString("base64")}`
  );
  await expect(
    failedModule["event:mail.message.received@1"](
      {
        id: "11111111-1111-4111-8111-111111111111",
        type: "mail.message.received",
        version: 1,
        source: "mail",
        time: "2026-11-07T12:00:00.000Z",
        subject: { type: "mail.message", id: "Ms4g00" },
        place: { type: "mail.mailbox", id: "Mb4g00" },
        data: { receiptId: "22222222-2222-4222-8222-222222222222" },
      },
      {
        call: async (_operation: string, input: CodeSdkInvocation) => {
          failedCalls.push(input.call.capability);
          throw new Error("mail_message_hydration_failed");
        },
      },
    ),
  ).rejects.toThrow("mail_message_hydration_failed");
  expect(failedCalls).toEqual(["mail.message.read"]);
}, 30_000);

test("html types its values: objects, promises and functions are type errors, and a string is no page", async () => {
  const wrong = [
    'app.get("/0", () => html`<p>${{ count: 1 }}</p>`);',
    'app.get("/1", () => html`<p>${Promise.resolve("late")}</p>`);',
    'app.get("/2", () => html`<p>${() => "fn"}</p>`);',
    'app.get("/3", () => "<p>Not a page</p>");',
  ];
  const result = await checkCode(
    {
      ...base,
      entry: "code.ts",
      limits: { ...CODE_CHECK_LIMITS, checkMs: 30000 },
      files: { "code.ts": `import { app, html } from "@sdk";\n${wrong.join("\n")}` },
    },
    host,
  );
  expect(result.ok).toBe(false);
  if (result.ok) return;
  const lines = new Set(result.diagnostics.filter((diagnostic) => diagnostic.code.startsWith("TS")).map((diagnostic) => diagnostic.line));
  // Line 1 is the import; route N sits on line N + 2.
  expect(wrong.filter((_, index) => !lines.has(index + 2))).toEqual([]);
  // The block pages' c.page is gone: a call to it is refused before the compiler runs.
  const removed = await checkCode(
    {
      ...base,
      entry: "code.ts",
      limits: { ...CODE_CHECK_LIMITS, checkMs: 30000 },
      files: { "code.ts": 'import { app, html } from "@sdk";\napp.get("/", c => c.page(html`<p>Old</p>`));' },
    },
    host,
  );
  expect(removed.ok).toBe(false);
}, 60000);

test("personal scheduled Code generates a summary and posts it into the owner's selected Chat", async () => {
  const sdk = generateCodeSdk(
    [
      compileCapabilityManifest("core", { protocolVersion: 2, queries: { "ai.generate": aiGenerationQuery } }),
      compileCapabilityManifest("chat", chatCapabilities),
    ],
    { mode: "personal" },
  );
  const source = `import { app, core, _chat } from "@sdk";
app.schedule({ at: "2026-12-01T09:15:30+01:00", timeZone: "Europe/Berlin", name: "reminder", title: "Send summary" }, async () => {
  const { data: result } = await core.ai.generate({ task: "daily.summary", prompt: "Summarize the supplied notes.", input: { notes: "Delivery received." }, output: { type: "text", maxChars: 1200 } });
  if (typeof result.output !== "object" || result.output === null || !("text" in result.output) || typeof result.output.text !== "string") throw new Error("Unexpected summary output");
  await _chat.message.post({ conversation: "Chat01", body: result.output.text, idempotencyKey: "summary-2026-12-01" });
});
export default app;`;
  const checked = await check(source, { sdk, aiOperations: ["core.ai.generate"], limits: { ...CODE_CHECK_LIMITS, checkMs: 60_000 } });
  if (!checked.ok) throw new Error(JSON.stringify(checked.diagnostics));
  expect(checked.manifest.ai).toBeTrue();
  expect(checked.manifest.permissions.map((entry) => entry.operation).sort()).toEqual(["chat.message.post", "core.ai.generate"]);
  const calls: Array<{ operation: string; invocation: CodeSdkInvocation }> = [];
  const loaded = await import(`data:text/javascript;base64,${Buffer.from(checked.bundle).toString("base64")}`);
  await loaded.reminder(null, {
    async call(operation: string, invocation: CodeSdkInvocation) {
      calls.push({ operation, invocation });
      if (operation === "core.ai.generate") return { data: { output: { text: "Summary: delivery received." } } };
      if (operation === "chat.message.post") return { id: "Msg001", conversation: "Chat01", createdAt: "2026-12-01T08:15:30.000Z" };
      throw new Error("Unexpected operation");
    },
  });
  expect(calls.map((entry) => entry.operation)).toEqual(["core.ai.generate", "chat.message.post"]);
  expect(calls[1]!.invocation).toEqual({
    call: {
      capability: "chat.message.post",
      target: null,
      refs: {},
      input: { conversation: "Chat01", body: "Summary: delivery received." },
    },
    metadata: { idempotencyKey: "summary-2026-12-01" },
  });
}, 90_000);

test("flat app methods retain permission and AI evidence through every supported call form", async () => {
  const core = sdkFixture("core");
  const rechnungen = sdkFixture("rechnungen");
  const sdk = generateCodeSdk(
    [
      {
        ...core,
        types: [...core.types, { ...core.types[0]!, localId: "ai" }],
        queries: core.queries.map((op) => (op.localId === "catalog.list" ? { ...op, localId: "ai.generate" } : op)),
      },
      {
        ...rechnungen,
        types: rechnungen.types.map((type) => (type.localId === "workshop" ? { ...type, localId: "incoming" } : type)),
        queries: rechnungen.queries.map((op) => (op.target === "workshop" ? { ...op, target: "incoming" } : op)),
        actions: rechnungen.actions.map((op) => ({
          ...op,
          ...(op.target === "workshop" ? { target: "incoming" } : {}),
          refs: Object.fromEntries(Object.entries(op.refs ?? {}).map(([key, type]) => [key, type === "workshop" ? "incoming" : type])),
        })),
      },
    ],
    { mode: "personal" },
  );
  const forms = [
    "core.ai.generate({});",
    "await core.ai.generate({});",
    "const x = core.ai; await x.generate({});",
    "type Result = Awaited<ReturnType<typeof core.ai.generate>>; await core.ai.generate({});",
    'await core["ai"].generate({});',
    'await core.ai["generate"]({});',
    "await core?.ai.generate({});",
    "await core.ai.generate?.({});",
    'const h = core.ai("resource"); await core.ai.generate({});',
    'await rechnungen.incoming("Invoice001").stock.list({});',
  ];
  for (const body of forms) {
    const checked = await check(
      `import { app, core, rechnungen } from "@sdk";
app.schedule({ cron: "0 8 * * 1", name: "weekly" }, async () => { ${body} });
export default app;`,
      { sdk, aiOperations: ["core.ai.generate"], limits: { ...CODE_CHECK_LIMITS, checkMs: 60_000 } },
    );
    if (!checked.ok) throw new Error(`${body}: ${JSON.stringify(checked.diagnostics)}`);
    const resource = body.includes("rechnungen");
    expect(checked.manifest.ai).toBe(!resource);
    expect(checked.manifest.permissions).toMatchObject([
      {
        operation: resource ? "rechnungen.stock.list" : "core.ai.generate",
        target: resource ? { type: "rechnungen.incoming", id: "Invoice001" } : null,
        entrypoints: ["weekly"],
      },
    ]);
    expect(checked.manifest.permissions).toHaveLength(1);
    const calls: CodeSdkInvocation[] = [];
    const loaded = await import(`data:text/javascript;base64,${Buffer.from(`${checked.bundle}\n// ${body}`).toString("base64")}`);
    await loaded.weekly(null, {
      async call(_operation: string, invocation: CodeSdkInvocation) {
        calls.push(invocation);
        return { data: [] };
      },
    });
    expect(calls.map((call) => ({ operation: call.call.capability, target: call.call.target }))).toEqual([
      {
        operation: checked.manifest.permissions[0]!.operation,
        target: resource ? { type: "rechnungen.incoming", id: "Invoice001" } : null,
      },
    ]);
  }
}, 180_000);

test("flat SDK methods cannot be detached or reached through the removed app factory", async () => {
  const core = sdkFixture("core");
  const sdk = generateCodeSdk(
    [{ ...core, queries: core.queries.map((op) => (op.localId === "catalog.list" ? { ...op, localId: "ai.generate" } : op)) }],
    { mode: "personal" },
  );
  for (const body of [
    "const f = core.ai.generate; await f({});",
    "await core.ai.generate.call(null, {});",
    "await core.ai.generate.apply(null, [{}]);",
    "const f = core.ai.generate.bind(null); await f({});",
    "const { generate: f } = core.ai; await f({});",
    'const f = core["ai"]["generate"]; await f({});',
    "await core.app().ai.generate({});",
  ]) {
    const checked = await check(
      `import { app, core } from "@sdk";
app.schedule({ name: "schedule-0", cron: "0 8 * * 1" }, async () => { ${body} }); export default app;`,
      { sdk, aiOperations: ["core.ai.generate"] },
    );
    expect(checked.ok).toBe(false);
    if (!checked.ok)
      expect(checked.diagnostics.some((d) => ["code_detached_sdk_method", "code_unresolved_call"].includes(d.code))).toBe(true);
  }
}, 60_000);

test("flat namespaces retain SDK identity through inferred const aliases only", async () => {
  const manifests = ["alpha", "beta"].map((id) => {
    const fixture = sdkFixture(id);
    return { ...fixture, queries: fixture.queries.map((op) => (op.localId === "catalog.list" ? { ...op, localId: "ai.generate" } : op)) };
  });
  const sdk = generateCodeSdk(manifests, { mode: "personal" });
  for (const body of [
    "const x = Date.now() > 0 ? alpha.ai : beta.ai; await x.generate({});",
    "const x = Date.now() > 0 ? alpha : beta; await x.ai.generate({});",
    "const x: { generate(input: {}): Promise<unknown> } = alpha.ai; await x.generate({});",
    "const x = alpha.ai as { generate(input: {}): Promise<unknown> }; await x.generate({});",
    "function invoke(x: { generate(input: {}): Promise<unknown> }) { return x.generate({}); } await invoke(alpha.ai);",
    "const box = { x: alpha.ai }; await box.x.generate({});",
  ]) {
    const checked = await check(
      `import { app, alpha, beta } from "@sdk";
app.schedule({ name: "schedule-0", cron: "0 8 * * 1" }, async () => { ${body} }); export default app;`,
      { sdk, aiOperations: ["beta.ai.generate"] },
    );
    expect(checked.ok).toBe(false);
    if (!checked.ok) expect(checked.diagnostics.some((d) => d.code === "code_unresolved_call")).toBe(true);
  }
}, 60_000);

test("app-owned Code attributes owner and export namespace aliases", async () => {
  const core = sdkFixture("core");
  const sdk = generateCodeSdk(
    [
      {
        ...core,
        types: [...core.types, { ...core.types[0]!, localId: "ai" }],
        queries: core.queries.map((op) => (op.localId === "catalog.list" ? { ...op, localId: "ai.generate" } : op)),
      },
    ],
    { mode: "resource", owner: { kind: "app", appId: "core" } },
  );
  for (const root of ["owner", "core"]) {
    const body = `await ${root}.ai.generate({}); const namespace = ${root}; const x = namespace.ai; await x.generate({});`;
    const checked = await check(
      `import { app, core, owner } from "@sdk";
app.schedule({ cron: "0 8 * * 1", name: "weekly" }, async () => { ${body} }); export default app;`,
      { sdk, aiOperations: ["core.ai.generate"] },
    );
    if (!checked.ok) throw new Error(JSON.stringify(checked.diagnostics));
    expect(checked.manifest.ai).toBe(true);
    expect(checked.manifest.permissions).toMatchObject([
      { operation: "core.ai.generate", target: null, entrypoints: ["weekly"] },
      { operation: "core.ai.generate", target: null, entrypoints: ["weekly"] },
    ]);
    expect(checked.manifest.permissions).toHaveLength(2);
    const calls: CodeSdkInvocation[] = [];
    const loaded = await import(`data:text/javascript;base64,${Buffer.from(checked.bundle).toString("base64")}`);
    await loaded.weekly(null, {
      async call(_operation: string, invocation: CodeSdkInvocation) {
        calls.push(invocation);
        return { data: [] };
      },
    });
    expect(calls.map((call) => ({ operation: call.call.capability, target: call.call.target }))).toEqual([
      { operation: "core.ai.generate", target: null },
      { operation: "core.ai.generate", target: null },
    ]);
    for (const escape of [
      `const x: { generate(input: {}): Promise<unknown> } = ${root}.ai; await x.generate({});`,
      `const box = { x: ${root}.ai }; await box.x.generate({});`,
    ]) {
      const rejected = await check(
        `import { app, core, owner } from "@sdk";
app.schedule({ name: "schedule-0", cron: "0 8 * * 1" }, async () => { ${escape} }); export default app;`,
        { sdk },
      );
      expect(rejected.ok).toBe(false);
      if (!rejected.ok) expect(rejected.diagnostics.some((d) => d.code === "code_unresolved_call")).toBe(true);
    }
  }
}, 90_000);

test("typed app(id) stays a resource factory and app() is a checker type diagnostic", async () => {
  const fixture = sdkFixture("directory");
  const sdk = generateCodeSdk(
    [
      {
        ...fixture,
        types: [...fixture.types, { ...fixture.types[0]!, localId: "app" }],
        queries: fixture.queries.map((op) => (op.localId === "catalog.list" ? { ...op, localId: "search" } : op)),
      },
    ],
    { mode: "personal" },
  );
  const checked = await check(
    `import { app, directory } from "@sdk";
app.schedule({ name: "schedule-0", cron: "0 8 * * 1" }, async () => {
  const h = directory.app("App001");
  const type: "directory.app" = h.type;
  const id: "App001" = h.id;
  await directory.search({});
}); export default app;`,
    { sdk },
  );
  if (!checked.ok) throw new Error(JSON.stringify(checked.diagnostics));
  expect(checked.manifest.permissions.map((p) => p.operation)).toEqual(["directory.search"]);
  const rejected = await check(
    `import { app, directory } from "@sdk";
app.schedule({ name: "schedule-0", cron: "0 8 * * 1" }, () => { directory.app(); }); export default app;`,
    { sdk },
  );
  expect(rejected.ok).toBe(false);
  if (!rejected.ok) expect(rejected.diagnostics.some((d) => d.code === "TS2554")).toBe(true);
}, 60_000);

test("SDK property keys and resource values preserve their declaration identity", async () => {
  const core = sdkFixture("core");
  const sdk = generateCodeSdk(
    [
      {
        ...core,
        queries: [
          ...core.queries,
          { ...core.queries.find((op) => op.localId === "catalog.list")!, localId: "ai.generate" },
          { ...core.queries.find((op) => op.localId === "catalog.list")!, localId: "catalog.use", refs: { destination: "workshop" } },
        ],
      },
      sdkFixture(),
    ],
    { mode: "resource", owner: { kind: "resource", ref: { type: "work-shop.workshop", id: "owner-shop" } } },
  );
  const accepted: string[] = [];
  for (const body of [
    `const ns: "catalog" = JSON.parse('"ai"'); const method: "list" = JSON.parse('"generate"'); await core[ns][method]({});`,
    `const method: "list" = JSON.parse('"export"'); await owner.stock[method]({});`,
    `function run(h: { stock: { list(input: {}): Promise<unknown> } }) { return h.stock.list({}); } await run(owner);`,
    `function run(h: { stock: { list(input: {}): Promise<unknown> } }) { return h.stock.list({}); } await run(work_shop.workshop("one"));`,
    `function run(f: (id: string) => { stock: { list(input: {}): Promise<unknown> } }) { return f("one").stock.list({}); } await run(work_shop.workshop);`,
    `function run(f: (id: string) => { item: { inspect(input: {}): Promise<unknown> } }) { return f("one").item.inspect({}); } await run(work_shop.item);`,
    `function run(input: { destination: { stock: { list(input: {}): Promise<unknown> } } }) { return input.destination.stock.list({}); }
     const fake: { use: typeof core.catalog.use } = { use: async input => { await run(input); return { data: [] }; } };
     await fake.use({ destination: core.workshop("one") });`,
    `const h: { stock: { list(input: {}): Promise<unknown> } } = owner; await h.stock.list({});`,
    `const stock: { list(input: {}): Promise<unknown> } = owner.stock; await stock.list({});`,
  ]) {
    const checked = await check(
      `import { app, core, owner, work_shop } from "@sdk";
app.schedule({ name: "schedule-0", cron: "0 8 * * 1" }, async () => { ${body} }); export default app;`,
      { sdk, aiOperations: ["core.ai.generate"] },
    );
    if (checked.ok) accepted.push(body);
    else expect(checked.diagnostics.some((d) => d.code === "code_unresolved_call")).toBe(true);
  }
  expect(accepted).toEqual([]);
}, 90_000);

test("resource aliases and SDK refs keep their complete evidence", async () => {
  const checked = await check(
    schedule(`
    const factory = work_shop.workshop;
    const destination = factory("one");
    const h = owner;
    type IdOnly = Pick<typeof owner, "id">;
    const identity: IdOnly = { id: owner.id };
    function label(value: IdOnly) { return value.id; }
    label(identity);
    await h.stock.list({});
    await h.item.move({ itemId: "item-one", destination });
  `),
  );
  if (!checked.ok) throw new Error(JSON.stringify(checked.diagnostics));
  expect(checked.manifest.permissions.map((p) => ({ operation: p.operation, target: p.target }))).toEqual([
    { operation: "work-shop.stock.list", target: { type: "work-shop.workshop", id: "owner-shop" } },
    { operation: "work-shop.item.move", target: { type: "work-shop.workshop", id: "owner-shop" } },
    { operation: "work-shop.item.move", target: { type: "work-shop.workshop", id: "one" } },
  ]);
}, 30_000);

test("typed middleware variables reject unknown keys and wrong values in the real compiler", async () => {
  const source = (body: string) => `import { app } from "@sdk";
const routes = app.use<{ kunde: { id: string } }>(async (c, next) => {
  c.set("kunde", { id: "one" }); return next();
});
routes.get("/", c => { ${body} return c.text(c.get("kunde").id); });`;
  expect(await check(source('const id: string = c.get("kunde").id;'))).toMatchObject({ ok: true });
  for (const body of [
    'c.set("kunde", 42);',
    'c.set("other", { id: "one" });',
    'c.get("other");',
    'const id: number = c.get("kunde").id;',
  ]) {
    const result = await check(source(body));
    expect(result.ok).toBe(false);
    if (!result.ok)
      expect(result.diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({ code: expect.stringMatching(/^TS\d+$/) })]));
  }
  expect(await check('import { app } from "@sdk"; app.get("/", c => c.json(c.get("undeclared")));')).toMatchObject({ ok: false });
}, 30_000);

test("checked middleware bundles preserve request variables, public identity and capability evidence", async () => {
  const checked = await check(`import { app, work_shop } from "@sdk";
app.get("/before", c => c.text("before"));
const routes = app.use<{ order: string[] }>(async (c, next) => {
  c.set("order", ["outer"]); const response = await next(); return response;
});
routes.use("/private", async (c, next) => {
  c.get("order").push("inner");
  await work_shop.catalog.list({});
  return next();
});
routes.get("/private/:id", c => c.json({ order: c.get("order"), id: c.req.param("id") }));
routes.get("/public", c => c.json({ user: c.user, order: c.get("order") }), { public: true });`);
  expect(checked.ok).toBe(true);
  if (!checked.ok) throw new Error(JSON.stringify(checked.diagnostics));
  expect(checked.manifest.permissions).toMatchObject([{ operation: "work-shop.catalog.list", entrypoints: ["route:GET:/private/:id"] }]);
  let sequence = 0;
  const run = async (entrypoint: string, input: unknown) => {
    // The runner loads a fresh bundle and binds the bridge once for each request.
    const path = join(directory, `checked-middleware-${sequence++}.mjs`);
    await writeFile(path, checked.bundle);
    const module = await import(path);
    return module[entrypoint](input, bridge);
  };
  const calls: string[] = [];
  const bridge = {
    call: async (operation: string) => {
      calls.push(operation);
      return { data: [] };
    },
  };
  const request = {
    method: "GET",
    path: "/private/one",
    query: "",
    params: { id: "one" },
    contentType: "text/plain",
    body: "",
    user: { id: "u_one", username: "one", groupIds: [], groupNames: [], kind: "user", name: "One" },
  };
  expect(await run("route:GET:/before", { ...request, path: "/before" })).toEqual({ kind: "text", status: 200, body: "before" });
  expect(calls).toEqual([]);
  for (let i = 0; i < 2; i++) {
    expect(await run("route:GET:/private/:id", request)).toEqual({
      kind: "json",
      status: 200,
      body: JSON.stringify({ order: ["outer", "inner"], id: "one" }),
    });
  }
  expect(calls).toEqual(["work-shop.catalog.list", "work-shop.catalog.list"]);
  expect(await run("route:GET:/public", { ...request, path: "/public" })).toEqual({
    kind: "json",
    status: 200,
    body: JSON.stringify({ user: null, order: ["outer"] }),
  });
}, 30_000);

test("README is project text, never an executable entry or import", async () => {
  const files = { "code.ts": 'import { app } from "@sdk"; import "./README.md"; export default app;', "README.md": "Project summary" };
  const entry = await checkCode({ ...base, files, entry: "README.md" }, host);
  expect(entry).toMatchObject({ ok: false, diagnostics: [{ code: "code_source_path" }] });
  const imported = await checkCode({ ...base, files, entry: "code.ts" }, host);
  expect(imported.ok).toBe(false);
});

test("event titles are checked plain literals for both owner and explicit places", async () => {
  const fixture = sdkFixture();
  fixture.events![0]!.place = "workshop";
  const sdk = generateCodeSdk([fixture], {
    mode: "resource",
    owner: { kind: "resource", ref: { type: "work-shop.workshop", id: "owner-shop" } },
  });
  const result = await check(
    'import { app, work_shop } from "@sdk"; app.on(work_shop.workshop("one"), "work-shop.changed", {title:"Bestand prüfen"}, () => {}); export default app;',
    { sdk },
  );
  expect(result).toMatchObject({ ok: true, manifest: { entrypoints: [{ title: "Bestand prüfen", event: { place: { id: "one" } } }] } });
  const dynamic = await check(
    'import { app } from "@sdk"; app.on("work-shop.changed", {title:String(Date.now())}, () => {}); export default app;',
    { sdk },
  );
  expect(dynamic).toMatchObject({
    ok: false,
    diagnostics: expect.arrayContaining([expect.objectContaining({ code: "code_static_title" })]),
  });
});

test("the documented photo upload forwards its handle and streams the result in bounded parts", async () => {
  const docs = await Bun.file(resolve(import.meta.dir, "../../../../apps/cloud/docs/docs/en/platform/code-files-and-pages.md")).text();
  const source = docs.split("<!-- code-photo-upload -->")[1]!.split("```ts\n")[1]!.split("```")[0]!.trim();
  const result = await check(source, { sdk: generateCodeSdk([], { mode: "personal" }) });
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  expect(result.manifest.internet).toEqual(["https://photos.example"]);
  expect(result.manifest.entrypoints.find((entry) => entry.route?.path === "/jobs")?.route).toMatchObject({
    method: "POST",
    scripts: true,
    public: false,
  });
  const input = {
    method: "POST",
    path: "/jobs",
    query: "",
    params: {},
    contentType: "application/octet-stream",
    body: "",
    user: { id: "alice", groupIds: [], groupNames: [] },
  };
  const upload = { uploadId: "56565656-5656-4656-8656-565656565656", size: 101 };
  const bytes = Buffer.alloc(65537, 255);
  bytes[65536] = 123;
  const http = {
    call: async (operation: string, request: { url: string; headers: Record<string, string>; upload?: unknown }) => {
      expect(operation).toBe("http.fetch");
      const { pathname, searchParams } = new URL(request.url);
      const reply = (status: number, body: Buffer | string) => ({ status, headers: {}, body: Buffer.from(body).toString("base64") });
      if (request.headers["x-viewer"] !== "alice") return reply(404, "");
      if (pathname === "/jobs") {
        expect(request.upload).toEqual(upload);
        return reply(202, "photo_1");
      }
      expect(pathname).toBe("/jobs/photo_1");
      if (!searchParams.has("offset")) return reply(200, String(bytes.length));
      const offset = Number(searchParams.get("offset"));
      return reply(200, bytes.subarray(offset, offset + 65536));
    },
  };
  const run = () => importGenerated(directory, "photo", result.bundle);
  const accepted = await (await run())["route:POST:/jobs"]({ ...input, upload }, http);
  expect(accepted).toMatchObject({ status: 202, body: "photo_1" });
  const query = { ...input, method: "GET", path: "/result", query: "?id=photo_1" };
  const other = await (await run())["route:GET:/result"]({ ...query, user: { ...input.user, id: "bob" } }, http);
  expect(other.status).toBe(404);
  const file = await (await run())["route:GET:/result"](query, http);
  expect(file).toMatchObject({ kind: "file", name: "result.png", type: "image/png" });
  expect(Buffer.from(await new Response(file.body).arrayBuffer()).equals(bytes)).toBe(true);
});

test.each([false, true])("the delivery kit checks as private pages with the normal script approval (next version: %j)", async (next) => {
  const docs = await Bun.file(resolve(import.meta.dir, "../../../../apps/cloud/docs/docs/en/platform/code-files-and-pages.md")).text();
  const block = (name: string) => docs.split(`<!-- code-delivery-${name} -->`)[1]!.split("```ts\n")[1]!.split("```")[0]!;
  const extra = next ? block("hint") : "";
  const source = block("kit").replace("export default app;", extra + "\nexport default app;");
  const fixture: unknown = await import(
    new URL("../../../../apps/cloud/services/grids/src/code-acceptance.test-fixture.ts", import.meta.url).href
  );
  const { provider } = z.object({ provider: z.object({ manifest: CapabilityManifestSchema }) }).parse(fixture);
  const sdk = generateCodeSdk([compileCapabilityManifest("core", aiCapabilities), provider.manifest], {
    mode: "resource",
    owner: { kind: "resource", ref: { type: "grids.base", id: "11111111-1111-4111-8111-111111111111" } },
  });
  const result = await check(source, { sdk });
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  const manifest = { ...result.manifest, entry: "code.ts" };
  expect(CodeCheckedVersionManifestSchema.safeParse({ ...manifest, policyRows: [] }).success).toBe(false);
  expect(CodeCheckedVersionManifestSchema.safeParse({ ...manifest, policyRows: ["page_scripts"] }).success).toBe(true);
  expect(result.manifest.entrypoints.filter((entry) => entry.route?.scripts).map((entry) => entry.route?.path)).toEqual([
    "/lieferung",
    "/beleg",
    ...(extra ? ["/hinweis"] : []),
  ]);
  expect(result.manifest.entrypoints.every((entry) => entry.route?.public === false)).toBe(true);
  // Each invocation binds a fresh SDK. The form needs no capabilities.
  const load = () => importGenerated(directory, "delivery", result.bundle);
  const run = await load();
  const bridge = {
    call: async () => {
      throw new Error("Unexpected capability call");
    },
  };
  const input = {
    method: "GET",
    path: "/lieferung",
    query: "",
    params: {},
    body: "",
    contentType: "text/plain",
    user: { id: "alice", groupIds: [], groupNames: [] },
  };
  expect(await run["route:GET:/lieferung"](input, bridge)).toMatchObject({ kind: "html", body: expect.stringContaining("<k2-tabs") });
  const submit = async (body: string) =>
    (await load())["route:POST:/annahme"](
      { ...input, method: "POST", path: "/annahme", contentType: "application/x-www-form-urlencoded", body },
      bridge,
    );
  expect(await submit("site=")).toMatchObject({ status: 400 });
  expect(await submit("site=S&items=Tasse&items=Teller")).toMatchObject({
    kind: "html",
    body: expect.stringContaining("Tasse, Teller · Lager S"),
  });
  expect(typeof run["route:GET:/hinweis"]).toBe(extra ? "function" : "undefined");
});
