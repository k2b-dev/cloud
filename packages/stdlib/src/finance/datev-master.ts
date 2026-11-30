import type { z } from "zod";
import { ok } from "../result";
import { type FinanceIssue, type FinanceResult, validate } from "./common";
import { type DatevEncoding, decodeDatev, encodeDatev, quoted, readDatevLine, writeDatevHeader } from "./datev-csv";
import { accountLabelColumns, masterDataColumns } from "./datev-master-columns";
import {
  DatevAccountLabelReadSchema,
  type DatevAccountLabelsBatch,
  DatevAccountLabelsBatchSchema,
  type DatevMasterDataBatch,
  DatevMasterDataBatchSchema,
  type DatevMasterDataHeader,
  DatevMasterDataHeaderSchema,
  DatevMasterDataReadRowSchema,
  type DatevMasterDataRow,
  type DatevParsedAccountLabel,
  type DatevParsedHeader,
  DatevParsedHeaderSchema,
  labelAccountIssue,
  masterAccountIssue,
} from "./datev-master-contracts";

export type DatevMasterDataFile = { bytes: Uint8Array; rowCount: number };
export type DatevParseIssue = FinanceIssue & { line: number; field: string };
export type DatevParsedFile<Row> = {
  /** Null when header metadata cannot be trusted; rows are then empty. */
  header: DatevParsedHeader | null;
  /** Valid rows only, in source order. This is the supported field projection, not a lossless CSV archive. */
  rows: Row[];
  issues: DatevParseIssue[];
  /** Windows-1252 also decodes ISO-8859-1's shared repertoire. */
  encoding: DatevEncoding;
};

const masterTextFields = [
  [1, "companyName"],
  [3, "lastName"],
  [4, "firstName"],
  [5, "unspecifiedName"],
  [6, "recipientType"],
  [7, "shortName"],
  [8, "euCountry"],
  [9, "vatId"],
  [15, "street"],
  [17, "postalCode"],
  [18, "city"],
  [19, "country"],
  [32, "email"],
  [44, "iban"],
  [98, "customerNumber"],
  [99, "taxNumber"],
] as const;
const labelTextFields = [
  [1, "label"],
  [2, "languageId"],
  [3, "longLabel"],
] as const;

type Format<Row> = {
  category: string;
  name: string;
  version: string;
  columns: readonly string[];
  mappedColumns: readonly number[];
  headingAliases: Readonly<Record<number, string>>;
  schema: z.ZodType<Row>;
  toCells: (row: Row) => string[];
  fromCells: (cells: string[]) => unknown;
  accountIssue: (row: Row, header: DatevParsedHeader) => string | undefined;
  fieldAt: (column: number) => string;
};

const masterFormat: Format<DatevMasterDataRow> = {
  category: "16",
  name: "Debitoren/Kreditoren",
  version: "5",
  columns: masterDataColumns,
  mappedColumns: [0, ...masterTextFields.map(([index]) => index), 104],
  // The prose table differs from the sample CSV at these supported positions.
  // https://developer.datev.de/de/file-formats/details/datev-format/format-description/debitorskreditors
  headingAliases: {
    1: "Name (Adressatentyp Unternehmen)",
    3: "Name (Adressatentyp natürl. Person)",
    4: "Vorname (Adressatentyp natürl. Person)",
    5: "Name (Adressatentyp keine Angabe)",
    6: "Adressatentyp",
    98: "Kundennummer",
  },
  schema: DatevMasterDataReadRowSchema,
  accountIssue: masterAccountIssue,
  fieldAt: (column) =>
    masterTextFields.find(([index]) => index === column - 1)?.[1] ??
    (column === 1 ? "account" : column === 105 ? "diverseAccount" : (masterDataColumns[column - 1] ?? "row")),
  toCells: (row) => {
    const fields = Array<string>(254).fill("");
    fields[0] = row.account;
    for (const [index, key] of masterTextFields) if (row[key] !== undefined) fields[index] = quoted(row[key]);
    fields[104] = row.diverseAccount === undefined ? "" : row.diverseAccount ? "1" : "0";
    return fields;
  },
  fromCells: (cells) => ({
    account: cells[0],
    accountType: /^[1-6]/.test(cells[0]!) ? "debtor" : "creditor",
    ...Object.fromEntries(masterTextFields.filter(([index]) => cells[index] !== "").map(([index, key]) => [key, cells[index]])),
    ...(cells[104] === "" ? {} : { diverseAccount: cells[104] === "1" ? true : cells[104] === "0" ? false : cells[104] }),
  }),
};

