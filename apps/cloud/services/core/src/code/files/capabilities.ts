import { CODE_FILE_LIMITS, CodeChartDescriptionSchema, type CodeFilePieces, csvWriter } from "@k2b/cloud/code";
import {
  CAPABILITY_MAX_REQUEST_BYTES,
  type CapabilityExecutionContext,
  type CapabilityQueryDefinition,
  type CapabilityStream,
} from "@k2b/cloud/contracts";
import { getGotenbergConfig, renderHtmlToPdfWithConfig } from "@k2b/cloud/services";
import { chartRenderOptions, drawChart } from "@k2b/editor/charts";
import { err } from "@k2b/stdlib";
import { datev, sepa } from "@k2b/stdlib/finance";
import { writeOds } from "hucre/ods";
import { z } from "zod";
import { cacheGeneratedFile, claimPieces, readGeneratedFile, reserveGeneratedFile } from "./cache";
import { chartInput, csvInput, datevInput, odsInput, pdfInput, rowsCsvInput, sepaInput, textInput, textPiecesInput } from "./contracts";

const encode = (value: string) => new TextEncoder().encode(value);
export const csvDecimal = (locale: string) =>
  new Intl.NumberFormat(locale).formatToParts(1.5).find((part) => part.type === "decimal")!.value;
