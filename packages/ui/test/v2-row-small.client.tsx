import { createSignal, Match, Switch } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Bar, FilterBar, List, Menu, Pane, RecordHead, Row, Steps, Tabs, Text, Workspace } from "../src/v2";
import { defineListQuery, field, type ListQueryStateOf } from "../src/v2/list-query";

// Small reports of the Warenfluss team about Row, Steps, RecordHead and Tabs (src/v2/row-small.browser.test.ts), one
// screen each (`__k2RowScene`, set before the script runs):
// - "record": a record's head, its steps and its rows one under the other (their left edges); rows with "…" at the
//   end (its finger's area at the window's edge), rows whose title is a link, in rows of one, two and three lines (its
//   focus ring), and rows with a time (the baseline of title and time);
// - "tabs": the views of a list in its head (the height of the tabs' row on the phone);
// - "block": the same with the list's filters, one block with the tabs.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2RowScene?: "record" | "block" | "tabs";
  }
}

const query = defineListQuery({
  key: "kasse",
  fields: {
    kind: field.choice({
      label: "Art",
      options: [
        { value: "in", label: "Einnahme" },
        { value: "out", label: "Ausgabe" },
      ],
      common: true,
    }),
  },
  sort: { options: { day: { label: "Tag" } }, default: { field: "day", direction: "desc" } },
});

const more = () => <Menu label="Mehr zur Buchung" items={[{ label: "Stornieren", icon: "x" }]} />;

const Rows = () => (
  <List label="Buchungen">
    <Row icon="cash" lines={["Barverkauf Kommode"]} time="09:42" end={more()} />
    <Row icon="cash" lines={["Anzahlung Vitrine", "Beleg 2026-118"]} time="10:05" end={more()} href="#vitrine" />
    <Row icon="cash" lines={["Einlage Wechselgeld"]} time="11:20" href="#einlage" />
    <Row
      icon="cash"
      lines={["Entnahme Porto"]}
      time="12:10"
      action={{ label: "Mehr zur Entnahme", icon: "dots", items: [{ label: "Stornieren" }] }}
    />
    <Row
      icon="cash"
      lines={["Entnahme Bank", "Kasse 1"]}
      time="12:15"
      action={{ label: "Mehr zur Bank", icon: "dots", items: [{ label: "Stornieren" }] }}
    />
    <Row icon="receipt" lines={[<Text href="#beleg">Beleg 2026-119</Text>]} time="11:48" />
    <Row icon="receipt" lines={["Rückgabe Spiegel", "Gutschrift an Frau Brandt"]} time="Gestern" />
    <Row
      icon="receipt"
      lines={[<Text href="#drei">Beleg 2026-120</Text>, "Kasse 1", "Gutschrift an Herrn Ott"]}
      time="Gestern"
      end={more()}
    />
    <Row icon="receipt" lines={[<Text href="#zwei">Beleg 2026-121</Text>, "Kasse 2"]} time="Gestern" />
  </List>
);

const Record = () => (
  <Pane
    label="Kasse"
    head={<RecordHead mark={{ icon: "cash-register", color: "#0f766e" }} name="Kasse Laden" meta="Tagesabschluss offen" />}
  >
    <Steps
      label="Tagesabschluss"
      items={[
        { label: "Gezählt", state: "done", meta: "08:00" },
        { label: "Geprüft", state: "now" },
        { label: "Gebucht", state: "next" },
      ]}
    />
    <Rows />
  </Pane>
);

const Views = () => {
  const [state, setState] = createSignal<ListQueryStateOf<typeof query>>(query.parse("").state);
  return (
    <Pane
      label="Buchungen"
      head={
        <Bar
          start={
            <Tabs
              label="Ansichten"
              items={[
                { label: "Heute", count: 4, href: "#heute", current: true },
                { label: "Woche", count: 31, href: "#woche" },
              ]}
            />
          }
        />
      }
      status={window.__k2RowScene === "block" ? <FilterBar query={query} state={state()} onChange={setState} /> : undefined}
    >
      <Rows />
    </Pane>
  );
};

const root = document.getElementById("root");
if (!root) throw new Error("row small: #root is missing");
render(
  () => (
    <LocaleProvider locale="de">
      <Workspace>
        <Switch fallback={<Record />}>
          <Match when={window.__k2RowScene === "block" || window.__k2RowScene === "tabs"}>
            <Views />
          </Match>
        </Switch>
      </Workspace>
    </LocaleProvider>
  ),
  root,
);
window.__k2Mounted = true;
