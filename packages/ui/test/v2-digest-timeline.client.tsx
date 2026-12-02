import { render } from "solid-js/web";
import { Digest, Mark, Pane, Section, Text, Workspace } from "../src/v2";

// What happened in a person's places, as the My work mockup's side column draws it (XP #4711): a timeline of who did
// what, 28 px faces joined by a line, the time before the place under each sentence; beside it the plain activity.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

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

const root = document.getElementById("root");
if (!root) throw new Error("digest-timeline: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Aktivität">
        <Section title="Aktivität">
          <Digest label="Aktivität" timeline activity={entries()} />
        </Section>
        <Section title="Ohne Linie">
          <Digest label="Ohne Linie" activity={entries().slice(0, 2)} />
        </Section>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
