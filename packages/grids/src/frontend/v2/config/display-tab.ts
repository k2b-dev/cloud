import { dataColor } from "@k2b/ui/v2";
import type { V2TableConfig } from "../../../v2/tables";
import type { V2DisplayTab } from "../../../v2/views";
import type { TableConfig } from "../model";
import { choiceTone } from "../record-values";
import { valueText } from "../views/view-records";
import type { DisplayEditorProps } from "./DisplayEditor";

/**
 * The tab "Darstellung" of a real table as its editor shows it: the stored display in the screen's settings, and the
 * table's newest record in the page's words for the preview (an empty table previews with empty values).
 */
export function displayEditorProps(
  tab: V2DisplayTab,
  stored: V2TableConfig,
  config: TableConfig,
  locale: string,
): Pick<DisplayEditorProps, "settings" | "views" | "preview"> {
  const row = tab.sample?.row ?? {};
  const ctx = { baseId: "", table: tab.table, display: tab.display, locale, titles: tab.sample?.titles ?? {}, people: tab.people };
  const values = Object.fromEntries(tab.table.fields.map((field) => [field.name, valueText(field, row[field.name], ctx)]));
  // the preview entry stands in its option's own colour (its token, which turns with the theme), grey without one
  const colour = tab.table.fields.find((field) => field.name === tab.display.calendar.color);
  const tone = colour && choiceTone(colour, row[colour.name]);
  return {
    settings: {
      recordName: stored.recordName ?? config.name,
      title: tab.display.title ?? "",
      facts: tab.display.facts,
      tiles: tab.display.tiles,
      calendar: tab.display.calendar,
    },
    views: tab.views.length,
    preview: { values, picture: { color: "var(--n75)", icon: "photo" }, colour: tone ? dataColor(tone) : "#71717a" },
  };
}
