import { render } from "solid-js/web";
import { Chip, List, Pane, Row, Section, Workspace } from "../src/v2";

// Every state a chip can show (Chip status): ok, warn, bad and the three without a call to act, neutral (it is so,
// nothing to do), open (not yet, or closed now) and running (under way), quiet at the end of rows and as tinted chips.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const states = [
  { status: "neutral", word: "Online", title: "Mail" },
  { status: "ok", word: "Fehlerfrei", title: "Postgres" },
  { status: "warn", word: "Prüfen", title: "NATS" },
  { status: "bad", word: "Offline seit 10:40", title: "Pulse" },
  { status: "open", word: "Öffnet Sa. um 10:00", title: "Lager Nord" },
  { status: "running", word: "Läuft", title: "FreeIPA-Abgleich" },
] as const;

const root = document.getElementById("root");
if (!root) throw new Error("states: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Zustände">
        <Section title="Dienste" count={String(states.length)}>
          <List label="Dienste">
            {states.map((state) => (
              <Row
                lines={[state.title]}
                end={
                  <Chip status={state.status} quiet>
                    {state.word}
                  </Chip>
                }
              />
            ))}
          </List>
        </Section>
        <Section title="Als Chips">
          <List label="Als Chips">
            {states.map((state) => (
              <Row lines={[state.title]} end={<Chip status={state.status}>{state.word}</Chip>} />
            ))}
          </List>
        </Section>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
