import { expect, test } from "bun:test";
import { unwrap } from "../result";
import { einvoice } from "./index";
import { validateInvoiceXml } from "./validate";

// Fictional seller, buyer and amounts. Exercise declared values including a non-unit price basis and an allowance.
const profile = "urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0";
const scheme = "<cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme>";
const tax = `<cbc:ID>S</cbc:ID><cbc:Percent>19</cbc:Percent>${scheme}`;
const party = (name: string, vat: string) => `<cac:Party>
  <cbc:EndpointID schemeID="EM">office@example.invalid</cbc:EndpointID>
  <cac:PartyName><cbc:Name>${name}</cbc:Name></cac:PartyName>
  <cac:PostalAddress><cbc:StreetName>Beispielweg 5</cbc:StreetName><cbc:CityName>Musterstadt</cbc:CityName>
  <cbc:PostalZone>12345</cbc:PostalZone><cac:Country><cbc:IdentificationCode>DE</cbc:IdentificationCode></cac:Country></cac:PostalAddress>
  <cac:PartyTaxScheme><cbc:CompanyID>${vat}</cbc:CompanyID>${scheme}</cac:PartyTaxScheme>
  <cac:PartyLegalEntity><cbc:RegistrationName>${name} GmbH</cbc:RegistrationName>
    <cbc:CompanyID schemeID="0010">1234</cbc:CompanyID></cac:PartyLegalEntity>
  <cac:Contact><cbc:Name>Alex Beispiel</cbc:Name><cbc:ElectronicMail>contact@example.invalid</cbc:ElectronicMail></cac:Contact>
  </cac:Party>`;
const attachment = `<cac:AdditionalDocumentReference><cbc:ID>Kopie</cbc:ID>
  <cac:Attachment><cbc:EmbeddedDocumentBinaryObject filename="kopie.pdf" mimeCode="application/pdf">
  JVBERi0xLjQK
  JSVFT0YK</cbc:EmbeddedDocumentBinaryObject></cac:Attachment></cac:AdditionalDocumentReference>`;
