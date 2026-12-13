import {
  Bar,
  Button,
  Canvas,
  Cells,
  Chip,
  Digest,
  Facts,
  Field,
  Group,
  Icon,
  Input,
  Nav,
  Notice,
  Pane,
  Progress,
  RecordHead,
  Row,
  Section,
  Steps,
  Table,
  Tabs,
  Text,
  Workspace,
} from "@k2b/ui/v2";
import type { JSX } from "solid-js";
import { MapDrawing } from "./drawings";

// The customer record of a consuming app, overview, as in the approved mockup (akte.html, with Valentin's comments of
// 22.11.). Only primitives and layer-2 components of @k2b/ui/v2: no class, no style, no CSS of its own.

const deliveries = "#c2410c";

/** The record around its tabs: sidebar, identity in the head, the tabs as the head of the record's pane. */
const RecordFrame = (props: { tab: "overview" | "deliveries"; children: JSX.Element }) => (
  <Workspace
    sidebarLabel="Breite der Seitenleiste"
    primary={{ label: "Neu", icon: "plus" }}
    sidebar={
      <Nav
        title="Kunden"
        icon="users"
        groups={[
          {
            items: [
              { label: "Kunde anlegen", icon: "user-plus" },
              { label: "Kunden", icon: "users", current: true },
              { label: "Favoriten", icon: "star" },
              { label: "Posteingang", icon: "inbox", count: 2 },
              { label: "Todos", icon: "checkbox" },
              { label: "Supportteams", icon: "device-tablet" },
            ],
          },
        ]}
        foot={[{ label: "Alle Anrufe", icon: "phone" }]}
      />
    }
    head={
      <Bar
        start={
          <RecordHead
            name="Leonie Sommer"
            avatar={{ name: "Leonie Sommer", color: "#1d4ed8" }}
            kinds={["Serviceanfrage", "Business"]}
            ids={[
              { label: "Kunde", value: "C1042", copy: true },
              { icon: "phone", value: "+49 30 5550 142" },
            ]}
          />
        }
        end={
          <>
            <Button variant="ghost" icon="search" label="In der Akte suchen" />
            <Button variant="ghost" icon="star" label="Favorit" pressed />
            <Button variant="ghost" icon="dots" label="Weitere Aktionen" />
            <Button variant="primary" floats icon="plus" menu>
              Neu
            </Button>
            <Button variant="ghost" icon="x" label="Schließen" />
          </>
        }
      />
    }
  >
    <Pane
      label="Akte"
      head={
        <Tabs
          label="Bereiche der Akte"
          items={[
            { label: "Überblick", icon: "layout-grid", current: props.tab === "overview", href: "/en/ui/v2/screen/record" },
            { label: "Rechnungen", icon: "currency-euro", count: 12 },
            {
              label: "Serviceanfragen",
              icon: "package",
              count: 4,
              current: props.tab === "deliveries",
              href: "/en/ui/v2/screen/deliveries",
            },
            { label: "Verträge und Freigaben", icon: "file-text", count: 6 },
            { label: "Kontakt", icon: "messages", count: 14 },
            { label: "Angaben", icon: "id" },
            { label: "Verlauf", icon: "history" },
          ]}
        />
      }
    >
      {props.children}
    </Pane>
  </Workspace>
);

