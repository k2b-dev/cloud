import { expect } from "bun:test";
import type { Host } from "../../engine/store";
import { templateAcceptance } from "./acceptance.suite";
import { crmTexts } from "./crm-texts";

export function crmSuite(host: Host) {
  templateAcceptance(host, "crm", async (base, actor) => {
    await expect(base.insert(actor, "kontakte", { name: "Duplicate", e_mail: "alex@example.invalid" })).rejects.toMatchObject({
      code: "unique",
    });
    await expect(base.update(actor, "kontakte", 2, { e_mail: "alex@example.invalid" })).rejects.toMatchObject({ code: "unique" });
    await base.insert(actor, "kontakte", { name: "No email" });
    await base.insert(actor, "kontakte", { name: "Another without email" });
    expect(await base.get("deals", 1)).toMatchObject({ wert: 480000, wahrscheinlichkeit: 5000, gewichteter_wert: 240000 });
    await expect(base.update(actor, "deals", 1, { wahrscheinlichkeit: 15000 })).rejects.toMatchObject({
      code: "check",
      details: { rule: "wahrscheinlichkeit" },
    });
    await expect(base.update(actor, "deals", 1, { wahrscheinlichkeit: -1000 })).rejects.toMatchObject({ code: "check" });
    await base.update(actor, "deals", 1, { wahrscheinlichkeit: 0 });
    expect(await base.get("deals", 1)).toMatchObject({ gewichteter_wert: 0 });
    await base.update(actor, "deals", 1, { wahrscheinlichkeit: 10000 });
    expect(await base.get("deals", 1)).toMatchObject({ gewichteter_wert: 480000 });
    await base.update(actor, "deals", 1, { wahrscheinlichkeit: 2500, phase: crmTexts("de").won });
    expect(await base.get("deals", 1)).toMatchObject({ gewichteter_wert: 120000, phase: crmTexts("de").won });
  });
}