const labelFormat: Format<DatevParsedAccountLabel> = {
  category: "20",
  name: "Kontenbeschriftungen",
  version: "3",
  columns: accountLabelColumns,
  mappedColumns: [0, 1, 2, 3],
  headingAliases: { 1: "Kontenbeschriftung", 2: "Sprach-ID" },
  schema: DatevAccountLabelReadSchema,
  accountIssue: labelAccountIssue,
  fieldAt: (column) => (column === 1 ? "account" : (labelTextFields.find(([index]) => index === column - 1)?.[1] ?? "row")),
  toCells: (row) => [row.account, quoted(row.label), quoted(row.languageId), row.longLabel === undefined ? "" : quoted(row.longLabel)],
  fromCells: (cells) => ({ account: cells[0], label: cells[1], languageId: cells[2], ...(cells[3] === "" ? {} : { longLabel: cells[3] }) }),
};

function serialize<Row>(
  input: { header: DatevMasterDataHeader; rows: Row[] },
  schema: z.ZodType<{ header: DatevMasterDataHeader; rows: Row[] }>,
  format: Format<Row>,
): FinanceResult<DatevMasterDataFile> {
  const checked = validate(schema, input);
  if (!checked.ok) return checked;
  const batch = checked.data;
  return ok({
    bytes: encodeDatev([
      writeDatevHeader(batch.header, format),
      format.columns.join(";"),
      ...batch.rows.map((row) => format.toCells(row).join(";")),
    ]),
    rowCount: batch.rows.length,
  });
}

function isoDate(value: string): string {
  return /^\d{8}$/.test(value) ? `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}` : value;
}

function isoTimestamp(value: string): string {
  return /^\d{17}$/.test(value)
    ? `${isoDate(value.slice(0, 8))}T${value.slice(8, 10)}:${value.slice(10, 12)}:${value.slice(12, 14)}.${value.slice(14)}Z`
    : value;
}