export const RecordScreen = () => (
  <RecordFrame tab="overview">
    <Notice
      tone="note"
      icon="pin"
      title="Notiz"
      meta="angeheftet · Jule Amsel · 12. Nov. 2026"
      actions={[
        { label: "Ändern", icon: "pencil" },
        { label: "Alle 3 Notizen", forward: true },
      ]}
    >
      Für Wartungsarbeiten am besten nachmittags anrufen. Vor einem Update der Rechner bitte das Team vor Ort über den Termin im Portal
      informieren.
    </Notice>
    <Cells>
      <Cells.Cell
        icon="currency-euro"
        color="#8e1b6f"
        label="Heute fällig"
        href="#geld"
        value={<Chip amount="in">532,30 €</Chip>}
        meta="alle 4 offenen Belege zusammen · 1 überfällig seit 15. Okt."
      />
      <Cells.Cell
        icon="package"
        color={deliveries}
        label="Serviceanfragen"
        href="#serviceanfragen"
        value="8 Geräte bis morgen einrichten"
        meta="Nächste Abrechnung am 15. Dez. · 38 von 53 installiert"
      />
      <Cells.Cell
        icon="file-text"
        color="#7c3aed"
        label="Vertrag"
        href="#vertrag"
        value={
          <>
            <Icon name="check" tone="ok" /> Gültig
          </>
        }
        meta="Servicevertrag VT-2610-00031 · Standard"
      />
    </Cells>
    <Pane.Split>
      <Pane label="Überblick">
        <Section title="Anstehend" count={2} actions={[{ label: "Todo anlegen", icon: "plus" }]}>
          <Row
            yours
            strong
            icon="signature"
            lines={["Unterschrift ausstehend", "SR-2611-00021 · seit 18. Nov."]}
            action={{ label: "Zur Freigabe" }}
          />
          <Row
            strong
            icon="packages"
            lines={["3 Geräte brauchen ein Update", "aus SR-2609-00017 · bis 12. Dez. 2026"]}
            action={{ label: "Update planen" }}
          />
        </Section>
        <Section title="Vorgänge" more={{ label: "Alle Serviceanfragen", forward: true }}>
          <Digest
            label="Vorgänge"
            items={[
              {
                icon: "package",
                color: deliveries,
                date: "17. Nov.",
                title: "SR-2611-00021",
                state: { icon: "signature", label: "Freigabe offen" },
                text: "Anfrage vom 17. Nov. Der Starttermin ist noch offen.",
              },
              {
                icon: "package",
                color: deliveries,
                date: "3. Nov.",
                title: "SR-2611-00009",
                state: { icon: "settings", label: "Läuft" },
                text: (
                  <>
                    8 Geräte fehlen noch. Der Einsatz endet <Text weight="strong">morgen</Text>. 10 sind seit dem 15. Nov. eingerichtet.
                    Kosten bis zum <Text weight="strong">15. Dez.</Text>, ca. 180,00 €.
                  </>
                ),
              },
              {
                icon: "package",
                color: deliveries,
                date: "6. Okt.",
                title: "SR-2610-00004",
                state: { icon: "file-dollar", label: "Teilweise abgerechnet" },
                text: (
                  <>
                    Abgerechnet am 17. Nov. Der Service kostet <Text tone="ai">512,30 €</Text>, fällig ab <Text weight="strong">heute</Text>
                    . 2 Geräte erhalten ein Update.
                  </>
                ),
              },
              {
                icon: "package",
                color: deliveries,
                date: "9. Sept.",
                title: "SR-2609-00017",
                state: { icon: "circle-check", label: "Bezahlt", tone: "ok" },
                text: (
                  <>
                    Fertig: <Text weight="strong">1.028,30 €</Text> bezahlt, zuletzt am 12. Nov.
                  </>
                ),
              },
            ]}
          />
        </Section>
        <Section title="Kontaktverlauf" count={14}>
          <Field.Row>
            <Input icon="phone" placeholder="Was wurde besprochen?" label="Was wurde besprochen?" />
          </Field.Row>
          <Digest label="Kontaktverlauf">
            <Row
              strong
              icon="phone"
              lines={["Rückruf wegen Wartung", "Das Team installiert die Updates am Freitag."]}
              meta="Jule Amsel · 18. Nov."
            />
          </Digest>
        </Section>
      </Pane>
      <Pane side label="Breite der Angaben" width={{ min: 280, default: 360 }}>
        <Canvas label="Lage: Am Beispielhang 12, 12345 Beispielstadt" height={176}>
          <MapDrawing address="Am Beispielhang 12, 12345 Beispielstadt" />
        </Canvas>
        <Section
          title="Kontakt"
          actions={[{ label: "Ändern", icon: "pencil" }]}
          more={{ label: "Alle Angaben", meta: "Standort, Team, Support, Portal" }}
        >
          <Facts
            items={[
              { label: "Telefon", value: "+49 30 5550 142", hint: "Standard", copy: "+49 30 5550 142" },
              { label: "E-Mail", value: "l.sommer@example.test", hint: "Standard", copy: "l.sommer@example.test" },
              {
                label: "Anschrift",
                value: (
                  <>
                    Am Beispielhang 12
                    <br />
                    12345 Beispielstadt
                  </>
                ),
                hint: "Standard",
                copy: "Am Beispielhang 12, 12345 Beispielstadt",
              },
              { label: "Sprache", value: "Deutsch" },
              // the kinds of the head stand here too: on the phone they give way to the name
              { label: "Kundentyp", value: "Business" },
              { label: "Art", value: "Serviceanfrage" },
            ]}
          />
        </Section>
      </Pane>
    </Pane.Split>
  </RecordFrame>
);

