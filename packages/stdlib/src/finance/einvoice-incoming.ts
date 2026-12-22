import { ok } from "../result";
import { type FinanceResult, invalid } from "./common";
import type { InvoiceParseOptions } from "./einvoice-contracts";
import { checkCurrency, checkIncoming, fail, IncomingReader, lineTax, readDate, readVat, taxGroups } from "./einvoice-incoming-reader";
import type {
  IncomingInvoice,
  IncomingInvoiceAdjustment,
  IncomingInvoiceLine,
  IncomingInvoiceParty,
  IncomingInvoiceTax,
  ParsedIncomingInvoice,
} from "./einvoice-incoming-types";
import { InvoiceReadError, type InvoiceXmlNode as Node, readInvoiceDocument, requireCii } from "./einvoice-read";
import { readUblInvoice, ublInvoiceNamespace } from "./einvoice-ubl";
import { invoiceNamespaces as ns } from "./einvoice-write";

class CiiReader extends IncomingReader {
  date(parent: Node, name: string, namespace: string = ns.udt, leaf = "DateTimeString"): string | undefined {
    const container = this.optional(parent, name);
    if (!container) return undefined;
    const node = this.one(container, leaf, namespace);
    if (this.requiredAttr(node, "format") !== "102") fail(node, "Expected date format 102.");
    const value = this.text(node).trim();
    const iso = `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6)}`;
    if (!/^\d{8}$/.test(value)) fail(node, "Invalid calendar date.");
    return readDate(node, iso);
  }
  period(parent: Node) {
    const node = this.optional(parent, "BillingSpecifiedPeriod");
    if (!node) return undefined;
    const startDate = this.date(node, "StartDateTime"),
      endDate = this.date(node, "EndDateTime");
    if (!startDate && !endDate) fail(node, "Empty invoicing period.");
    if (startDate && endDate && startDate > endDate) fail(node, "Invoicing period ends before it starts.");
    return { startDate, endDate };
  }
  reference(parent: Node, name: string, field = "IssuerAssignedID") {
    const node = this.optional(parent, name);
    return node ? this.value(node, field) : undefined;
  }
  party(node: Node): IncomingInvoiceParty {
    const address = this.optional(node, "PostalTradeAddress"),
      legal = this.optional(node, "SpecifiedLegalOrganization");
    const legalId = legal ? this.optional(legal, "ID") : undefined;
    const communication = this.optional(node, "URIUniversalCommunication");
    const registrations = new Map<string, string>();
    for (const registration of this.many(node, "SpecifiedTaxRegistration")) {
      const id = this.one(registration, "ID"),
        scheme = this.requiredAttr(id, "schemeID");
      if (scheme !== "VA" && scheme !== "FC") fail(id, "Unsupported tax registration scheme.");
      if (registrations.has(scheme)) fail(id, "Duplicate tax registration scheme.");
      registrations.set(scheme, this.text(id));
    }
    return {
      name: this.optionalValue(node, "Name"),
      ids: this.many(node, "ID").map((id) => this.id(id)),
      globalIds: this.many(node, "GlobalID").map((id) => this.id(id)),
      vatId: registrations.get("VA"),
      taxRegistrationId: registrations.get("FC"),
      legalOrganization: legal
        ? { id: legalId ? this.id(legalId) : undefined, tradingName: this.optionalValue(legal, "TradingBusinessName") }
        : undefined,
      electronicAddress: communication ? this.id(this.one(communication, "URIID")) : undefined,
      address: address
        ? {
            line1: this.optionalValue(address, "LineOne"),
            line2: this.optionalValue(address, "LineTwo"),
            line3: this.optionalValue(address, "LineThree"),
            postalCode: this.optionalValue(address, "PostcodeCode"),
            city: this.optionalValue(address, "CityName"),
            countryCode: this.value(address, "CountryID"),
            subdivision: this.optionalValue(address, "CountrySubDivisionName"),
          }
        : undefined,
      contacts: this.many(node, "DefinedTradeContact").map((contact) => ({
        name: this.optionalValue(contact, "PersonName"),
        department: this.optionalValue(contact, "DepartmentName"),
        telephone: this.reference(contact, "TelephoneUniversalCommunication", "CompleteNumber"),
        email: this.reference(contact, "EmailURIUniversalCommunication", "URIID"),
      })),
    };
  }
  optionalParty(parent: Node, name: string) {
    const node = this.optional(parent, name);
    return node ? this.party(node) : undefined;
  }
  notes(parent: Node) {
    return this.many(parent, "IncludedNote").map((node) => ({
      content: this.value(node, "Content"),
      subjectCode: this.optionalValue(node, "SubjectCode"),
    }));
  }
  tax(node: Node, group = false): IncomingInvoiceTax {
    if (this.value(node, "TypeCode").trim() !== "VAT") fail(node, "Only VAT tax is supported.");
    const taxCategory = this.value(node, "CategoryCode").trim();
    const rate = this.optional(node, "RateApplicablePercent"),
      taxRate = rate ? this.decimal(rate) : undefined;
    return readVat(
      node,
      group,
      taxCategory,
      taxRate,
      this.optionalValue(node, "ExemptionReason"),
      this.optionalValue(node, "ExemptionReasonCode"),
    );
  }
  adjustments(parent: Node, currency: string, name = "SpecifiedTradeAllowanceCharge"): IncomingInvoiceAdjustment[] {
    return this.many(parent, name).map((node) => {
      const indicator = this.text(this.one(this.one(node, "ChargeIndicator"), "Indicator", ns.udt)).trim();
      if (!["true", "false", "1", "0"].includes(indicator)) fail(node, "Invalid charge indicator.");
      const percent = this.optional(node, "CalculationPercent"),
        tax = this.optional(node, "CategoryTradeTax");
      return {
        charge: indicator === "true" || indicator === "1",
        amount: this.amount(node, "ActualAmount", currency),
        basisAmount: this.optionalAmount(node, "BasisAmount", currency),
        percent: percent ? this.decimal(percent) : undefined,
        reason: this.optionalValue(node, "Reason"),
        reasonCode: this.optionalValue(node, "ReasonCode"),
        tax: tax ? this.tax(tax) : undefined,
      };
    });
  }
}

