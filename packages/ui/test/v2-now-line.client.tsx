import { createSignal, For, Show } from "solid-js";
import { render } from "solid-js/web";
import { List, NowLine, nowIndex, Pane, Row, Section, Workspace } from "../src/v2";

// "Now" in a day (NowLine, nowIndex): today's rows in time order, the line where the app's sort key puts it. The test
// moves now on (`__k2SetNow`) past rows and to the end; the line moves, the rows stay. A plain list (rows with their
// quiet lines) and a list in a section (no lines between rows) both carry it.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2SetNow?: (time: string) => void;
  }
}

const today = [
  { time: "09:30", title: "Wochenplanung", note: "bis 10:00 · Raum 2" },
  { time: "10:00", title: "Dem Standbauer antworten", note: "Erledigt" },
  { time: "12:00", title: "Agenda für den Partnertag entwerfen", note: "In Arbeit" },
  { time: "14:00", title: "Telefonat mit dem Veranstaltungsort", note: "bis 14:30" },
  { time: "17:00", title: "Namensschilder bestellen", note: "Geplant" },
];

const keys = today.map((entry) => entry.time);
const [now, setNow] = createSignal("10:40");
window.__k2SetNow = setNow;

const day = () => (
  <For each={today}>
    {(entry, index) => (
      <>
        <Show when={nowIndex(keys, now()) === index()}>
          <NowLine time={now()} datetime={`2026-11-30T${now()}`} />
        </Show>
        <Row icon="circle" lines={[entry.title]} meta={entry.note} time={entry.time} href={`#${index()}`} />
      </>
    )}
  </For>
);

const root = document.getElementById("root");
if (!root) throw new Error("now-line: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Heute">
        <Section title="Heute" count="5">
          <List label="Heute">
            {day()}
            <Show when={nowIndex(keys, now()) === today.length}>
              <NowLine time={now()} />
            </Show>
          </List>
        </Section>
        <List label="Ohne Abschnitt">{day()}</List>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
