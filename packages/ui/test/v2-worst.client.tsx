import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Bar, Button, Cells, Chip, Cut, Input, List, Menu, Notice, Pane, Row, Select, Table, Tabs, Text, Workspace } from "../src/v2";

// Worst-case states of v2 primitives that change after the page is live (break-ui 25.11., review of #4210): a note that
// grows, a tab that becomes the open one, words cut in the middle in a narrow box, an amount among a row's marks.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    /** Adds two lines to the note. */
    __k2GrowNote?: () => void;
    /** Opens the tab of this name. */
    __k2OpenTab?: (label: string) => void;
  }
}

const [note, setNote] = createSignal(["Erste Zeile", "Zweite Zeile", "Dritte Zeile", "Vierte Zeile"].join("\n"));
window.__k2GrowNote = () => setNote((text) => `${text}\nFünfte Zeile\nSechste Zeile`);
const views = ["Alle", "Handlungsbedarf", "Mir zugewiesen", "Wartet auf Antwort", "Erledigt", "Archiv", "Entwürfe"];
const [current, setCurrent] = createSignal("Alle");
window.__k2OpenTab = setCurrent;

const root = document.getElementById("root");
if (!root) throw new Error("worst: #root is missing");
// `<body data-case="table">`: a folder as a large table (Files), in groups, whose phone rows carry a date
const files = [
  { id: "f1", name: "Angebote", kind: "Ordner", detail: "Ordner · Link", changed: "25.11.2026, 14:32" },
  { id: "f2", name: "Zuschnitt Küchenfront.dxf", kind: "Dateien", detail: "1.000 KB · Team", changed: "1.11.2026, 09:05" },
  {
    id: "f3",
    name: "Stripe Zahlungen",
    kind: "Dateien",
    detail: `{"id":"evt_3QxK8m","type":"payment_intent.succeeded","data":${"x".repeat(240)}}`,
    changed: "heute, 11:26",
  },
];
const [picked, setPicked] = createSignal<readonly string[]>([]);
const [marked, setMarked] = createSignal(true);
// `<body data-case="head">`: a head on the phone that holds views, a search, a filter and two deeds that keep their words
const scenario = document.body.dataset.case;
// `<body data-case="rows">`: endpoints whose second line is an address of 300 characters without a break, beside a deed
const address = `https://cloud.example.test/tools/api/webhooks/receive/${"segmentwithoutanybreak".repeat(12)}`;
const hyphened = `https://cloud.example.test/tools/api/webhooks/receive/${"segment-with-breaks-".repeat(12)}end`;
if (scenario === "rows")
  render(
    () => (
      <Workspace>
        <Pane label="Spalte">
          <List label="Endpunkte">
            <Row
              icon="webhook"
              lines={["Zahlungseingänge der Buchhaltung", address]}
              meta="123.456 Anfragen"
              time="zuletzt heute, 11:29"
              action={{ label: "Adresse kopieren", icon: "copy", onClick: () => undefined }}
            />
            <Row icon="webhook" lines={["Stripe Zahlungen", hyphened]} time="heute, 11:26" marks={<Chip status="ok">POST</Chip>} />
            <Row
              icon="webhook"
              lines={[
                "Protokoll",
                <a class="k2-link" href="#protokoll">
                  Letzte Anfragen öffnen
                </a>,
              ]}
              time="heute, 11:20"
            />
          </List>
        </Pane>
      </Workspace>
    ),
    root,
  );
// `<body data-case="deeds">`: rows with a deed of their own, marks and a "…", of three lines and of two (Core's
// domains, merge of #4210 with #4174): on the phone the deed moves under the lines, and line 3 and the marks keep theirs
else if (scenario === "deeds")
  render(
    () => (
      <Workspace>
        <Pane label="Spalte">
          <List label="Domains">
            <Row
              icon="world"
              lines={["lager.example.test", "Hauptdomain", "certificate has expired for lager.example.test since yesterday"]}
              marks={
                <>
                  <Chip status="bad">DNS</Chip>
                  <Chip status="bad">Zertifikat</Chip>
                </>
              }
              action={{ label: "Prüfen", icon: "refresh", onClick: () => undefined }}
              end={<Menu label="Aktionen für lager.example.test" items={[{ label: "Entfernen", onClick: () => undefined }]} />}
            />
            <Row
              icon="world"
              lines={["shop.example.test", "geprüft vor 12 Minuten, alle drei Schritte ohne Befund"]}
              marks={<Chip status="ok">Erreichbar</Chip>}
              action={{ label: "Prüfen", icon: "refresh", onClick: () => undefined }}
              end={<Menu label="Aktionen für shop.example.test" items={[{ label: "Entfernen", onClick: () => undefined }]} />}
            />
            <Row
              icon="world"
              lines={["kasse.example.test", "Hauptdomain", "certificate has expired for kasse.example.test since last week"]}
              time="09:41"
              marks={<Chip status="bad">Zertifikat</Chip>}
              action={{ label: "Prüfen", icon: "refresh", onClick: () => undefined }}
              end={<Menu label="Aktionen für kasse.example.test" items={[{ label: "Entfernen", onClick: () => undefined }]} />}
            />
            <Row
              icon="world"
              lines={[
                "archiv.example.test",
                "Weiterleitung auf lager.example.test",
                "geprüft vor 3 Minuten, alle drei Schritte ohne Befund",
              ]}
              action={{ label: "Prüfen", icon: "refresh", onClick: () => undefined }}
              end={<Menu label="Aktionen für archiv.example.test" items={[{ label: "Entfernen", onClick: () => undefined }]} />}
            />
          </List>
        </Pane>
      </Workspace>
    ),
    root,
  );
