import { Avatar, Bar, Button, Facts, List, Menu, Nav, Pane, RecordHead, Row, Section, Tabs, Text, Workspace } from "@k2b/ui/v2";

// The account record and the group record of Accounts (accounts-v2-mockup v4, approved), built only from @k2b/ui/v2
// primitives: the record's own head (RecordHead as the pane's head) with its sign, name, one quiet line, the deeds,
// four facts label over value, and its tabs as the head's last line; under it what the record is (left) and what
// happened (right).

const accounts = "#2563eb";

const AccountsNav = (props: { current: "Konten" | "Gruppen" }) => (
  <Nav
    title="Zugänge"
    icon="users-group"
    search={{ label: "Zugänge durchsuchen", value: "", onInput: () => undefined }}
    groups={[
      {
        items: [
          { label: "Übersicht", icon: "layout-grid" },
          { label: "Gruppen", icon: "users-group", current: props.current === "Gruppen" },
        ],
      },
      {
        label: "Administration",
        items: [
          { label: "Anfragen", icon: "user-plus", count: 2 },
          { label: "Konten", icon: "users", current: props.current === "Konten" },
          { label: "Aktivität", icon: "activity" },
        ],
      },
    ]}
  />
);

const History = (props: { entries: readonly { who: string; what: string; when: string }[]; all: number }) => (
  <Section title="Verlauf" more={{ label: `Alle ${props.all}` }}>
    <List label="Verlauf">
      {props.entries.map((entry) => (
        <Row avatar={{ name: entry.who }} lines={[`${entry.who} ${entry.what}`, entry.when]} />
      ))}
    </List>
  </Section>
);

/** Zugänge › Konten › Milan Horvat (mockup screen 1). */
export const AccountRecordScreen = () => (
  <Workspace sidebarLabel="Breite der Seitenleiste" sidebar={<AccountsNav current="Konten" />}>
    <Pane
      label="Milan Horvat"
      head={
        <RecordHead
          avatar={{ name: "Milan Horvat" }}
          name="Milan Horvat"
          meta="milan.horvat · Vollkonto · Login · Lokal"
          actions={
            <>
              <Button icon="pencil">Bearbeiten</Button>
              <Menu label="Weitere Aktionen" items={[{ label: "Sperren", icon: "lock" }]} />
            </>
          }
          facts={[
            { label: "Status", value: "Aktiv", status: "ok" },
            { label: "Zuletzt angemeldet", value: "20.11., 08:00", hint: "vor 8 Tagen" },
            { label: "Läuft ab", value: "31.03.2027" },
            { label: "Gruppen", value: "7", hint: "direkt" },
          ]}
          tabs={
            <Tabs
              label="Bereiche des Kontos"
              items={[
                { label: "Überblick", icon: "layout-grid", current: true },
                { label: "Gruppen", icon: "users-group", count: 7 },
                { label: "API Keys", icon: "key", count: 2 },
                { label: "Geräte", icon: "device-laptop", count: 1 },
              ]}
            />
          }
        />
      }
    >
      <Pane.Split>
        <Pane label="Überblick">
          <Section title="Angaben">
            <Facts
              items={[
                { label: "E-Mail", value: "milan.horvat@solberg-kramer.example", copy: "milan.horvat@solberg-kramer.example" },
                { label: "Kontoname", value: "milan.horvat", mono: true, copy: "milan.horvat" },
                { label: "Zugang", value: "Vollkonto · Login" },
                {
                  label: "Konto-ID",
                  value: "22222222-2222-4222-8222-222222222222",
                  mono: true,
                  copy: "22222222-2222-4222-8222-222222222222",
                },
              ]}
            />
          </Section>
          <Section
            title="Direkte Gruppen"
            count={7}
            actions={[{ label: "Zu Gruppen hinzufügen", icon: "user-plus" }]}
            more={{ label: "Alle 7 Gruppen" }}
          >
            <List label="Direkte Gruppen">
              <Row
                mark={{ icon: "users-group", color: accounts }}
                lines={["Verkauf"]}
                meta="Lokal · Ankauf und Verkauf im Laden und online"
              />
              <Row mark={{ icon: "users-group", color: "#0891b2" }} lines={["Büro"]} meta="Lokal" />
              <Row mark={{ icon: "users-group", color: "#d97706" }} lines={["Lager"]} meta="Lokal · Wareneingang, Lagerorte und Versand" />
              <Row
                mark={{ icon: "users-group", color: "#7c3aed" }}
                lines={["Auktionen"]}
                meta="FreeIPA · Einlieferungen, Kataloge und Zuschläge"
              />
            </List>
          </Section>
          <Section title="Linux-Identität" actions={[{ label: "IDs zuweisen" }]}>
            <Facts
              items={[
                { label: "Benutzer-ID", value: "200010", mono: true },
                { label: "Gruppen-ID", value: "200010", mono: true },
              ]}
            />
          </Section>
        </Pane>
        <Pane side label="Verlauf" width={{ fixed: 340 }}>
          <History
            all={12}
            entries={[
              { who: "Ada Admin", what: "hat das Konto bearbeitet", when: "heute, 09:42" },
              { who: "Jana Berger", what: "hat Milan zu Lager hinzugefügt", when: "gestern, 16:40" },
              { who: "Ada Admin", what: "hat ein Anmeldetoken erstellt", when: "18.11., 11:05" },
              { who: "Milan Horvat", what: "hat ein Gerät gekoppelt", when: "12.09., 10:00" },
            ]}
          />
        </Pane>
      </Pane.Split>
    </Pane>
  </Workspace>
);

