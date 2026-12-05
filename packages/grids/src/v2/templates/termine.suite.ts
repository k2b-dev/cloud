import { expect } from "bun:test";
import type { Host } from "../../engine/store";
import { templateAcceptance } from "./acceptance.suite";
import { appointmentTexts } from "./termine-texts";

export function appointmentsSuite(host: Host) {
  templateAcceptance(host, "termine", async (base, actor) => {
    const refusal = { code: "overlap", details: { rule: "ressourcenzeit", fields: ["ressource", "beginn", "ende"] } };
    const booking = {
      ressource: 1,
      beginn: "2026-11-30T08:30:00Z",
      ende: "2026-11-30T09:00:00Z",
      zweck: "Conflict",
      art: appointmentTexts("de").meeting,
    };
    await expect(base.insert(actor, "buchungen", booking)).rejects.toMatchObject(refusal);
    await expect(base.update(actor, "buchungen", 10, { ressource: 2 })).rejects.toMatchObject(refusal);
    expect(await base.get("buchungen", 10)).toMatchObject({ ressource: 1 });
    for (const ende of ["2026-12-09T08:00:00Z", "2026-12-09T09:00:00Z"])
      await expect(base.insert(actor, "buchungen", { ...booking, beginn: "2026-12-09T09:00:00Z", ende })).rejects.toMatchObject(refusal);
    await expect(base.update(actor, "buchungen", 1, { ende: "2026-11-30T08:00:00Z" })).rejects.toMatchObject(refusal);
    await expect(base.insert(actor, "buchungen", { ...booking, ressource: null })).rejects.toMatchObject({ code: "required" });
    await expect(base.insert(actor, "buchungen", { ...booking, beginn: null })).rejects.toMatchObject({ code: "required" });
    await expect(base.insert(actor, "buchungen", { ...booking, ende: null })).rejects.toMatchObject({ code: "required" });
    // Endpoints are half-open: a following booking may begin at the preceding one's end.
    await base.insert(actor, "buchungen", { ...booking, beginn: "2026-11-30T09:30:00Z", ende: "2026-11-30T10:00:00Z", person: actor.id });
    await base.insert(actor, "buchungen", { ...booking, ressource: 3 });
    // Resizing a booking excludes that record from its own conflict lookup.
    await base.update(actor, "buchungen", 4, { ende: "2026-12-01T11:30:00Z" });
  });
}
