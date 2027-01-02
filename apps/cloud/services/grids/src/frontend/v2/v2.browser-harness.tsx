import PageMenuButton from "@k2b/cloud/ssr/PageMenuButton";
import { installPageSwap } from "@k2b/ssr/nav";
import { LocaleProvider } from "@k2b/ui";
import { render } from "solid-js/web";
import type { Transfer } from "../../v2/transfer-contracts";
import {
  crowded,
  EMPTY_BASE,
  FIXTURE_NOW,
  FIXTURE_TIME_ZONE,
  SWITCHER,
  WERKSTATT_ACCESS,
  WERKSTATT_ACCOUNT_ACCESS,
  WERKSTATT_BASE,
  WERKSTATT_RETENTION,
  WERKSTATT_STORAGE,
} from "./_fixtures/bases";
import { werkstattBaseCode, werkstattCode } from "./_fixtures/code";
import { expiredFixture, manyExpiredFixture } from "./_fixtures/expired";
import { fixtureFieldsStore } from "./_fixtures/fields-store";
import { beyondConsole, sqlConsoleFixture } from "./_fixtures/sql";
import { templatesFixture } from "./_fixtures/templates";
import { largeTrashFixture, TRASH_TABLE, trashFixture } from "./_fixtures/trash";
import { PEOPLE, TABLE_CONFIGS, WERKSTATT, WERKSTATT_BASES } from "./_fixtures/werkstatt";
import BaseHome from "./bases/BaseHome";
import BaseSettings from "./bases/BaseSettings";
import { newBaseAsked } from "./bases/CreateBaseDialog";
import FirstStart from "./bases/FirstStart";
import Automations from "./code/Automations";
import BasePage from "./code/BasePage";
import ConfigPending from "./config/ConfigPending";
import FieldsScreen from "./config/FieldsScreen";
import { apiFieldsStore } from "./config/fields-store";
import RulesScreen, { type RulesScreenProps } from "./config/RulesScreen";
import { v2Messages } from "./messages";
import { BASE_SETTINGS_TABS, GRIDS_BASE } from "./paths";
import RecordScreen, { type RecordScreenProps } from "./record/RecordScreen";
import SqlConsole from "./sql/SqlConsole";
import TableScreen, { type TableScreenProps } from "./table/TableScreen";
import ExpiredScreen from "./trash/ExpiredScreen";
import TrashScreen from "./trash/TrashScreen";

/**
 * The Grids v2 screens for a browser test, rendered for the page's address as the server renders them, from the
 * fixtures of the base "Werkstatt". Each screen adds its address here. The base pages read the stored bases of
 * `_fixtures/bases.ts`; `?as=read` shows them to a reader, `?as=write` to an editor. `?lang=en` speaks English.
 */
