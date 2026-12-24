import { describe, expect, test } from "bun:test";
import type { Table } from "../../../engine/model";
import type { V2TableConfig } from "../../../v2/tables";
import { DISPLAY_CONFIGS } from "../_fixtures/display";
import { defaultDisplay } from "../views/view-model";
import { displayEditorProps } from "./display-tab";

// The tab "Darstellung" of a real table: its preview entry stands in the colour of the newest record's option.

const table: Table = {
  name: "termine",
  label: "Termine",
  fields: [
    { name: "titel", label: "Titel", type: "text" },
    { name: "beginn", label: "Beginn", type: "date", time: true },
    { name: "art", label: "Art", type: "select", options: ["Annahme", "Reparatur"], colors: { Reparatur: "emerald" } },
  ],
  rules: {},
};
const stored: V2TableConfig = {
  id: "termine",
  name: "Termine",
  recordName: "Termin",
  schemaVersion: 1,
  records: 1,
  finalised: null,
  baseSize: 0,
  rules: 0,
  fields: [],
  versions: [],
  examples: {},
};
const props = (art: string) =>
  displayEditorProps(
    { views: [], display: defaultDisplay(table), table, sample: { row: { id: 1, titel: "Probefahrt", art }, titles: {} }, people: {} },
    stored,
    DISPLAY_CONFIGS.ersatzteile!,
    "de",
  );

describe("the display tab's preview", () => {
  test("an entry takes its option's own colour as its token, and grey for a plain option", () => {
    // the second option is emerald: a colour by its place would be the palette's second colour
    expect(props("Reparatur").preview.colour).toBe("var(--k2-data-emerald)");
    expect(props("Annahme").preview.colour).toBe("#71717a");
  });
});
