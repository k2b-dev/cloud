import { describe, expect, test } from "bun:test";
import { unwrap } from "../result";
import { type DatevAccountLabelsBatch, type DatevMasterDataBatch, type DatevMasterDataHeader, datev } from "./index";

const header: DatevMasterDataHeader = {
  consultantNumber: "29098",
  clientNumber: "55003",
  fiscalYearStart: "2026-01-01",
  accountLength: 4,
  createdAt: "2026-11-29T12:34:56.789Z",
  chartOfAccounts: "04",
  label: "Stammdaten",
  applicationInformation: "Example",
};
const master = (): DatevMasterDataBatch => ({
  header,
  rows: [
    {
      account: "10001",
      accountType: "debtor",
      recipientType: "2",
      companyName: 'Büro; "Möbel" €',
      shortName: "Büro",
      euCountry: "DE",
      vatId: "123456789",
      street: "Straße 1",
      postalCode: "01234",
      city: "Köln",
      country: "DE",
      email: "info@example.com",
      iban: "DE89370400440532013000",
      customerNumber: "K-1",
      taxNumber: "123/456/78901",
      diverseAccount: false,
    },
    { account: "70001", accountType: "creditor", recipientType: "1", lastName: "Weiß", firstName: "Jürgen", diverseAccount: true },
    { account: "60000", accountType: "debtor", recipientType: "0", unspecifiedName: "Unbekannt" },
  ],
});
const labels = (): DatevAccountLabelsBatch => ({
  header,
  rows: [
    { account: "4400", label: 'Büro; "Möbel" €', languageId: "de-DE", longLabel: "Aufwendungen für Möbel und Büro" },
    { account: "10001", label: "Weiß", languageId: "de-DE" },
  ],
});
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const bytes = (value: string) => new TextEncoder().encode(`\uFEFF${value}`);
const csv = (input = master()) => text(unwrap(datev.masterData.serialize(input)).bytes).split("\r\n");

// Hand-coded bytes, not a UTF-8 TextEncoder disguised as a code-page fixture.
const umlauts = new Map([
  ["ä", 0xe4],
  ["ö", 0xf6],
  ["ü", 0xfc],
  ["ß", 0xdf],
  ["€", 0x80],
]);
function cp1252(value: string): Uint8Array {
  return Uint8Array.from(
    Array.from(value, (char) => {
      const encoded = umlauts.get(char) ?? char.charCodeAt(0);
      if (encoded > 255) throw new Error(`Test fixture character is not supported: ${char}`);
      return encoded;
    }),
  );
}

