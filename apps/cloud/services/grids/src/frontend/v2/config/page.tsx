import { type AuthContext, auth, getLocale, hasPermission } from "@k2b/cloud/server";
import { Layout } from "@k2b/cloud/ssr";
import { ssr } from "../../../config";
import type { BaseCaller } from "../../../v2/access";
import { baseCaller, requireBase } from "../../../v2/access";
import { getBase } from "../../../v2/bases";
import { gridsLive } from "../../../v2/live";
import { nextRecordNumber } from "../../../v2/records";
import { readTableRetention } from "../../../v2/retention";
import { tableConfig, tableRules } from "../../../v2/tables";
import { displayTab } from "../../../v2/views";
import { DISPLAY_CONFIGS, DISPLAY_SETTINGS, PREVIEW_RECORDS } from "../_fixtures/display";
import { WERKSTATT } from "../_fixtures/werkstatt";
import { frameBase } from "../bases/frame-base";
import { basesMessages } from "../bases/messages";
import { switcherOf } from "../bases/page";
import { startBaseCode } from "../code/code-nav";
import { v2Messages } from "../messages";
import { CONFIG_TABS, type ConfigTab } from "../paths";
import { belowTable } from "../titles";
import ConfigPending from "./ConfigPending.island";
import DisplayEditor from "./DisplayEditor.island";
import DisplayScreen from "./DisplayScreen.island";
import { displayEditorProps } from "./display-tab";
import FieldsScreen from "./FieldsScreen.island";
import { tableConfigOf } from "./fields-store";
import { readAtOneVersion } from "./one-version";
import RulesScreen from "./RulesScreen.island";

/**
 * A table's configuration in Grids v2: the tab "Felder" with its editor and the schema change dialog, the tab "Regeln"
 * with its checks and finalising, and the tab "Darstellung" with the table's display (slice 8). The base and the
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
      <Layout c={c} fullWidth ui="v2" title={belowTable(WERKSTATT.id, fixture, t.configTitle({ table: fixture.name }))}>
        <DisplayScreen
          base={WERKSTATT}
          bases={[{ id: WERKSTATT.id, name: WERKSTATT.name }]}
          config={fixture}
          settings={settings}
          preview={preview}
          views={2}
        />
      </Layout>
    );
  }
  const caller: BaseCaller = baseCaller(auth.getAuthority(c));
  const baseId = c.req.param("baseId") ?? "";
  const code = startBaseCode(c, baseId);
  const liveCursor = await gridsLive.cursor();
  const tableId = c.req.param("tableId") ?? "";
  const base = await getBase(baseId, caller);
  if (!base.ok) return ssr.error(c, base.error.status);
  const [table, display, bases] = await Promise.all([
    tableConfig(base.data.id, tableId, caller),
    known === "darstellung" ? displayTab(base.data.id, tableId, caller) : undefined,
    switcherOf(caller),
  ]);
  if (!table.ok) return ssr.error(c, table.error.status);
  if (display && !display.ok) return ssr.error(c, display.error.status);
  const { t } = v2Messages.resolve([locale]);
  const frame = frameBase(base.data, basesMessages.resolve([locale]).t.tables, await code.settle(base.data.permission === "admin"));
  const config = tableConfigOf(table.data, t, locale);
  if (display?.ok) {
    const editor = displayEditorProps(display.data, table.data, config, locale);
    return () => (
      <Layout c={c} fullWidth ui="v2" title={belowTable(baseId, config, t.configTitle({ table: config.name }))}>
        <DisplayEditor base={frame} bases={bases} config={config} {...editor} editable={hasPermission(base.data.permission, "admin")} />
      </Layout>
    );
  }
  if (known === "regeln") {
    // the fields and the rules of one schema version: a change between the two reads reads both again
    const read = await readAtOneVersion(
      () => {
        const current = baseCaller(auth.getAuthority(c));
        return Promise.all([
          tableConfig(base.data.id, tableId, current),
          tableRules(base.data.id, tableId, current),
          readTableRetention(base.data.id, tableId, current),
          current,
        ]);
      },
      ([fields, rules, retention]) => [
        fields.ok ? fields.data.schemaVersion : undefined,
        rules.ok ? rules.data.schemaVersion : undefined,
        retention.ok ? retention.data.schemaVersion : undefined,
      ],
    );
    if (!read) return ssr.error(c, 409);
    const [fields, rules, retention, admitted] = read;
    if (!fields.ok) return ssr.error(c, fields.error.status);
    if (!rules.ok) return ssr.error(c, rules.error.status);
    const current = tableConfigOf(fields.data, t, locale);
    // the number the next finalised record takes; only a person who may write reads it
    const next = rules.data.rules.finalise ? await nextRecordNumber(base.data.id, tableId, admitted) : undefined;
    const editable = !!(await requireBase(base.data.id, admitted, "admin"))?.id;
    return () => (
      <Layout c={c} fullWidth ui="v2" title={belowTable(baseId, current, t.configTitle({ table: current.name }))}>
        <RulesScreen
          liveCursor={liveCursor}
          base={frame}
          bases={bases}
          config={current}
          rules={rules.data.rules}
          nextNumber={next?.ok ? next.data.number : null}
          retention={retention.ok ? retention.data : null}
          editable={editable}
        />
      </Layout>
    );
  }
  return () => (
    <Layout c={c} fullWidth ui="v2" title={belowTable(baseId, config, t.configTitle({ table: config.name }))}>
      {known === "felder" ? (
        <FieldsScreen liveCursor={liveCursor} base={frame} bases={bases} config={config} field={c.req.query("field") || undefined} />
      ) : (
        <ConfigPending liveCursor={liveCursor} base={frame} bases={bases} config={config} tab={known satisfies ConfigTab} />
      )}
    </Layout>
  );
});
