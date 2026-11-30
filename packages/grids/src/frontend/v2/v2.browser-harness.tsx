import { LocaleProvider } from "@k2b/ui";
import { render } from "solid-js/web";
import { INVOICE_VIEWS, invoiceDetail, neighboursOf } from "./_fixtures/rechnungen";
import { PEOPLE, TABLE_CONFIGS, WERKSTATT } from "./_fixtures/werkstatt";
import FieldsScreen from "./config/FieldsScreen";
import { GRIDS_V2_BASE } from "./paths";
import RecordScreen from "./record/RecordScreen";
import { invoicePage } from "./table/data";
import { invoiceQuery } from "./table/query";
import TableScreen from "./table/TableScreen";

/**
 * The Grids v2 screens for a browser test, rendered for the page's address as the server renders them, from the
 * fixtures of the base "Werkstatt". Each screen adds its address here.
 */
const host = document.getElementById("root");
if (!host) throw new Error("Missing harness root");
const params = new URLSearchParams(location.search);
const [baseId, tableId, area] = location.pathname.slice(GRIDS_V2_BASE.length + 1).split("/");
const config = baseId === WERKSTATT.id ? TABLE_CONFIGS[tableId ?? ""] : undefined;

render(
  () => (
    <LocaleProvider locale="de">
      {area === undefined && config && tableId === "rechnungen" ? (
        (() => {
          const state = invoiceQuery("de").parse(params).state;
          return <TableScreen base={WERKSTATT} config={config} views={INVOICE_VIEWS} state={state} page={invoicePage(state)} />;
        })()
      ) : area !== undefined && area !== "konfiguration" && config && invoiceDetail(area) ? (
        <RecordScreen base={WERKSTATT} config={config} detail={invoiceDetail(area)!} neighbours={neighboursOf(area)} />
      ) : area === "konfiguration" && config ? (
        <FieldsScreen base={WERKSTATT} config={config} field={params.get("field") ?? undefined} person={{ ...PEOPLE.anna }} />
      ) : (
        <p>unknown harness address</p>
      )}
    </LocaleProvider>
  ),
  host,
);
