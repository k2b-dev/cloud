import { einvoice } from "@k2b/stdlib/finance";
import type { Actor } from "./grids";

export const anna: Actor = { id: "account:anna" };
export const ben: Actor = { id: "account:ben" };

/** Frozen clock: one second per call from a fixed instant. */
export function frozenClock() {
  let tick = 0;
  return () => new Date(Date.UTC(2026, 10, 29, 12, 0, tick++)).toISOString();
}

/** Seeded PRNG (mulberry32) so property runs are reproducible. */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type Line = { description: string; qty: number; unit_price: number; vat_rate: number };

/** Canonical decimal string with two places -> cents. */
export const cents = (s: string) => Number(s.replace(".", ""));

/** Scaled integer -> canonical decimal string. */
export function dec(value: number, scale: number): string {
  const neg = value < 0;
  const s = String(Math.abs(value)).padStart(scale + 1, "0");
  const out = scale ? `${s.slice(0, -scale)}.${s.slice(-scale)}` : s;
  return neg ? `-${out}` : out;
}

/** Oracle: @k2b/stdlib finance computes the same invoice in EN 16931 order. */
export function stdlibTotals(lines: Line[]) {
  const r = einvoice.calculate(
    lines.map((l, i) => ({
      id: String(i + 1),
      name: l.description,
      quantity: dec(l.qty, 3),
      unitPrice: dec(l.unit_price, 4),
      unitCode: "C62" as const,
      taxRate: dec(l.vat_rate, 2),
    })),
  );
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  return r.data;
}

export const sampleLines: Line[] = [
  // 2.5 h × 84.0336 € = 210.084 € -> 210.08 €
  { description: "Beratung Netzwerk", qty: 2500, unit_price: 840336, vat_rate: 1900 },
  // 3 × 0.3333 € = 0.9999 € -> 1.00 €
  { description: "Kabelbinder", qty: 3000, unit_price: 3333, vat_rate: 1900 },
  // 1.25 kg × 4.99 € = 6.2375 € -> 6.24 €
  { description: "Kaffee (Büro)", qty: 1250, unit_price: 49900, vat_rate: 700 },
];
