import type { View } from "../model";
import { PEOPLE } from "./werkstatt";

/**
 * Invented invoices of the bicycle workshop, as the mockups show them (cloud-dev/grids-v2-neu v19, parts 1 and 5): the
 * first rows are the mockup's, the others are made from a fixed seed so every run renders the same table. Amounts
 * are cents; dates are ISO days. No real person, company or address is in them.
 */

export type Customer = { id: string; name: string; initials: string; color: string };
export type InvoiceState = "draft" | "final" | "reversal" | "reversed";

export type Invoice = {
  id: string;
  number?: string;
  customer: Customer;
  date: string;
  state: InvoiceState;
  /** The short number of the invoice a reversal reverses, or of the reversal that reversed this one. */
  link?: string;
  net: number;
  vat?: number;
  gross?: number;
  open?: number;
};

export const CUSTOMERS: Customer[] = [
  { id: "ml", name: "Mia Lindqvist", initials: "ML", color: "#7c3aed" },
  { id: "cn", name: "Campus-Café Nord", initials: "CN", color: "#c2410c" },
  { id: "hb", name: "Haus Bergmann", initials: "HB", color: "#0e7490" },
  { id: "pb", name: "Paula Brandt", initials: "PB", color: "#be185d" },
  { id: "kl", name: "Küche Lindqvist", initials: "KL", color: "#7c3aed" },
  { id: "to", name: "Tom Ochs", initials: "TO", color: "#475569" },
  { id: "ev", name: "Eva Vogt", initials: "EV", color: "#1d4ed8" },
  { id: "jw", name: "Jonas Weber", initials: "JW", color: "#0f766e" },
  { id: "rf", name: "Radhaus Fink", initials: "RF", color: "#b45309" },
  { id: "lk", name: "Lena Kraus", initials: "LK", color: "#9333ea" },
];
const customer = (id: string) => CUSTOMERS.find((entry) => entry.id === id) ?? CUSTOMERS[0]!;

/** The rows the mockup shows, newest first. */
const shown: Invoice[] = [
  { id: "re-mia", customer: customer("ml"), date: "2026-11-30", state: "draft", net: 21_732 },
  { id: "re-campus", customer: customer("cn"), date: "2026-11-28", state: "draft", net: 81_261 },
  { id: "re-bergmann", customer: customer("hb"), date: "2026-11-27", state: "draft", net: 10_924 },
  {
    id: "re-00214",
    number: "RE-2026-00214",
    customer: customer("pb"),
    date: "2026-11-27",
    state: "final",
    net: 3_781,
    vat: 718,
    gross: 4_500,
    open: 4_500,
  },
  {
    id: "re-00213",
    number: "RE-2026-00213",
    customer: customer("kl"),
    date: "2026-11-26",
    state: "final",
    net: 8_101,
    vat: 1_539,
    gross: 9_640,
    open: 0,
  },
  {
    id: "re-00212",
    number: "RE-2026-00212",
    customer: customer("to"),
    date: "2026-11-25",
    state: "final",
    net: 6_605,
    vat: 1_255,
    gross: 7_860,
    open: 7_860,
  },
  {
    id: "re-00211",
    number: "RE-2026-00211",
    customer: customer("ev"),
    date: "2026-11-23",
    state: "reversal",
    link: "00209",
    net: -4_874,
    vat: -926,
    gross: -5_800,
    open: 0,
  },
  {
    id: "re-00210",
    number: "RE-2026-00210",
    customer: customer("cn"),
    date: "2026-11-21",
    state: "final",
    net: 22_261,
    vat: 4_230,
    gross: 26_491,
    open: 0,
  },
  {
    id: "re-00209",
    number: "RE-2026-00209",
    customer: customer("ev"),
    date: "2026-11-20",
    state: "reversed",
    link: "00211",
    net: 4_874,
    vat: 926,
    gross: 5_800,
    open: 0,
  },
];

/** The finalised totals the mockup's group head shows: Brutto 48.312,40 € and Offen 1.284,10 €. */
const FINAL_GROSS = 4_831_240;
const FINAL_OPEN = 128_410;

/** A fixed sequence of numbers in [0, 1), so the made-up invoices are the same on every run. */
const seeded = (seed: number) => () => {
  seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
  return seed / 2_147_483_648;
};

const made = (): Invoice[] => {
  const random = seeded(4790);
  const rows: Invoice[] = [];
  const day = new Date(Date.UTC(2026, 10, 19));
  for (let number = 208; number >= 6; number--) {
    day.setUTCDate(day.getUTCDate() - (random() < 0.4 ? 1 : 0));
    const gross = Math.round(2_000 + random() * 38_000);
    const net = Math.round(gross / 1.19);
    // every 13th one is not paid in full yet: 15 of them, with the rest of what is open on RE-2026-00005
    const open = rows.length % 13 === 5 && rows.filter((row) => row.open).length < 15 ? Math.min(gross, 5_000) : 0;
    rows.push({
      id: `re-${String(number).padStart(5, "0")}`,
      number: `RE-2026-${String(number).padStart(5, "0")}`,
      customer: CUSTOMERS[Math.floor(random() * CUSTOMERS.length)]!,
      date: day.toISOString().slice(0, 10),
      state: "final",
      net,
      vat: gross - net,
      gross,
      open,
    });
  }
  // the last two make the totals of the mockup's group head: the gross of all finalised and what is still open
  const finalShown = shown.filter((row) => row.state !== "draft");
  const sum = (list: Invoice[], key: "gross" | "open") => list.reduce((total, row) => total + (row[key] ?? 0), 0);
  const restGross = FINAL_GROSS - sum(finalShown, "gross") - sum(rows, "gross");
  const restOpen = FINAL_OPEN - sum(finalShown, "open") - sum(rows, "open");
  const gross = Math.round(restGross / 2);
  for (const [index, number] of [5, 4].entries()) {
    const value = index === 0 ? gross : restGross - gross;
    const net = Math.round(value / 1.19);
    rows.push({
      id: `re-0000${number}`,
      number: `RE-2026-0000${number}`,
      customer: CUSTOMERS[7 + index]!,
      date: "2026-01-0" + String(number),
      state: "final",
      net,
      vat: value - net,
      gross: value,
      open: index === 0 ? restOpen : 0,
    });
  }
  return rows;
};

/** All 214 invoices of the table "Rechnungen", newest first: 3 not finalised and 211 finalised. */
export const INVOICES: Invoice[] = [...shown, ...made()];

/** The saved views of "Rechnungen", as the head's tabs show them. */
export const INVOICE_VIEWS: View[] = [
  { id: "alle", name: "Alle", kind: "table", count: 214 },
  { id: "nicht-finalisiert", name: "Nicht finalisiert", kind: "table", count: 3 },
  { id: "noch-offen", name: "Noch offen", kind: "table", count: 18 },
];

export { PEOPLE };
