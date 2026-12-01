import { LocaleProvider } from "@k2b/ui";
import { render } from "solid-js/web";
import { EMPTY_BASE, FIXTURE_NOW, FIXTURE_TIME_ZONE, SWITCHER, WERKSTATT_ACCESS, WERKSTATT_BASE } from "./_fixtures/bases";
import { fixtureFieldsStore } from "./_fixtures/fields-store";
import { INVOICE_VIEWS, invoiceDetail, neighboursOf } from "./_fixtures/rechnungen";
import { FORMULA_EXAMPLES, PEOPLE, TABLE_CONFIGS, WERKSTATT } from "./_fixtures/werkstatt";
import BaseHome from "./bases/BaseHome";
import BaseSettings from "./bases/BaseSettings";
import FirstStart from "./bases/FirstStart";
import FieldsScreen from "./config/FieldsScreen";
import { apiFieldsStore } from "./config/fields-store";
import { v2Messages } from "./messages";
import { BASE_SETTINGS_TABS, GRIDS_V2_BASE } from "./paths";
import RecordScreen from "./record/RecordScreen";
import { invoicePage } from "./table/data";
import { invoiceQuery } from "./table/query";
import TableScreen from "./table/TableScreen";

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
// Worst-case values enter through the screens' data boundary, only in this test harness.
const worst = params.get("variant") === "worst";
const names = ["Aleksandra Wiśniewska-Kowalczyk", "ZweiradwerkstattBodenseeErsatzteilversorgung", "李明 🚲", "J"];
const detail = area ? invoiceDetail(area) : undefined;
const record =
  detail && worst
    ? {
        ...detail,
        invoice: { ...detail.invoice, customer: { ...detail.invoice.customer, name: names[0]! } },
        zustaendig: [{ kind: "account" as const }, { kind: "group" as const, name: "Ersatzteilversorgung und Werkstattkoordination" }],
        lines: detail.lines.map((line, index) => ({ ...line, bezeichnung: names[index % names.length]! })),
        history: detail.history.map((entry) => ({ ...entry, who: { ...entry.who, name: names[0]! } })),
      }
    : detail;

render(
  () => (
    <LocaleProvider locale="de">
      {area === undefined && config && tableId === "rechnungen" ? (
        (() => {
          const state = invoiceQuery("de").parse(params).state;
          const page = invoicePage(state);
          if (worst)
            page.rows = page.rows.map((row, index) => ({ ...row, customer: { ...row.customer, name: names[index % names.length]! } }));
          return <TableScreen base={WERKSTATT} config={config} views={INVOICE_VIEWS} state={state} page={page} />;
        })()
      ) : area !== undefined && area !== "konfiguration" && config && record ? (
        <RecordScreen base={WERKSTATT} config={config} detail={record} neighbours={neighboursOf(area)} />
      ) : !baseId ? (
        <FirstStart />
      ) : base && !tableId ? (
        <BaseHome
          liveCursor={params.has("live") ? "0" : undefined}
          base={base}
          bases={SWITCHER}
          members={4}
          now={FIXTURE_NOW}
          timeZone={FIXTURE_TIME_ZONE}
          create={params.get("new") === "table"}
        />
      ) : base && settingsTab ? (
        <BaseSettings
          liveCursor={params.has("live") ? "0" : undefined}
          base={base}
          bases={SWITCHER}
          tab={settingsTab}
          entries={WERKSTATT_ACCESS}
        />
      ) : area === "konfiguration" && config ? (
        <FieldsScreen
          liveCursor={params.has("live") ? "0" : undefined}
          base={WERKSTATT}
          config={config}
          field={params.get("field") ?? undefined}
          store={
            params.has("live")
              ? apiFieldsStore(
                  WERKSTATT.id,
                  config.id,
                  () => v2Messages.resolve(["de"]).t,
                  () => "de",
                )
              : fixtureFieldsStore(
                  config,
                  { ...PEOPLE.anna },
                  () => v2Messages.resolve(["de"]).t,
                  () => "de",
                )
          }
          examples={FORMULA_EXAMPLES}
        />
      ) : (
        <p>unknown harness address</p>
      )}
    </LocaleProvider>
  ),
  host,
);
