import type { BaseColor } from "../../../v2/bases";

/**
 * A template as the dialog "Neue Base" and the first start offer it (mockup cloud-dev/grids-v2-templates-board v5): its
 * sign, its name and what it makes, in the viewer's words. The template itself (schema, views, examples) stays on the
 * server; the page hands over only this.
 */
export type TemplateChoice = {
  id: string;
  title: string;
  sign: { icon: string; color: BaseColor };
  /** The tables it makes, by their names. */
  tables: readonly string[];
  /** The saved views it makes, by their names and kinds. */
  views: readonly { name: string; kind: "table" | "tiles" | "calendar" }[];
  /** Its rules, one plain sentence each. */
  rules: readonly string[];
  /** The examples it writes when asked: so many records in a table, the table by its name. */
  examples: readonly { table: string; count: number }[];
};
