import { createSignal, For, type JSX } from "solid-js";
import { Dynamic, render } from "solid-js/web";
import * as v2 from "../src/v2";
import {
  Avatar,
  Band,
  Bar,
  Board,
  Button,
  Calendar,
  Canvas,
  Cells,
  Check,
  Chip,
  Choice,
  Code,
  CodeField,
  CodeFigure,
  CodeInput,
  ColorInput,
  ColumnMenu,
  Combobox,
  Cover,
  createTableLayout,
  DangerZone,
  DateInput,
  DatePicker,
  DateTimeInput,
  DayBar,
  Dialog,
  Digest,
  Disclosure,
  Done,
  Dot,
  EmojiPicker,
  Empty,
  FactGrid,
  Facts,
  Failed,
  Field,
  Figures,
  FileDrop,
  FilterBar,
  Group,
  HeadSearch,
  Heat,
  Icon,
  IconInput,
  IconPicker,
  ImageButton,
  ImageInput,
  Inline,
  Input,
  Kbd,
  List,
  ListGroup,
  ListOrder,
  Loading,
  Lookup,
  Mark,
  MediaSplit,
  Menu,
  Notice,
  NowLine,
  Pane,
  Path,
  Pending,
  PeriodPanel,
  PeriodPicker,
  Picker,
  Popover,
  Presets,
  Preview,
  Progress,
  Prose,
  QrScanner,
  RangeBar,
  Rating,
  Reactions,
  RecordHead,
  Row,
  RowBox,
  Section,
  SectionBody,
  SectionSearch,
  SegmentedControl,
  Select,
  Setting,
  SettingsCategory,
  SignatureInput,
  Slider,
  Spark,
  SplitButton,
  StatusRow,
  Steps,
  Table,
  Tabs,
  TagsInput,
  Text,
  Ticks,
  TileButton,
  Tiles,
  TimeInput,
  VirtualList,
  Workspace,
} from "../src/v2";
import { defineListQuery, field } from "../src/v2/list-query";

// Every part of @k2b/ui/v2 that may stand directly in a dialog, in a form in a dialog or in a popover, each between two
// markers so the test can measure it (part-edges.browser.test.ts). A new export needs an entry in `parts`, or in
// `elsewhere` with the reason why it never stands there.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Show?: (place: Place | null) => void;
    __k2Exports?: string[];
    __k2Parts?: string[];
    __k2Elsewhere?: string[];
  }
}

export type Place = "dialog" | "form" | "popover";

const noop = () => {};
const person = { name: "Kim Beispiel" };
const picture =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='400' height='200'%3E%3Crect width='400' height='200' fill='%23789'/%3E%3C/svg%3E";
const words = "Den Wasseranschluss vor dem Termin prüfen.";
const action = { label: "Bearbeiten", onClick: noop };
const load = async () => ({ items: [] });

const query = defineListQuery({
  key: "edges",
  fields: { day: field.dateRange({ label: "Datum", now: new Date("2026-12-19T12:00:00Z"), timeZone: "Europe/Berlin" }) },
  search: { label: "Suche" },
  sort: { options: { day: { label: "Datum" } }, default: { field: "day", direction: "desc" } },
});