/** Bounded extraction, not XSD/Schematron certification. Never invent missing values or recalculate totals. */
export function parseIncomingInvoiceXml(xml: string, options?: InvoiceParseOptions): FinanceResult<ParsedIncomingInvoice> {
  try {
    const root = readInvoiceDocument(xml, options);
    if (root.namespace === ublInvoiceNamespace && root.name === "Invoice") return ok(readUblInvoice(root, xml));
    requireCii(root, true);
    const r = new CiiReader(root, ns.ram);
    const context = r.one(root, "ExchangedDocumentContext", ns.rsm);
    const profile = r.value(r.one(context, "GuidelineSpecifiedDocumentContextParameter"), "ID").trim();
    const document = r.one(root, "ExchangedDocument", ns.rsm),
      tx = r.one(root, "SupplyChainTradeTransaction", ns.rsm);
    const agreement = r.one(tx, "ApplicableHeaderTradeAgreement"),
      delivery = r.one(tx, "ApplicableHeaderTradeDelivery"),
      settlement = r.one(tx, "ApplicableHeaderTradeSettlement");
    const currency = r.value(settlement, "InvoiceCurrencyCode").trim(),
      taxCurrency = r.optionalValue(settlement, "TaxCurrencyCode")?.trim();
    checkCurrency(settlement, currency, taxCurrency);
    const sum = r.one(settlement, "SpecifiedTradeSettlementHeaderMonetarySummation");
    const taxTotals = new Map<string, string>();
    for (const node of r.many(sum, "TaxTotalAmount")) {
      const code = r.requiredAttr(node, "currencyID");
      if (code !== currency && code !== taxCurrency) fail(node, "Unexpected VAT accounting currency.");
      if (taxTotals.has(code)) fail(node, "Duplicate VAT total currency.");
      taxTotals.set(code, r.decimal(node));
    }
    const groups = r.many(settlement, "ApplicableTradeTax").map((node) => {
      const tax = r.tax(node, true),
        taxAmount = r.amount(node, "CalculatedAmount", currency);
      return {
        ...tax,
        taxAmount,
        netAmount: r.amount(node, "BasisAmount", currency),
        taxPointDate: r.date(node, "TaxPointDate", ns.udt, "DateString"),
        dueDateTypeCode: r.optionalValue(node, "DueDateTypeCode"),
      };
    });
    const taxes = taxGroups(settlement, groups);
    const lines: IncomingInvoiceLine[] = r.many(tx, "IncludedSupplyChainTradeLineItem").map((node) => {
      const lineDocument = r.one(node, "AssociatedDocumentLineDocument"),
        product = r.one(node, "SpecifiedTradeProduct");
      const lineAgreement = r.one(node, "SpecifiedLineTradeAgreement"),
        price = r.one(lineAgreement, "NetPriceProductTradePrice"),
        gross = r.optional(lineAgreement, "GrossPriceProductTradePrice");
      const lineSettlement = r.one(node, "SpecifiedLineTradeSettlement"),
        tax = r.tax(r.one(lineSettlement, "ApplicableTradeTax"));
      const globalId = r.optional(product, "GlobalID");
      const quantity = r.quantity(r.one(r.one(node, "SpecifiedLineTradeDelivery"), "BilledQuantity"));
      const priceBasis = r.priceBasis(price, "BasisQuantity");
      if (priceBasis?.unitCode && priceBasis.unitCode !== quantity.unitCode) fail(price, "Price basis unit differs from billed unit.");
      return {
        ...lineTax(node, tax, taxes),
        id: r.value(lineDocument, "LineID"),
        name: r.value(product, "Name"),
        description: r.optionalValue(product, "Description"),
        sellerId: r.optionalValue(product, "SellerAssignedID"),
        buyerId: r.optionalValue(product, "BuyerAssignedID"),
        globalId: globalId ? r.id(globalId) : undefined,
        ...quantity,
        unitPrice: r.amount(price, "ChargeAmount", currency),
        priceBasis,
        grossPrice: gross
          ? {
              amount: r.amount(gross, "ChargeAmount", currency),
              basis: r.priceBasis(gross, "BasisQuantity"),
              adjustments: r.adjustments(gross, currency, "AppliedTradeAllowanceCharge"),
            }
          : undefined,
        netAmount: r.amount(r.one(lineSettlement, "SpecifiedTradeSettlementLineMonetarySummation"), "LineTotalAmount", currency),
        period: r.period(lineSettlement),
        adjustments: r.adjustments(lineSettlement, currency),
        notes: r.notes(lineDocument),
        buyerOrderLineId: r.reference(lineAgreement, "BuyerOrderReferencedDocument", "LineID"),
        accountingReference: r.reference(lineSettlement, "ReceivableSpecifiedTradeAccountingAccount", "ID"),
      };
    });
    const actualDelivery = r.optional(delivery, "ActualDeliverySupplyChainEvent"),
      terms = r.optional(settlement, "SpecifiedTradePaymentTerms");
    const seller = r.party(r.one(agreement, "SellerTradeParty")),
      buyer = r.party(r.one(agreement, "BuyerTradeParty"));
    const invoiceDate = r.date(document, "IssueDateTime") ?? fail(document, "Missing invoice date.");
    const invoice: IncomingInvoice = {
      typeCode: r.value(document, "TypeCode"),
      number: r.value(document, "ID"),
      invoiceDate,
      currency,
      taxCurrency,
      serviceDate: actualDelivery ? r.date(actualDelivery, "OccurrenceDateTime") : undefined,
      period: r.period(settlement),
      buyerReference: r.optionalValue(agreement, "BuyerReference"),
      paymentReference: r.optionalValue(settlement, "PaymentReference"),
      seller,
      buyer,
      payee: r.optionalParty(settlement, "PayeeTradeParty"),
      sellerTaxRepresentative: r.optionalParty(agreement, "SellerTaxRepresentativeTradeParty"),
      deliverTo: r.optionalParty(delivery, "ShipToTradeParty"),
      notes: r.notes(document),
      payments: r.many(settlement, "SpecifiedTradeSettlementPaymentMeans").map((node) => {
        const account = r.optional(node, "PayeePartyCreditorFinancialAccount"),
          card = r.optional(node, "ApplicableTradeSettlementFinancialCard");
        return {
          typeCode: r.value(node, "TypeCode"),
          information: r.optionalValue(node, "Information"),
          creditorAccount: account
            ? {
                iban: r.optionalValue(account, "IBANID"),
                id: r.optionalValue(account, "ProprietaryID"),
                name: r.optionalValue(account, "AccountName"),
              }
            : undefined,
          creditorBic: r.reference(node, "PayeeSpecifiedCreditorFinancialInstitution", "BICID"),
          debtorIban: r.reference(node, "PayerPartyDebtorFinancialAccount", "IBANID"),
          card: card ? { id: r.value(card, "ID"), holderName: r.optionalValue(card, "CardholderName") } : undefined,
        };
      }),
      paymentTerms: terms
        ? {
            description: r.optionalValue(terms, "Description"),
            dueDate: r.date(terms, "DueDateDateTime"),
            mandateId: r.optionalValue(terms, "DirectDebitMandateID"),
          }
        : undefined,
      buyerOrderReference: r.reference(agreement, "BuyerOrderReferencedDocument"),
      sellerOrderReference: r.reference(agreement, "SellerOrderReferencedDocument"),
      contractReference: r.reference(agreement, "ContractReferencedDocument"),
      precedingInvoices: r
        .many(settlement, "InvoiceReferencedDocument")
        .map((node) => ({ number: r.value(node, "IssuerAssignedID"), invoiceDate: r.date(node, "FormattedIssueDateTime", ns.qdt) })),
      accountingReference: r.reference(settlement, "ReceivableSpecifiedTradeAccountingAccount", "ID"),
      adjustments: r.adjustments(settlement, currency),
      lines,
      totals: {
        netAmount: r.amount(sum, "LineTotalAmount", currency),
        taxBasisAmount: r.amount(sum, "TaxBasisTotalAmount", currency),
        taxAmount: taxTotals.get(currency),
        taxAccountingAmount: taxCurrency ? taxTotals.get(taxCurrency) : undefined,
        grossAmount: r.amount(sum, "GrandTotalAmount", currency),
        dueAmount: r.amount(sum, "DuePayableAmount", currency),
        chargeAmount: r.optionalAmount(sum, "ChargeTotalAmount", currency),
        allowanceAmount: r.optionalAmount(sum, "AllowanceTotalAmount", currency),
        prepaidAmount: r.optionalAmount(sum, "TotalPrepaidAmount", currency),
        roundingAmount: r.optionalAmount(sum, "RoundingAmount", currency),
        taxGroups: groups,
      },
    };
    checkIncoming(invoice, taxes, settlement, agreement, sum);
    return ok({ format: "cii-en16931", profile, xml, invoice, unmapped: r.unmapped() });
  } catch (error) {
    if (error instanceof InvoiceReadError) return invalid([error.issue]);
    throw error;
  }
}
