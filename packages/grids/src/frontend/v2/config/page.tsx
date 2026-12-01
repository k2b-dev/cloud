import { type AuthContext, getLocale, getUserBackedActor } from "@k2b/cloud/server";
import { Layout } from "@k2b/cloud/ssr";
import { ssr } from "../../../config";
import { PEOPLE, TABLE_CONFIGS, WERKSTATT } from "../_fixtures/werkstatt";
import { v2Messages } from "../messages";
import { CONFIG_TABS, type ConfigTab } from "../paths";
import ConfigPending from "./ConfigPending.island";
import FieldsScreen from "./FieldsScreen.island";

/** A colour for a person's initials when Cloud gives none: the same for the same name. */
const colourOf = (name: string) => `hsl(${[...name].reduce((sum, char) => sum + char.charCodeAt(0), 0) % 360} 45% 38%)`;

/**
 * A table's configuration in Grids v2: the tab "Felder" with its editor and the schema change dialog, and the other
 * tabs' frame until their screens land (Regeln in slice 7, Darstellung and Formular in slice 8). Renders from the
 * fixtures of the base "Werkstatt" until the engine's API (slice 5b) answers.
 */
export default ssr<AuthContext>(async (c) => {
  const locale = getLocale(c);
  const { t } = v2Messages.resolve([locale]);
  const config = c.req.param("baseId") === WERKSTATT.id ? TABLE_CONFIGS[c.req.param("tableId") ?? ""] : undefined;
  const tab = c.req.param("tab") ?? "felder";
  const known = CONFIG_TABS.find((entry) => entry === tab);
  if (!config || !known) return ssr.error(c, 404);
  const title = t.configTitle({ table: config.name });
  const user = getUserBackedActor(c);
  const name = user?.displayName || PEOPLE.anna.name;
  const person = { name, color: colourOf(name) };
  return () => (
    <Layout c={c} fullWidth ui="v2" title={title}>
      {known === "felder" ? (
        <FieldsScreen base={WERKSTATT} config={config} field={c.req.query("field") || undefined} person={person} />
      ) : (
        <ConfigPending base={WERKSTATT} config={config} tab={known satisfies ConfigTab} />
      )}
    </Layout>
  );
});
