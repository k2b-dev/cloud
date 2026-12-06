import { expect } from "bun:test";
import type { Host } from "../../engine/store";
import { momentOf } from "../../frontend/v2/views/week";
import { templateAcceptance } from "./acceptance.suite";
import { appointmentTexts } from "./termine-texts";

export function appointmentsSuite(host: Host) {
  templateAcceptance(host, "termine", async (base, actor) => {
    const refusal = { code: "overlap", details: { rule: "ressourcenzeit", fields: ["ressource", "beginn", "ende"] } };
    const first = await base.get("buchungen", 1);
    const fourth = await base.get("buchungen", 4);
    if (typeof first?.beginn !== "string" || typeof first.ende !== "string" || typeof fourth?.ende !== "string")
      throw new Error("Booking examples need times");
    const after = (instant: string, minutes: number) => momentOf(new Date(Date.parse(instant) + minutes * 60_000));
    const booking = {
      ressource: 1,
      beginn: after(first.beginn, 30),
      ende: after(first.beginn, 60),
      zweck: "Conflict",
      art: appointmentTexts("de").meeting,
    };
    await expect(base.insert(actor, "buchungen", booking)).rejects.toMatchObject(refusal);
    await expect(base.update(actor, "buchungen", 10, { ressource: 2 })).rejects.toMatchObject(refusal);
    expect(await base.get("buchungen", 10)).toMatchObject({ ressource: 1 });
    for (const ende of [first.beginn, after(first.beginn, -60)])
      await expect(base.insert(actor, "buchungen", { ...booking, beginn: first.beginn, ende })).rejects.toMatchObject(refusal);
    await expect(base.update(actor, "buchungen", 1, { ende: first.beginn })).rejects.toMatchObject(refusal);
    await expect(base.insert(actor, "buchungen", { ...booking, ressource: null })).rejects.toMatchObject({ code: "required" });
    await expect(base.insert(actor, "buchungen", { ...booking, beginn: null })).rejects.toMatchObject({ code: "required" });
    await expect(base.insert(actor, "buchungen", { ...booking, ende: null })).rejects.toMatchObject({ code: "required" });
    // Endpoints are half-open: a following booking may begin at the preceding one's end.
    await base.insert(actor, "buchungen", { ...booking, beginn: first.ende, ende: after(first.ende, 30), person: actor.id });
    await base.insert(actor, "buchungen", { ...booking, ressource: 3 });
    // Resizing a booking excludes that record from its own conflict lookup.
    await base.update(actor, "buchungen", 4, { ende: after(fourth.ende, 30) });
  });
}
