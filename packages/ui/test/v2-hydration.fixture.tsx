import { createSignal, Show } from "solid-js";
import { LocaleProvider } from "../src/intl/locale";
import {
  Bar,
  Button,
  Cells,
  Check,
  Chip,
  Choice,
  CodeInput,
  ColorInput,
  DateInput,
  Digest,
  Disclosure,
  Empty,
  Facts,
  Failed,
  Field,
  Group,
  Illustration,
  ImageInput,
  Input,
  List,
  Nav,
  Pane,
  Prose,
  Row,
  Section,
  SegmentedControl,
  Select,
  Slider,
  Table,
  TagsInput,
  Text,
  Workspace,
} from "../src/v2";

// One screen with every primitive the review of #4058 named, rendered on the server and hydrated in the browser:
// rows that open something beside their own controls (H1), a pane that comes and goes (H2), fields in one row and a
// table whose cells are counted (H3), uncontrolled controls (M1), facts (M3), fields of choices (M5), Markdown with
// hostile parts (M6), a row of two lines with marks and a button in the flow (lane D).

declare global {
  /** How often a cell of the table and the probe in the field row were made, on this side of the page. */
  var __k2Made: { cells: number; probe: number } | undefined;
  /** Puts the facts and the cells into their loading form, or back (#4152). */
  var __k2FactsLoading: ((on: boolean) => void) | undefined;
}

const made = () => {
  globalThis.__k2Made ??= { cells: 0, probe: 0 };
  return globalThis.__k2Made;
};

const Probe = () => {
  made().probe++;
  return (
    <Field label="Probe">
      <Input placeholder="Probe" />
    </Field>
  );
};

type Order = { id: string; name: string; sum: string; done: boolean };
const orders: Order[] = [
  { id: "AU-1", name: "Einbauschrank Flur", sum: "180,50 €", done: false },
  { id: "AU-2", name: "Treppe Haus am Hang", sum: "617,00 €", done: true },
];