const host = document.getElementById("root");
if (!host) throw new Error("Missing harness root");
const params = new URLSearchParams(location.search);
const automationBases = params.has("duplicate-base")
  ? [...SWITCHER, { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", name: "WERKSTATT" }]
  : SWITCHER;
// what the server page reads from its query, as it reads it
const query = Object.fromEntries(params);
const newAsked = query.new === "table" || query.new === "page" ? query.new : undefined;
const [baseId, tableId, area, configTab] = location.pathname.slice(GRIDS_BASE.length + 1).split("/");
const found = [WERKSTATT_BASE, EMPTY_BASE].find((base) => base.id === baseId);
// `?viele`: the base with more tables and longer changes than a screen holds
const stored = found && params.has("viele") ? crowded(found) : found;
const as = (["read", "write"] as const).find((level) => level === params.get("as"));
const base = stored && as ? { ...stored, permission: as } : stored;
const locale = params.get("lang") === "en" ? "en" : "de";
document.documentElement.lang = locale;
const settingsTab = tableId === "einstellungen" ? BASE_SETTINGS_TABS.find((tab) => tab === (area ?? "allgemein")) : undefined;
const nav = werkstattBaseCode();
const selected = nav.pages.find((item) => item.href === query.page);
const config = baseId === WERKSTATT.id ? TABLE_CONFIGS[tableId ?? ""] : undefined;
// the console's data, read once as the server would send it
const sqlData = params.has("jenseits")
  ? beyondConsole()
  : sqlConsoleFixture({
      empty: params.has("empty"),
      open: !params.has("draft"),
      worst: params.has("worst"),
      noTables: params.has("leer"),
    });
// The table and record pages read a real engine in the test (_fixtures/werkstatt-engine.ts): it serves their props.
const records =
  baseId === WERKSTATT.id && tableId !== undefined && tableId !== "einstellungen" && tableId !== "-" && area !== "konfiguration";
// the tab "Regeln" reads the same engine's rules where a test serves them; else it stays the pending tab below
const rulesTab = baseId === WERKSTATT.id && area === "konfiguration" && configTab === "regeln";
// the table and record pages move between each other as in Cloud, with the shell's page swap installed
if (records || rulesTab) installPageSwap();
const view =
  records || rulesTab
    ? await fetch(`/__grids-view${location.pathname}${location.search}`).then((response) => (response.ok ? response.json() : undefined))
    : undefined;
// the import the address names, read as the server page reads it (the test answers the transfers API)
const transfer: Transfer | undefined = query.import
  ? await fetch(`/api/grids/transfers/${query.import}`).then((response) => (response.ok ? response.json() : undefined))
  : undefined;
// `?bases=fail`: the switcher's list could not be read
const switcher = query.bases === "fail" ? [] : WERKSTATT_BASES;
const importing = transfer && { transfer, name: query.name, file: query.file };

performance.mark("grids-render-start");
// a test unmounts the page with `__k2GridsDispose()`, as leaving it in Cloud does, to see what still runs after
const dispose = render(
  () => (
    <LocaleProvider locale={locale}>
      {base && tableId === "-" && area === "papierkorb" && configTab === "frist" ? (
        // `?empty`, `?failed` and `?viele` (more than a page and the limit of 20); `?as=read` for a reader
        <ExpiredScreen
          base={base}
          bases={SWITCHER}
          page={
            params.has("failed")
              ? null
              : params.has("empty")
                ? { ...expiredFixture(), entries: [], records: 0, held: 0 }
                : params.has("viele")
                  ? manyExpiredFixture()
                  : expiredFixture()
          }
          after={params.get("after") ?? undefined}
          now={FIXTURE_NOW}
          timeZone={FIXTURE_TIME_ZONE}
        />
      ) : base && tableId === "-" && area === "seiten" && selected ? (
        <BasePage base={base} bases={SWITCHER} nav={nav} page={selected} />
      ) : base && tableId === "-" && area === "automationen" ? (
        // `?s=leer` a base without Code, `?s=verweigert` its newest run refused at the base, `?s=ohnezugriff` a member who
        // may not see it, `?as=read` a reader, `?dot` a Code that needs someone (a refused run needs someone too); `?tab=` opens a tab
        <Automations
          templateCode={params.get("s") === "vorlage"}
          base={base}
          bases={automationBases}
          code={werkstattCode({
            empty: ["leer", "vorlage"].includes(params.get("s") ?? ""),
            hidden: params.get("s") === "ohnezugriff",
            refused: params.get("s") === "verweigert",
            reader: params.get("as") === "read",
            tab: params.get("tab"),
          })}
          nav={werkstattBaseCode(
            params.has("dot") || params.get("s") === "verweigert",
            !["leer", "vorlage"].includes(params.get("s") ?? ""),
          )}
        />
      ) : baseId === "papierkorb" || (base && tableId === "-" && area === "papierkorb") ? (
        <TrashScreen
          base={baseId === "papierkorb" ? undefined : base}
          bases={params.has("no-active") ? [] : SWITCHER}
          draftsBase={params.get("base") ?? undefined}
          draftsTable={params.get("table") ?? undefined}
          table={baseId === "papierkorb" ? undefined : { ...TRASH_TABLE, name: params.get("table") ?? TRASH_TABLE.name }}
          page={
            params.has("failed")
              ? null
              : params.has("empty")
                ? { entries: [], next: null }
                : params.has("huge")
                  ? largeTrashFixture()
                  : trashFixture(baseId === "papierkorb", params.get("as") === "read" ? "read" : "admin", params.has("worst"))
          }
          after={params.get("after") ?? undefined}
          timeZone={FIXTURE_TIME_ZONE}
        />
      ) : base && tableId === "-" && area === "sql" ? (
        <SqlConsole base={base} bases={SWITCHER} data={sqlData} />
      ) : view && rulesTab ? (
        <RulesScreen base={WERKSTATT} bases={switcher} {...(view as Omit<RulesScreenProps, "base" | "bases">)} />
      ) : view && area === undefined ? (
        <TableScreen base={WERKSTATT} bases={switcher} {...(view as Omit<TableScreenProps, "base" | "bases">)} />
      ) : view ? (
        <RecordScreen
          base={WERKSTATT}
          bases={switcher}
          timeZone="Europe/Berlin"
          {...(view as Omit<RecordScreenProps, "base" | "bases" | "timeZone">)}
        />
      ) : !baseId ? (
        <FirstStart templates={templatesFixture} asked={newBaseAsked(query, templatesFixture)} importing={importing} />
      ) : base && !tableId ? (
        <BaseHome
          liveCursor={params.has("live") ? "0" : undefined}
          base={base}
          bases={SWITCHER}
          members={4}
          now={FIXTURE_NOW}
          timeZone={FIXTURE_TIME_ZONE}
          assistant={{ provider: "assistant", label: "Gustav" }}
          create={newAsked}
          newBase={newBaseAsked(query, templatesFixture)}
          importing={importing}
        />
      ) : base && settingsTab ? (
        <BaseSettings
          liveCursor={params.has("live") ? "0" : undefined}
          base={base}
          bases={SWITCHER}
          tab={settingsTab}
          entries={params.has("konten") ? WERKSTATT_ACCOUNT_ACCESS : WERKSTATT_ACCESS}
          // `?stumm`: rsql and the retention tables cannot answer
          storage={params.has("stumm") ? null : WERKSTATT_STORAGE}
          retention={params.has("stumm") ? null : WERKSTATT_RETENTION}
          expired={params.has("stumm") ? null : { records: 10, held: 2 }}
          now={FIXTURE_NOW}
          timeZone={FIXTURE_TIME_ZONE}
        />
      ) : area === "konfiguration" && config && configTab === "regeln" ? (
        <ConfigPending base={WERKSTATT} bases={switcher} config={config} tab="regeln" />
      ) : area === "konfiguration" && config ? (
        <FieldsScreen
          liveCursor={params.has("live") ? "0" : undefined}
          base={WERKSTATT}
          bases={switcher}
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
        />
      ) : (
        <p>unknown harness address</p>
      )}
    </LocaleProvider>
  ),
  host,
);
Object.assign(window, { __k2GridsDispose: dispose });

performance.mark("grids-render-end");

// The shell's islands do not load in these pictures. Where the page gives the phone bar its menu "…" (the test marks the
// shell, as the page's server render does), the shell's own button runs, as its island does on a v2 page in Cloud.
const pageMenuSlot = document.querySelector(".layout-shell-content[data-page-menu] .layout-header-page-menu");
if (pageMenuSlot) {
  const own = document.createElement("span");
  own.style.display = "contents";
  pageMenuSlot.replaceWith(own);
  render(
    () => (
      <LocaleProvider locale={locale}>
        <PageMenuButton hostsMenu />
      </LocaleProvider>
    ),
    own,
  );
}
