import { isVatExemptionCode, vatExemptionCategory } from "./einvoice-codes";
import type { IncomingInvoice, IncomingInvoiceTax, IncomingInvoiceUnmapped, IncomingInvoiceXmlElement } from "./einvoice-incoming-types";
import { InvoiceReadError, type InvoiceXmlNode as Node } from "./einvoice-read";

export function fail(node: Node, message: string): never {
  throw new InvoiceReadError({ code: "invalid_xml", path: ["xml", node.name], line: node.line, column: node.column, message });
}
// Canonical keys without converting arbitrary precision XML decimals to Number.
const canonical = (value: string): string => {
  const [integer = "", fraction = ""] = value.replace(/^[+-]/, "").split(".");
  const whole = integer.replace(/^0+/, "") || "0",
    part = fraction.replace(/0+$/, "");
  return `${value.startsWith("-") && (whole !== "0" || part) ? "-" : ""}${whole}${part ? `.${part}` : ""}`;
};
const taxKey = (tax: IncomingInvoiceTax) => `${tax.taxCategory}:${canonical(tax.taxRate ?? "0")}`;
const attributes = (node: Node) =>
  [...node.attributes].map(([key, value]) => {
    const split = key.lastIndexOf("|");
    return { namespace: key.slice(0, split), name: key.slice(split + 1), value };
  });
const element = (node: Node): IncomingInvoiceXmlElement => ({
  name: node.name,
  namespace: node.namespace,
  text: node.text,
  attributes: attributes(node),
  children: node.children.map(element),
});

export class IncomingReader {
  private readonly used = new Set<Node>();
  private readonly attrs = new Map<Node, Set<string>>();
  constructor(
    readonly root: Node,
    private readonly namespace: string,
  ) {
    this.used.add(root);
  }
  many(parent: Node, name: string, namespace: string = this.namespace): Node[] {
    if (parent.text.trim()) fail(parent, "Expected element-only content.");
    const nodes = parent.children.filter((node) => node.name === name);
    for (const node of nodes) {
      if (node.namespace !== namespace) fail(node, `Unexpected namespace for ${name}.`);
      this.used.add(node);
    }
    return nodes;
  }
  optional(parent: Node, name: string, namespace: string = this.namespace): Node | undefined {
    const nodes = this.many(parent, name, namespace);
    if (nodes.length > 1) fail(parent, `Duplicate ${name}.`);
    return nodes[0];
  }
  one(parent: Node, name: string, namespace: string = this.namespace): Node {
    return this.optional(parent, name, namespace) ?? fail(parent, `Missing ${name}.`);
  }
  text(node: Node, allowEmpty = false): string {
    if (node.children.length || (!allowEmpty && !node.text.trim())) fail(node, "Expected non-empty text-only content.");
    return node.text;
  }
  value(parent: Node, name: string): string {
    return this.text(this.one(parent, name));
  }
  optionalValue(parent: Node, name: string): string | undefined {
    const node = this.optional(parent, name);
    return node ? this.text(node, true) : undefined;
  }
  attr(node: Node, name: string): string | undefined {
    for (const attr of attributes(node))
      if (attr.name === name && attr.namespace) fail(node, `Unexpected namespace for ${name} attribute.`);
    const key = `|${name}`,
      consumed = this.attrs.get(node) ?? new Set<string>();
    consumed.add(key);
    this.attrs.set(node, consumed);
    const value = node.attributes.get(key);
    if (value !== undefined && !value.trim()) fail(node, `Empty ${name} attribute.`);
    return value;
  }
  requiredAttr(node: Node, name: string): string {
    return this.attr(node, name) ?? fail(node, `Missing ${name} attribute.`);
  }
  decimal(node: Node): string {
    const value = this.text(node).trim();
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value)) fail(node, "Expected an XML decimal (no exponent or non-finite value).");
    return value;
  }
  amount(parent: Node, name: string, currency: string): string {
    return this.amountNode(this.one(parent, name), currency);
  }
  amountNode(node: Node, currency: string): string {
    const declared = this.attr(node, "currencyID");
    if (declared !== undefined && declared !== currency) fail(node, "Amount currency differs from invoice currency.");
    return this.decimal(node);
  }
  /** Both invoice formats allow one VAT total per declared currency. */
  taxTotal(node: Node, totals: Map<string, string>, currency: string, taxCurrency?: string) {
    const code = this.requiredAttr(node, "currencyID");
    if (code !== currency && code !== taxCurrency) fail(node, "Unexpected VAT accounting currency.");
    if (totals.has(code)) fail(node, "Duplicate VAT total currency.");
    totals.set(code, this.decimal(node));
    return code;
  }
  optionalAmount(parent: Node, name: string, currency: string): string | undefined {
    const node = this.optional(parent, name);
    return node ? this.amountNode(node, currency) : undefined;
  }
  id(node: Node) {
    return { value: this.text(node), schemeId: this.attr(node, "schemeID") };
  }
  quantity(node: Node) {
    return { quantity: this.decimal(node), unitCode: this.requiredAttr(node, "unitCode") };
  }
  priceBasis(parent: Node, name: string) {
    const node = this.optional(parent, name);
    if (!node) return undefined;
    const result = { quantity: this.decimal(node), unitCode: this.attr(node, "unitCode") };
    if (canonical(result.quantity) === "0" || result.quantity.startsWith("-")) fail(node, "Price basis must be positive.");
    return result;
  }
  unmapped(): IncomingInvoiceUnmapped[] {
    const result: IncomingInvoiceUnmapped[] = [];
    const visit = (node: Node, path: string) => {
      const location = { path, line: node.line, column: node.column };
      if (!this.used.has(node)) {
        result.push({ ...location, kind: "element", element: element(node) });
        return;
      }
      for (const attr of attributes(node))
        if (!this.attrs.get(node)?.has(`${attr.namespace}|${attr.name}`))
          result.push({ ...location, path: `${path}/@Q{${attr.namespace}}${attr.name}`, kind: "attribute", ...attr });
      const counts = new Map<string, number>();
      for (const child of node.children) {
        const key = `Q{${child.namespace}}${child.name}`,
          index = (counts.get(key) ?? 0) + 1;
        counts.set(key, index);
        visit(child, `${path}/${key}[${index}]`);
      }
    };
    visit(this.root, `/Q{${this.root.namespace}}${this.root.name}[1]`);
    return result;
  }
}