const parts: Record<string, () => JSX.Element> = {
  Field: () => (
    <Field label="Titel" name="title">
      <Input value="Neue Kaffeemaschine" onInput={noop} />
    </Field>
  ),
  TileButton: () => <TileButton label="Nur dieser Termin" description="Die anderen bleiben." icon="calendar" onClick={noop} />,
  "TileButton:link": () => <TileButton label="Dieser und alle folgenden" icon="calendar" href="#next" />,
  "TileButton:radio": () => (
    <TileButton type="radio" name="scope" value="all" checked={false} onChange={noop} label="Alle Termine" icon="calendar" />
  ),
  "TileButton:checkbox": () => <TileButton type="checkbox" checked onChange={noop} label="Auch die Einladungen" />,
  Avatar: () => <Avatar {...person} />,
  Band: () => (
    <Band tone="note">
      <Text>{words}</Text>
    </Band>
  ),
  Bar: () => <Bar start={<Button>Filtern</Button>} end={<Button>Neu</Button>} />,
  Board: () => (
    <Board label="Übersicht" tiles={[{ id: "a", size: "small", title: "Termine", icon: "calendar" }]}>
      {() => <Text>{words}</Text>}
    </Board>
  ),
  Button: () => <Button>Entfernen</Button>,
  "Button:text": () => <Button variant="text">Alle anzeigen</Button>,
  Calendar: () => <Calendar month="2026-12" onMonthChange={noop} events={[]} timeZone="Europe/Berlin" today="2026-12-20" />,
  Canvas: () => (
    <Canvas label="Karte">
      <div>Eigene Zeichnung</div>
    </Canvas>
  ),
  Cells: () => (
    <Cells>
      <Cells.Cell icon="inbox" label="Offen" value="12" />
      <Cells.Cell icon="check" label="Erledigt" value="4" />
    </Cells>
  ),
  Check: () => <Check label="Erinnern" checked onChange={noop} />,
  Chip: () => <Chip>Entwurf</Chip>,
  Choice: () => <Choice label="Wiederholung" name="repeat" value="a" options={[{ value: "a", label: "Einmal" }]} onChange={noop} />,
  Code: () => <Code label="Befehl">cld spaces list</Code>,
  CodeField: () => <CodeField label="Formel" value="1 + 1" onInput={noop} />,
  CodeFigure: () => <CodeFigure label="Gerätecode" value="ABCD1234" group={4} />,
  CodeInput: () => <CodeInput label="Code" value="12" onInput={noop} />,
  ColorInput: () => <ColorInput label="Farbe" value="#2563eb" onChange={noop} />,
  ColumnMenu: () => <ColumnMenu layout={createTableLayout<string>({ columns: [{ id: "name", title: "Name", cell: (row) => row }] })} />,
  Combobox: () => <Combobox label="Ort" value="Werkstatt" onChange={noop} load={load} />,
  Cover: () => <Cover src={picture} alt="" />,
  DangerZone: () => <DangerZone label="Löschen" items={[{ title: "Eintrag löschen", text: words, action }]} />,
  DateInput: () => <DateInput label="Datum" value="2026-12-20" onInput={noop} />,
  DatePicker: () => <DatePicker value="2026-12-20" onPick={noop} />,
  DateTimeInput: () => <DateTimeInput label="Beginn" value="2026-12-20T10:00" onInput={noop} timeZone="Europe/Berlin" />,
  DayBar: () => <DayBar label="Belegung" from={8} to={18} spans={[{ start: 9, end: 11, label: "Termin" }]} />,
  Digest: () => <Digest label="Verlauf" activity={[{ icon: "user", text: words, time: "Heute, 14:41" }]} />,
  Disclosure: () => (
    <Disclosure title="Mehr zur Aufgabe" open>
      <Text>{words}</Text>
    </Disclosure>
  ),
  Done: () => <Done label="Alles gesendet." />,
  Dot: () => <Dot status="ok" label="Bereit" />,
  EmojiPicker: () => <EmojiPicker onPick={noop} />,
  Empty: () => <Empty text="Noch keine Termine." />,
  FactGrid: () => <FactGrid groups={[{ title: "Kunde", items: [{ label: "Name", value: "Kim Beispiel" }] }]} />,
  Facts: () => <Facts items={[{ label: "Nummer", value: "128" }]} />,
  Failed: () => <Failed text="Die Liste lädt nicht." onRetry={noop} />,
  Figures: () => <Figures label="Offene Rechnungen" value="12" />,
  FileDrop: () => <FileDrop onFiles={noop} />,
  FilterBar: () => <FilterBar query={query} state={query.parse("").state} onChange={noop} history="manual" />,
  Group: () => (
    <Group title="Heute">
      <Text>{words}</Text>
    </Group>
  ),
  HeadSearch: () => <HeadSearch label="Suchen" value="" onInput={noop} />,
  Heat: () => <Heat label="Änderungen" days={[{ date: "2026-12-20", count: 3 }]} today="2026-12-20" unit={(n) => `${n}`} />,
  Icon: () => <Icon name="calendar" />,
  IconInput: () => <IconInput label="Symbol" value="calendar" onChange={noop} />,
  IconPicker: () => <IconPicker onPick={noop} />,
  ImageButton: () => <ImageButton src={picture} label="Bild öffnen" onClick={noop} />,
  ImageInput: () => <ImageInput label="Bild" value={null} onChange={noop} />,
  Inline: () => (
    <Inline wrap>
      <TileButton label="Ja" onClick={noop} />
      <TileButton label="Nein" onClick={noop} />
    </Inline>
  ),
  Input: () => <Input label="Titel" value="Kaffeemaschine" onInput={noop} />,
  "Input:multiline": () => <Input label="Notiz" multiline value={words} onInput={noop} />,
  Kbd: () => <Kbd keys="Mod+K" />,
  List: () => (
    <List label="Termine">
      <Row lines={["Wartung"]} href="#row" />
    </List>
  ),
  ListGroup: () => <ListGroup label="Heute" count={2} />,
  ListOrder: () => <ListOrder query={query} state={query.parse("").state} onChange={noop} history="manual" />,
  Loading: () => <Loading rows={1} lines={2} />,
  Lookup: () => <Lookup label="Person" value={[]} onChange={noop} load={load} />,
  Mark: () => <Mark icon="folder" />,
  MediaSplit: () => (
    <MediaSplit media={<Mark icon="folder" />}>
      <Text>{words}</Text>
    </MediaSplit>
  ),
  Menu: () => <Menu items={[{ label: "Öffnen" }]}>Mehr</Menu>,
  Notice: () => <Notice tone="note">{words}</Notice>,
  NowLine: () => <NowLine time="14:30" />,
  Path: () => <Path label="Ablage" items={[{ label: "Ablage", href: "#a" }, { label: "Rechnungen" }]} />,
  Pending: () => <Pending label="Offen" items={[{ label: "Angebote", count: 2 }]} />,
  PeriodPanel: () => <PeriodPanel label="Zeitraum" onChange={noop} trigger={(Trigger) => <Trigger>Zeitraum</Trigger>} />,
  PeriodPicker: () => <PeriodPicker label="Zeitraum" onChange={noop} />,
  Picker: () => (
    <Picker label="Person" placeholder="Name" value={[]} onChange={noop} load={load}>
      Niemand
    </Picker>
  ),
  Popover: () => (
    <Popover title="Fällig" content={<Text>{words}</Text>}>
      Fällig
    </Popover>
  ),
  Presets: () => (
    <Presets label="Dauer" options={[{ value: "30", label: "30 Minuten" }]} onPick={noop}>
      <Input label="Minuten" value="45" onInput={noop} />
    </Presets>
  ),
  Preview: () => <Preview image={picture} label="Vorschau" icon="photo" />,
  Progress: () => <Progress value={2} of={4} label="Fortschritt" />,
  Prose: () => <Prose markdown={words} />,
  QrScanner: () => <QrScanner onResult={() => true} onStop={noop} onError={noop} />,
  RangeBar: () => <RangeBar domain={[0, 10]} from={2} to={6} label="Bereich" />,
  Rating: () => <Rating label="Bewertung" value={3} onChange={noop} />,
  Reactions: () => <Reactions label="Reaktionen" reactions={[{ key: "+", emoji: "👍", count: 2 }]} onToggle={noop} />,
  RecordHead: () => <RecordHead name="Angebot 128" facts={[{ label: "Betrag", value: "12,00 €" }]} />,
  Row: () => <Row lines={["Wartung", "Dienstag"]} icon="calendar" />,
  RowBox: () => (
    <RowBox
      label="Positionen"
      rows={[{ name: "Filter" }]}
      columns={[{ label: "Name", text: true, cell: (row: { name: string }) => <Input value={row.name} label="Name" onInput={noop} /> }]}
    />
  ),
  Section: () => (
    <Section title="Beschreibung">
      <Text>{words}</Text>
    </Section>
  ),
  SectionBody: () => (
    <SectionBody>
      <TileButton label="Nur dieser Termin" onClick={noop} />
    </SectionBody>
  ),
  SectionSearch: () => <SectionSearch label="Suchen" value="" onInput={noop} />,
  SegmentedControl: () => <SegmentedControl label="Ansicht" value="a" options={[{ value: "a", label: "Liste" }]} onChange={noop} />,
  Select: () => <Select label="Raum" value="a" options={[{ value: "a", label: "Werkstatt" }]} onChange={noop} />,
  Setting: () => (
    <Setting label="Titel" name="setting">
      <Input value="Werkstatt" onInput={noop} />
    </Setting>
  ),
  SettingsCategory: () => (
    <SettingsCategory title="Sitzungen" summary="Wie lange Personen angemeldet bleiben.">
      <Setting label="Titel" name="category-setting">
        <Input value="Werkstatt" onInput={noop} />
      </Setting>
    </SettingsCategory>
  ),
  SignatureInput: () => <SignatureInput label="Unterschrift" value={null} onChange={noop} />,
  Slider: () => <Slider label="Deckkraft" value={50} onChange={noop} />,
  Spark: () => <Spark values={[1, 2, 3]} label="Steigend" />,
  SplitButton: () => <SplitButton label="Weitere" action={action} items={[{ label: "Kopieren" }]} />,
  StatusRow: () => <StatusRow lead="3 offen" />,
  Steps: () => (
    <Steps
      label="Ablauf"
      items={[
        { label: "Angebot", state: "done" },
        { label: "Auftrag", state: "now" },
      ]}
    />
  ),
  Table: () => <Table label="Positionen" rows={["Filter"]} columns={[{ title: "Name", cell: (row: string) => row }]} />,
  Tabs: () => <Tabs label="Teile" items={[{ label: "Alle", current: true }, { label: "Offen" }]} />,
  TagsInput: () => <TagsInput label="Schlagworte" value={["Werkstatt"]} onChange={noop} />,
  Text: () => <Text>{words}</Text>,
  Ticks: () => <Ticks slots={["ok", "bad", "ok"]} label="Verfügbarkeit" />,
  Tiles: () => <Tiles label="Dateien" items={[{ icon: "file", title: "Angebot.pdf" }]} />,
  TimeInput: () => <TimeInput label="Uhrzeit" value="10:00" onInput={noop} />,
  VirtualList: () => (
    <VirtualList label="Zeilen" items={["Wartung"]} rowKey={(item) => item}>
      {(item) => <Row lines={[item]} />}
    </VirtualList>
  ),
};