export const renderCsv = ({ rows, ...format }: z.infer<typeof csvInput>, locale: string) => {
  const csv = csvWriter({ ...format, columns: [...new Set(rows.flatMap((row) => Object.keys(row)))] }, csvDecimal(locale));
  return encode(`${csv.header}${rows.map(csv.row).join("")}`);
};
const textMediaType = (value: string) => {
  const match = value
    .trim()
    .match(/^(text\/(?:plain|csv|markdown)|application\/(?:xml|json))(?:[ \t]*;[ \t]*charset[ \t]*=[ \t]*(utf-8|"utf-8"))?$/i);
  if (!match?.[1])
    throw {
      code: "CODE_FILE_MEDIA_TYPE",
      message:
        "Use text/plain, text/csv, text/markdown, application/xml or application/json, optionally with charset=utf-8. The file is encoded as UTF-8.",
      status: 415,
    };
  return `${match[1].toLowerCase()}${match[2] ? "; charset=utf-8" : ""}`;
};
/** What the call that ends a file in pieces would refuse, known before its first piece is written. */
export function checkPiecesInput(
  capability: Extract<CodeFilePieces, { op: "open" }>["capability"],
  input: Record<string, unknown>,
): { code: string; status: number; message?: string } | null {
  const text = capability === "core.file.text.from-pieces.v1";
  const parsed = (text ? textPiecesInput.omit({ pieces: true }) : rowsCsvInput.omit({ rows: true })).safeParse(input);
  if (!parsed.success) return { code: "bad_input", status: 400 };
  try {
    if ("mediaType" in parsed.data) textMediaType(String(parsed.data.mediaType));
    return null;
  } catch (error) {
    const refusal = z.object({ code: z.string(), status: z.number(), message: z.string() }).parse(error);
    return { ...refusal, code: refusal.code.toLowerCase() };
  }
}
const generatedFileStore = { reserve: reserveGeneratedFile, put: cacheGeneratedFile, claim: claimPieces, read: readGeneratedFile };
export function createGeneratedFileQueries(store = generatedFileStore) {
  function fileQuery<S extends z.ZodType<{ name: string }>>(
    title: string,
    description: string,
    input: S,
    mediaType: string | ((input: z.output<S>) => string),
    produce: (input: z.output<S>, mediaType: string, context: CapabilityExecutionContext) => Promise<CapabilityStream>,
  ): CapabilityQueryDefinition<S, z.ZodObject<{ generated: z.ZodBoolean }>> {
    return {
      title,
      description,
      input,
      data: z.strictObject({ generated: z.boolean() }),
      openWorld: false,
      stream: { direction: "read", maxBytes: CODE_FILE_LIMITS.fileBytes, read: store.read },
      run: async (raw, context) => {
        // The capability transport applies this same limit; retain it for in-process callers.
        if (Buffer.byteLength(JSON.stringify(raw)) > CAPABILITY_MAX_REQUEST_BYTES)
          return {
            ok: false,
            error: { code: "BAD_INPUT", message: "Generation input exceeds the capability request budget.", status: 400 },
          };
        const parsed = input.safeParse(raw);
        if (!parsed.success) return { ok: false, error: { code: "BAD_INPUT", message: "Invalid file generation input.", status: 400 } };
        const outputType = typeof mediaType === "string" ? mediaType : mediaType(parsed.data);
        return { ok: true, data: { data: { generated: true }, stream: await produce(parsed.data, outputType, context) } };
      },
    };
  }
  const generatedFileQuery = <S extends z.ZodType<{ name: string }>>(
    title: string,
    description: string,
    input: S,
    mediaType: string | ((input: z.output<S>) => string),
    render: (input: z.output<S>, context: CapabilityExecutionContext) => Promise<Uint8Array> | Uint8Array,
  ) =>
    fileQuery(title, description, input, mediaType, async (parsed, outputType, context) => {
      const reservation = await store.reserve(context);
      const bytes = await render(parsed, context);
      return store.put(bytes, parsed.name, outputType, context, reservation);
    });
  return {
    "file.text.from-text.v1": generatedFileQuery(
      "Create text file",
      "Encode valid Unicode text as a temporary UTF-8 file. Returns a read stream; saving or sending is a separate Action.",
      textInput,
      (input) => textMediaType(input.mediaType),
      (input) => encode(input.text),
    ),
    "file.text.from-pieces.v1": fileQuery(
      "Create text file in pieces",
      "For scripts: write text that arrives piece by piece as one temporary UTF-8 file, larger than one call may be. Returns a read stream.",
      textPiecesInput,
      (input) => textMediaType(input.mediaType),
      (input, mediaType, context) => store.claim(input.pieces, input.name, mediaType, context),
    ),
    "file.pdf.render.v1": generatedFileQuery(
      "Create PDF",
      "Render offline HTML as a temporary PDF file. Returns a read stream; saving or sending is a separate Action.",
      pdfInput,
      "application/pdf",
      async (input, context) => {
        const config = await getGotenbergConfig();
        return (
          await renderHtmlToPdfWithConfig(
            { ...input, tagged: input.tagged ?? true },
            { ...config, maxPdfBytes: Math.min(config.maxPdfBytes, CODE_FILE_LIMITS.fileBytes) },
            { signal: context.signal },
          )
        ).pdf;
      },
    ),
    "file.sheet.to-csv.v1": generatedFileQuery(
      "Create CSV",
      "Create a temporary CSV spreadsheet, with escaped cells and locale-aware decimals. Saving is a separate Action.",
      csvInput,
      "text/csv",
      (input, context) => renderCsv(input, context.locale),
    ),
    "file.sheet.rows-to-csv.v1": fileQuery(
      "Create CSV in pieces",
      "For scripts: write rows that arrive one by one as one temporary CSV, in the format of file.sheet.to-csv.v1. Returns a read stream.",
      rowsCsvInput,
      "text/csv",
      (input, mediaType, context) => store.claim(input.rows, input.name, mediaType, context),
    ),
    "file.sheet.to-ods.v1": generatedFileQuery(
      "Create spreadsheet",
      "Create a temporary OpenDocument spreadsheet of plain cells. Saving is a separate Action.",
      odsInput,
      "application/vnd.oasis.opendocument.spreadsheet",
      async (input) => {
        if (new Set(input.sheets.map((sheet) => sheet.name.toLowerCase())).size !== input.sheets.length)
          throw Object.assign(new Error("Spreadsheet names must be unique."), { code: "BAD_INPUT", status: 400 });
        return writeOds({ sheets: input.sheets });
      },
    ),
    "file.finance.datev.v1": generatedFileQuery(
      "Create DATEV file",
      "Validate and serialize a DATEV batch as a temporary CSV. This neither submits accounts nor stores the file.",
      datevInput,
      "text/csv",
      (input) => {
        const result = datev.serialize(input.batch);
        if (!result.ok) throw result.error;
        return result.data.bytes;
      },
    ),
    "file.finance.sepa.v1": generatedFileQuery(
      "Create SEPA file",
      "Validate and serialize a temporary SCT payment XML. This neither submits payments nor stores the file.",
      sepaInput,
      "application/xml",
      (input) => {
        const result = sepa.serialize(input.batch);
        if (!result.ok) throw result.error;
        return result.data.bytes;
      },
    ),
    "file.chart.render.v1": generatedFileQuery(
      "Create chart file",
      "Render a checked chart description as a temporary SVG file. Saving is a separate Action.",
      chartInput,
      "image/svg+xml",
      (input, context) => {
        const chart = CodeChartDescriptionSchema.safeParse(input.chart);
        if (!chart.success) throw err.badInput("Invalid chart description.");
        return encode(drawChart(chartRenderOptions(chart.data, context.locale)));
      },
    ),
  };
}
export const generatedFileQueries = createGeneratedFileQueries();