// `<body data-case="setting">`: a setting as a row of two lines with its control at the end and a long hint (Core's
// profile, merge of #4210 with #4173), and key numbers with their history in cells narrower than the history (the
// operations overview beside its second pane)
else if (scenario === "setting")
  render(
    () => (
      <Workspace>
        <Pane.Split>
          <Pane label="Spalte">
            <Cells>
              <Cells.Cell
                icon="alert-circle"
                label="Serverfehler"
                value={<Text tone="bad">311</Text>}
                meta="0,68 % von 45.530 Anfragen"
                trend={{ values: Array.from({ length: 48 }, (_, hour) => (hour * 7) % 13), label: "Serverfehler je halbe Stunde" }}
              />
              <Cells.Cell icon="apps" label="Apps online" value="11/12" />
              <Cells.Cell icon="player-play" label="Läufe" value="3.482" />
              <Cells.Cell icon="clock" label="Antwortzeit" value="182 ms" />
            </Cells>
            <List label="Bildschirm">
              <Row
                lines={["Sichtschutz", "Verdeckt den Bildschirm nach dieser Zeit ohne Eingabe, auch während einer Freigabe."]}
                end={
                  <Select
                    label="Sichtschutz"
                    options={[
                      { value: "300", label: "Nach 5 Minuten" },
                      { value: "0", label: "Aus" },
                    ]}
                    value="300"
                    onChange={() => undefined}
                  />
                }
              />
            </List>
          </Pane>
          <Pane side label="Infrastruktur">
            <List label="Dienste">
              <Row icon="database" lines={["Postgres", "erreichbar"]} />
            </List>
          </Pane>
        </Pane.Split>
      </Workspace>
    ),
    root,
  );
else if (scenario === "table" || scenario === "head" || scenario === "headmenu" || scenario === "headicon" || scenario === "headtwo")
  render(
    () => (
      <Workspace
        head={
          <Bar
            start={
              <Tabs
                label="Ansichten"
                // views that take most of a phone's head, so its deeds have to fold (see `Bar`)
                items={[
                  { label: "Alle Unterhaltungen", current: true, onClick: () => undefined },
                  { label: "Ungelesen", onClick: () => undefined },
                  { label: "Wartet auf Antwort", onClick: () => undefined },
                ]}
              />
            }
            end={
              scenario === "head" ? (
                <>
                  <Input type="search" icon="search" label="Suchen" placeholder="Suchen" />
                  <Button variant="ghost" icon="adjustments-horizontal" label="Filter" />
                  <Button keep>Suche fokussieren</Button>
                  <Button keep disabled>
                    Gesperrt
                  </Button>
                </>
              ) : scenario === "headmenu" ? (
                <>
                  <Button keep pressed={marked()} onClick={() => setMarked(!marked())}>
                    Markiert
                  </Button>
                  <Menu label="Weitere Aktionen" items={[{ label: "Einstellungen", onClick: () => undefined }]} />
                </>
              ) : scenario === "headicon" ? (
                // a kept deed with words beside a kept icon button, and no "…" of the app's own
                <>
                  <Button keep>Freigeben</Button>
                  <Button keep icon="star" label="Favorit" />
                </>
              ) : scenario === "headtwo" ? (
                // two "…" of the app's own beside a kept deed: the first takes the deed, the second keeps its own
                <>
                  <Button keep>Freigeben</Button>
                  <Menu label="Weitere Aktionen" items={[{ label: "Einstellungen", onClick: () => undefined }]} />
                  <Menu icon="eye" label="Ansicht" items={[{ label: "Kompakt", onClick: () => undefined }]} />
                </>
              ) : undefined
            }
          />
        }
      >
        <Pane.Split>
          <Pane label="Spalte" width={{ min: 440, default: 720 }}>
            <Table
              label="Dateien"
              rows={files}
              rowKey={(file) => file.id}
              select={{ selected: picked(), onChange: setPicked, all: "Alle Dateien", row: (file) => file.name }}
              group={(file) => ({ key: file.kind, head: () => file.kind, count: "1" })}
              columns={[
                { title: "Name", cell: (file) => ({ lines: [file.name, file.detail] }), width: { min: 160, default: 320 } },
                { title: "Geändert", cell: (file) => file.changed, width: { min: 120, default: 160 } },
              ]}
              phone={(file) => ({
                lines: [file.name, file.detail],
                time: file.changed,
                marks: file.id === "f3" ? <Chip status="ok">POST</Chip> : undefined,
                // the row's deeds, which a column of deeds offers on the desktop
                end: <Menu label={`Aktionen für ${file.name}`} items={[{ label: "Umbenennen", onClick: () => undefined }]} />,
              })}
            />
          </Pane>
        </Pane.Split>
      </Workspace>
    ),
    root,
  );
else
  render(
    () => (
      <Workspace
        head={
          <Bar
            start={
              <Tabs
                label="Ansichten"
                items={views.map((label) => ({ label, current: current() === label, onClick: () => setCurrent(label) }))}
              />
            }
          />
        }
      >
        <Pane label="Spalte">
          <Notice tone="ai" title="Kurz gesagt">
            {note()}
          </Notice>
          <List label="Zeilen">
            <Row lines={["Absender", "Betreff", "Vorschau"]} time="09:12" marks={<Chip status="ok">12.345,67 €</Chip>} />
            <Row
              lines={[<Cut text="ab@nordwind-industrie-holding-gruppe.example.com" keep="domain" />, "Betreff", "Vorschau"]}
              time="09:13"
            />
          </List>
        </Pane>
      </Workspace>
    ),
    root,
  );
window.__k2Mounted = true;