// The tab "Serviceanfragen" (service requests): every delivery in its own framed group, the latest two open.
export const DeliveriesScreen = () => (
  <RecordFrame tab="deliveries">
    <Section
      title="Serviceanfragen"
      count={4}
      actions={[
        { label: "Termin anlegen", icon: "packages" },
        { label: "Serviceanfrage erfassen", icon: "plus" },
      ]}
      summary={
        <>
          <Text weight="strong">8 Geräte</Text> sind morgen bereit. <Text weight="strong">38</Text> von 53 Geräten sind eingerichtet.
          Nächste Abrechnung am <Text weight="strong">15. Dez.</Text>
        </>
      }
    >
      <Group
        icon="package"
        title="SR-2611-00021"
        meta="erstellt am 17. Nov. 2026 · im Portal · 2 Standorte"
        state={
          <Text weight="medium">
            <Icon name="signature" /> Freigabe offen
          </Text>
        }
        menu={{ label: "Weitere Aktionen" }}
        actions={[{ label: "Zur Serviceanfrage", forward: true }]}
      >
        <Text type="body" weight="strong">
          Die Anfrage vom 17. Nov. wartet auf die Freigabe für die Installation der neuen Geräte.
        </Text>
        <Steps
          label="Weg der Serviceanfrage"
          items={[
            { label: "Erfasst", meta: "17. Nov.", state: "done" },
            { label: "Geplant", meta: "noch nichts", state: "now" },
            { label: "Installiert", state: "next" },
            { label: "Abgerechnet", state: "next" },
            { label: "Bezahlt", state: "next" },
          ]}
        />
        <Row
          icon="signature"
          strong
          lines={[
            <>
              Freigabe <Text href="#freigabe">FR-2611-00021</Text> wartet auf Unterschrift
            </>,
            "im Portal geteilt am 18. Nov.",
          ]}
          end={
            <Button variant="text" forward>
              Zur Freigabe
            </Button>
          }
        />
      </Group>
      <Group
        icon="package"
        title="SR-2611-00009"
        meta="erstellt am 3. Nov. 2026 · vor Ort · 18 Geräte"
        state={
          <Text weight="medium">
            <Icon name="settings" /> Läuft
          </Text>
        }
        menu={{ label: "Weitere Aktionen" }}
        actions={[{ label: "Zur Serviceanfrage", forward: true }]}
      >
        <Text type="body" weight="strong">
          10 Geräte sind eingerichtet, 8 folgen morgen. Die erste Abrechnung kommt am 15. Dez.
        </Text>
        <Steps
          label="Weg der Serviceanfrage"
          items={[
            { label: "Erfasst", meta: "3. Nov.", state: "done" },
            { label: "Geplant", meta: "18 von 18 · seit 8. Nov.", state: "done" },
            { label: "Installiert", meta: "10 von 18 · letzter Tag morgen", state: "now" },
            { label: "Abgerechnet", meta: "15. Dez. und 22. Dez.", state: "next" },
            { label: "Bezahlt", meta: "nach der Abrechnung", state: "next" },
          ]}
        />
        <Table
          label="Einsatztage"
          rows={[
            {
              day: "So., 15. Nov.",
              items: "10 Geräte · 2 Updates offen",
              when: "Abrechnung am 15. Dez.",
              progress: <Progress value={5} of={22} label="Arbeitstag 5 von 22" />,
              amount: (
                <Text weight="medium" tone="ai">
                  ca. 180,00 €
                </Text>
              ),
              note: "voraussichtlich",
            },
            {
              day: "So., 22. Nov.",
              items: "8 Geräte · morgen geplant",
              when: "Abrechnung am 22. Dez.",
              progress: "Information bis Mo., 23. Nov.",
              amount: undefined,
              note: "nach dem Einsatz bekannt",
            },
          ]}
          columns={[
            { title: "Einsatztag", cell: (row) => ({ lines: [<Text weight="strong">{row.day}</Text>, row.items] }) },
            { title: "Abrechnung", cell: (row) => ({ lines: [<Text weight="strong">{row.when}</Text>, row.progress] }) },
            { title: "Kosten", align: "end", cell: (row) => ({ lines: [row.amount ?? "", row.note] }) },
          ]}
        />
        <Row
          icon="arrow-back-up"
          strong
          lines={["2 Geräte brauchen ein Update", "beim Einsatz vom 15. Nov."]}
          end={
            <Button variant="text" forward>
              Zu den Updates
            </Button>
          }
        />
        <Facts
          inline
          items={[
            { label: "Freigabe", value: <Text href="#freigabe">FR-2611-00009</Text> },
            { label: "Vertrag", value: <Text href="#vertrag">VT-2610-00031</Text> },
          ]}
          end={<Button variant="ghost" icon="printer" label="Drucken" />}
        />
      </Group>
      <Group
        icon="package"
        title="SR-2610-00004"
        meta="erstellt am 6. Okt. 2026 · 12 Geräte · abgerechnet am 17. Nov."
        folded
        state={
          <>
            <Text weight="medium">
              <Icon name="file-dollar" /> Teilweise abgerechnet
            </Text>
            <Text weight="medium" tone="ai">
              512,30 €
            </Text>
          </>
        }
      />
      <Group
        icon="package"
        title="SR-2609-00017"
        meta="erstellt am 9. Sept. 2026 · 23 Geräte · bezahlt am 12. Nov."
        folded
        state={
          <>
            <Text weight="medium" tone="ok">
              <Icon name="circle-check" /> Bezahlt
            </Text>
            <Text weight="medium">1.028,30 €</Text>
          </>
        }
      />
    </Section>
  </RecordFrame>
);
