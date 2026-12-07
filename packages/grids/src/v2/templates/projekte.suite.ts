import { expect } from "bun:test";
import { tablePage } from "../../engine/page";
import type { Host } from "../../engine/store";
import { entryOf } from "../../frontend/v2/views/view-records";
import { weekOf, weekWindow } from "../../frontend/v2/views/week";
import { baseTemplate } from ".";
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
    await base.update(actor, "aufgaben", 1, { start: null });
    const table = base.table("aufgaben");
    const display = baseTemplate("projekte", "de", "UTC")!.displays.find((entry) => entry.table === "aufgaben")!.value;
    expect(display.calendar.start).toBe("faellig");
    const page = await tablePage(base, "aufgaben", {
      window: weekWindow(table, display.calendar.start!, weekOf("2026-12-07"), "UTC"),
      sort: { field: display.calendar.start!, direction: "asc" },
      limit: 500,
    });
    const entries = page.rows.flatMap(
      (row) => entryOf(row, { baseId: "projects", table, display, locale: "de", titles: page.titles, people: {} }) ?? [],
    );
    expect(entries.find((entry) => entry.id === "1")).toMatchObject({ start: "2026-12-07", allDay: true });
    // Dependencies are ordinary references; the template deliberately makes no cycle claim.
    await base.insert(actor, "abhaengigkeiten", { vorgaenger: 4, nachfolger: 1 });
    await expect(base.insert(actor, "abhaengigkeiten", { vorgaenger: 1, nachfolger: 1 })).rejects.toMatchObject({
      code: "check",
      details: { rule: "nicht_selbst" },
    });
    await expect(base.insert(actor, "abhaengigkeiten", { vorgaenger: 999, nachfolger: 1 })).rejects.toMatchObject({ code: "reference" });
  });
}
