import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Bar, Button, Chip, Digest, Input, Mark, Pane, Section, Tabs, Text, VirtualList, Workspace } from "../src/v2";

type Refresh = "same" | "changedLink" | "duplicates" | "noDetails";

declare global {
  interface Window {
    __k2Mounted?: boolean;
    virtualDigest?: boolean | "expand" | "nested" | "days";
    refreshDigest: (state?: Refresh) => void;
  }
}

const timeline = () => [
  {
    id: "plan",
    person: { name: "Kim Beispiel" },
    actor: "Kim Beispiel",
    text: (
      <>
        <Text weight="strong">Standplan v3</Text> geändert
      </>
    ),
    time: "vor 8 Min.",
    at: "2026-03-02T09:52:00Z",
    place: "Messe 2026",
    href: "#standplan",
  },
  {
    id: "meeting",
    icon: "code",
    actor: null,
    text: (
      <>
        <strong>Agenda</strong> angelegt
      </>
    ),
    time: "vor 25 Min.",
    detail: () => <Button variant="text">Protokoll</Button>,
  },
  {
    id: "ideas",
    person: { name: "Lee Beispiel" },
    actor: "Lee Beispiel",
    text: (
      <>
        <Text weight="strong">Ideenrunde</Text> verschoben
      </>
    ),
    time: "Gestern, 16:20",
    place: "Ideen",
    href: "#ideen",
    count: 4,
    tag: <span>Web</span>,
    end: <Button variant="ghost" icon="copy" label="Kopieren" />,
    detail: () => "Freitag → Montag",
  },
];

const Stream = () => {
  const expand = window.virtualDigest === "expand";
  const [open, setOpen] = createSignal(false);
  const rows = Array.from({ length: 200 }, (_, index) => String(index + 1));
  return (
    <VirtualList
      label="Ereignisse"
      items={rows}
      rowKey={(id) => id}
      lines={2}
      rowHeight={expand ? "auto" : undefined}
      loadingShape={{ lead: "timeline" }}
      row={(id, index) => (
        <Digest.Event
          virtual
          timeline
          connected={index() < rows.length - 1}
          entry={{
            id: id(),
            ...(index() % 2 ? { icon: "code", actor: null } : { person: { name: "Kim Beispiel" }, actor: "Kim Beispiel" }),
            text: (
              <>
                <Text weight="strong">Vorgang {id()}</Text> für die gemeinsame Präsentation vorbereitet
              </>
            ),
            time: "09:52",
            place: "Messe und Ausstellungen im kommenden Jahr",
            href: "#vorgang-" + id(),
            ...(expand && id() === "2"
              ? { open: open(), onOpenChange: setOpen, detail: () => <Button variant="text">Protokoll</Button> }
              : {}),
          }}
        />
      )}
    />
  );
};

/** A run whose open detail is a timeline of its own, with a name that wraps. */
const Nested = () => (
  <VirtualList
    label="Läufe"
    items={["run", "last"]}
    rowKey={(id) => id}
    lines={2}
    rowHeight="auto"
    loadingShape={{ lead: "timeline" }}
    row={(id, index) => (
      <Digest.Event
        virtual
        timeline
        connected={index() === 0}
        entry={{
          id: id(),
          icon: "pencil",
          actor: "Kim Beispiel ".repeat(12).trim(),
          text: <strong>{id() === "run" ? "Zwei Dateien" : "Agenda"}</strong>,
          time: "15:54",
          at: "2026-03-02T15:54:00Z",
          tag: <Chip yours>Web</Chip>,
          open: id() === "run",
          detail:
            id() === "run"
              ? () => (
                  <Digest
                    label="Dateien"
                    timeline
                    activity={["Umbau_der_Werkstatt_Entwurf_final_".repeat(9), "Kurz.pdf"].map((text) => ({
                      icon: "file",
                      text,
                      time: "15:54",
                    }))}
                  />
                )
              : undefined,
        }}
      />
    )}
  />
);

