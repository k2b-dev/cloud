import { expect } from "bun:test";
import { PDFDocument } from "pdf-lib";
import type { Host } from "../../engine/store";
import { templateAcceptance } from "./acceptance.suite";

export function receiptsSuite(host: Host) {
  templateAcceptance(host, "belege", async (base, actor) => {
    const first = (await base.get("belege", 1))!;
    const values = {
      datei: first.datei,
      datum: "2026-12-01",
      lieferant: first.lieferant,
      belegnummer: "EXAMPLE-001",
      brutto: 0,
      ust_zeilen: [],
    };
    await expect(base.insert(actor, "belege", { ...values, belegnummer: "MISSING-FILE", datei: null })).rejects.toMatchObject({
      code: "required",
      details: { field: "datei" },
    });
    await base.update(actor, "belege", 1, { ust_zeilen: [] });
    expect(await base.get("belege", 1)).toMatchObject({ state: "draft", brutto: 11900, zeilen_brutto: 0 });
    await expect(base.finalise(actor, "belege", 1, { genehmigt_von: actor.id })).rejects.toMatchObject({
      code: "check",
      details: { rule: "brutto" },
    });
    expect(await base.get("belege", 1)).toMatchObject({ state: "draft", nr: null });
    await base.update(actor, "belege", 1, { ust_zeilen: first.ust_zeilen });
    await expect(base.insert(actor, "belege", values)).rejects.toMatchObject({
      code: "unique",
      details: { rule: "lieferant_belegnummer", fields: ["lieferant", "belegnummer"] },
    });
    await base.insert(actor, "belege", { ...values, lieferant: "Another supplier" });
    await expect(base.finalise(actor, "belege", 1, {})).rejects.toMatchObject({
      code: "required_before_finalise",
      details: { field: "genehmigt_von" },
    });
    await base.finalise(actor, "belege", 1, { genehmigt_von: actor.id });
    expect(await base.get("belege", 1)).toMatchObject({ state: "final", nr: "BE-00001", genehmigt_von: actor.id });
    await expect(base.update(actor, "belege", 1, { belegnummer: "changed" })).rejects.toMatchObject({ code: "locked" });
    const hash = String(first.datei).split(":")[1]!;
    const bytes = await base.readFileChunk(hash, 0);
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect((await PDFDocument.load(bytes!)).getPageCount()).toBe(1);
    expect(await base.get("belege", 3)).toMatchObject({ brutto: 7020, zeilen_brutto: 7020 });
  });
}