function parse<Row>(bytes: Uint8Array, format: Format<Row>): DatevParsedFile<Row> {
  const decoded = decodeDatev(bytes);
  const invalidLines = new Set(decoded.invalidLines);
  const result: DatevParsedFile<Row> = { header: null, rows: [], issues: [], encoding: decoded.encoding };
  const lines = decoded.text.split(/\r\n|\n|\r/);
  // A terminal record separator does not introduce an empty data row.
  if (lines.at(-1) === "") lines.pop();
  const report = (line: number, field: string, message: string, path: (string | number)[], column?: number) =>
    result.issues.push({ code: "invalid_input", path, line, field, message, ...(column === undefined ? {} : { column }) });

  if (decoded.missingUtf8Bom) {
    report(1, "encoding", "Possible UTF-8 input without its required BOM; confirm the source encoding and convert to UTF-8 with BOM.", [
      "header",
    ]);
    return result;
  }

  const first = readDatevLine(lines[0] ?? "");
  const header = first.cells;
  if (first.errorColumn !== undefined || header.length !== 31)
    report(1, "header", "Expected a valid CSV header with 31 fields.", ["header"], first.errorColumn);
  for (const [index, field, expected] of [
    [0, "marker", ["EXTF", "DTVF"]],
    [1, "version", ["700"]],
    [2, "category", [format.category]],
    [3, "name", [format.name]],
    [4, "formatVersion", [format.version]],
  ] as const) {
    if (!expected.some((value) => value === header[index]))
      report(1, field, `Expected ${expected.map((value) => JSON.stringify(value)).join(" or ")}.`, ["header", field], index + 1);
  }
  const checkedHeader = validate(DatevParsedHeaderSchema, {
    consultantNumber: header[10],
    clientNumber: header[11],
    fiscalYearStart: isoDate(header[12] ?? ""),
    accountLength: /^[4-8]$/.test(header[13] ?? "") ? Number(header[13]) : header[13],
    ...Object.fromEntries(
      [
        ["createdAt", header[5] ? isoTimestamp(header[5]) : undefined],
        ["label", header[16]],
        ["chartOfAccounts", header[26]],
        ["applicationInformation", header[30]],
      ].filter(([, value]) => value !== "" && value !== undefined),
    ),
  });
  if (!checkedHeader.ok) {
    for (const issue of checkedHeader.error.issues)
      result.issues.push({ ...issue, path: ["header", ...issue.path], line: 1, field: String(issue.path[0] ?? "header") });
  }
  if (invalidLines.has(1)) report(1, "encoding", "Invalid UTF-8 sequence.", ["header"]);

  const headings = readDatevLine(lines[1] ?? "");
  if (headings.errorColumn !== undefined || headings.cells.length !== format.columns.length)
    report(2, "columns", `Expected ${format.columns.length} column headings.`, ["columns"], headings.errorColumn);
  // The official sample export and the format table use different heading spellings
  // (Adressattyp/Adressatentyp, SprachId/Sprach-ID, etc.). Category/version own the
  // positional schema. Check supported fields against both official spellings to
  // detect reordered columns without rejecting the real exports.
  else
    for (const index of format.mappedColumns) {
      if (headings.cells[index] !== format.columns[index] && headings.cells[index] !== format.headingAliases[index])
        report(2, format.fieldAt(index + 1), `Expected heading ${format.columns[index]}.`, ["columns", index], index + 1);
    }
  if (invalidLines.has(2)) report(2, "encoding", "Invalid UTF-8 sequence.", ["columns"]);
  if (result.issues.length || !checkedHeader.ok) return result;
  result.header = checkedHeader.data;

  // Header fields 15/16 must be empty for master data, but third-party exports populate them.
  // Ignore these irrelevant dates on read and report one nonfatal diagnostic; writers leave them empty.
  // https://developer.datev.de/de/file-formats/details/datev-format/format-description/header
  if (header[14] || header[15]) {
    const field = header[14] ? "periodStart" : "periodEnd";
    report(1, field, "Header period dates are ignored for master data and account labels.", ["header", field], header[14] ? 15 : 16);
  }

  for (let index = 2; index < lines.length; index++) {
    if (lines[index] === "") continue;
    const line = index + 1;
    const path = ["rows", index - 2];
    if (invalidLines.has(line)) {
      report(line, "encoding", "Invalid UTF-8 sequence.", path);
      continue;
    }
    const parsed = readDatevLine(lines[index]!);
    if (parsed.errorColumn !== undefined) {
      const field = format.fieldAt(parsed.errorColumn);
      report(line, field, "Malformed CSV quoting.", [...path, field], parsed.errorColumn);
      continue;
    }
    if (parsed.cells.length !== format.columns.length) {
      report(line, "row", `Expected ${format.columns.length} fields; got ${parsed.cells.length}.`, path);
      continue;
    }
    const checked = validate(format.schema, format.fromCells(parsed.cells));
    if (!checked.ok) {
      for (const issue of checked.error.issues)
        result.issues.push({ ...issue, path: [...path, ...issue.path], line, field: String(issue.path[0] ?? "row") });
      continue;
    }
    const message = format.accountIssue(checked.data, checkedHeader.data);
    if (message) report(line, "account", message, [...path, "account"], 1);
    else result.rows.push(checked.data);
  }
  return result;
}

/** Category 16/5. Only supported fields are projected; other columns remain empty on write. */
export const masterData = {
  validateHeader: (input: unknown): FinanceResult<DatevMasterDataHeader> => validate(DatevMasterDataHeaderSchema, input),
  validate: (input: unknown): FinanceResult<DatevMasterDataBatch> => validate(DatevMasterDataBatchSchema, input),
  serialize: (input: DatevMasterDataBatch): FinanceResult<DatevMasterDataFile> =>
    serialize(input, DatevMasterDataBatchSchema, masterFormat),
  parse: (bytes: Uint8Array): DatevParsedFile<DatevMasterDataRow> => parse(bytes, masterFormat),
};

/** Category 20/3. Writes German labels; reads German and both DATEV English language IDs. */
export const accountLabels = {
  validateHeader: (input: unknown): FinanceResult<DatevMasterDataHeader> => validate(DatevMasterDataHeaderSchema, input),
  validate: (input: unknown): FinanceResult<DatevAccountLabelsBatch> => validate(DatevAccountLabelsBatchSchema, input),
  serialize: (input: DatevAccountLabelsBatch): FinanceResult<DatevMasterDataFile> =>
    serialize(input, DatevAccountLabelsBatchSchema, labelFormat),
  parse: (bytes: Uint8Array): DatevParsedFile<DatevParsedAccountLabel> => parse(bytes, labelFormat),
};
