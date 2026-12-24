import { type AuthContext, auth, getDateConfig, getLocale, hasPermission } from "@k2b/cloud/server";
import { Layout } from "@k2b/cloud/ssr";
import { readTableLayout } from "@k2b/ui/v2";
import type { Context } from "hono";
import { ssr } from "../../../config";
import type { BaseCaller } from "../../../v2/access";
import { baseCaller } from "../../../v2/access";
import { gridsLive } from "../../../v2/live";
import { tableView } from "../../../v2/record-views";
import { gridsPageContext, tableIdentity } from "../../../v2/resource-context";
import { frameBase } from "../bases/frame-base";
import { basesMessages } from "../bases/messages";
import { type BaseCodeRead, startBaseCode } from "../code/code-nav";
import { type ViewTable, viewTable } from "../record-values";
import { viewMessages } from "../views/messages";
import { type OpenedView, resolveView, viewScreen, viewTabs } from "../views/page";
import { pageQueryOf, type TableListState, tableQuery } from "./query";
import type { TableScreenProps } from "./TableScreen";
import TableScreen from "./TableScreen.island";

/**
 * What a table's page shows as a table: the list state of the address, or of the saved view it opened (`opened`, with
 * its filters, order and grouping), and the first page of records read with it. The page renders exactly this; a test
 * reads it through the same function. Reading needs Read on the base.
 */
export async function tablePageProps<E extends AuthContext>(
  c: Context<E>,
  opened: OpenedView | null,
  liveCursor?: string,
  /** The base's Code for the sidebar, started before the page's reads (`startBaseCode`). */
  code?: BaseCodeRead,
): Promise<(TableScreenProps & { tableId?: string }) | Response> {
  const locale = getLocale(c);
  const caller: BaseCaller = baseCaller(auth.getAuthority(c));
  const baseId = c.req.param("baseId") ?? "";
  const params = new URL(c.req.url).searchParams;
  let parsed: { table: ViewTable; state: TableListState } | undefined;
  const view = await tableView(
    baseId,
    c.req.param("tableId") ?? "",
    (table, schemaVersion) => {
      // the permission is checked before: the base answered, so the caller reads it
      const shown = viewTable(table, [], schemaVersion, false);
      // the saved view the address opened brings its own state (its query, or the address's own one); else the address.
      const state = opened ? opened.state : tableQuery(baseId, shown, locale).parse(params).state;
      parsed = { table: shown, state };
      return pageQueryOf(shown, state);
    },
    caller,
  );
  if (!view.ok) return ssr.error(c, view.error.status);
  const table = viewTable(view.data.table, view.data.tables, view.data.schemaVersion, hasPermission(view.data.base.permission, "write"));
  const timeZone = getDateConfig(c).timeZone ?? "UTC";
  const page = view.data.page;
  const nav = await code?.settle(view.data.base.permission === "admin");
  const tableId = tableIdentity(view.data.base, view.data.table.name);
  // A new table with the same name has a different lifetime and starts with its own layout.
  const key = tableId && `grids-${tableId}`;
  return {
    tableId,
    ...(key ? { layout: { key, initial: readTableLayout(c.req.header("cookie"), key) } } : {}),
    base: frameBase(view.data.base, basesMessages.resolve([locale]).t.tables, nav),
    bases: opened?.bases ?? [],
    table,
    titleField: opened?.titleField ?? null,
    state: parsed!.state,
    page,
    today: new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date()),
    timeZone,
    ...(liveCursor === undefined ? {} : { liveCursor }),
    ...(opened
      ? {
          views: {
            tabs: viewTabs(opened, viewMessages.resolve([locale]).t.wholeTable, { total: page.total, open: page.matching }),
            open: opened.view?.id ?? "",
            query: opened.viewQuery,
            calendar: opened.display.calendar.start !== null,
          },
        }
      : {}),
  };
}

/**
 * A table's view in Grids v2: the server reads the filters, the order and the grouping from the address, or from the
 * saved view it names, by the table's fields and renders the first page of its records with the groups' sums; nothing
 * loads after the first picture. A saved view of tiles or a calendar, or one shown so with `art`, renders as that kind
 * (slice 8).
 */
export default ssr<AuthContext>(async (c) => {
  const code = startBaseCode(c, c.req.param("baseId") ?? "");
  const opened = await resolveView(c);
  if (opened instanceof Response) return opened;
  const liveCursor = await gridsLive.cursor();
  if (opened && opened.kind !== "table") {
    const nav = await code.settle(opened.base.permission === "admin");
    return viewScreen(c, nav ? { ...opened, frame: { ...opened.frame, code: nav } } : opened, liveCursor);
  }
  const props = await tablePageProps(c, opened, liveCursor, code);
  if (props instanceof Response) return props;
  const { tableId, ...screen } = props;
  return () => (
    <Layout context={gridsPageContext(props.base.id, tableId)} c={c} fullWidth ui="v2" title={props.table.name} headTitle="page">
      <TableScreen {...screen} />
    </Layout>
  );
});
