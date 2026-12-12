import { expect } from "bun:test";
import type { Host } from "../../engine/store";
import { templateAcceptance } from "./acceptance.suite";

export function inventorySuite(host: Host) {
  templateAcceptance(host, "inventar", async (base, actor) => {
    await expect(base.update(actor, "ausleihen", 2, { bis: "2026-12-06" })).rejects.toMatchObject({
      code: "check",
      details: { rule: "zeitraum" },
    });
    await base.update(actor, "ausleihen", 2, { bis: "2026-12-07" });
    const loan = { gegenstand: 1, person: actor.id, von: "2026-12-14", bis: "2026-12-15" };
    await expect(base.insert(actor, "ausleihen", loan)).rejects.toMatchObject({
      code: "unique",
      details: { rule: "offene_ausleihe", fields: ["gegenstand"] },
    });
    await expect(base.update(actor, "ausleihen", 1, { zurueck_am: null })).rejects.toMatchObject({
      code: "unique",
      details: { rule: "offene_ausleihe" },
    });
    // Returned loans do not reserve an item; recording a return releases it immediately.
    await base.insert(actor, "ausleihen", { ...loan, zurueck_am: "2026-12-15" });
    await base.update(actor, "ausleihen", 2, { zurueck_am: "2026-12-07" });
    const next = await base.insert(actor, "ausleihen", loan);
    expect(await base.get("ausleihen", next)).toMatchObject({ gegenstand: 1, person: actor.id, zurueck_am: null });
    await base.insert(actor, "ausleihen", { ...loan, gegenstand: 3 });
  });
}
