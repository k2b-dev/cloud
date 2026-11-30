// DATEV Buchungsstapel 700/13, retrieved 2026-09-11:
// https://developer.datev.de/de/file-format/details/datev-format/getting-started
// Deliberately EUR-only. Unsupported columns stay empty, never inferred.
import { ok } from "../result";
import { type FinanceResult, total, validate } from "./common";
import { type DatevBatch, DatevBatchSchema, type DatevHeader, DatevHeaderSchema } from "./datev-contracts";
import { accountLabels, masterData } from "./datev-master";

export type DatevFile = { bytes: Uint8Array; rowCount: number; debitTotal: string; creditTotal: string };

/** Incremental DATEV CSV formatter. Keep this function self-contained: the Code SDK embeds it without stdlib dependencies.
 * Validates the header once and each posting before formatting, without retaining previous rows. */
export function datevCsv(batch: Omit<DatevBatch, "rows">): { header: string; row: (row: DatevBatch["rows"][number]) => string } {
  const text = (value: unknown, max: number): value is string =>
      typeof value === "string" && value.length <= max && /^[^\p{Cc}\p{Cs}]*$/u.test(value),
    matches = (value: unknown, pattern: RegExp): value is string => typeof value === "string" && pattern.test(value),
    date = (value: unknown): value is string =>
      matches(value, /^20\d{2}-\d{2}-\d{2}$/) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value,
    keys = (value: unknown, allowed: string[]) =>
      value !== null && typeof value === "object" && !Array.isArray(value) && Object.keys(value).every((key) => allowed.includes(key)),
    optional = (value: unknown, check: (value: unknown) => boolean) => value === undefined || check(value),
    account = (value: unknown) => matches(value, /^(?!0+$)\d{1,9}$/),
    costCenter = (value: unknown) => text(value, 36) && /^[\p{L}\p{N}_ ]*$/u.test(value);
  if (
    !keys(batch, [
      "format",
      "currency",
      "applicationInformation",
      "consultantNumber",
      "clientNumber",
      "fiscalYearStart",
      "accountLength",
      "chartOfAccounts",
      "periodStart",
      "periodEnd",
      "label",
      "finalize",
      "createdAt",
    ]) ||
    batch.format !== "datev-700-13" ||
    batch.currency !== "EUR" ||
    !optional(batch.applicationInformation, (value) => text(value, 16)) ||
    !matches(batch.consultantNumber, /^[1-9]\d{3,6}$/) ||
    Number(batch.consultantNumber) < 1001 ||
    !matches(batch.clientNumber, /^[1-9]\d{0,4}$/) ||
    !optional(batch.chartOfAccounts, (value) => matches(value, /^(?:\d{2}|\d{4})$/)) ||
    !date(batch.fiscalYearStart) ||
    !date(batch.periodStart) ||
    !date(batch.periodEnd) ||
    !Number.isInteger(batch.accountLength) ||
    batch.accountLength < 4 ||
    batch.accountLength > 8 ||
    !text(batch.label, 30) ||
    !/^[\p{L}\p{N}_.\-/ ]+$/u.test(batch.label) ||
    typeof batch.finalize !== "boolean" ||
    !matches(batch.createdAt, /^20\d{2}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d\.\d{3}Z$/) ||
    !date(batch.createdAt.slice(0, 10))
  )
    throw Error("Invalid DATEV header.");
  const fiscalEnd = new Date(batch.fiscalYearStart);
  fiscalEnd.setUTCFullYear(fiscalEnd.getUTCFullYear() + 1);
  if (
    batch.periodStart < batch.fiscalYearStart ||
    batch.periodEnd >= fiscalEnd.toISOString().slice(0, 10) ||
    batch.periodStart > batch.periodEnd
  )
    throw Error("Invalid DATEV posting period.");
  const columns = [
      "Umsatz (ohne Soll/Haben-Kz)",
      "Soll/Haben-Kennzeichen",
      "WKZ Umsatz",
      "Kurs",
      "Basis-Umsatz",
      "WKZ Basis-Umsatz",
      "Konto",
      "Gegenkonto (ohne BU-Schlüssel)",
      "BU-Schlüssel",
      "Belegdatum",
      "Belegfeld 1",
      "Belegfeld 2",
      "Skonto",
      "Buchungstext",
      "Postensperre",
      "Diverse Adressnummer",
      "Geschäftspartnerbank",
      "Sachverhalt",
      "Zinssperre",
      "Beleglink",
      ...Array.from({ length: 8 }, (_, i) => [`Beleginfo - Art ${i + 1}`, `Beleginfo - Inhalt ${i + 1}`]).flat(),
      "KOST1 - Kostenstelle",
      "KOST2 - Kostenstelle",
      "Kost-Menge",
      "EU-Land u. UStID (Bestimmung)",
      "EU-Steuersatz (Bestimmung)",
      "Abw. Versteuerungsart",
      "Sachverhalt L+L",
      "Funktionsergänzung L+L",
      "BU 49 Hauptfunktionstyp",
      "BU 49 Hauptfunktionsnummer",
      "BU 49 Funktionsergänzung",
      ...Array.from({ length: 20 }, (_, i) => [`Zusatzinformation - Art ${i + 1}`, `Zusatzinformation- Inhalt ${i + 1}`]).flat(),
      "Stück",
      "Gewicht",
      "Zahlweise",
      "Forderungsart",
      "Veranlagungsjahr",
      "Zugeordnete Fälligkeit",
      "Skontotyp",
      "Auftragsnummer",
      "Buchungstyp",
      "USt-Schlüssel (Anzahlungen)",
      "EU-Land (Anzahlungen)",
      "Sachverhalt L+L (Anzahlungen)",
      "EU-Steuersatz (Anzahlungen)",
      "Erlöskonto (Anzahlungen)",
      "Herkunft-Kz",
      "Buchungs GUID",
      "KOST-Datum",
      "SEPA-Mandatsreferenz",
      "Skontosperre",
      "Gesellschaftername",
      "Beteiligtennummer",
      "Identifikationsnummer",
      "Zeichnernummer",
      "Postensperre bis",
      "Bezeichnung SoBil-Sachverhalt",
      "Kennzeichen SoBil-Buchung",
      "Festschreibung",
      "Leistungsdatum",
      "Datum Zuord. Steuerperiode",
      "Fälligkeit",
      "Generalumkehr (GU)",
      "Steuersatz",
      "Land",
      "Abrechnungsreferenz",
      "BVV-Position",
      "EU-Land u. UStID (Ursprung)",
      "EU-Steuersatz (Ursprung)",
      "Abw. Skontokonto",
    ],
    quoted = (value: string) => `"${value.replaceAll('"', '""')}"`,
    compactDate = (value: string) => value.replaceAll("-", ""),
    datevDate = (value: string) => `${value.slice(8, 10)}${value.slice(5, 7)}`;

  function renderHeader(batch: Omit<DatevBatch, "rows">): string {
    const timestamp = batch.createdAt.replace(/[-:TZ.]/g, "");
    return [
      quoted("EXTF"),
      "700",
      "21",
      quoted("Buchungsstapel"),
      "13",
      timestamp,
      "",
      quoted("RE"),
      quoted(""),
      quoted(""),
      batch.consultantNumber,
      batch.clientNumber,
      compactDate(batch.fiscalYearStart),
      String(batch.accountLength),
      compactDate(batch.periodStart),
      compactDate(batch.periodEnd),
      quoted(batch.label),
      quoted(""),
      "1",
      "0",
      batch.finalize ? "1" : "0",
      quoted("EUR"),
      "",
      quoted(""),
      "",
      "",
      quoted(batch.chartOfAccounts ?? ""),
      "",
      "",
      quoted(""),
      quoted(batch.applicationInformation ?? ""),
    ].join(";");
  }

  function renderRow(row: DatevBatch["rows"][number], finalize: boolean): string {
    const fields: string[] = Array.from({ length: columns.length }, () => "");
    fields[0] = row.amount.replace(".", ",");
    fields[1] = quoted(row.direction);
    fields[2] = quoted("EUR");
    fields[6] = row.account;
    fields[7] = row.counterAccount;
    fields[8] = row.taxKey === undefined ? "" : quoted(row.taxKey);
    fields[9] = datevDate(row.documentDate);
    fields[10] = quoted(row.documentNumber);
    fields[13] = row.text === undefined ? "" : quoted(row.text);
    // DATEV column 20 explicitly specifies BEDI "<GUID>" and doubled inner quotes:
    // https://developer.datev.de/de/file-formats/details/datev-format/format-description/booking-batch
    // Case is preserved to match document@guid; CSV case-insensitivity is not claimed.
    fields[19] = row.documentGuid === undefined ? "" : quoted(`BEDI "${row.documentGuid}"`);
    fields[36] = row.costCenter1 === undefined ? "" : quoted(row.costCenter1);
    fields[37] = row.costCenter2 === undefined ? "" : quoted(row.costCenter2);
    fields[113] = finalize ? "1" : "0";
    return fields.join(";");
  }

  return {
    header: `\uFEFF${renderHeader(batch)}\r\n${columns.join(";")}\r\n`,
    row(row) {
      const r = { ...row };
      if (
        !keys(r, [
          "amount",
          "direction",
          "account",
          "counterAccount",
          "documentDate",
          "documentNumber",
          "documentGuid",
          "text",
          "taxKey",
          "costCenter1",
          "costCenter2",
        ]) ||
        !matches(r.amount, /^(?:0|[1-9]\d{0,9})\.\d{2}$/) ||
        !/[1-9]/.test(r.amount) ||
        !["S", "H"].includes(r.direction) ||
        !account(r.account) ||
        !account(r.counterAccount) ||
        !date(r.documentDate) ||
        !text(r.documentNumber, 36) ||
        !/^[A-Za-z0-9_$&%*+\-/]+$/.test(r.documentNumber) ||
        !optional(r.documentGuid, (value) => matches(value, /^[\da-fA-F]{8}-[\da-fA-F]{4}-[\da-fA-F]{4}-[\da-fA-F]{4}-[\da-fA-F]{12}$/)) ||
        !optional(r.text, (value) => text(value, 60)) ||
        !optional(r.taxKey, (value) => matches(value, /^\d{4}$/)) ||
        !optional(r.costCenter1, costCenter) ||
        !optional(r.costCenter2, costCenter)
      )
        throw Error("Invalid DATEV posting.");
      if (
        r.documentDate < batch.periodStart ||
        r.documentDate > batch.periodEnd ||
        r.account.length > batch.accountLength + 1 ||
        r.counterAccount.length > batch.accountLength + 1
      )
        throw Error("DATEV posting is outside the configured period or account length.");
      return `${renderRow(r, batch.finalize)}\r\n`;
    },
  };
}

/** DATEV 700/13 EUR serialization. No application identities or side effects. */
function serialize(input: DatevBatch): FinanceResult<DatevFile> {
  const checked = validate(DatevBatchSchema, input);
  if (!checked.ok) return checked;
  const { rows, ...batch } = checked.data;
  const writer = datevCsv(batch);
  const lines = rows.map((row) => writer.row(row));
  return ok({
    bytes: new TextEncoder().encode(writer.header + lines.join("")),
    rowCount: rows.length,
    debitTotal: total(rows.filter((row) => row.direction === "S").map((row) => row.amount)),
    creditTotal: total(rows.filter((row) => row.direction === "H").map((row) => row.amount)),
  });
}

export const datev = {
  masterData,
  accountLabels,
  validateHeader: (input: unknown): FinanceResult<DatevHeader> => validate(DatevHeaderSchema, input),
  validate: (input: unknown): FinanceResult<DatevBatch> => validate(DatevBatchSchema, input),
  serialize,
};
