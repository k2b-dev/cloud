# Electronic invoices

Use the [finance peers and errors](finance.md). Import `einvoice` and the model
types from `@k2b/stdlib/finance`.

```text
einvoice.validate: (input: unknown) => FinanceResult<Invoice>
einvoice.calculate: (lines: readonly InvoiceLine[], options?: InvoiceCalculationOptions) => FinanceResult<InvoiceCalculation>
einvoice.serialize: (invoice: Invoice, options: { format: InvoiceFormat }) => FinanceResult<InvoiceXmlFile>
einvoice.parseXml: (xml: string, options: IncomingInvoiceParseOptions) => FinanceResult<ParsedIncomingInvoice>
einvoice.parseXml: (xml: string, options?: InvoiceParseOptions & { mode?: never }) => FinanceResult<ParsedInvoice>
einvoice.parseXml: (xml: string, options: InvoiceParseOptions | IncomingInvoiceParseOptions) => FinanceResult<ParsedInvoice | ParsedIncomingInvoice>
einvoice.parsePdf: (bytes: Uint8Array, options: IncomingInvoicePdfOptions) => Promise<FinanceResult<ParsedIncomingInvoice & { filename: string }>>
einvoice.parsePdf: (bytes: Uint8Array, options?: InvoicePdfOptions & { mode?: never }) => Promise<FinanceResult<ParsedInvoice & { filename: string }>>
einvoice.parsePdf: (bytes: Uint8Array, options: InvoicePdfOptions | IncomingInvoicePdfOptions) => Promise<FinanceResult<(ParsedInvoice | ParsedIncomingInvoice) & { filename: string }>>
```

## Write CII XML

`InvoiceFormat` is `"zugferd-2.5-en16931"`. `serialize` returns an `InvoiceXmlFile`
with format, XML and UTF-8 bytes. `validate` checks the same inputs and declared
amounts. It leaves absent totals absent.

- `Invoice` needs `kind`, `number`, `invoiceDate`, `dueDate`, `currency: "EUR"`,
  `seller`, `buyer`, `buyerReference` and 1–1000 lines with unique IDs.
  `creditNote` and `selfBillingCreditNote` require `precedingInvoice` with
  number and invoice date. It is optional for `invoice` and `selfBilling`.
  Parties need name, `vatId` and address with city, postal code and country code.
  `address.line1` can be absent or empty.
- `InvoiceLine` needs `id`, `name`, positive `quantity`, `unitPrice`, `unitCode`
  (`C62`, `HUR`, `DAY` or `KGM`) and `taxRate`. Use decimal strings with up
  to four fractional digits. Header and line `period` need `startDate` or `endDate`
  or both in chronological order. Use real `YYYY-MM-DD` dates.
- `calculate` rounds each line half up to cents and computes VAT by category and
  rate. `InvoiceCalculation` includes lines and `InvoiceTotals`. Optional
  `InvoiceCalculationOptions.roundingAmount` is a signed fixed-cent adjustment.
  It changes only the amount due. Carry it into the declared totals. Due cannot be
  negative. Validation caps line net, gross and due at `9999999999.99` each.
- `InvoiceTaxCategory` defaults to S with positive rate. Z, E, AE, K, G and O
  use zero. S and Z forbid exemption reasons. For other categories provide
  `taxExemptionReason` or a matching `taxExemptionReasonCode` for each group.
  O is exclusive and uses empty VAT IDs. Without a seller VAT ID supply `seller.id`
  and, except for O, `seller.taxRegistrationId`. K and G require seller VAT ID.
  AE and K require buyer VAT ID. K needs `deliverToCountryCode` and a header
  `serviceDate` or `period`.
- `calculate` allows missing exemption reasons. The complete invoice must supply them on
  lines or declared tax groups before validation or serialization. All supplied reasons
  and codes within one category/rate group must agree. For margin invoices supply the
  full selling price. Calculate internal margin VAT separately.
- `payment` is optional. Its `typeCode` defaults to `"58"`. That code and `"30"`
  require a valid IBAN. Codes `"10"`, `"68"` and `"97"` exclude bank details.

```ts
import { einvoice } from "@k2b/stdlib/finance";

const amounts = einvoice.calculate([{
  id: "1", name: "Service", quantity: "2", unitPrice: "12.50",
  unitCode: "HUR", taxRate: "19",
}], { roundingAmount: "-0.01" });
```

## Read XML or embedded XML in PDF

Default reads return `ParsedInvoice`. Validate the returned invoice to check
arithmetic. For independent incoming CII and UBL invoices use `mode: "incoming"`.
Review `unmapped` and retain the original XML. Keep `IncomingInvoice` separate
from the writer's `Invoice`. Treat attachment names and bytes as untrusted.

Incoming CII accepts EN16931 and the supported XRechnung 3.0 and 2.3 guideline
identifiers. Incoming UBL accepts XRechnung 3.0 Invoice XML only and checks
`CustomizationID` independently of `ProfileID`. Never use an embedded attachment's
filename directly as a filesystem path.

```text
type ParsedInvoice = { format: InvoiceFormat; profile: string; xml: string; invoice: Invoice; filename?: string };
type InvoiceParseOptions = { maxCharacters?: number; maxElements?: number; maxDepth?: number };
type InvoicePdfOptions = InvoiceParseOptions & { maxPdfBytes?: number };
```

```text
type IncomingInvoiceParseOptions = InvoiceParseOptions & { mode: "incoming" };
type IncomingInvoicePdfOptions = InvoicePdfOptions & { mode: "incoming" };
type ParsedIncomingInvoice = {
  profile: string;
  xml: string;
  invoice: IncomingInvoice;
  unmapped: IncomingInvoiceUnmapped[];
} & ({ format: "cii-en16931" } | { format: "ubl-en16931"; pdfAttachments: IncomingInvoicePdf[] });
```

XML limits default to 10485760 UTF-16 code units, 100000 elements and depth 64.
PDF input defaults to 25 MiB. Use positive safe integers. PDF reading requires
exactly one recognized XML attachment (`factur-x.xml`, `zugferd-invoice.xml`
or `xrechnung.xml`, case insensitive). It also returns the attachment filename.

The incoming model uses `IncomingInvoiceParty`, `IncomingInvoiceId`,
`IncomingInvoicePeriod`, `IncomingInvoiceLine`, `IncomingInvoiceTax`,
`IncomingInvoiceAdjustment`, `IncomingInvoicePayment` and `IncomingInvoiceNote`.
`IncomingInvoiceUnmapped` and `IncomingInvoiceXmlElement` preserve extra fields.
Only the UBL result has `pdfAttachments: IncomingInvoicePdf[]`.

Import the CII XSD checker from `@k2b/stdlib/finance/validate`. Incoming mode
still checks CII only. This check excludes Schematron and arithmetic.

```text
validateInvoiceXml: (xml: string, options: { format: InvoiceFormat; mode?: "incoming" } & InvoiceParseOptions) => Promise<FinanceResult<void>>
```
