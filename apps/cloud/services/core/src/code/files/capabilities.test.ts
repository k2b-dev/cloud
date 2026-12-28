import { afterEach, beforeEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { compileCapabilityManifest } from "@k2b/cloud/capabilities/testing";
import { CODE_FILE_LIMITS, CodeChartDescriptionSchema, generateCodeSdk } from "@k2b/cloud/code";
import { CAPABILITY_MAX_REQUEST_BYTES, type CapabilityExecutionContext } from "@k2b/cloud/contracts";
import * as pdf from "@k2b/cloud/services";
import { z } from "zod";
import { codePolicyRow } from "../policy-contracts";
import { checkPiecesInput, createGeneratedFileQueries } from "./capabilities";
import { testIdentity } from "./test-identity";

beforeEach(() => setSystemTime(new Date("2026-11-11T10:00:00.000Z")));
afterEach(() => setSystemTime());
const identity = testIdentity("file-owner");
const context: CapabilityExecutionContext = {
  ...identity,
  locale: "de-DE",
  requestId: "generation-one",
  origin: "app",
  signal: new AbortController().signal,
};
function fixture() {
  let saved = new Uint8Array();
  let reservations = 0;
  const queries = createGeneratedFileQueries({
    reserve: async () => {
      reservations++;
      return "reserved";
    },
    put: async (bytes, name, mediaType) => {
      saved = new Uint8Array(bytes);
      return { id: "opaque-file", name, mediaType, size: bytes.byteLength, direction: "read", expiresAt: "2026-11-11T10:10:00Z" };
    },
    claim: async (ticket, name, mediaType) => {
      if (ticket !== "ticket-one") throw Object.assign(new Error("Unknown ticket"), { code: "CODE_FILE_PIECES_CLOSED", status: 409 });
      return { id: "opaque-pieces", name, mediaType, size: 7, direction: "read", expiresAt: "2026-11-11T10:10:00Z" };
    },
    read: async () => new Response(saved),
  });
  return { queries, bytes: () => saved, reservations: () => reservations };
}
test("generated helpers compile as read streams and read-only Code policy", () => {
  const manifest = compileCapabilityManifest("core", { protocolVersion: 2, queries: fixture().queries });
  expect(manifest.actions).toEqual([]);
  for (const query of manifest.queries) {
    expect(query.stream).toEqual({ direction: "read", maxBytes: CODE_FILE_LIMITS.fileBytes });
    expect(codePolicyRow("query")).toBe("read");
  }
  const sdk = generateCodeSdk([manifest], { mode: "personal" });
  for (const name of ["pdf", "sheet", "finance", "chart", "files"]) expect(sdk.declarations).toContain(`export declare const ${name}:`);
});
test.each([
  ...["text/plain", "text/csv", "text/markdown", "application/xml", "application/json"].flatMap((mediaType) => [
    { mediaType, expected: mediaType },
    { mediaType: `${mediaType}; charset=utf-8`, expected: `${mediaType}; charset=utf-8` },
  ]),
  { mediaType: "Text/Plain", expected: "text/plain" },
  { mediaType: "APPLICATION/JSON;CHARSET=UTF-8", expected: "application/json; charset=utf-8" },
  { mediaType: ' application/xml ; charset = "UTF-8" ', expected: "application/xml; charset=utf-8" },
])("text files preserve UTF-8 bytes and the shared stream metadata for %j", async ({ mediaType, expected }) => {
  const f = fixture();
  const text = '\uFEFF<invoice note="Grüße 😀">\r\n100.00</invoice>\n';
  const result = await f.queries["file.text.from-text.v1"].run({ name: "invoice.xml", mediaType, text }, context);
  expect(result).toMatchObject({
    ok: true,
    data: {
      data: { generated: true },
      stream: {
        name: "invoice.xml",
        mediaType: expected,
        size: Buffer.byteLength(text),
        direction: "read",
        expiresAt: "2026-11-11T10:10:00Z",
      },
    },
  });
  expect(f.bytes()).toEqual(new TextEncoder().encode(text));
  expect(f.reservations()).toBe(1);
});
test("a finished file in pieces becomes the same kind of reference, with its name and type checked again", async () => {
  const f = fixture();
  const stream = { size: 7, direction: "read", expiresAt: "2026-11-11T10:10:00Z" };
  expect(
    await f.queries["file.text.from-pieces.v1"].run({ name: "notes.txt", mediaType: "TEXT/plain", pieces: "ticket-one" }, context),
  ).toMatchObject({ ok: true, data: { data: { generated: true }, stream: { ...stream, name: "notes.txt", mediaType: "text/plain" } } });
  expect(await f.queries["file.sheet.rows-to-csv.v1"].run({ name: "rows.csv", rows: "ticket-one" }, context)).toMatchObject({
    ok: true,
    data: { data: { generated: true }, stream: { ...stream, name: "rows.csv", mediaType: "text/csv" } },
  });
  // The budget was spent piece by piece; the reference itself reserves nothing.
  expect(f.reservations()).toBe(0);
  await expect(f.queries["file.sheet.rows-to-csv.v1"].run({ name: "rows.csv", rows: "another" }, context)).rejects.toMatchObject({
    code: "CODE_FILE_PIECES_CLOSED",
  });
});
test.each([
  ["core.file.text.from-pieces.v1", { name: "a.txt", mediaType: "text/plain" }, null],
  ["core.file.text.from-pieces.v1", { name: "a.html", mediaType: "text/html" }, "code_file_media_type"],
  ["core.file.text.from-pieces.v1", { name: "a/b.txt", mediaType: "text/plain" }, "bad_input"],
  ["core.file.text.from-pieces.v1", { mediaType: "text/plain" }, "bad_input"],
  ["core.file.sheet.rows-to-csv.v1", { name: "a.csv", delimiter: ",", bom: false }, null],
  ["core.file.sheet.rows-to-csv.v1", { name: "a.csv", delimiter: "|" }, "bad_input"],
] as const)("%s refuses %j before its first piece", (capability, input, code) => {
  expect(checkPiecesInput(capability, input)?.code ?? null).toBe(code);
});
test("empty text creates an empty file without adding bytes", async () => {
  const f = fixture();
  expect((await f.queries["file.text.from-text.v1"].run({ name: "empty.txt", mediaType: "text/plain", text: "" }, context)).ok).toBe(true);
  expect(f.bytes()).toHaveLength(0);
});
test.each([
  "application/octet-stream",
  "application/pdf",
  "application/vnd.oasis.opendocument.spreadsheet",
  "image/png",
  "image/svg+xml",
  "image/svg+xml; charset=utf-8",
  "text/html",
  "text/html; charset=utf-8",
  "text/xml",
  "text/xml; charset=utf-8",
  "text/javascript",
  "text/css",
  "application/xhtml+xml",
  "application/xml-dtd",
  "text/",
  "text/plain; charset=iso-8859-1",
  "text/plain; charset=utf8",
  "text/plain; charset=utf-8; charset=utf-8",
  "application/json; version=1",
  "application/xml; charset=utf-8; version=1",
])("unsupported text media type %s is refused before reservation", async (mediaType) => {
  const f = fixture();
  await expect(f.queries["file.text.from-text.v1"].run({ name: "output.txt", mediaType, text: "data" }, context)).rejects.toMatchObject({
    code: "CODE_FILE_MEDIA_TYPE",
    status: 415,
  });
  expect(f.reservations()).toBe(0);
});
test.each(["../invoice.xml", "invoice/part.xml", "invoice\\part.xml", ".", "..", "invoice\n.xml", "invoice\u202e.xml"])(
  "text files share the other generators' filename validation for %j",
  async (name) => {
    const f = fixture();
    expect(
      await f.queries["file.text.from-text.v1"].run({ name, mediaType: "application/xml", text: "<invoice/>" }, context),
    ).toMatchObject({
      ok: false,
      error: { code: "BAD_INPUT" },
    });
    expect(f.reservations()).toBe(0);
  },
);
test("text input counts UTF-8 bytes and JSON overhead against the existing request limit", async () => {
  const input = { name: "invoice.xml", mediaType: "application/xml", text: "" };
  const remaining = CAPABILITY_MAX_REQUEST_BYTES - Buffer.byteLength(JSON.stringify(input));
  input.text = "é".repeat(Math.floor(remaining / 2)) + "x".repeat(remaining % 2);
  expect(Buffer.byteLength(JSON.stringify(input))).toBe(CAPABILITY_MAX_REQUEST_BYTES);
  const accepted = fixture();
  expect((await accepted.queries["file.text.from-text.v1"].run(input, context)).ok).toBe(true);
  expect(accepted.bytes().byteLength).toBe(remaining);
  const refused = fixture();
  expect(await refused.queries["file.text.from-text.v1"].run({ ...input, text: `${input.text}x` }, context)).toMatchObject({
    ok: false,
    error: { code: "BAD_INPUT" },
  });
  expect(refused.reservations()).toBe(0);
});
test("CSV uses locale decimals and neutralizes spreadsheet formulas", async () => {
  const f = fixture();
  const result = await f.queries["file.sheet.to-csv.v1"].run(
    {
      name: "report.csv",
      rows: [
        { amount: 12.5, note: " =SUM(A1:A9)" },
        { amount: -4, note: 'a;"b' },
      ],
    },
    context,
  );
  expect(result.ok).toBe(true);
  expect(new TextDecoder().decode(f.bytes())).toBe('amount;note\r\n12,5;\' =SUM(A1:A9)\r\n-4;"a;""b"\r\n');
  expect(f.reservations()).toBe(1);
});
test("ODS output is a real readable workbook of plain cells", async () => {
  const f = fixture();
  expect(
    (
      await f.queries["file.sheet.to-ods.v1"].run(
        {
          name: "report.ods",
          sheets: [
            {
              name: "Report",
              rows: [
                ["Name", "Amount"],
                ["=literal", 12.5],
              ],
            },
          ],
        },
        context,
      )
    ).ok,
  ).toBe(true);
  const { readOds } = await import("hucre/ods");
  const workbook = await readOds(f.bytes().slice().buffer);
  expect(workbook.sheets[0]?.rows).toEqual([
    ["Name", "Amount"],
    ["=literal", 12.5],
  ]);
});
test("DATEV and SEPA use stdlib validation and exact decimal serialization", async () => {
  const f = fixture();
  const datev = {
    name: "postings.csv",
    batch: {
      format: "datev-700-13" as const,
      currency: "EUR" as const,
      consultantNumber: "1001",
      clientNumber: "1",
      fiscalYearStart: "2026-01-01",
      accountLength: 4,
      periodStart: "2026-11-01",
      periodEnd: "2026-11-30",
      label: "November",
      finalize: false,
      createdAt: "2026-11-11T10:00:00.000Z",
      rows: [
        {
          amount: "12.50",
          direction: "S" as const,
          account: "1200",
          counterAccount: "8400",
          documentDate: "2026-11-11",
          documentNumber: "INV-1",
        },
      ],
    },
  };
  expect((await f.queries["file.finance.datev.v1"].run(datev, context)).ok).toBe(true);
  expect(new TextDecoder().decode(f.bytes())).toContain('12,50;"S";"EUR"');
  const sepa = {
    name: "payments.xml",
    batch: {
      format: "sepa-sct-pain.001.001.09-gbic-5" as const,
      currency: "EUR" as const,
      debtorName: "Example",
      debtorIban: "DE89370400440532013000",
      executionDate: "2026-11-12",
      createdAt: "2026-11-11T10:00:00.000Z",
      messageId: "batch-1",
      paymentInformationId: "payment-1",
      rows: [
        {
          endToEndId: "invoice-1",
          amount: "12.50",
          creditorName: "Supplier",
          creditorIban: "DE89370400440532013000",
          remittance: "Invoice 1",
        },
      ],
    },
  };
  expect((await f.queries["file.finance.sepa.v1"].run(sepa, context)).ok).toBe(true);
  expect(new TextDecoder().decode(f.bytes())).toContain('<InstdAmt Ccy="EUR">12.50</InstdAmt>');
  sepa.batch.rows[0]!.amount = "12.500";
  await expect(f.queries["file.finance.sepa.v1"].run(sepa, context)).rejects.toMatchObject({ code: "BAD_INPUT" });
});
test("chart output is SVG drawn from a checked description", async () => {
  const f = fixture();
  const result = await f.queries["file.chart.render.v1"].run(
    { name: "chart.svg", chart: { kind: "bar", title: "Items", data: [{ label: "One", value: 12 }] } },
    context,
  );
  expect(result.ok).toBe(true);
  expect(new TextDecoder().decode(f.bytes())).toContain("<svg");
  await expect(
    f.queries["file.chart.render.v1"].run(
      {
        name: "invalid.svg",
        chart: {
          kind: "waterfall",
          title: "Invalid range",
          start: { label: "Start", value: 1e308 },
          steps: [{ label: "Overflow", value: 1e308 }],
          end: { label: "End" },
        },
      },
      context,
    ),
  ).rejects.toMatchObject({ code: "BAD_INPUT", status: 400 });
});
test("the chart input publishes repeated option groups once and describes exactly the shared chart values", () => {
  const manifest = compileCapabilityManifest("core", { protocolVersion: 2, queries: createGeneratedFileQueries() });
  const input = manifest.queries.find((query) => query.localId === "file.chart.render.v1")!.inputSchema as Record<string, any>;
  const defs: Record<string, Record<string, unknown>> = input.$defs;
  expect(Object.keys(defs)).toContain("CoreChartFormat");
  expect(JSON.stringify(input).length).toBeLessThan(40_000);
  // Expanding every reference gives exactly the earlier inlined transport, descriptions included.
  const expand = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(expand);
    if (!value || typeof value !== "object") return value;
    const { $ref, ...rest } = value as Record<string, unknown>;
    const target = typeof $ref === "string" ? expand(defs[$ref.replace("#/$defs/", "")]) : {};
    return { ...(target as object), ...Object.fromEntries(Object.entries(rest).map(([key, child]) => [key, expand(child)])) };
  };
  const inlined = z.fromJSONSchema(
    z.toJSONSchema(CodeChartDescriptionSchema, {
      io: "input",
      override: ({ jsonSchema }) => {
        if (jsonSchema.type === "object" && jsonSchema.additionalProperties === undefined) jsonSchema.additionalProperties = false;
        for (const [field, schema] of Object.entries(jsonSchema.properties ?? {})) {
          if (typeof schema === "object" && schema && !schema.description) schema.description = `Chart ${field}.`;
        }
      },
    }),
  );
  const { $schema: _schema, ...expected } = z.toJSONSchema(inlined.describe(input.properties.chart.description), { io: "input" });
  expect(expand(input.properties.chart)).toEqual(expected);
});
test("oversized generator input fails before reserving resources", async () => {
  const f = fixture();
  const result = await f.queries["file.pdf.render.v1"].run({ name: "report.pdf", html: "x".repeat(256 * 1024) }, context);
  expect(result).toMatchObject({ ok: false, error: { code: "BAD_INPUT" } });
  expect(f.reservations()).toBe(0);
});
test("PDF uses the existing renderer with tagged output, the file byte ceiling and cancellation", async () => {
  const configuration = {
    url: "http://renderer.test",
    timeoutMs: 1000,
    maxHtmlBytes: 256 * 1024,
    maxPdfBytes: CODE_FILE_LIMITS.totalBytes,
  };
  const config = spyOn(pdf, "getGotenbergConfig").mockResolvedValue(configuration);
  const render = spyOn(pdf, "renderHtmlToPdfWithConfig").mockResolvedValue({
    pdf: new Uint8Array([37, 80, 68, 70]),
    contentType: "application/pdf",
  });
  try {
    const f = fixture();
    expect((await f.queries["file.pdf.render.v1"].run({ name: "report.pdf", html: "<h1>Report</h1>" }, context)).ok).toBe(true);
    expect(render).toHaveBeenCalledWith(
      { name: "report.pdf", html: "<h1>Report</h1>", tagged: true },
      { ...configuration, maxPdfBytes: CODE_FILE_LIMITS.fileBytes },
      { signal: context.signal },
    );
    expect(f.bytes()).toEqual(new Uint8Array([37, 80, 68, 70]));
  } finally {
    config.mockRestore();
    render.mockRestore();
  }
});
