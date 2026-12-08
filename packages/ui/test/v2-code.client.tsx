import { createSignal, Show } from "solid-js";
import { render } from "solid-js/web";
import { Code, Pane, Section, Workspace } from "../src/v2";

declare global {
  interface Window {
    __k2Mounted?: boolean;
    /** Shows or takes away the block "Wechselnd", as a page that moves on does. */
    __codeShown: (shown: boolean) => void;
    /** What the block "Wechselnd" said of its copies, through `onCopy`. */
    __codeCopies: boolean[];
    /** The block "Wechselnd" goes away in its own answer to a copy, as a page that moves on after copying does. */
    __codeTakeAway?: boolean;
  }
}

// Code in its places: a command, a command with an address longer than the line, lines of code, lines with empty ones
// and a closing line end, a block that goes away, and a terminal's output whose button copies its command
// (src/v2/code.browser.test.ts).
const [shown, setShown] = createSignal(true);
window.__codeShown = setShown;
window.__codeCopies = [];
const command = "bun run dev:cld -- grids export --base 7K4QX --json > export.json";
const long =
  "curl -fsSL https://speedtest.example.org/speedtest.mjs?session=00000000-0000-4000-8000-000000000001&mode=full | node - --server https://speedtest.example.org --json";
const config = `[mail]
host = "imap.example.org"
port = 993
# a line long enough to wrap on a phone: it goes on a little further in, so it never looks like a new line`;
const output = `${long}
# Verbindung zu speedtest.example.org …
ping      12.4 ms   jitter 1.1 ms
download  412.7 Mbit/s   (8 streams, 10 s)
upload     96.3 Mbit/s   (4 streams, 10 s)
done in 23.1 s`;

const root = document.getElementById("root");
if (!root) throw new Error("code: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Code">
        <Section title="Befehl">
          <Code label="Befehl">{command}</Code>
        </Section>
        <Section title="Befehl mit langer Adresse">
          <Code label="Befehl mit langer Adresse">{long}</Code>
        </Section>
        <Section title="Leer">
          <Code label="Leer">{""}</Code>
        </Section>
        <Section title="Leerzeilen">
          <Code label="Leerzeilen">{"erste\n\ndritte\n"}</Code>
        </Section>
        <Show when={shown()}>
          <Section title="Wechselnd">
            <Code
              label="Wechselnd"
              onCopy={(copied) => {
                window.__codeCopies.push(copied);
                if (window.__codeTakeAway) setShown(false);
              }}
            >
              {"cld files upload ./bericht.pdf"}
            </Code>
          </Section>
        </Show>
        <Section title="Konfiguration">
          <Code label="Konfiguration">{config}</Code>
        </Section>
        <Section title="Im Terminal">
          <Code label="Messfortschritt" terminal={{ rows: 4 }} copy={{ text: long, label: "Befehl" }}>
            {output}
          </Code>
        </Section>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