/** Exports that never stand in the column of a dialog or a popover. */
const elsewhere: Record<string, string> = {
  ActionBar: "floats over the page",
  BoardSizes: "is a list of sizes, not a part",
  CodeToken: "stands inside CodeField",
  CodeOption: "stands inside a popup of CodeField",
  Dialog: "is the surface itself",
  ErrorScreen: "is a whole page",
  FileDropTarget: "is the whole page as a drop place",
  Hit: "marks words inside a text",
  Illustration: "stands inside Empty and Failed",
  Lightbox: "is its own surface",
  Nav: "is the sidebar of a Workspace",
  NavQuota: "stands in a Nav",
  NavTitle: "stands in a Nav",
  Pane: "is a column of a Workspace",
  PaneName: "stands in the head of a Pane",
  ProgressTray: "floats over the page",
  SearchDialog: "is its own surface",
  SearchHead: "is the head of a SearchDialog",
  Seam: "stands between panes",
  SelectionBar: "floats over a list",
  SettingsBar: "is the foot of settings",
  SettingsContent: "is the body of SettingsDialog",
  SettingsDialog: "is its own surface",
  TimeCalendar: "needs a pane with a height of its own",
  Tools: "stands in a Bar or a head",
  UnsavedBar: "is a foot or floats",
  VirtualTableBody: "is the body of an app's own table",
  VisuallyHidden: "shows nothing",
  Workspace: "is the whole screen",
  WorkspaceLayout: "is the whole screen",
};

