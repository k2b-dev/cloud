import { expect } from "bun:test";
import type { Host } from "../../engine/store";
import { templateAcceptance } from "./acceptance.suite";

export function appointmentsSuite(host: Host) {
  templateAcceptance(host, "termine", async (base, actor) => {
    const refusal = { code: "overlap", details: { rule: "ressourcenzeit", fields: ["ressource", "beginn", "ende"] } };
    const booking = { ressource: 1, beginn: "2026-12-07T09:30:00Z", ende: "2026-12-07T10:30:00Z", zweck: "Conflict" };
    await expect(base.insert(actor, "buchungen", booking)).rejects.toMatchObject(refusal);
    await expect(base.update(actor, "buchungen", 3, { ressource: 1 })).rejects.toMatchObject(refusal);
    expect(await base.get("buchungen", 3)).toMatchObject({ ressource: 2 });
    for (const ende of ["2026-12-09T08:00:00Z", "2026-12-09T09:00:00Z"])
      await expect(base.insert(actor, "buchungen", { ...booking, beginn: "2026-12-09T09:00:00Z", ende })).rejects.toMatchObject(refusal);
    await expect(base.update(actor, "buchungen", 1, { ende: "2026-12-07T09:00:00Z" })).rejects.toMatchObject(refusal);
    await expect(base.insert(actor, "buchungen", { ...booking, ressource: null })).rejects.toMatchObject({ code: "required" });
    await expect(base.insert(actor, "buchungen", { ...booking, beginn: null })).rejects.toMatchObject({ code: "required" });
    await expect(base.insert(actor, "buchungen", { ...booking, ende: null })).rejects.toMatchObject({ code: "required" });
    // Endpoints are half-open: a following booking may begin at the preceding one's end.
    await base.insert(actor, "buchungen", { ...booking, beginn: "2026-12-07T11:00:00Z", ende: "2026-12-07T12:00:00Z", person: actor.id });
    await base.insert(actor, "buchungen", { ...booking, ressource: 2, beginn: "2026-12-07T11:00:00Z", ende: "2026-12-07T12:00:00Z" });
    // Resizing a booking excludes that record from its own conflict lookup.
    await base.update(actor, "buchungen", 4, { ende: "2026-12-08T11:00:00Z" });
  });
}