const space = (color: string) => ({ icon: "layout-grid", color });
// made per list: a sentence is nodes, and a node stands in one place
const entries = () => [
  {
    person: { name: "Kim Beispiel" },
    text: (
      <>
        <Text weight="strong">Kim Beispiel</Text> hat <Mark {...space("#e8590c")} />
        <Text weight="strong">Standplan v3</Text> nach „Prüfen“ verschoben
      </>
    ),
    time: "vor 8 Min.",
    place: "Messe 2026",
    href: "#standplan",
  },
  {
    person: { name: "Sam Beispiel" },
    text: (
      <>
        <Text weight="strong">Sam Beispiel</Text> hat <Mark {...space("#2f9e44")} />
        <Text weight="strong">Agenda für den Partnertag</Text> kommentiert
      </>
    ),
    time: "vor 25 Min.",
    place: "Planung",
  },
  {
    person: { name: "Lee Beispiel" },
    text: (
      <>
        <Text weight="strong">Lee Beispiel</Text> hat den Termin <Mark {...space("#7048e8")} />
        <Text weight="strong">Ideenrunde</Text> angelegt
      </>
    ),
    time: "Gestern, 16:20",
    place: "Ideen",
  },
];

const Events = () => {
  const [stamp, setStamp] = createSignal<Refresh | undefined>(undefined, { equals: false });
  window.refreshDigest = (state = "same") => setStamp(state);
  const items = () => {
    const state = stamp();
    return [
      ...(state ? [{ id: "new", text: "Neue Datei", time: "16:00" }] : []),
      {
        id: "upload",
        icon: "upload",
        text: (
          <>
            Bilder in <Text href={state === "changedLink" ? "#archiv" : "#motive"}>Motive</Text> hochgeladen
          </>
        ),
        count: 14,
        tag: <Chip yours>Web</Chip>,
        time: "15:54",
        end: state && (
          <button type="button" aria-label="Infos">
            i
          </button>
        ),
        detail:
          state === "noDetails"
            ? undefined
            : () => (
                <>
                  <button type="button">Herunterladen</button>
                  {state === "duplicates" && <button type="button">Herunterladen</button>}
                </>
              ),
      },
      { id: "open", text: "Projektmappe geöffnet", time: "15:53" },
      { id: "change", text: "Zeit geändert", time: "15:50", detail: () => "Freitag → Montag" },
    ];
  };
  return <Digest label="Verlauf" activity={items()} />;
};

const root = document.getElementById("root");
if (!root) throw new Error("digest-timeline: #root is missing");
const marks = (day: string) =>
  ["file", "pencil", "folder"].map((icon) => ({
    id: day + icon,
    icon,
    text: (
      <>
        <Text weight="strong">Standplan v3</Text> geändert
      </>
    ),
    time: "15:54",
  }));

/** A history by days, under a head with a search and a choice at its end. */
const Days = () => (
  <Pane
    label="Verlauf"
    head={
      <Bar
        start={<Text weight="strong">Aktivität</Text>}
        end={
          <>
            <Input type="search" label="Suchen" />
            <Tabs
              label="Wer"
              items={[
                { label: "Ich", href: "#ich", current: true },
                { label: "Alle", href: "#alle" },
              ]}
            />
          </>
        }
      />
    }
  >
    <Digest day="Heute" timeline activity={marks("heute")} />
    <Digest day="Gestern" timeline activity={marks("gestern")} />
  </Pane>
);

render(
  () => (
    <Workspace>
      {window.virtualDigest === "days" ? (
        <Days />
      ) : (
        <Pane label="Aktivität">
          {window.virtualDigest ? (
            window.virtualDigest === "nested" ? (
              <Nested />
            ) : (
              <Stream />
            )
          ) : (
            <>
              <Section title="Aktivität">
                <Digest label="Aktivität" timeline activity={timeline()} />
              </Section>
              <Section title="Ohne Linie">
                <Digest label="Ohne Linie" activity={entries().slice(0, 2)} />
              </Section>
              <Section title="Verlauf">
                <Events />
              </Section>
            </>
          )}
        </Pane>
      )}
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
