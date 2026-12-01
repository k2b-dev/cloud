import type { AuthContext } from "@k2b/cloud/server";
import { Layout } from "@k2b/cloud/ssr";
import { ssr } from "../../../config";
import { invoiceDetail, neighboursOf } from "../_fixtures/rechnungen";
import { TABLE_CONFIGS, WERKSTATT } from "../_fixtures/werkstatt";
import RecordScreen from "./RecordScreen.island";

/**
 * A record of Grids v2, from the fixtures of "Werkstatt › Rechnungen" until the engine's API (slice 6b) answers: the
 * server renders the whole record with its list and its Verlauf; nothing loads after the first picture.
 */
export default ssr<AuthContext>(async (c) => {
  const config = c.req.param("baseId") === WERKSTATT.id && c.req.param("tableId") === "rechnungen" ? TABLE_CONFIGS.rechnungen : undefined;
  const detail = config ? invoiceDetail(c.req.param("recordId") ?? "") : undefined;
  if (!config || !detail) return ssr.error(c, 404);
  return () => (
    <Layout c={c} fullWidth ui="v2" title={`${config.recordName} · ${detail.invoice.number ?? detail.invoice.customer.name}`}>
      <RecordScreen base={WERKSTATT} config={config} detail={detail} neighbours={neighboursOf(detail.invoice.id)} />
    </Layout>
  );
});
