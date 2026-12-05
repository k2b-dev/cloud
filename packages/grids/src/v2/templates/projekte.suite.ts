import { expect } from "bun:test";
import type { Host } from "../../engine/store";
import { templateAcceptance } from "./acceptance.suite";
import { projectTexts } from "./projekte-texts";

export function projectsSuite(host: Host) {
  templateAcceptance(host, "projekte", async (base, actor) => {
    await expect(base.update(actor, "aufgaben", 1, { faellig: "2026-12-06" })).rejects.toMatchObject({
      code: "check",
      message: expect.stringContaining("faellig"),
    });
    await base.update(actor, "aufgaben", 1, { faellig: "2026-12-07" });
    await base.update(actor, "aufgaben", 1, { status: projectTexts("de").active });
    expect(await base.get("aufgaben", 1)).toMatchObject({ status: projectTexts("de").active });
    // Dependencies are ordinary references; the template deliberately makes no cycle claim.
    await base.insert(actor, "abhaengigkeiten", { vorgaenger: 4, nachfolger: 1 });
    await expect(base.insert(actor, "abhaengigkeiten", { vorgaenger: 999, nachfolger: 1 })).rejects.toMatchObject({ code: "reference" });
  });
}
