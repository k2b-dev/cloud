import { type AuthContext, getLocale } from "@k2b/cloud/server";
import { Layout } from "@k2b/cloud/ssr";
import { ssr } from "../../../config";
import { gridsLive } from "../../../service/live";
import { INVOICE_VIEWS } from "../_fixtures/rechnungen";
import { TABLE_CONFIGS, WERKSTATT } from "../_fixtures/werkstatt";
import { resolveView, viewScreen } from "../views/page";
import { invoicePage } from "./data";
import { invoiceQuery } from "./query";
import TableScreen from "./TableScreen.island";

/**
 * A table's view in Grids v2, from the fixtures of "Werkstatt › Rechnungen" until the engine's API (slice 6b) answers:
 * the server reads the filters, the order and the grouping from the address and renders the first page of the rows
 * with the groups' sums; nothing loads after the first picture.
 */
export default ssr<AuthContext>(async (c) => {
  // a real base's view: tiles and calendars render here; the table kind waits for the engine's table view (slice 6b)
  const opened = await resolveView(c);
  if (opened instanceof Response) return opened;
  // the live cursor before the records are read, so a change in between reaches the screen
  if (opened && opened.kind !== "table") return viewScreen(c, opened, await gridsLive.cursor());
  const locale = getLocale(c);
  const config = c.req.param("baseId") === WERKSTATT.id && c.req.param("tableId") === "rechnungen" ? TABLE_CONFIGS.rechnungen : undefined;
  if (!config) return ssr.error(c, 404);
  const { state } = invoiceQuery(locale).parse(new URL(c.req.url).searchParams);
  const page = invoicePage(state);
  return () => (
    <Layout c={c} fullWidth ui="v2" title={config.name}>
      <TableScreen base={WERKSTATT} config={config} views={INVOICE_VIEWS} state={state} page={page} />
    </Layout>
  );
});