export function Fixture() {
  const [side, setSide] = createSignal(true);
  const [opened, setOpened] = createSignal("nichts");
  const [loading, setLoading] = createSignal(false);
  globalThis.__k2FactsLoading = setLoading;
  return (
    <Workspace
      // a sidebar: its grip's room is written on the server and must stay the same in the browser
      sidebar={
        <Nav
          title="Ordner"
          icon="folder"
          groups={[
            {
              items: [
                { label: "Posteingang", icon: "inbox", hint: "Neue Nachrichten, die noch auf eine Antwort warten.", href: "#inbox" },
                {
                  label: "Mehr",
                  hint: "Archiv und gelöschte Nachrichten",
                  items: [{ label: "Archiv", icon: "archive", href: "#archive" }],
                },
              ],
            },
          ]}
        />
      }
      head={
        <Bar
          start={<Text weight="strong">Probe</Text>}
          end={
            <Button keep onClick={() => setSide(!side())}>
              Info
            </Button>
          }
        />
      }
    >
      <Pane.Split>
        <Pane label="Liste" width={{ min: 280, default: 360 }}>
          <List label="Einträge">
            <Row
              lines={[
                "Holzwerk Brandt",
                <>
                  Angebot <Text href="#angebot">AN-4471</Text>
                </>,
              ]}
              href="#holzwerk"
              time="09:42"
              end={<Button variant="ghost" icon="dots" label="Mehr zu Holzwerk" onClick={() => setOpened("mehr")} />}
            />
            <Row
              lines={["Jonas Hartwig"]}
              onOpen={() => setOpened("jonas")}
              action={{ label: "Annehmen", onClick: () => setOpened("annehmen") }}
            />
            <Row
              lines={[
                <>
                  Einlieferung <Text href="#einlieferung">EL-2611</Text>
                </>,
              ]}
              href="#zeile"
            />
            <Row
              lines={[
                "Spedition Falk",
                "Lieferavis 4471",
                "Ihre Sendung wird am 23.11. zwischen 7 und 11 Uhr zugestellt, bitte die Rampe frei halten",
              ]}
              time="Mo"
            />
            <Row lines={["Zwei Zeilen", "mit Marken"]} marks={<Chip status="ok">bezahlt</Chip>} />
          </List>
        </Pane>
        <Pane label="Mitte">
          <Digest
            label="Neues"
            items={[
              {
                icon: "truck",
                date: "17. Nov.",
                title: "EL-2611",
                state: { icon: "check", label: "Erfasst" },
                text: (
                  <>
                    Quittung <Text href="#quittung">Q-21</Text> wartet
                  </>
                ),
                href: "#einlieferung",
              },
            ]}
          />
          <Section title="Auftrag">
            <Field.Row>
              <Field name="kind" label="Art" hint="Bestimmt den Ablauf.">
                <Select options={["Neubau", "Reparatur", "Montage"]} value="Neubau" />
              </Field>
              <Field name="due" label="Fällig am">
                <LocaleProvider locale="de">
                  <DateInput weekday value="15.12.2026" />
                </LocaleProvider>
              </Field>
              <Probe />
            </Field.Row>
            <Field name="delivery" label="Übergabe">
              <Choice name="delivery" options={["Abholung", "Lieferung"]} value="Lieferung" />
            </Field>
            {/* a word for a day: the server and the browser read it in the same zone, so both say 1 January 2027 */}
            <Field name="since" label="Seit">
              <DateInput value="heute" timeZone="Europe/Berlin" />
            </Field>
            <Field name="notify" label="Benachrichtigung">
              <Check label="Kunde benachrichtigen" />
            </Field>
            <Field name="partial" label="Teilweise">
              <Check label="Einige Positionen" checked="mixed" onChange={() => undefined} />
            </Field>
            <Field name="contact" label="Ansprechperson">
              <Input placeholder="Wer nimmt ab?" autocomplete="name" maxLength={80} spellcheck={false} autocapitalize="words" />
            </Field>
            <Field name="code" label="Abholcode">
              <Input type="password" autocomplete="one-time-code" inputMode="numeric" maxLength={6} />
            </Field>
            <Field name="note" label="Notiz">
              <Input multiline value={"\nZwei Zeilen\nzum Aufbau"} />
            </Field>
            <Field name="answer" label="Lange Antwort">
              <Input multiline value={"Erste\nZweite\nDritte\nVierte\nFünfte\nSechste\nSiebte\nAchte"} />
            </Field>
          </Section>
          {/* the form controls beyond text (#4191): each renders the same on the server and in the browser */}
          <Section title="Einstellungen">
            <Field name="session" label="Sitzungsdauer" action={{ label: "Auf Standard zurücksetzen", icon: "restore" }}>
              <Input value="7 Tage" disabled />
            </Field>
            <Field name="hosts" label="Server">
              <TagsInput value={["mx1.example", "mx2.example"]} placeholder="Server" />
            </Field>
            <Field name="logo" label="Logo">
              <ImageInput value={null} onChange={() => undefined} />
            </Field>
            <Field name="code" label="Code">
              <CodeInput />
            </Field>
            <Field name="dim" label="Abdunkeln" hint="In Prozent.">
              <Slider value={30} step={10} />
            </Field>
            <Field name="accent" label="Akzentfarbe">
              <ColorInput value="#0f766e" swatches={["#0f766e", "#1d4ed8"]} />
            </Field>
            <Field name="fill" label="Füllfarbe" hint="Eine freie Fläche bleibt durchsichtig.">
              <ColorInput compact none swatches={["#0f766e", "#1d4ed8"]} />
            </Field>
            <Field name="format" label="Format">
              <SegmentedControl
                value="webp"
                options={[
                  { value: "jpeg", label: "JPEG" },
                  { value: "webp", label: "WebP" },
                ]}
              />
            </Field>
            <Disclosure title="Was gilt für laufende Sitzungen?">
              <Text type="body">Sie laufen bis zu ihrem Ende.</Text>
            </Disclosure>
            <Group title="Lieferung 4711" folded>
              <Text type="body">Drei Pakete.</Text>
            </Group>
          </Section>
          <Facts
            loading={loading()}
            items={[
              { label: "Kundennr.", value: "K-1042", copy: "K-1042" },
              { label: "Ort", value: "Auental", hint: "Lager Nord" },
            ]}
          />
          {/* values that keep their room while they refresh: lines, a token that breaks, a chip; one not yet there */}
          <Facts
            loading={loading()}
            items={[
              {
                label: "Anschrift",
                value: (
                  <>
                    Holzweg 12
                    <br />
                    79102 Auental
                    <br />
                    Deutschland
                  </>
                ),
              },
              { label: "Schlüssel", value: "k2b_live_7Q4mX9pR2sT8vW1yZ3aB5cD6eF7gH8jK9", mono: true, copy: "k2b_live_7Q4mX9" },
              { label: "Status", value: <Chip status="warn">Offen</Chip> },
              { label: "Notiz", value: loading() ? "" : "Kommt morgen" },
            ]}
          />
          <Facts
            inline
            loading={loading()}
            items={[
              { label: "Stand", value: "Angebot" },
              { label: "Termin", value: "12. Dezember 2026" },
              { label: "Betrag", value: "1.240,00 €" },
              { label: "Ansprechperson", value: "Jonas Hartwig" },
            ]}
          />
          <Cells>
            <Cells.Cell icon="inbox" label="Offen" value="12" meta="3 davon heute" loading={loading()} />
            <Cells.Cell
              icon="check"
              label="Erledigt"
              value="31"
              meta="Zuletzt die Treppe im Haus am Hang, der Einbauschrank im Flur und die Küche"
              loading={loading()}
            />
          </Cells>
          <Prose
            markdown={
              'Guten Tag,\n\n<script>window.__k2Bad = 1</script> <img src=x onerror="window.__k2Bad = 2"> [Link](javascript:alert(1))\n\n![Pixel](https://example.com/pixel.png) [Datei](ftp://example.com/a) [Seite](https://example.com) [Post](mailto:post@example.com)'
            }
          />
          <Table
            label="Aufträge"
            rowKey={(order) => order.id}
            open={(order) => ({ href: `#${order.id}` })}
            columns={[
              {
                title: "Auftrag",
                cell: (order) => {
                  made().cells++;
                  return { lines: [order.name, order.id] };
                },
              },
              {
                title: "Stand",
                cell: (order) => {
                  made().cells++;
                  return <Chip status={order.done ? "ok" : "warn"}>{order.done ? "fertig" : "offen"}</Chip>;
                },
              },
              {
                title: "Betrag",
                align: "end",
                cell: (order) => {
                  made().cells++;
                  return order.sum;
                },
              },
            ]}
            rows={orders}
            // the head of a group stands in the table and in the phone list: each place makes its own
            group={(order) => ({
              key: order.done ? "done" : "open",
              head: () => <Chip status={order.done ? "ok" : "warn"}>{order.done ? "Erledigt" : "Offen"}</Chip>,
              meta: "1",
            })}
            phone={(order) => ({ lines: [order.name, order.sum] })}
          />
          <Button>Für sich</Button>
          <Text muted>Geöffnet: {opened()}</Text>
          {/* spot illustrations in place of the sign: JSX held in a prop, made once on each side */}
          <Empty
            illustration={<Illustration name="inbox" />}
            title="Alles gelesen"
            text="Neue Nachrichten erscheinen hier, sobald sie ankommen."
            action={{ label: "Neue Nachricht", icon: "pencil", href: "#neu" }}
          />
          <Failed
            illustration={<Illustration name="error" />}
            title="Konnte nicht geladen werden"
            text="Die Verbindung zum Server ist unterbrochen."
            onRetry={() => setOpened("erneut")}
          />
        </Pane>
        <Show when={side()}>
          <Pane label="Info" side width={{ min: 240, default: 280 }}>
            <Section title="Info" />
          </Pane>
        </Show>
      </Pane.Split>
    </Workspace>
  );
}