const Parts = () => (
  <For each={Object.entries(parts)}>
    {([name, part]) => (
      <>
        <template data-part={name} />
        <Dynamic component={part} />
        <template data-part-end="" />
      </>
    )}
  </For>
);

const App = () => {
  const [place, setPlace] = createSignal<Place | null>(null);
  window.__k2Show = setPlace;
  return (
    <Workspace>
      <Pane.Split>
        <Pane label="Aufgaben">
          <Bar
            end={
              <Popover title="Teile" open={place() === "popover"} onOpenChange={(open) => !open && setPlace(null)} content={<Parts />}>
                Teile
              </Popover>
            }
          />
          <Dialog
            title="Teile"
            open={place() === "dialog" || place() === "form"}
            onOpenChange={(open) => !open && setPlace(null)}
            foot={null}
          >
            {place() === "form" ? (
              <form>
                <Parts />
              </form>
            ) : (
              <Parts />
            )}
          </Dialog>
        </Pane>
      </Pane.Split>
    </Workspace>
  );
};

window.__k2Exports = Object.entries(v2)
  .filter(([name, value]) => /^[A-Z][a-z]/.test(name) && typeof value === "function")
  .map(([name]) => name);
window.__k2Parts = Object.keys(parts).map((name) => name.split(":")[0]!);
window.__k2Elsewhere = Object.keys(elsewhere);

const root = document.getElementById("root");
if (!root) throw new Error("part-edges: #root is missing");
render(() => <App />, root);
window.__k2Mounted = true;