export function readDate(node: Node, iso: string) {
  const date = new Date(iso + "T00:00:00Z");
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(iso) ||
    iso.startsWith("0000") ||
    !Number.isFinite(date.getTime()) ||
    date.toISOString().slice(0, 10) !== iso
  )
    fail(node, "Invalid calendar date.");
  return iso;
}

export function checkCurrency(node: Node, currency: string, taxCurrency?: string) {
  if (!/^[A-Z]{3}$/.test(currency) || (taxCurrency !== undefined && (!/^[A-Z]{3}$/.test(taxCurrency) || taxCurrency === currency)))
    fail(node, "Invalid or duplicate invoice/tax currency.");
}

export function readVat(
  node: Node,
  group: boolean,
  taxCategory: string,
  taxRate?: string,
  taxExemptionReason?: string,
  taxExemptionReasonCode?: string,
): IncomingInvoiceTax {
  if (
    taxCategory !== "S" &&
    taxCategory !== "Z" &&
    taxCategory !== "E" &&
    taxCategory !== "AE" &&
    taxCategory !== "K" &&
    taxCategory !== "G" &&
    taxCategory !== "O"
  )
    fail(node, "Unsupported VAT category.");
  if (taxCategory === "O" ? !group && taxRate !== undefined : taxRate === undefined)
    fail(node, "VAT rate must be absent for O lines/adjustments and present for other categories.");
  if (taxRate !== undefined && (taxCategory === "S" ? canonical(taxRate) === "0" || taxRate.startsWith("-") : canonical(taxRate) !== "0"))
    fail(node, "S requires a positive VAT rate; other categories require zero.");
  if ((taxCategory === "S" || taxCategory === "Z") && (taxExemptionReason || taxExemptionReasonCode))
    fail(node, "S and Z forbid exemption reasons.");
  if (
    taxExemptionReasonCode &&
    (!isVatExemptionCode(taxExemptionReasonCode) || vatExemptionCategory(taxExemptionReasonCode) !== taxCategory)
  )
    fail(node, "VATEX code does not match the VAT category or code list.");
  return { taxCategory, taxRate, taxExemptionReason, taxExemptionReasonCode };
}
export function taxGroups(settlement: Node, groups: IncomingInvoice["totals"]["taxGroups"]) {
  if (!groups.length) fail(settlement, "Missing VAT breakdown.");
  const taxes = new Map<string, IncomingInvoiceTax>();
  for (const group of groups) {
    const { taxAmount, ...tax } = group;
    if (tax.taxCategory !== "S" && canonical(taxAmount) !== "0") fail(settlement, "Non-S VAT amount must be zero.");
    if (tax.taxCategory !== "S" && tax.taxCategory !== "Z" && !tax.taxExemptionReason?.trim() && !tax.taxExemptionReasonCode?.trim())
      fail(settlement, "Missing VAT exemption reason or code.");
    if (taxes.has(taxKey(group))) fail(settlement, "Duplicate VAT category/rate group.");
    taxes.set(taxKey(group), group);
  }
  return taxes;
}
export function lineTax(node: Node, tax: IncomingInvoiceTax, taxes: ReadonlyMap<string, IncomingInvoiceTax>): IncomingInvoiceTax {
  const group = taxes.get(taxKey(tax));
  if (!group) fail(node, "Missing VAT breakdown for line category/rate.");
  for (const field of ["taxExemptionReason", "taxExemptionReasonCode"] as const)
    if (tax[field] !== undefined && tax[field] !== group[field]) fail(node, "Conflicting line/group exemption reasons.");
  return { ...tax, taxExemptionReason: group.taxExemptionReason, taxExemptionReasonCode: group.taxExemptionReasonCode };
}

