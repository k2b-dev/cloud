import { type AuthContext, getLocale, hasPermission } from "@k2b/cloud/server";
import { Layout } from "@k2b/cloud/ssr";
import { ssr } from "../../../config";
import { gridsLive } from "../../../service/live";
import type { BaseCaller } from "../../../v2/access";
import { getBase } from "../../../v2/bases";
import { tableConfig } from "../../../v2/tables";
import { displayTab } from "../../../v2/views";
import { DISPLAY_CONFIGS, DISPLAY_SETTINGS, PREVIEW_RECORDS } from "../_fixtures/display";
import { WERKSTATT } from "../_fixtures/werkstatt";
import { frameBase } from "../bases/frame-base";
import { basesMessages } from "../bases/messages";
import { v2Messages } from "../messages";
import { CONFIG_TABS, type ConfigTab } from "../paths";
import ConfigPending from "./ConfigPending.island";
import DisplayEditor from "./DisplayEditor.island";
import DisplayScreen from "./DisplayScreen.island";
import { displayEditorProps } from "./display-tab";
import FieldsScreen from "./FieldsScreen.island";
import { tableConfigOf } from "./fields-store";

/**
 * A table's configuration in Grids v2: the tab "Felder" with its editor and the schema change dialog, and the other
 * tabs' frame until their screens land (Regeln in slice 7, Darstellung in slice 8). The base and the table come from
 * the engine; reading needs Read on the base, changing its fields needs Manage.
 */
export default ssr<AuthContext>(async (c) => {
  const locale = getLocale(c);
  const known = CONFIG_TABS.find((entry) => entry === (c.req.param("tab") ?? "felder"));
  if (!known) return ssr.error(c, 404);
  // The display preview keeps its invented base; real bases keep the engine-backed configuration below.
  const fixture = c.req.param("baseId") === WERKSTATT.id ? DISPLAY_CONFIGS[c.req.param("tableId") ?? ""] : undefined;
  const settings = fixture && DISPLAY_SETTINGS[fixture.id];
  const preview = fixture && PREVIEW_RECORDS[fixture.id];
  if (known === "darstellung" && fixture && settings && preview) {
    const { t } = v2Messages.resolve([locale]);
    return () => (
      <Layout c={c} fullWidth ui="v2" title={t.configTitle({ table: fixture.name })}>
        <DisplayScreen base={WERKSTATT} config={fixture} settings={settings} preview={preview} views={2} />
      </Layout>
    );
  }
  const caller: BaseCaller = { actor: c.get("actor"), accessSubject: c.get("accessSubject") };
  const baseId = c.req.param("baseId") ?? "";
  const liveCursor = await gridsLive.cursor();
  const tableId = c.req.param("tableId") ?? "";
  const [base, table, display] = await Promise.all([
    getBase(baseId, caller),
    tableConfig(baseId, tableId, caller),
    known === "darstellung" ? displayTab(baseId, tableId, caller) : undefined,
  ]);
  if (!base.ok) return ssr.error(c, base.error.status);
  if (!table.ok) return ssr.error(c, table.error.status);
  if (display && !display.ok) return ssr.error(c, display.error.status);
  const { t } = v2Messages.resolve([locale]);
  const frame = frameBase(base.data, basesMessages.resolve([locale]).t.tables);
  const config = tableConfigOf(table.data, t, locale);
  if (display?.ok) {
    const editor = displayEditorProps(display.data, table.data, config, locale);
    return () => (
      <Layout c={c} fullWidth ui="v2" title={t.configTitle({ table: config.name })}>
        <DisplayEditor base={frame} config={config} {...editor} editable={hasPermission(base.data.permission, "admin")} />
      </Layout>
    );
  }
  return () => (
    <Layout c={c} fullWidth ui="v2" title={t.configTitle({ table: config.name })}>
      {known === "felder" ? (
        <FieldsScreen liveCursor={liveCursor} base={frame} config={config} field={c.req.query("field") || undefined} />
      ) : (
        <ConfigPending liveCursor={liveCursor} base={frame} config={config} tab={known satisfies ConfigTab} />
      )}
    </Layout>
  );
});
