import type { ExportBase, ImportJob } from "../transfer/transfer-model";

// The export and import of the base "Werkstatt" as the mockup shows them (cloud-dev/grids-v2-neu v19, part 7). Invented
// data; `worst` is the break-ui state: a long unbreakable file name, a huge base, many checks and a long record id.

export type TransferVariant = "plain" | "worst";

export const exportFixture = (variant: TransferVariant = "plain"): ExportBase =>
  variant === "worst"
    ? {
        name: "Werkstatt Lindenstraße Nord — Ersatzteillager, Annahme und Abrechnung 2026",
        sign: { icon: "tool", color: "#c2410c" },
        fileName: "werkstatt-lindenstrasse-nord-ersatzteillager-annahme-und-abrechnung-2026-11-30.sqlite",
        bytes: 9_870_000_000,
        tables: 1,
        filesBytes: 412_000_000_000,
      }
    : {
        name: "Werkstatt",
        sign: { icon: "tool", color: "#c2410c" },
        fileName: "werkstatt-2026-11-30.sqlite",
        bytes: 24_000_000,
        tables: 6,
        filesBytes: 310_000_000,
      };

export const importRunningFixture = (variant: TransferVariant = "plain"): ImportJob => ({
  file:
    variant === "worst"
      ? { name: "werkstatt-lindenstrasse-nord-ersatzteillager-annahme-und-abrechnung-2026-11-30.sqlite", bytes: 9_870_000_000 }
      : { name: "werkstatt-2026-11-30.sqlite", bytes: 24_000_000 },
  status: "running",
  checks: [
    { code: "is-base", state: "done" },
    { code: "readable", state: "done", records: variant === "worst" ? 12_480_311 : 1580 },
    { code: "sums", state: "done" },
    { code: "search", state: "running", done: variant === "worst" ? 4_120_007 : 410, total: variant === "worst" ? 12_480_311 : 642 },
  ],
});

export const importReadyFixture = (): ImportJob => ({
  file: { name: "werkstatt-2026-11-30.sqlite", bytes: 24_000_000 },
  status: "ready",
  checks: [
    { code: "is-base", state: "done" },
    { code: "readable", state: "done", records: 1580 },
    { code: "sums", state: "done" },
    { code: "search", state: "done", done: 642, total: 642 },
  ],
});

export const importFailedFixture = (variant: TransferVariant = "plain"): ImportJob => ({
  file: { name: "werkstatt-alt.sqlite", bytes: 19_000_000 },
  status: "failed",
  reason: "changed-outside",
  checks: [
    { code: "is-base", state: "done" },
    variant === "worst"
      ? {
          code: "sum-mismatch",
          state: "failed",
          record: "RE-2026-0010300000000000000000000001",
          field: "Nettobetrag nach Rabatt und Skonto",
          list: "Positionen der Rechnung",
        }
      : { code: "sum-mismatch", state: "failed", record: "RE-2026-00103", field: "Netto", list: "Positionen" },
  ],
});