export function checkIncoming(
  invoice: IncomingInvoice,
  taxes: ReadonlyMap<string, IncomingInvoiceTax>,
  settlement: Node,
  agreement: Node,
  sum: Node,
) {
  const {
    seller,
    buyer,
    lines,
    taxCurrency,
    totals: { taxGroups: groups },
  } = invoice;
  if (!lines.length) fail(settlement, "Missing invoice lines.");
  if (new Set(lines.map((line) => line.id.trim())).size !== lines.length) fail(settlement, "Duplicate line ID.");
  if (!seller.name?.trim() || !seller.address || !buyer.name?.trim() || !buyer.address)
    fail(agreement, "Seller and buyer require names and postal addresses.");
  if (
    groups.some((group) => group.taxCategory === "O") &&
    (groups.length !== 1 || seller.vatId || buyer.vatId || invoice.sellerTaxRepresentative?.vatId)
  )
    fail(settlement, "O forbids other VAT categories and VAT identifiers.");
  if (!seller.vatId && !seller.ids.length && !seller.globalIds.length && !seller.legalOrganization?.id)
    fail(agreement, "Missing seller identifier (BR-CO-26).");
  const categories = new Set(groups.map((group) => group.taxCategory));
  const sellerVat = seller.vatId || invoice.sellerTaxRepresentative?.vatId;
  if ([...categories].some((category) => category !== "O") && !sellerVat && !seller.taxRegistrationId)
    fail(agreement, "Missing seller VAT/tax registration.");
  if ((categories.has("K") || categories.has("G")) && !sellerVat)
    fail(agreement, "K/G require seller or representative VAT identification.");
  if (categories.has("K") && (!buyer.vatId || !invoice.deliverTo?.address?.countryCode || (!invoice.serviceDate && !invoice.period)))
    fail(agreement, "K requires buyer VAT ID, delivery country and delivery date or invoicing period.");
  if (categories.has("AE") && !buyer.vatId && !buyer.legalOrganization?.id)
    fail(agreement, "AE requires buyer VAT or legal registration identification.");
  if (groups.some((group) => group.taxCategory !== "O") && invoice.totals.taxAmount === undefined)
    fail(sum, "Missing VAT total in invoice currency.");
  if (taxCurrency && invoice.totals.taxAccountingAmount === undefined) fail(sum, "Missing VAT total in accounting currency.");
  for (const adjustment of invoice.adjustments)
    if (!adjustment.tax || !taxes.has(taxKey(adjustment.tax)))
      fail(settlement, "Missing VAT category/rate breakdown for document allowance/charge.");
  const usedTaxes = new Set([
    ...lines.map(taxKey),
    ...invoice.adjustments.flatMap((adjustment) => (adjustment.tax ? [taxKey(adjustment.tax)] : [])),
  ]);
  if ([...taxes.keys()].some((key) => !usedTaxes.has(key)))
    fail(settlement, "VAT breakdown has no matching line or document allowance/charge.");
}