const members = [
  ["Milan Horvat", "Vollkonto · milan.horvat"],
  ["Ada Renz", "Vollkonto · ada.renz · verwaltet"],
  ["Jana Berger", "Gast · jana.berger"],
  ["Felix Thal", "Vollkonto · felix.thal"],
  ["Lena Hartwig", "Vollkonto · lena.hartwig"],
  ["Sami Yilmaz", "Vollkonto · sami.yilmaz"],
] as const;

/** Zugänge › Gruppen › Engineering (mockup screen 2). */
export const GroupRecordScreen = () => (
  <Workspace
    sidebarLabel="Breite der Seitenleiste"
    sidebar={<AccountsNav current="Gruppen" />}
    primary={{ label: "Mitglied hinzufügen", icon: "user-plus" }}
  >
    <Pane
      label="Engineering"
      head={
        <RecordHead
          mark={{ icon: "users-group", color: "#0d9488" }}
          name="Engineering"
          meta="Standardgruppe · Lokal · gid 10020 · Entwicklung, Betrieb und Bereitschaft"
          actions={
            <>
              <Button variant="ghost" icon="search" label="Mitglieder suchen" />
              <Button icon="pencil">Bearbeiten</Button>
              <Button variant="primary" icon="user-plus" floats>
                Mitglied hinzufügen
              </Button>
              <Menu label="Weitere Aktionen" items={[{ label: "Löschen", icon: "trash" }]} />
            </>
          }
          facts={[
            { label: "Mitglieder", value: "14", hint: "13 Personen · 1 Agent" },
            {
              label: "Verwaltet von",
              value: (
                <Avatar.Stack people={[{ name: "Ada Renz" }, { name: "Milan Horvat" }, { name: "Mira Solberg" }, { name: "Kai Dorn" }]} />
              ),
            },
            { label: "Untergruppen", value: "2", hint: "Platform, On call" },
            { label: "Geändert", value: "vor 12 Min" },
          ]}
          tabs={
            <Bar
              start={
                <Tabs
                  label="Bereiche der Gruppe"
                  items={[
                    { label: "Mitglieder", icon: "users", count: 16, current: true },
                    { label: "Verwalter", icon: "user-cog", count: 4 },
                    { label: "Mitglied von", icon: "copy", count: 1 },
                    { label: "Beziehungen", icon: "sitemap" },
                  ]}
                />
              }
              end={
                <Menu variant="text" icon="adjustments-horizontal" items={[{ label: "Mit Agenten" }, { label: "Mit geerbten" }]}>
                  Mit Agenten · mit geerbten
                </Menu>
              }
            />
          }
        />
      }
    >
      <Pane.Split>
        <Pane label="Mitglieder">
          <Section title="Personen" count={14}>
            <List label="Personen">
              {members.map(([name, meta]) => (
                <Row
                  avatar={{ name }}
                  lines={[name]}
                  meta={meta}
                  end={<Text type="meta">{`${name.split(" ")[0]!.toLowerCase()}@solberg-kramer.example`}</Text>}
                />
              ))}
            </List>
          </Section>
          <Section title="Agenten" count={1}>
            <List label="Agenten">
              <Row mark={{ icon: "robot", color: "#7c3aed" }} lines={["Bereitschafts-Bot"]} meta="Agent · erstellt von Ada Renz" />
            </List>
          </Section>
        </Pane>
        <Pane side label="Angaben" width={{ fixed: 340 }}>
          <Section title="Angaben" actions={[{ label: "Bearbeiten" }]}>
            <Facts
              items={[
                { label: "Beschreibung", value: "Entwicklung, Betrieb und Bereitschaft" },
                { label: "Verwaltet", value: "2 Gruppen" },
                { label: "Du darfst", value: "Mitglieder verwalten" },
              ]}
            />
          </Section>
          <History
            all={9}
            entries={[
              { who: "Ada Renz", what: "hat Ida Sørensen hinzugefügt", when: "vor 12 Min" },
              { who: "Ada Renz", what: "hat Mira Solberg zur Verwalterin gemacht", when: "vor 2 Std" },
              { who: "Milan Horvat", what: "hat On call als Untergruppe hinzugefügt", when: "gestern, 16:40" },
            ]}
          />
        </Pane>
      </Pane.Split>
    </Pane>
  </Workspace>
);
