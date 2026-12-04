import { type AuthContext, getDateConfig, getLocale, hasPermission } from "@k2b/cloud/server";
import { Layout } from "@k2b/cloud/ssr";
import { ssr } from "../../../config";
import { gridsLive } from "../../../service/live";
import type { BaseCaller } from "../../../v2/access";
import { tableView } from "../../../v2/record-views";
import { frameBase } from "../bases/frame-base";
import { basesMessages } from "../bases/messages";
import { type ViewTable, viewTable } from "../record-values";
import { resolveView, viewScreen } from "../views/page";
import { pageQueryOf, type TableListState, tableQuery } from "./query";
import TableScreen from "./TableScreen.island";

/**
 * A table's view in Grids v2: the server reads the filters, the order and the grouping from the address by the table's
 * fields and renders the first page of its records with the groups' sums; nothing loads after the first picture.
 * Reading needs Read on the base.
 */
export default ssr<AuthContext>(async (c) => {
  // a saved view of tiles or a calendar, or one shown so with `art`, renders as that kind (slice 8)
  const opened = await resolveView(c);
  if (opened instanceof Response) return opened;
  if (opened && opened.kind !== "table") return viewScreen(c, opened, await gridsLive.cursor());
  const locale = getLocale(c);
  const caller: BaseCaller = { actor: c.get("actor"), accessSubject: c.get("accessSubject") };
  const baseId = c.req.param("baseId") ?? "";
  const liveCursor = await gridsLive.cursor();
  const params = new URL(c.req.url).searchParams;
  let parsed: { table: ViewTable; state: TableListState } | undefined;
  const view = await tableView(
    baseId,
    c.req.param("tableId") ?? "",
    (table, schemaVersion) => {
      // the permission is checked before: the base answered, so the caller reads it
      const shown = viewTable(table, [], schemaVersion, false);
      const { state } = tableQuery(baseId, shown, locale).parse(params);
      parsed = { table: shown, state };
      return pageQueryOf(shown, state);
    },
    caller,
  );
  if (!view.ok) return ssr.error(c, view.error.status);
  const state = parsed!.state;
  const table = viewTable(view.data.table, view.data.tables, view.data.schemaVersion, hasPermission(view.data.base.permission, "write"));
  const base = frameBase(view.data.base, basesMessages.resolve([locale]).t.tables);
  const timeZone = getDateConfig(c).timeZone ?? "UTC";
  const today = new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date());
  return () => (
    <Layout c={c} fullWidth ui="v2" title={table.name} headTitle="page">
      <TableScreen
        base={base}
        table={table}
        state={state}
        page={view.data.page}
        today={today}
        timeZone={timeZone}
        liveCursor={liveCursor}
      />
    </Layout>
  );
});
