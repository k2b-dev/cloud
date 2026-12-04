import { createSignal, Match, Switch } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Bar, Button, FilterBar, List, Menu, Pane, RecordHead, Row, Steps, Tabs, Text, VirtualList, Workspace } from "../src/v2";
import { defineListQuery, field, type ListQueryStateOf } from "../src/v2/list-query";

// Small reports of the Warenfluss team about Row, Steps, RecordHead and Tabs (src/v2/row-small.browser.test.ts), one
// screen each (`__k2RowScene`, set before the script runs):
// - "record": a record's head, its steps and its rows one under the other (their left edges); rows with "…" at the
//   end, alone and after a second symbol (their fingers' areas at the row's edge and between them), rows whose title is
//   a link, in rows of one, two and three lines and longer than its cut line, after words (one with a line break in
//   them) and beside a second link (its focus ring, the row's height), and rows with a time (the baseline of title and
//   time);
// - "virtual": rows of two lines in a VirtualList (cut by the slot's own rules, not by a three-line row's), links in their
//   title and second line, short and longer than the line, after "Von " or words with a line break (slots, cut lines
//   and the focus ring);
// - "tabs": the views of a list in its head (the height of the tabs' row on the phone);
// - "block": the same with the list's filters, one block with the tabs.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2RowScene?: "record" | "virtual" | "block" | "tabs";
  }
}

const SENTENCE =
  "Sammelrechnung Werkstatt: Restaurierung Kommode, Vitrine und Spiegel für Frau Brandt, mit Anlieferung, Aufbau, Politur der Beschläge und neuem Glas in der Vitrine, nach Absprache vom 12. November";
const LONG = `${SENTENCE} ${SENTENCE}`;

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
    <Row
      icon="receipt"
      lines={[<Text href="#lang">{`Beleg 2026-122 ${LONG}`}</Text>, "Kasse 1", "Gutschrift an Frau Brandt"]}
      time="Gestern"
    />
    <Row
      icon="cash"
      lines={["Barverkauf Spiegel"]}
      time="13:02"
      end={
        <>
          <Button icon="pin" label="Buchung anheften" variant="ghost" />
          {more()}
        </>
      }
    />
    <Row
      icon="cash"
      lines={["Barverkauf Lampe"]}
      time="13:20"
      end={
        <>
          <Button icon="pin" label="Lampe anheften" variant="ghost" />
          <Button icon="share" label="Lampe teilen" variant="ghost" />
          {more()}
        </>
      }
    />
    <Row
      icon="receipt"
      lines={[
        <>
          Von <Text href="#von">{`Kunde ${LONG}`}</Text>
        </>,
        "Kasse 3",
        "Anzahlung",
      ]}
      time="Gestern"
    />
    <Row
      icon="receipt"
      lines={[
        <>
          {"Von\nImport "}
          <Text href="#import">{`Lieferant ${LONG}`}</Text>
        </>,
        "Kasse 3",
        "Anzahlung",
      ]}
      time="Gestern"
    />
    <Row
      icon="receipt"
      lines={[
        <>
          <Text href="#erst">{`Beleg A ${SENTENCE}`}</Text> und <Text href="#zweit">{`Beleg B ${SENTENCE}`}</Text>
        </>,
        "Kasse 3",
        "Sammelbeleg",
      ]}
      time="Gestern"
    />
    <Row
      icon="receipt"
      lines={[
        <Text href="#meta" type="meta">
          Beleg 2026-124
        </Text>,
        "Kasse 2",
        "Gutschrift",
      ]}
      time="Gestern"
    />
    <Row
      icon="receipt"
      lines={[
        <>
          Gutschrift an{" "}
          <Text href="#ott" type="meta" weight="strong">
            Herrn Ott
          </Text>
        </>,
        "Kasse 2",
        "Rückgabe",
      ]}
      time="Gestern"
    />
  </List>
);

const receipts = Array.from({ length: 40 }, (_, index) => ({ id: `v${index}`, long: index % 2 === 1 }));

const Virtual = () => (
  <Pane label="Belege">
    <VirtualList label="Belege" items={receipts} rowKey={(receipt) => receipt.id} restoreKey="row-small" lines={2}>
      {(receipt) => (
        <Row
          icon="receipt"
          lines={[
            <Text href={`#${receipt.id}`}>{`Beleg ${receipt.id}${receipt.long ? ` ${LONG}` : ""}`}</Text>,
            <>
              {receipt.long ? "Von\nImport " : "Von "}
              <Text href={`#${receipt.id}-kasse`}>{`Kasse ${receipt.id}${receipt.long ? ` ${LONG}` : ""}`}</Text>
            </>,
          ]}
          time="Gestern"
          end={more()}
        />
      )}
    </VirtualList>
  </Pane>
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
          <Match when={window.__k2RowScene === "virtual"}>
            <Virtual />
          </Match>
        </Switch>
      </Workspace>
    </LocaleProvider>
  ),
  root,
);
window.__k2Mounted = true;
