import { isValidIBAN } from "ibantools";
import { fromBase64Strict } from "../encoding";
import { checkCurrency, checkIncoming, fail, IncomingReader, lineTax, readDate, readVat, taxGroups } from "./einvoice-incoming-reader";
import type {
  IncomingInvoice,
  IncomingInvoiceAdjustment,
  IncomingInvoiceLine,
  IncomingInvoiceParty,
  IncomingInvoicePayment,
  IncomingInvoicePdf,
  IncomingInvoiceTax,
  ParsedIncomingInvoice,
} from "./einvoice-incoming-types";
import { InvoiceReadError, type InvoiceXmlNode as Node, xRechnung30 } from "./einvoice-read";

export const ublInvoiceNamespace = "urn:oasis:names:specification:ubl:schema:xsd:Invoice-2";
const cac = "urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2";
const cbc = "urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2";

// UBL aggregates are in cac. Their values, including the contents of the invoice header, are in cbc.
class UblReader extends IncomingReader {
  override amountNode(node: Node, currency: string) {
    if (this.requiredAttr(node, "currencyID") !== currency) fail(node, "Amount currency differs from invoice currency.");
    return this.decimal(node);
  }
  date(parent: Node, name: string) {
    const node = this.optional(parent, name);
    return node ? readDate(node, this.text(node).trim()) : undefined;
  }
  period(parent: Node) {
    const period = this.optional(parent, "InvoicePeriod", cac);
    if (!period) return;
    const startDate = this.date(period, "StartDate"),
      endDate = this.date(period, "EndDate");
    if (startDate && endDate && startDate > endDate) fail(period, "Invoicing period ends before it starts.");
    return startDate || endDate ? { startDate, endDate } : undefined;
  }
  reference(parent: Node, name: string, field = "ID") {
    const ref = this.optional(parent, name, cac);
    return ref ? this.value(ref, field) : undefined;
  }
  notes(parent: Node) {
    return this.many(parent, "Note").map((node) => ({ content: this.text(node) }));
  }
  address(node: Node) {
    return {
      line1: this.optionalValue(node, "StreetName"),
      line2: this.optionalValue(node, "AdditionalStreetName"),
      line3: this.reference(node, "AddressLine", "Line"),
      city: this.optionalValue(node, "CityName"),
      postalCode: this.optionalValue(node, "PostalZone"),
      subdivision: this.optionalValue(node, "CountrySubentity"),
      countryCode: this.value(this.one(node, "Country", cac), "IdentificationCode"),
    };
  }
  party(node: Node): IncomingInvoiceParty {
    const endpoint = this.optional(node, "EndpointID");
    const address = this.optional(node, "PostalAddress", cac);
    const legal = this.optional(node, "PartyLegalEntity", cac);
    const legalId = legal && this.optional(legal, "CompanyID");
    const registered = legal && this.optionalValue(legal, "RegistrationName");
    const tradingName = this.reference(node, "PartyName", "Name");
    const registrations = new Map<string, string>();
    for (const registration of this.many(node, "PartyTaxScheme", cac)) {
      const scheme = this.value(this.one(registration, "TaxScheme", cac), "ID").trim();
      const key = scheme === "VAT" ? "vatId" : "taxRegistrationId";
      if (registrations.has(key)) fail(registration, "Duplicate tax registration.");
      registrations.set(key, this.value(registration, "CompanyID"));
    }
    return {
      name: registered ?? tradingName,
      legalOrganization: legal || tradingName ? { id: legalId ? this.id(legalId) : undefined, tradingName } : undefined,
      electronicAddress: endpoint ? this.id(endpoint) : undefined,
      ids: this.many(node, "PartyIdentification", cac).map((part) => this.id(this.one(part, "ID"))),
      globalIds: [],
      vatId: registrations.get("vatId"),
      taxRegistrationId: registrations.get("taxRegistrationId"),
      address: address ? this.address(address) : undefined,
      contacts: this.many(node, "Contact", cac).map((part) => ({
        name: this.optionalValue(part, "Name"),
        telephone: this.optionalValue(part, "Telephone"),
        email: this.optionalValue(part, "ElectronicMail"),
      })),
    };
  }
  payment(node: Node): IncomingInvoicePayment {
    const type = this.one(node, "PaymentMeansCode");
    const account = this.optional(node, "PayeeFinancialAccount", cac);
    const id = account && this.value(account, "ID");
    const card = this.optional(node, "CardAccount", cac);
    return {
      typeCode: this.text(type).trim(),
      information: this.attr(type, "name"),
      creditorAccount: account
        ? {
            id,
            iban: id && isValidIBAN(id.replace(/\s+/g, "")) ? id : undefined,
            name: this.optionalValue(account, "Name"),
          }
        : undefined,
      creditorBic: account && this.reference(account, "FinancialInstitutionBranch"),
      card: card ? { id: this.value(card, "PrimaryAccountNumberID"), holderName: this.optionalValue(card, "HolderName") } : undefined,
    };
  }
  tax(node: Node, group = false): IncomingInvoiceTax {
    if (this.value(this.one(node, "TaxScheme", cac), "ID").trim() !== "VAT") fail(node, "Only VAT tax is supported.");
    const rate = this.optional(node, "Percent");
    return readVat(
      node,
      group,
      this.value(node, "ID").trim(),
      rate && this.decimal(rate),
      this.optionalValue(node, "TaxExemptionReason"),
      this.optionalValue(node, "TaxExemptionReasonCode"),
    );
  }
  adjustments(parent: Node, currency: string): IncomingInvoiceAdjustment[] {
    return this.many(parent, "AllowanceCharge", cac).map((node) => {
      const indicator = this.value(node, "ChargeIndicator").trim();
      if (!["true", "false", "1", "0"].includes(indicator)) fail(node, "Invalid charge indicator.");
      const rate = this.optional(node, "MultiplierFactorNumeric");
      const tax = this.optional(node, "TaxCategory", cac);
      return {
        charge: indicator === "true" || indicator === "1",
        amount: this.amount(node, "Amount", currency),
        basisAmount: this.optionalAmount(node, "BaseAmount", currency),
        percent: rate && this.decimal(rate),
        reason: this.optionalValue(node, "AllowanceChargeReason"),
        reasonCode: this.optionalValue(node, "AllowanceChargeReasonCode"),
        tax: tax && this.tax(tax),
      };
    });
  }
  line(node: Node, currency: string, taxes: ReadonlyMap<string, IncomingInvoiceTax>): IncomingInvoiceLine {
    const item = this.one(node, "Item", cac);
    const price = this.one(node, "Price", cac);
    const quantity = this.quantity(this.one(node, "InvoicedQuantity"));
    const priceBasis = this.priceBasis(price, "BaseQuantity");
    if (priceBasis?.unitCode && priceBasis.unitCode !== quantity.unitCode) fail(price, "Price basis unit differs from billed unit.");
    const global = this.optional(item, "StandardItemIdentification", cac);
    return {
      ...lineTax(node, this.tax(this.one(item, "ClassifiedTaxCategory", cac)), taxes),
      ...quantity,
      priceBasis,
      id: this.value(node, "ID"),
      name: this.value(item, "Name"),
      description: this.optionalValue(item, "Description"),
      sellerId: this.reference(item, "SellersItemIdentification"),
      buyerId: this.reference(item, "BuyersItemIdentification"),
      globalId: global ? this.id(this.one(global, "ID")) : undefined,
      unitPrice: this.amount(price, "PriceAmount", currency),
      netAmount: this.amount(node, "LineExtensionAmount", currency),
      notes: this.notes(node),
      period: this.period(node),
      adjustments: this.adjustments(node, currency),
      buyerOrderLineId: this.reference(node, "OrderLineReference", "LineID"),
      accountingReference: this.optionalValue(node, "AccountingCost"),
    };
  }
  pdfAttachments(): IncomingInvoicePdf[] {
    const result: IncomingInvoicePdf[] = [];
    for (const ref of this.many(this.root, "AdditionalDocumentReference", cac)) {
      const part = this.optional(ref, "Attachment", cac);
      if (!part) continue;
      // Preserve other media in unmapped. Never follow references or open the sender's filename.
      if (
        !part.children.some(
          (child) =>
            child.name === "EmbeddedDocumentBinaryObject" && child.attributes.get("|mimeCode")?.trim().toLowerCase() === "application/pdf",
        )
      )
        continue;
      const pdf = this.one(part, "EmbeddedDocumentBinaryObject");
      this.requiredAttr(pdf, "mimeCode");
      const data = this.text(pdf).replace(/[ \t\r\n]/g, "");
      if (/[-_]/.test(data)) fail(pdf, "Expected XML Base64 for PDF attachment.");
      let bytes: Uint8Array;
      try {
        bytes = fromBase64Strict(data);
      } catch {
        fail(pdf, "Invalid Base64 for PDF attachment.");
      }
      if (new TextDecoder().decode(bytes.subarray(0, 5)) !== "%PDF-") fail(pdf, "Invalid PDF attachment header.");
      result.push({ id: this.value(ref, "ID"), filename: this.attr(pdf, "filename"), bytes });
    }
    return result;
  }
}

