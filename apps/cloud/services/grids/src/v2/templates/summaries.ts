import { i18n } from "@k2b/stdlib";
import type { BaseColor } from "../bases";
import { receiptSummary } from "./belege-texts";
import { crmSummary } from "./crm-texts";
import { inventorySummary } from "./inventar-texts";
import { projectSummary } from "./projekte-texts";
import { appointmentSummary } from "./termine-texts";

export type TemplateId = "rechnungen" | "inventar" | "belege" | "termine" | "projekte" | "crm";
/** Available in both the picker and the create-base transport contract. */
export const AVAILABLE_TEMPLATE_IDS = [
  "rechnungen",
  "projekte",
  "belege",
  "inventar",
  "crm",
  "termine",
] as const satisfies readonly TemplateId[];
export type TemplateSummary = {
  id: TemplateId;
  title: string;
  tables: string[];
  views: { name: string; kind: "table" | "tiles" | "calendar" }[];
  rules: string[];
  examples: { table: string; count: number }[];
  sign: { icon: string; color: BaseColor };
  code?: true;
};

// Browser-safe: the picker loads descriptions, never schemas, example rows or the engine.
const messages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      invoices: "Invoices",
      invoice: "Invoice",
      customers: "Customers",
      customer: "Customer",
      payments: "Payments",
      dunningStatus: "Dunning status",
      dunningLevel: "Dunning level",
      noReminder: "No reminder yet",
      reminder: "Payment reminder",
      firstReminder: "First dunning notice",
      secondReminder: "Second dunning notice",
      nextAction: "Next action",
      oneDunningStatus: "Each invoice has at most one dunning status.",
      payment: "Payment",
      due: "Due dates",
      all: "All invoices",
      name: "Name",
      email: "Email",
      number: "No.",
      date: "Date",
      serviceDate: "Service date",
      dueDate: "Due date",
      order: "Order reference",
      assignees: "Assignees",
      lines: "Line items",
      description: "Description",
      quantity: "Quantity",
      price: "Unit price",
      vatRate: "VAT rate",
      net: "Net",
      vat: "VAT",
      gross: "Gross",
      paid: "Paid",
      open: "Outstanding",
      einvoice: "E-invoice",
      reverses: "Reversal of",
      amount: "Amount",
      note: "Note",
      exampleWork: "Workshop service",
      examplePayment: "Example payment",
      exampleOrder: ({ number }: { number: number }) => `EXAMPLE-${number}`,
      totalsRule: "Gross is net plus VAT.",
      datesRule: "The due date cannot be before the invoice date.",
      finalRule: "Finalized invoices are locked and receive a consecutive number.",
      reversalRule: "Corrections reverse an invoice in a new record.",
    },
    de: {
      invoices: "Rechnungen",
      invoice: "Rechnung",
      customers: "Kunden",
      customer: "Kunde",
      payments: "Zahlungen",
      dunningStatus: "Mahnstand",
      dunningLevel: "Mahnstufe",
      noReminder: "Noch keine Mahnung",
      reminder: "Zahlungserinnerung",
      firstReminder: "1. Mahnung",
      secondReminder: "2. Mahnung",
      nextAction: "Nächster Schritt",
      oneDunningStatus: "Jede Rechnung hat höchstens einen Mahnstand.",
      payment: "Zahlung",
      due: "Fälligkeiten",
      all: "Alle Rechnungen",
      name: "Name",
      email: "E-Mail",
      number: "Nr.",
      date: "Datum",
      serviceDate: "Leistungsdatum",
      dueDate: "Fällig am",
      order: "Bestellnummer",
      assignees: "Zuständig",
      lines: "Positionen",
      description: "Bezeichnung",
      quantity: "Menge",
      price: "Einzelpreis",
      vatRate: "USt-Satz",
      net: "Netto",
      vat: "USt",
      gross: "Brutto",
      paid: "Bezahlt",
      open: "Offen",
      einvoice: "E-Rechnung",
      reverses: "Storno zu",
      amount: "Betrag",
      note: "Notiz",
      exampleWork: "Werkstattleistung",
      examplePayment: "Beispielzahlung",
      exampleOrder: ({ number }) => `BEISPIEL-${number}`,
      totalsRule: "Brutto ist Netto plus USt.",
      datesRule: "Die Fälligkeit darf nicht vor dem Rechnungsdatum liegen.",
      finalRule: "Finalisierte Rechnungen sind gesperrt und erhalten eine fortlaufende Nummer.",
      reversalRule: "Ein Storno kehrt eine Rechnung in einem neuen Datensatz um.",
    },
  },
});

export const invoiceTexts = (locale: string) => messages.resolve([locale]).t;

/** Only installed templates are offered; later templates do not appear as placeholders. */
export function templateSummaries(locale: string): TemplateSummary[] {
  const t = invoiceTexts(locale);
  const summaries: Record<(typeof AVAILABLE_TEMPLATE_IDS)[number], TemplateSummary> = {
    belege: receiptSummary(locale),
    crm: crmSummary(locale),
    inventar: inventorySummary(locale),
    projekte: projectSummary(locale),
    termine: appointmentSummary(locale),
    rechnungen: {
      id: "rechnungen",
      code: true,
      title: t.invoices,
      tables: [t.customers, t.invoices, t.dunningStatus, t.payments],
      views: [
        { name: t.all, kind: "table" },
        { name: t.due, kind: "calendar" },
      ],
      rules: [t.finalRule, t.reversalRule, t.totalsRule, t.datesRule, t.oneDunningStatus],
      examples: [
        { table: t.customers, count: 3 },
        { table: t.invoices, count: 4 },
        { table: t.dunningStatus, count: 0 },
        { table: t.payments, count: 2 },
      ],
      sign: { icon: "receipt", color: "blue" },
    },
  };
  return AVAILABLE_TEMPLATE_IDS.map((id) => summaries[id]);
}
