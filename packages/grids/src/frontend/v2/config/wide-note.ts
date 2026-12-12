import type { WideOnlyNote } from "@k2b/ui/v2";
import { v2Paths } from "../paths";
import { recordsMessages } from "../records-messages";

/**
 * What a table's configuration says on the phone (mockup cloud-dev/grids-v2-gesamt v3, konfiguration.html): tables are
 * set up on a computer, the phone works with the records, and the way back to the table.
 */
export const configOnPhone = (locale: string, base: string, table: string): WideOnlyNote => {
  const t = recordsMessages.resolve([locale]).t;
  return { title: t.configOnDesktop, text: t.configOnDesktopText, action: { label: t.backToTable, href: v2Paths.table(base, table) } };
};
