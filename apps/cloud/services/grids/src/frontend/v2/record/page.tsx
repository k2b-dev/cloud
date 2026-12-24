import { type AuthContext, auth, getDateConfig, getLocale, hasPermission } from "@k2b/cloud/server";
import { Layout } from "@k2b/cloud/ssr";
import { ssr } from "../../../config";
import type { BaseCaller } from "../../../v2/access";
import { baseCaller } from "../../../v2/access";
import { gridsLive } from "../../../v2/live";
import { recordView } from "../../../v2/record-views";
import { gridsPageContext, tableIdentity } from "../../../v2/resource-context";
import { frameBase } from "../bases/frame-base";
import { basesMessages } from "../bases/messages";
import { switcherOf } from "../bases/page";
import { startBaseCode } from "../code/code-nav";
import { recordTitle, viewTable } from "../record-values";
import { recordsMessages } from "../records-messages";
import { belowTable } from "../titles";
import RecordScreen from "./RecordScreen.island";

/** The address of a record that does not exist yet: the record page of a new record. */
export const NEW_RECORD = "neu";

/**
 * A record of Grids v2, or a new one (`…/<table>/neu`): the server renders the whole record with its lists, the titles
 * of the records it points to, the people it names and its latest writes; nothing loads after the
 * first picture. Reading needs Read on the base; the page offers writing with Write.
 */
export default ssr<AuthContext>(async (c) => {
  const locale = getLocale(c);
  const caller: BaseCaller = baseCaller(auth.getAuthority(c));
  const id = c.req.param("recordId") ?? "";
  const code = startBaseCode(c, c.req.param("baseId") ?? "");
  const liveCursor = await gridsLive.cursor();
  const [view, bases] = await Promise.all([
    recordView(c.req.param("baseId") ?? "", c.req.param("tableId") ?? "", id === NEW_RECORD ? null : id, caller),
    switcherOf(caller),
  ]);
  if (!view.ok) return ssr.error(c, view.error.status);
  const canWrite = hasPermission(view.data.base.permission, "write");
  // a reader cannot make a record: the address of a new one does not exist for them
  if (view.data.record === null && !canWrite) return ssr.error(c, 404);
  const table = viewTable(view.data.table, view.data.tables, view.data.schemaVersion, canWrite);
  const nav = await code.settle(view.data.base.permission === "admin");
  const base = frameBase(view.data.base, basesMessages.resolve([locale]).t.tables, nav);
  const { t } = recordsMessages.resolve([locale]);
  const titles = Object.fromEntries(
    Object.entries(view.data.titles).map(([field, title]) => [field, { [String(view.data.record?.[field] ?? "")]: title }]),
  );
  // a new record takes a choice's option its address names, as a board's "+" in a column asks (`?status=Offen`)
  const params = new URL(c.req.url).searchParams;
  const start = Object.fromEntries(
    view.data.record === null
      ? view.data.table.fields.flatMap((field) => {
          const value = params.get(field.name);
          return field.type === "select" && value !== null && field.options.includes(value) ? [[field.name, value]] : [];
        })
      : [],
  );
  const title = view.data.record
    ? recordTitle(table, view.data.record, titles, view.data.titleField)
    : t.newRecordTitle({ record: table.recordName });
  const tableId = tableIdentity(view.data.base, view.data.table.name);
  return () => (
    <Layout
      context={gridsPageContext(base.id, tableId, view.data.record?.id)}
      c={c}
      fullWidth
      ui="v2"
      title={belowTable(base.id, table, `${title} · ${table.name}`)}
    >
      <RecordScreen
        base={base}
        bases={bases}
        table={table}
        tableId={tableId}
        record={view.data.record}
        start={start}
        titles={view.data.titles}
        titleField={view.data.titleField}
        factFields={view.data.factFields}
        people={view.data.people}
        history={view.data.history}
        changes={view.data.changes}
        timeZone={getDateConfig(c).timeZone ?? "UTC"}
        liveCursor={liveCursor}
      />
    </Layout>
  );
});