const line = `<cac:InvoiceLine><cbc:ID>1</cbc:ID><cbc:InvoicedQuantity unitCode="C62">4.00</cbc:InvoicedQuantity>
  <cbc:LineExtensionAmount currencyID="EUR">22.00</cbc:LineExtensionAmount>
  <cac:InvoicePeriod><cbc:StartDate>2024-02-15</cbc:StartDate><cbc:EndDate>2024-02-15</cbc:EndDate></cac:InvoicePeriod>
  <cac:OrderLineReference><cbc:LineID>17</cbc:LineID></cac:OrderLineReference>
  <cac:Item><cbc:Description>Blau</cbc:Description><cbc:Name>Karton &amp; Papier</cbc:Name>
    <cac:SellersItemIdentification><cbc:ID>K-10</cbc:ID></cac:SellersItemIdentification>
    <cac:ClassifiedTaxCategory>${tax.replace(">19<", ">19.00<")}</cac:ClassifiedTaxCategory>
  </cac:Item>
  <cac:Price><cbc:PriceAmount currencyID="EUR">11.000000</cbc:PriceAmount><cbc:BaseQuantity unitCode="C62">2</cbc:BaseQuantity></cac:Price>
</cac:InvoiceLine>`;
const xml = `<?xml version="1.0"?>
<ubl:Invoice xmlns:ubl="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"
 xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"
 xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">
 <cbc:CustomizationID>${profile}</cbc:CustomizationID>
 <cbc:ProfileID>urn:process:xrechnung_2.1</cbc:ProfileID>
 <cbc:ID>RE-17</cbc:ID><cbc:IssueDate>2024-02-29</cbc:IssueDate><cbc:DueDate>2024-03-22</cbc:DueDate>
 <cbc:InvoiceTypeCode>380</cbc:InvoiceTypeCode><cbc:TaxPointDate>2024-02-28</cbc:TaxPointDate>
 <cbc:DocumentCurrencyCode>EUR</cbc:DocumentCurrencyCode><cbc:BuyerReference>A-17</cbc:BuyerReference>
 <cac:OrderReference><cbc:ID>B-31</cbc:ID><cbc:SalesOrderID>31</cbc:SalesOrderID></cac:OrderReference>
 ${attachment}
 <cac:AccountingSupplierParty>${party("Papier", "DE000000001")}</cac:AccountingSupplierParty>
 <cac:AccountingCustomerParty>${party("Handel", "DE000000002")}</cac:AccountingCustomerParty>
 <cac:Delivery><cbc:ActualDeliveryDate>2024-02-28</cbc:ActualDeliveryDate></cac:Delivery>
 <cac:PaymentMeans><cbc:PaymentMeansCode>58</cbc:PaymentMeansCode><cbc:PaymentID>Ref-17</cbc:PaymentID>
 <cac:PayeeFinancialAccount><cbc:ID>DE89370400440532013000</cbc:ID></cac:PayeeFinancialAccount></cac:PaymentMeans>
 <cac:PaymentTerms><cbc:Note>Bereits bezahlt</cbc:Note></cac:PaymentTerms>
 <cac:AllowanceCharge><cbc:ChargeIndicator>false</cbc:ChargeIndicator><cbc:AllowanceChargeReason>Nachlass</cbc:AllowanceChargeReason>
  <cbc:Amount currencyID="EUR">2.00</cbc:Amount><cac:TaxCategory>${tax}</cac:TaxCategory></cac:AllowanceCharge>
 <cac:TaxTotal><cbc:TaxAmount currencyID="EUR">3.80</cbc:TaxAmount><cac:TaxSubtotal>
  <cbc:TaxableAmount currencyID="EUR">20.00</cbc:TaxableAmount><cbc:TaxAmount currencyID="EUR">3.80</cbc:TaxAmount>
  <cac:TaxCategory>${tax}</cac:TaxCategory>
 </cac:TaxSubtotal></cac:TaxTotal>
 <cac:LegalMonetaryTotal>
 <cbc:LineExtensionAmount currencyID="EUR">22.00</cbc:LineExtensionAmount>
 <cbc:TaxExclusiveAmount currencyID="EUR">20.00</cbc:TaxExclusiveAmount>
 <cbc:TaxInclusiveAmount currencyID="EUR">23.80</cbc:TaxInclusiveAmount>
 <cbc:AllowanceTotalAmount currencyID="EUR">2.00</cbc:AllowanceTotalAmount>
 <cbc:PrepaidAmount currencyID="EUR">23.80</cbc:PrepaidAmount>
 <cbc:PayableAmount currencyID="EUR">0.00</cbc:PayableAmount>
 </cac:LegalMonetaryTotal>
 ${line}
</ubl:Invoice>`;
const read = (source: string) => einvoice.parseXml(source, { mode: "incoming" });
test("incoming UBL uses the specification identifier, preserves party and line details, prepayment, zero due and the exact PDF", async () => {
  const parsed = unwrap(read(xml));
  if (parsed.format !== "ubl-en16931") throw new Error("expected UBL");
  expect(parsed.profile).toBe(profile);
  expect(parsed.xml).toBe(xml);
  expect(parsed.invoice).toMatchObject({
    typeCode: "380",
    number: "RE-17",
    currency: "EUR",
    invoiceDate: "2024-02-29",
    serviceDate: "2024-02-28",
    buyerReference: "A-17",
    buyerOrderReference: "B-31",
    sellerOrderReference: "31",
    seller: {
      name: "Papier GmbH",
      vatId: "DE000000001",
      legalOrganization: { tradingName: "Papier" },
      address: { line1: "Beispielweg 5", countryCode: "DE" },
    },
    buyer: { name: "Handel GmbH", vatId: "DE000000002", electronicAddress: { schemeId: "EM", value: "office@example.invalid" } },
    payments: [{ typeCode: "58", creditorAccount: { iban: "DE89370400440532013000" } }],
    paymentReference: "Ref-17",
    paymentTerms: { description: "Bereits bezahlt", dueDate: "2024-03-22" },
    adjustments: [{ charge: false, amount: "2.00", tax: { taxCategory: "S", taxRate: "19" } }],
    lines: [
      {
        id: "1",
        name: "Karton & Papier",
        sellerId: "K-10",
        buyerOrderLineId: "17",
        period: { startDate: "2024-02-15", endDate: "2024-02-15" },
        quantity: "4.00",
        unitCode: "C62",
        priceBasis: { quantity: "2" },
        unitPrice: "11.000000",
        netAmount: "22.00",
        taxCategory: "S",
        taxRate: "19.00",
      },
    ],
    totals: {
      netAmount: "22.00",
      taxBasisAmount: "20.00",
      taxAmount: "3.80",
      grossAmount: "23.80",
      allowanceAmount: "2.00",
      prepaidAmount: "23.80",
      dueAmount: "0.00",
      taxGroups: [{ taxPointDate: "2024-02-28", netAmount: "20.00", taxAmount: "3.80", taxCategory: "S", taxRate: "19" }],
    },
  });
  expect(parsed.pdfAttachments).toEqual([{ id: "Kopie", filename: "kopie.pdf", bytes: new TextEncoder().encode("%PDF-1.4\n%%EOF\n") }]);
  expect(parsed.unmapped.map((item) => item.kind === "element" && item.element.name)).toEqual(["ProfileID"]);
  expect(einvoice.parseXml(xml).ok).toBeFalse();
  expect(einvoice.validate(parsed.invoice).ok).toBeFalse();
  const validation = await validateInvoiceXml(xml, { format: "zugferd-2.5-en16931", mode: "incoming" });
  expect(validation.ok).toBeFalse();
  if (!validation.ok) expect(validation.error.issues[0]?.code).toBe("unsupported_format");
});
test("UBL namespace prefixes, optional amounts, multiple PDFs and uninterpreted references", () => {
  const extra = attachment.replace("application/pdf", "text/plain").replace("kopie.pdf", "note.txt");
  const source = xml
    .replace(attachment, attachment + attachment.replace("Kopie", "Anlage") + extra)
    .replace(/<cbc:PrepaidAmount.*?<\/cbc:PrepaidAmount>/, "")
    .replace(">0.00</cbc:PayableAmount>", ">+19.123456</cbc:PayableAmount>")
    .replaceAll("ubl:Invoice", "Invoice")
    .replace("xmlns:ubl=", "xmlns=")
    .replaceAll("cbc:", "b:")
    .replace("xmlns:cbc=", "xmlns:b=");
  const parsed = unwrap(read(source));
  if (parsed.format !== "ubl-en16931") throw new Error("expected UBL");
  expect(parsed.invoice.totals.prepaidAmount).toBeUndefined();
  expect(parsed.invoice.totals.dueAmount).toBe("+19.123456");
  expect(parsed.pdfAttachments.map((p) => p.id)).toEqual(["Kopie", "Anlage"]);
  expect(parsed.unmapped.some((item) => item.kind === "element" && item.element.name === "EmbeddedDocumentBinaryObject")).toBeTrue();
  const bare = unwrap(read(xml.replace(attachment, "")));
  if (bare.format === "ubl-en16931") expect(bare.pdfAttachments).toEqual([]);
});
for (const [name, source] of [
  ["a UBL credit note", xml.replaceAll("ubl:Invoice", "ubl:CreditNote")],
  [
    "a different customization, regardless of ProfileID",
    xml.replace(profile, profile.replace("3.0", "2.1")).replace("urn:process:xrechnung_2.1", profile),
  ],
  ["a wrong aggregate namespace", xml.replace("CommonAggregateComponents-2", "CommonAggregateComponents-3")],
  ["a look-alike basic field", xml.replace("<cbc:ID>RE-17</cbc:ID>", "<ID>RE-17</ID>")],
  ["two invoice numbers", xml.replace("<cbc:ID>RE-17", "<cbc:ID>FAKE</cbc:ID><cbc:ID>RE-17")],
  ["a repeated line ID", xml.replace(line, line + line)],
  ["a mismatched VAT rate", xml.replace(">19.00<", ">7.00<")],
  ["a line with another unit", xml.replace('BaseQuantity unitCode="C62"', 'BaseQuantity unitCode="HUR"')],
  ["a currency mismatch", xml.replace('PayableAmount currencyID="EUR"', 'PayableAmount currencyID="USD"')],
  ["an exponent", xml.replace(">23.80</cbc:PrepaidAmount>", ">238e-1</cbc:PrepaidAmount>")],
  ["an impossible date", xml.replace("2024-02-29", "2023-02-29")],
  ["a missing seller", xml.replace("AccountingSupplierParty", "Supplier").replace("AccountingSupplierParty", "Supplier")],
  ["a DTD", xml.replace("<ubl:Invoice", "<!DOCTYPE Invoice><ubl:Invoice")],
  ["non-base64 attachment bytes", xml.replace("JVBERi0x", "!VBERi0x")],
  ["a non-PDF payload", xml.replace("JVBERi0x", "QUJDREVG")],
] as const)
  test("incoming UBL rejects " + name, () => {
    expect(source).not.toBe(xml);
    const result = read(source);
    expect(result.ok).toBeFalse();
    if (!result.ok) expect(result.error.issues[0]?.path[0]).toBe("xml");
  });
test("the original XML limits cover UBL documents and their embedded attachments", () => {
  for (const limit of [{ maxDepth: 3 }, { maxCharacters: xml.length - 1 }, { maxElements: 1 }]) {
    const result = einvoice.parseXml(xml, { mode: "incoming", ...limit });
    expect(result.ok).toBeFalse();
    if (!result.ok) expect(result.error.issues[0]?.code).toBe("input_limit");
  }
});
