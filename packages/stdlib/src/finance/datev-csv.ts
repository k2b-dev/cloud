import { DatevHeaderSchema, datevTimestamp } from "./datev-contracts";

export const quoted = (value: string) => `"${value.replaceAll('"', '""')}"`;
const compactDate = (value: string) => value.replaceAll("-", "");

type HeaderInput = {
  consultantNumber: string;
  clientNumber: string;
  fiscalYearStart: string;
  accountLength: number;
  createdAt: string;
  label?: string;
  chartOfAccounts?: string;
  applicationInformation?: string;
};

/** One 31-field header for booking and master data; no current time or inferred metadata. */
export function writeDatevHeader(
  input: HeaderInput,
  format: { category: string; name: string; version: string },
  booking?: { periodStart: string; periodEnd: string; finalize: boolean },
): string {
  return [
    quoted("EXTF"),
    "700",
    format.category,
    quoted(format.name),
    format.version,
    input.createdAt.replace(/[-:TZ.]/g, ""),
    "",
    quoted("RE"),
    quoted(""),
    quoted(""),
    input.consultantNumber,
    input.clientNumber,
    compactDate(input.fiscalYearStart),
    String(input.accountLength),
    booking ? compactDate(booking.periodStart) : "",
    booking ? compactDate(booking.periodEnd) : "",
    quoted(input.label ?? ""),
    quoted(""),
    booking ? "1" : "",
    booking ? "0" : "",
    booking ? (booking.finalize ? "1" : "0") : "",
    quoted(booking ? "EUR" : ""),
    "",
    quoted(""),
    "",
    "",
    quoted(input.chartOfAccounts ?? ""),
    "",
    "",
    quoted(""),
    quoted(input.applicationInformation ?? ""),
  ].join(";");
}

export function encodeDatev(lines: readonly string[]): Uint8Array {
  return new TextEncoder().encode(`\uFEFF${lines.join("\r\n")}\r\n`);
}

export type DatevEncoding = "utf-8" | "windows-1252";

/** ISO-8859-1 and CP1252 cannot be distinguished reliably; Windows-1252 covers their shared repertoire. */
export function decodeDatev(bytes: Uint8Array): { text: string; encoding: DatevEncoding; invalidLines: number[]; missingUtf8Bom: boolean } {
  // DATEV requires a BOM for Unicode. A BOM-less file uses its default code page.
  // https://developer.datev.de/de/file-formats/details/datev-format/character-set
  const encoding = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? "utf-8" : "windows-1252";
  const invalidLines: number[] = [];
  let missingUtf8Bom = false;
  if (encoding === "windows-1252" && bytes.some((byte) => byte >= 0x80)) {
    // Valid multi-byte UTF-8 without its required BOM is ambiguous legacy input.
    // Report it instead of returning mojibake or silently selecting a different encoding.
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      missingUtf8Bom = true;
    } catch {
      // Ordinary CP1252/ISO-8859-1 bytes are not valid UTF-8.
    }
  }
  if (encoding === "utf-8") {
    const strict = new TextDecoder("utf-8", { fatal: true });
    let start = 0;
    let line = 1;
    for (let end = 0; end <= bytes.length; end++) {
      if (end !== bytes.length && bytes[end] !== 10 && bytes[end] !== 13) continue;
      try {
        strict.decode(bytes.subarray(start, end));
      } catch {
        invalidLines.push(line);
      }
      if (bytes[end] === 13 && bytes[end + 1] === 10) end++;
      start = end + 1;
      line++;
    }
  }
  return { text: new TextDecoder(encoding).decode(bytes), encoding, invalidLines, missingUtf8Bom };
}

/** DATEV forbids embedded line breaks: recover from a broken quote at the next physical line. */
export function readDatevLine(line: string): { cells: string[]; errorColumn?: number } {
  const cells: string[] = [];
  let cell = "";
  let state: "start" | "unquoted" | "quoted" | "closed" = "start";
  for (let i = 0; i < line.length; i++) {
    const char = line[i]!;
    if (state === "quoted") {
      if (char === '"') {
        if (line[i + 1] === '"') {
          cell += '"';
          i++;
        } else state = "closed";
      } else cell += char;
    } else if (char === ";") {
      cells.push(cell);
      cell = "";
      state = "start";
    } else if (char === '"' && state === "start") state = "quoted";
    else if (char === '"' || state === "closed") return { cells, errorColumn: cells.length + 1 };
    else {
      cell += char;
      state = "unquoted";
    }
  }
  if (state === "quoted") return { cells, errorColumn: cells.length + 1 };
  cells.push(cell);
  return { cells };
}

export const datevHeaderFields = {
  consultantNumber: DatevHeaderSchema.shape.consultantNumber,
  clientNumber: DatevHeaderSchema.shape.clientNumber,
  fiscalYearStart: DatevHeaderSchema.shape.fiscalYearStart,
  accountLength: DatevHeaderSchema.shape.accountLength,
  chartOfAccounts: DatevHeaderSchema.shape.chartOfAccounts,
  applicationInformation: DatevHeaderSchema.shape.applicationInformation,
  createdAt: datevTimestamp.optional(),
};