export function readUblInvoice(root: Node, xml: string): ParsedIncomingInvoice {
  const r = new UblReader(root, cbc);
  // BT-24 identifies the invoice specification. BT-23 (ProfileID) describes the business process.
  const profile = r.value(root, "CustomizationID").trim();
  if (profile !== xRechnung30)
    throw new InvoiceReadError({
      code: "unsupported_format",
      path: ["xml", "CustomizationID"],
      message: "Expected UBL XRechnung 3.0.",
      line: root.line,
      column: root.column,
    });
  const currency = r.value(root, "DocumentCurrencyCode").trim();
  const taxCurrency = r.optionalValue(root, "TaxCurrencyCode")?.trim();
  checkCurrency(root, currency, taxCurrency);
  const sum = r.one(root, "LegalMonetaryTotal", cac);
  const taxTotals = new Map<string, string>();
  const groups: IncomingInvoice["totals"]["taxGroups"] = [];
  const taxPointDate = r.date(root, "TaxPointDate");
  for (const total of r.many(root, "TaxTotal", cac)) {
    const amount = r.one(total, "TaxAmount");
    const code = r.requiredAttr(amount, "currencyID");
    if (code !== currency && code !== taxCurrency) fail(amount, "Unexpected VAT accounting currency.");
    if (taxTotals.has(code)) fail(amount, "Duplicate VAT total currency.");
    taxTotals.set(code, r.decimal(amount));
    for (const node of r.many(total, "TaxSubtotal", cac)) {
      if (code !== currency) fail(node, "Expected VAT breakdown in invoice currency.");
      groups.push({
        ...r.tax(r.one(node, "TaxCategory", cac), true),
        taxAmount: r.amount(node, "TaxAmount", currency),
        netAmount: r.amount(node, "TaxableAmount", currency),
        taxPointDate,
      });
    }
  }
  const taxes = taxGroups(root, groups);
  const seller = r.party(r.one(r.one(root, "AccountingSupplierParty", cac), "Party", cac));
  const buyer = r.party(r.one(r.one(root, "AccountingCustomerParty", cac), "Party", cac));
  const payee = r.optional(root, "PayeeParty", cac);
  const representative = r.optional(root, "TaxRepresentativeParty", cac);
  const delivery = r.optional(root, "Delivery", cac);
  const location = delivery && r.optional(delivery, "DeliveryLocation", cac);
  const address = location && r.optional(location, "Address", cac);
  const party = delivery && r.optional(delivery, "DeliveryParty", cac);
  const order = r.optional(root, "OrderReference", cac);
  const terms = r.optional(root, "PaymentTerms", cac);
  const dueDate = r.date(root, "DueDate");
  const means = r.many(root, "PaymentMeans", cac);
  const invoice: IncomingInvoice = {
    typeCode: r.value(root, "InvoiceTypeCode").trim(),
    number: r.value(root, "ID"),
    invoiceDate: r.date(root, "IssueDate") ?? fail(root, "Missing invoice date."),
    currency,
    taxCurrency,
    seller,
    buyer,
    payee: payee && r.party(payee),
    sellerTaxRepresentative: representative && r.party(representative),
    serviceDate: delivery && r.date(delivery, "ActualDeliveryDate"),
    deliverTo:
      party || address
        ? { ...(party ? r.party(party) : { ids: [], globalIds: [], contacts: [] }), address: address && r.address(address) }
        : undefined,
    period: r.period(root),
    notes: r.notes(root),
    buyerReference: r.optionalValue(root, "BuyerReference"),
    buyerOrderReference: order && r.optionalValue(order, "ID"),
    sellerOrderReference: order && r.optionalValue(order, "SalesOrderID"),
    contractReference: r.reference(root, "ContractDocumentReference"),
    accountingReference: r.optionalValue(root, "AccountingCost"),
    precedingInvoices: r.many(root, "BillingReference", cac).map((ref) => {
      const previous = r.one(ref, "InvoiceDocumentReference", cac);
      return { number: r.value(previous, "ID"), invoiceDate: r.date(previous, "IssueDate") };
    }),
    paymentReference: means.length === 1 ? r.optionalValue(means[0]!, "PaymentID") : undefined,
    payments: means.map((node) => r.payment(node)),
    paymentTerms: terms || dueDate ? { description: terms && r.optionalValue(terms, "Note"), dueDate } : undefined,
    adjustments: r.adjustments(root, currency),
    lines: r.many(root, "InvoiceLine", cac).map((node) => r.line(node, currency, taxes)),
    totals: {
      netAmount: r.amount(sum, "LineExtensionAmount", currency),
      taxBasisAmount: r.amount(sum, "TaxExclusiveAmount", currency),
      grossAmount: r.amount(sum, "TaxInclusiveAmount", currency),
      dueAmount: r.amount(sum, "PayableAmount", currency),
      prepaidAmount: r.optionalAmount(sum, "PrepaidAmount", currency),
      chargeAmount: r.optionalAmount(sum, "ChargeTotalAmount", currency),
      allowanceAmount: r.optionalAmount(sum, "AllowanceTotalAmount", currency),
      roundingAmount: r.optionalAmount(sum, "PayableRoundingAmount", currency),
      taxAmount: taxTotals.get(currency),
      taxAccountingAmount: taxCurrency ? taxTotals.get(taxCurrency) : undefined,
      taxGroups: groups,
    },
  };
  checkIncoming(invoice, taxes, root, root, sum);
  const pdfAttachments = r.pdfAttachments();
  return { format: "ubl-en16931", profile, xml, invoice, pdfAttachments, unmapped: r.unmapped() };
}