describe("DATEV master data 16/5 and account labels 20/3", () => {
  test("ignores populated header period fields with one warning and retains all rows", () => {
    for (const [api, original] of [
      [datev.masterData, csv()],
      [datev.accountLabels, text(unwrap(datev.accountLabels.serialize(labels())).bytes).split("\r\n")],
    ] as const) {
      const expected = api.parse(bytes(original.join("\r\n")));
      for (const [start, end] of [
        ["20260101", "20261231"],
        ["20260101", ""],
        ["", "20261231"],
      ] as const) {
        const lines = [...original];
        const fields = lines[0]!.split(";");
        fields[14] = start;
        fields[15] = end;
        lines[0] = fields.join(";");
        const parsed = api.parse(bytes(lines.join("\r\n")));
        expect(parsed.header).toEqual(expected.header);
        expect(parsed.rows).toEqual(expected.rows);
        expect(parsed.issues).toHaveLength(1);
        expect(parsed.issues[0]).toMatchObject({ line: 1, field: start ? "periodStart" : "periodEnd" });
        expect(parsed.issues[0]!.message).toContain("ignored");
        // A warning must not mask a separate fatal header error.
        fields[2] = "99";
        lines[0] = fields.join(";");
        expect(api.parse(bytes(lines.join("\r\n"))).header).toBeNull();
      }
    }
  });

  test("requires EU country and VAT ID together on write while preserving partial pairs on read", () => {
    for (const missing of ["euCountry", "vatId"] as const) {
      const batch = master();
      delete batch.rows[0]![missing];
      const checked = datev.masterData.validate(batch);
      expect(checked.ok).toBe(false);
      if (!checked.ok) expect(checked.error.issues).toContainEqual(expect.objectContaining({ path: ["rows", 0, missing] }));
      expect(datev.masterData.serialize(batch).ok).toBe(false);
      const lines = csv();
      lines[2] = lines[2]!.replace(
        missing === "euCountry" ? ';"DE";"123456789";' : ';"123456789";',
        missing === "euCountry" ? ';;"123456789";' : ";;",
      );
      const parsed = datev.masterData.parse(bytes(lines.join("\r\n")));
      expect(parsed.rows).toEqual(batch.rows);
      expect(parsed.issues).toEqual([]);
    }
    const batch = master();
    delete batch.rows[0]!.euCountry;
    delete batch.rows[0]!.vatId;
    expect(datev.masterData.serialize(batch).ok).toBe(true);
  });

  test("accepts both DATEV English language IDs on read while writing German only", () => {
    for (const languageId of ["en-GB", "en-EN"] as const) {
      const batch = labels();
      const input = { ...batch, rows: [{ ...batch.rows[0]!, languageId }] };
      expect(datev.accountLabels.validate(input).ok).toBe(false);
      const lines = text(unwrap(datev.accountLabels.serialize(batch)).bytes).split("\r\n");
      lines[2] = lines[2]!.replace('"de-DE"', `"${languageId}"`);
      const parsed = datev.accountLabels.parse(bytes(lines.join("\r\n")));
      expect(parsed.issues).toEqual([]);
      expect(parsed.rows).toEqual([{ ...batch.rows[0]!, languageId }, batch.rows[1]!]);
      const reexport = datev.accountLabels.validate({ header: parsed.header, rows: parsed.rows });
      expect(reexport.ok).toBe(false);
      Reflect.set(batch.rows[0]!, "languageId", languageId);
      expect(datev.accountLabels.serialize(batch).ok).toBe(false);
    }
  });

  test("accepts international postal codes on write and read without dropping the row", () => {
    for (const postalCode of ["SW1A 1AA", "1012 AB", "00-950", "K1A 0B1", "1234567890"]) {
      const batch = master();
      batch.rows[0]!.postalCode = postalCode;
      expect(datev.masterData.validate(batch).ok).toBe(true);
      expect(datev.masterData.serialize(batch).ok).toBe(true);
      const lines = csv();
      lines[2] = lines[2]!.replace('"01234"', `"${postalCode}"`);
      const parsed = datev.masterData.parse(bytes(lines.join("\r\n")));
      expect(parsed.issues).toEqual([]);
      expect(parsed.rows).toHaveLength(batch.rows.length);
      expect(parsed.rows[0]!.postalCode).toBe(postalCode);
    }
  });

  test("preserves DATEV names that do not match the recipient type on read only", () => {
    const batch = master();
    batch.rows[0]!.recipientType = "1";
    expect(datev.masterData.validate(batch).ok).toBe(false);
    expect(datev.masterData.serialize(batch).ok).toBe(false);
    const lines = csv();
    lines[2] = lines[2]!.replace(';"2";', ';"1";');
    const parsed = datev.masterData.parse(bytes(lines.join("\r\n")));
    expect(parsed.rows).toEqual(batch.rows);
    expect(parsed.issues).toEqual([]);
  });

  test("requires a caller timestamp for both writers but accepts absent timestamps on read", () => {
    const { createdAt: _, ...withoutTimestamp } = header;
    for (const api of [datev.masterData, datev.accountLabels]) {
      expect(api.validateHeader(withoutTimestamp).ok).toBe(false);
      expect(api.validate({ header: withoutTimestamp, rows: api === datev.masterData ? master().rows : labels().rows }).ok).toBe(false);
    }
    const masterBatch = { ...master(), header: { ...header } };
    const labelBatch = { ...labels(), header: { ...header } };
    Reflect.deleteProperty(masterBatch.header, "createdAt");
    Reflect.deleteProperty(labelBatch.header, "createdAt");
    expect(datev.masterData.serialize(masterBatch).ok).toBe(false);
    expect(datev.accountLabels.serialize(labelBatch).ok).toBe(false);
    for (const [api, lines] of [
      [datev.masterData, csv()],
      [datev.accountLabels, text(unwrap(datev.accountLabels.serialize(labels())).bytes).split("\r\n")],
    ] as const) {
      const fields = lines[0]!.split(";");
      fields[5] = "";
      lines[0] = fields.join(";");
      const parsed = api.parse(bytes(lines.join("\r\n")));
      expect(parsed.header).not.toBeNull();
      expect(parsed.header?.createdAt).toBeUndefined();
      expect(parsed.issues).toEqual([]);
    }
  });

  test("accepts punctuation in read header labels while keeping the write label rule", () => {
    for (const [api, lines] of [
      [datev.masterData, csv()],
      [datev.accountLabels, text(unwrap(datev.accountLabels.serialize(labels())).bytes).split("\r\n")],
    ] as const) {
      expect(api.validateHeader({ ...header, label: "Export (2024)" }).ok).toBe(false);
      const fields = lines[0]!.split(";");
      fields[16] = '"Export (2024)"';
      lines[0] = fields.join(";");
      const parsed = api.parse(bytes(lines.join("\r\n")));
      expect(parsed.header?.label).toBe("Export (2024)");
      expect(parsed.rows.length).toBeGreaterThan(0);
      expect(parsed.issues).toEqual([]);
      fields[16] = `"${"x".repeat(31)}"`;
      lines[0] = fields.join(";");
      expect(api.parse(bytes(lines.join("\r\n"))).issues).toContainEqual(expect.objectContaining({ line: 1, field: "label" }));
    }
  });

  test("skips completely empty data lines while retaining physical line numbers", () => {
    for (const [api, lines] of [
      [datev.masterData, csv()],
      [datev.accountLabels, text(unwrap(datev.accountLabels.serialize(labels())).bytes).split("\r\n")],
    ] as const) {
      const expected = api.parse(bytes(lines.join("\r\n")));
      const withBlanks = [lines[0], lines[1], "", lines[2], "", ...lines.slice(3), "", ""];
      const parsed = api.parse(bytes(withBlanks.join("\r\n")));
      expect(parsed.rows).toEqual(expected.rows);
      expect(parsed.issues).toEqual([]);
      withBlanks[4] = '10001;"unterminated';
      expect(api.parse(bytes(withBlanks.join("\r\n"))).issues).toContainEqual(expect.objectContaining({ line: 5 }));
      withBlanks[4] = " ";
      expect(api.parse(bytes(withBlanks.join("\r\n"))).issues).toContainEqual(expect.objectContaining({ line: 5, field: "row" }));
    }
  });

  test("reports BOM-less valid multi-byte UTF-8 instead of silently returning mojibake", () => {
    for (const [api, encoded] of [
      [datev.masterData, unwrap(datev.masterData.serialize(master())).bytes],
      [datev.accountLabels, unwrap(datev.accountLabels.serialize(labels())).bytes],
    ] as const) {
      const parsed = api.parse(encoded.subarray(3));
      expect(parsed.issues).toContainEqual(expect.objectContaining({ line: 1, field: "encoding" }));
      expect(parsed.header).toBeNull();
      expect(parsed.rows).toEqual([]);
    }
    const ascii = { header, rows: [{ account: "4400", label: "Office", languageId: "de-DE" as const }] };
    expect(datev.accountLabels.parse(unwrap(datev.accountLabels.serialize(ascii)).bytes.subarray(3)).issues).toEqual([]);
  });

  test("round trips typed rows, quoting, Unicode, flags and deterministic headers", () => {
    const batch = master();
    const file = unwrap(datev.masterData.serialize(batch));
    expect([...file.bytes.slice(0, 3)]).toEqual([239, 187, 191]);
    expect(file.rowCount).toBe(3);
    expect(datev.masterData.parse(file.bytes)).toEqual({ header, rows: batch.rows, issues: [], encoding: "utf-8" });
    expect(unwrap(datev.masterData.serialize(batch)).bytes).toEqual(file.bytes);
    const labelBatch = labels();
    expect(datev.accountLabels.parse(unwrap(datev.accountLabels.serialize(labelBatch)).bytes)).toEqual({
      header,
      rows: labelBatch.rows,
      issues: [],
      encoding: "utf-8",
    });
  });

  test("writes 31 header fields, empty period/booking fields and all 254 positional columns", () => {
    const batch = master();
    batch.rows[0]!.companyName = "Company";
    const [metadata, headings, first, second] = csv(batch);
    expect(metadata).toStartWith('"EXTF";700;16;"Debitoren/Kreditoren";5;20261129123456789;');
    const fields = metadata!.split(";");
    expect(fields).toHaveLength(31);
    expect(fields.slice(14, 16)).toEqual(["", ""]);
    expect(fields.slice(18, 22)).toEqual(["", "", "", '""']);
    expect(fields[26]).toBe('"04"');
    expect(headings!.split(";")).toHaveLength(254);
    const row = first!.split(";");
    expect(row).toHaveLength(254);
    expect(row.slice(0, 10)).toEqual(["10001", '"Company"', "", "", "", "", '"2"', '"Büro"', '"DE"', '"123456789"']);
    expect(row[15]).toBe('"Straße 1"');
    expect(row[17]).toBe('"01234"');
    expect(row[18]).toBe('"Köln"');
    expect(row[19]).toBe('"DE"');
    expect(row[32]).toBe('"info@example.com"');
    expect(row[44]).toBe('"DE89370400440532013000"');
    expect(row[98]).toBe('"K-1"');
    expect(row[99]).toBe('"123/456/78901"');
    expect(row[104]).toBe("0");
    expect(row[253]).toBe("");
    expect(second!.split(";")[104]).toBe("1");
    const labelCsv = text(unwrap(datev.accountLabels.serialize(labels())).bytes).split("\r\n");
    expect(labelCsv[0]).toContain(';20;"Kontenbeschriftungen";3;');
    expect(labelCsv[1]).toBe("Konto;Kontobeschriftung;SprachId;Kontenbeschriftung lang");
    expect(labelCsv[2]).toBe('4400;"Büro; ""Möbel"" €";"de-DE";"Aufwendungen für Möbel und Büro"');
  });

  test("reads the independent, unmodified official DATEV CP1252 sample exports offline", async () => {
    const masterBytes = await Bun.file(
      new URL("../../examples/fixtures/datev-master-data/EXTF_DebKred_Stamm.csv", import.meta.url),
    ).bytes();
    const parsed = datev.masterData.parse(masterBytes);
    expect(parsed.issues).toEqual([]);
    expect(parsed.encoding).toBe("windows-1252");
    expect(parsed.header).toMatchObject({ accountLength: 4, chartOfAccounts: "03", fiscalYearStart: "2024-01-01" });
    expect(parsed.rows).toHaveLength(4);
    expect(parsed.rows[0]).toMatchObject({
      account: "10000",
      accountType: "debtor",
      companyName: "Möbel Testgruber",
      city: "Nürnberg",
      customerNumber: "KDN 12345",
    });
    const labelBytes = await Bun.file(
      new URL("../../examples/fixtures/datev-master-data/EXTF_Sachkontobeschriftungen.csv", import.meta.url),
    ).bytes();
    const parsedLabels = datev.accountLabels.parse(labelBytes);
    expect(parsedLabels.issues).toEqual([]);
    expect(parsedLabels.rows).toHaveLength(52);
    expect(parsedLabels.rows[0]).toEqual({
      account: "691",
      label: "Teilzahlungskredit Citan Kastenwagen",
      languageId: "de-DE",
      longLabel: "Teilzahlungskredit Citan Kastenwagen",
    });
  });

  test("detects real CP1252/Latin-1 bytes and UTF-8 BOM for both formats", () => {
    const masterBatch = { header, rows: [{ account: "10000", accountType: "debtor" as const, companyName: "ä ö ü ß €" }] };
    const labelBatch = { header, rows: [{ account: "4400", label: "ä ö ü ß €", languageId: "de-DE" as const }] };
    for (const batch of [masterBatch, labelBatch]) {
      const api = "companyName" in batch.rows[0]! ? "masterData" : "accountLabels";
      const original =
        api === "masterData" ? unwrap(datev.masterData.serialize(masterBatch)) : unwrap(datev.accountLabels.serialize(labelBatch));
      const encoded = cp1252(text(original.bytes));
      expect([...encoded]).toContain(0x80);
      const parsed = datev[api].parse(encoded);
      expect(parsed.issues).toEqual([]);
      expect(parsed.encoding).toBe("windows-1252");
      expect(parsed.rows).toEqual(batch.rows);
      expect(datev[api].parse(original.bytes).encoding).toBe("utf-8");
      const latin1 = cp1252(text(original.bytes).replace("ä ö ü ß €", "ä ö ü ß"));
      expect(datev[api].parse(latin1).issues).toEqual([]);
      expect(JSON.stringify(datev[api].parse(latin1).rows)).toContain("ä ö ü ß");
    }
  });

  test("checks header marker, category, version, dates, account length and column shape", () => {
    for (const [api, original] of [
      [datev.masterData, csv()],
      [datev.accountLabels, text(unwrap(datev.accountLabels.serialize(labels())).bytes).split("\r\n")],
    ] as const) {
      for (const [index, value, field] of [
        [0, '"OTHER"', "marker"],
        [1, "510", "version"],
        [2, "21", "category"],
        [3, '"Other"', "name"],
        [4, "99", "formatVersion"],
        [13, "3", "accountLength"],
        [13, "04", "accountLength"],
        [12, "20260230", "fiscalYearStart"],
        [5, "20260230123456789", "createdAt"],
      ] as const) {
        const changed = [...original];
        const fields = changed[0]!.split(";");
        fields[index] = value;
        changed[0] = fields.join(";");
        const parsed = api.parse(bytes(changed.join("\r\n")));
        expect(parsed.header).toBeNull();
        expect(parsed.rows).toEqual([]);
        expect(parsed.issues).toContainEqual(expect.objectContaining({ line: 1, field }));
      }
      const dtvf = [...original];
      dtvf[0] = dtvf[0]!.replace('"EXTF"', '"DTVF"');
      expect(api.parse(bytes(dtvf.join("\r\n"))).issues).toEqual([]);
      const truncated = [...original];
      truncated[1] = "Konto";
      expect(api.parse(bytes(truncated.join("\r\n"))).issues).toContainEqual(expect.objectContaining({ line: 2, field: "columns" }));
      expect(api.parse(bytes("")).header).toBeNull();
    }
  });

  test("validates before writing: account range, exact person-account length and header sharing", () => {
    for (const accountLength of [4, 5, 6, 7, 8]) {
      for (const first of [1, 2, 3, 4, 5, 6, 7, 8, 9]) {
        const accountType = first <= 6 ? ("debtor" as const) : ("creditor" as const);
        const account = `${first}${"0".repeat(accountLength)}`;
        const batch = { header: { ...header, accountLength }, rows: [{ account, accountType }] };
        expect(datev.masterData.validate(batch).ok).toBe(true);
        for (const changed of [account.slice(1), `${account}0`])
          expect(datev.masterData.validate({ ...batch, rows: [{ account: changed, accountType }] }).ok).toBe(false);
        expect(datev.masterData.validate({ ...batch, rows: [{ account, accountType: first <= 6 ? "creditor" : "debtor" }] }).ok).toBe(
          false,
        );
      }
    }
    for (const account of ["00000", "01234", "4400", "100000", "A0000"])
      expect(datev.masterData.validate({ header, rows: [{ account, accountType: "debtor" }] }).ok).toBe(false);
    expect(datev.accountLabels.validate({ ...labels(), rows: [{ account: "100000", label: "Test", languageId: "de-DE" }] }).ok).toBe(false);
    for (const api of [datev.masterData, datev.accountLabels]) {
      expect(unwrap(api.validateHeader(header))).toEqual(header);
      expect(api.validateHeader({ ...header, rows: [] }).ok).toBe(false);
      expect(api.validate({ header, rows: [] }).ok).toBe(false);
      expect(api.serialize({ header, rows: [] }).ok).toBe(false);
      expect(api.validateHeader({ ...header, periodStart: "2026-01-01" }).ok).toBe(false);
    }
  });

  test("accepts the official table's aliases but rejects reordered supported columns", () => {
    const masterLines = csv();
    masterLines[1] = masterLines[1]!.replaceAll("Adressattyp", "Adressatentyp").replace("Kunden-/Lief.-Nr.", "Kundennummer");
    expect(datev.masterData.parse(bytes(masterLines.join("\r\n"))).issues).toEqual([]);
    const fields = masterLines[1]!.split(";");
    [fields[32], fields[18]] = [fields[18]!, fields[32]!];
    masterLines[1] = fields.join(";");
    const reordered = datev.masterData.parse(bytes(masterLines.join("\r\n")));
    expect(reordered.header).toBeNull();
    expect(reordered.rows).toEqual([]);
    expect(reordered.issues).toContainEqual(expect.objectContaining({ line: 2, field: "email" }));
    const labelLines = text(unwrap(datev.accountLabels.serialize(labels())).bytes).split("\r\n");
    labelLines[1] = "Konto;Kontenbeschriftung;Sprach-ID;Kontenbeschriftung lang";
    expect(datev.accountLabels.parse(bytes(labelLines.join("\r\n"))).issues).toEqual([]);
    labelLines[1] = "Konto;Kontenbeschriftung lang;Sprach-ID;Kontenbeschriftung";
    expect(datev.accountLabels.parse(bytes(labelLines.join("\r\n"))).issues).toContainEqual(
      expect.objectContaining({ line: 2, field: "label" }),
    );
  });

  test("enforces every supported field length and name/recipient relationship", () => {
    for (const [field, length, extra] of [
      ["companyName", 50, {}],
      ["lastName", 30, { recipientType: "1" }],
      ["firstName", 30, { recipientType: "1" }],
      ["unspecifiedName", 50, { recipientType: "0" }],
      ["shortName", 15, {}],
      ["vatId", 13, { euCountry: "DE" }],
      ["street", 36, {}],
      ["city", 30, {}],
      ["email", 60, {}],
      ["iban", 34, {}],
      ["customerNumber", 15, {}],
      ["taxNumber", 20, {}],
    ] as const) {
      const row = { account: "10000", accountType: "debtor", ...extra };
      expect(datev.masterData.validate({ header, rows: [{ ...row, [field]: "x".repeat(length) }] }).ok).toBe(true);
      for (const check of [datev.masterData.validate, datev.masterData.serialize]) {
        // validate() accepts unknown; the rejected runtime input deliberately exceeds the contract.
        const checked = check({ header, rows: [{ account: "10000", accountType: "debtor", ...extra, [field]: "x".repeat(length + 1) }] });
        expect(checked.ok).toBe(false);
        if (!checked.ok) expect(checked.error.issues[0]!.path).toEqual(["rows", 0, field]);
      }
    }
    for (const [field, length] of [
      ["label", 40],
      ["longLabel", 300],
    ] as const) {
      const row = { ...labels().rows[0]!, [field]: "x".repeat(length) };
      expect(datev.accountLabels.validate({ header, rows: [row] }).ok).toBe(true);
      for (const check of [datev.accountLabels.validate, datev.accountLabels.serialize]) {
        const checked = check({ header, rows: [{ ...row, [field]: "x".repeat(length + 1) }] });
        expect(checked.ok).toBe(false);
        if (!checked.ok) expect(checked.error.issues[0]!.path).toEqual(["rows", 0, field]);
      }
    }
    for (const patch of [
      { lastName: "Wrong" },
      { recipientType: "1" },
      { recipientType: "0" },
      { companyName: "bad\nname" },
      { shortName: "\ud800" },
      { recipientType: "9" },
      { postalCode: "12345678901" },
      { postalCode: "bad\tcode" },
      { euCountry: "XYZ" },
      { country: "de" },
    ])
      expect(datev.masterData.validate({ ...master(), rows: [{ ...master().rows[0]!, ...patch }] }).ok).toBe(false);
  });

  test("reports line and field for bad rows and continues after quotes, controls, width and account errors", () => {
    const original = csv();
    const good = original[2]!;
    const cells = good.replace('"Büro; ""Möbel"" €"', '"Company"').split(";");
    const account = [...cells];
    account[0] = "100000";
    const flag = [...cells];
    flag[104] = "2";
    const longName = [...cells];
    longName[1] = `"${"x".repeat(51)}"`;
    const control = [...cells];
    control[1] = '"bad\tname"';
    const rows = [account.join(";"), flag.join(";"), longName.join(";"), '10001;"unterminated', control.join(";"), "10001;too;short", good];
    const parsed = datev.masterData.parse(bytes([original[0], original[1], ...rows, ""].join("\r\n")));
    expect(parsed.rows).toEqual([master().rows[0]!]);
    expect(parsed.issues.map(({ line, field }) => ({ line, field }))).toEqual([
      { line: 3, field: "account" },
      { line: 4, field: "diverseAccount" },
      { line: 5, field: "companyName" },
      { line: 6, field: "companyName" },
      { line: 7, field: "companyName" },
      { line: 8, field: "row" },
    ]);
    expect(parsed.issues[2]!.path).toEqual(["rows", 2, "companyName"]);
    for (const ending of ["\n", "\r", "\r\n"])
      expect(datev.masterData.parse(bytes([original[0], original[1], good].join(ending))).rows).toEqual([master().rows[0]!]);
  });

  test("account label errors retain the next row, and invalid UTF-8 is isolated to its physical line", () => {
    const lines = text(unwrap(datev.accountLabels.serialize(labels())).bytes).split("\r\n");
    const invalid = '4400;"Label";"fr-FR";""';
    const parsed = datev.accountLabels.parse(bytes([lines[0], lines[1], invalid, lines[3], ""].join("\r\n")));
    expect(parsed.rows).toEqual([labels().rows[1]!]);
    expect(parsed.issues).toContainEqual(expect.objectContaining({ line: 3, field: "languageId", path: ["rows", 0, "languageId"] }));
    const valid = bytes([lines[0], lines[1], '4400;"BAD";"de-DE";', lines[3], ""].join("\r\n"));
    const offset = text(valid).indexOf("BAD") + 3; // Account for the three BOM bytes omitted by TextDecoder.
    valid[offset] = 0xff;
    const recovered = datev.accountLabels.parse(valid);
    expect(recovered.rows).toEqual([labels().rows[1]!]);
    expect(recovered.issues).toContainEqual(expect.objectContaining({ line: 3, field: "encoding" }));
  });
});
