import { type AuthContext, getLocale } from "@k2b/cloud/server";
import { Layout } from "@k2b/cloud/ssr";
import { ssr } from "../../../config";
import { gridsLive } from "../../../service/live";
import type { BaseCaller } from "../../../v2/access";
import { getBase } from "../../../v2/bases";
import { nextRecordNumber } from "../../../v2/records";
import { tableConfig, tableRules } from "../../../v2/tables";
import { DISPLAY_CONFIGS, DISPLAY_SETTINGS, PREVIEW_RECORDS } from "../_fixtures/display";
import { WERKSTATT } from "../_fixtures/werkstatt";
import { frameBase } from "../bases/frame-base";
import { basesMessages } from "../bases/messages";
import { v2Messages } from "../messages";
import { CONFIG_TABS, type ConfigTab } from "../paths";
import ConfigPending from "./ConfigPending.island";
import DisplayScreen from "./DisplayScreen.island";
import FieldsScreen from "./FieldsScreen.island";
import { tableConfigOf } from "./fields-store";
import { readAtOneVersion } from "./one-version";
import RulesScreen from "./RulesScreen.island";

/**
 * A table's configuration in Grids v2: the tab "Felder" with its editor and the schema change dialog, the tab "Regeln"
 * with its checks and finalising, and the frame of "Darstellung" until its screen lands (slice 8). The base and the
 * table come from the engine; reading needs Read on the base, changing fields or rules needs Manage.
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
  const [base, table] = await Promise.all([getBase(baseId, caller), tableConfig(baseId, c.req.param("tableId") ?? "", caller)]);
  if (!base.ok) return ssr.error(c, base.error.status);
  if (!table.ok) return ssr.error(c, table.error.status);
  const { t } = v2Messages.resolve([locale]);
  const frame = frameBase(base.data, basesMessages.resolve([locale]).t.tables);
  const config = tableConfigOf(table.data, t, locale);
  if (known === "regeln") {
    const tableId = c.req.param("tableId") ?? "";
    // the fields and the rules of one schema version: a change between the two reads reads both again
    const read = await readAtOneVersion(
      () => Promise.all([tableConfig(baseId, tableId, caller), tableRules(baseId, tableId, caller)]),
      ([fields, rules]) => [fields.ok ? fields.data.schemaVersion : undefined, rules.ok ? rules.data.schemaVersion : undefined],
    );
    if (!read) return ssr.error(c, 409);
    const [fields, rules] = read;
    if (!fields.ok) return ssr.error(c, fields.error.status);
    if (!rules.ok) return ssr.error(c, rules.error.status);
    const current = tableConfigOf(fields.data, t, locale);
    // the number the next finalised record takes; only a person who may write reads it
    const next = rules.data.rules.finalise ? await nextRecordNumber(baseId, tableId, caller) : undefined;
    return () => (
      <Layout c={c} fullWidth ui="v2" title={t.configTitle({ table: current.name })}>
        <RulesScreen
          liveCursor={liveCursor}
          base={frame}
          config={current}
          rules={rules.data.rules}
          nextNumber={next?.ok ? next.data.number : null}
        />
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
