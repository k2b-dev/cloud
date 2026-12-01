import { INVOICE_VIEWS, invoiceDetail, neighboursOf } from "./_fixtures/rechnungen";
import RecordScreen from "./record/RecordScreen";
import { invoicePage } from "./table/data";
import { invoiceQuery } from "./table/query";
import TableScreen from "./table/TableScreen";
import { LocaleProvider } from "@k2b/ui";
import { render } from "solid-js/web";
import { EMPTY_BASE, FIXTURE_NOW, FIXTURE_TIME_ZONE, SWITCHER, WERKSTATT_ACCESS, WERKSTATT_BASE } from "./_fixtures/bases";
import { fixtureFieldsStore } from "./_fixtures/fields-store";
import { FORMULA_EXAMPLES, PEOPLE, TABLE_CONFIGS, WERKSTATT } from "./_fixtures/werkstatt";
import BaseHome from "./bases/BaseHome";
import BaseSettings from "./bases/BaseSettings";
import FirstStart from "./bases/FirstStart";
import FieldsScreen from "./config/FieldsScreen";
import { v2Messages } from "./messages";
import { BASE_SETTINGS_TABS, GRIDS_V2_BASE } from "./paths";

/**
 * The Grids v2 screens for a browser test, rendered for the page's address as the server renders them, from the
 * fixtures of the base "Werkstatt". Each screen adds its address here. The base pages read the stored bases of
 * `_fixtures/bases.ts`; `?as=read` shows them to a reader.
 */
const host = document.getElementById("root");
if (!host) throw new Error("Missing harness root");
const params = new URLSearchParams(location.search);
const [baseId, tableId, area] = location.pathname.slice(GRIDS_V2_BASE.length + 1).split("/");
const stored = [WERKSTATT_BASE, EMPTY_BASE].find((base) => base.id === baseId);
const base = stored && params.get("as") === "read" ? { ...stored, permission: "read" as const } : stored;
const settingsTab = tableId === "einstellungen" ? BASE_SETTINGS_TABS.find((tab) => tab === (area ?? "allgemein")) : undefined;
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
      ) : !baseId ? (
        <FirstStart />
      ) : base && !tableId ? (
        <BaseHome
          base={base}
          bases={SWITCHER}
          members={4}
          now={FIXTURE_NOW}
          timeZone={FIXTURE_TIME_ZONE}
          create={params.get("new") === "table"}
        />
      ) : base && settingsTab ? (
        <BaseSettings base={base} bases={SWITCHER} tab={settingsTab} entries={WERKSTATT_ACCESS} />
      ) : area === "konfiguration" && config ? (
        <FieldsScreen
          base={WERKSTATT}
          config={config}
          field={params.get("field") ?? undefined}
          store={fixtureFieldsStore(
            config,
            { ...PEOPLE.anna },
            () => v2Messages.resolve(["de"]).t,
            () => "de",
          )}
          examples={FORMULA_EXAMPLES}
        />
      ) : (
        <p>unknown harness address</p>
      )}
    </LocaleProvider>
  ),
  host,
);
