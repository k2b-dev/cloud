import { expect, test } from "bun:test";
import { readmeDescription } from "../apps/cloud/services/core/src/code/read-model/present";
import { baseTemplate } from "../apps/cloud/services/grids/src/v2/templates";
import { AVAILABLE_TEMPLATE_IDS } from "../apps/cloud/services/grids/src/v2/templates/summaries";

test("Code template README leads fit the overview's two to three lines", () => {
  // Approved code-ueberall v4 overview at 1440: about 240 characters for a 2–3 line lead.
  const overviewLeadBudget = 240;
  for (const locale of ["de", "en"])
    for (const id of AVAILABLE_TEMPLATE_IDS) {
      const code = baseTemplate(id, locale, "UTC")?.code;
      if (!code) continue;
      const readme = code.files["README.md"];
      if (!readme) throw new Error(`Missing README: ${id}/${locale}`);
      const lead = readmeDescription(readme)!;
      expect(lead.length).toBeGreaterThan(0);
      expect(lead.length).toBeLessThanOrEqual(overviewLeadBudget);
      expect(readme).toContain("\n\n");
    }
});
