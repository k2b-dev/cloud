import { Button, Icon, Text } from "@k2b/ui/v2";
import { createSignal, Show } from "solid-js";
import { render } from "solid-js/web";
import { Composer } from "./Composer";

// A reply that rests as one line (cloud-dev/mail-v3-study v3, V1) in a 900 px column, above a message: the reply's
// symbol, "Antwort an Holzwerk Brandt schreiben …" and two other ways at the line's end. Starting opens the band in
// the line's place with its head, its text and its foot; "Weiterleiten" counts its presses.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Forwards?: number;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("composer-line: #root is missing");
window.__k2Forwards = 0;
const [writing, setWriting] = createSignal(false);
render(
  () => (
    <div id="column" style={{ width: "900px" }}>
      <Composer
        variant="band"
        rest={writing() ? "room" : "line"}
        label="Antwort an Holzwerk Brandt"
        head={
          <>
            <Icon name="arrow-back-up" tone="muted" />
            <Show when={writing()}>
              <Text type="meta">An</Text>
              <Text>Holzwerk Brandt</Text>
            </Show>
          </>
        }
        headEnd={
          <Show
            when={writing()}
            fallback={
              <Button
                variant="text"
                onClick={() => {
                  window.__k2Forwards = (window.__k2Forwards ?? 0) + 1;
                }}
              >
                Weiterleiten
              </Button>
            }
          >
            <Button variant="text">Cc</Button>
          </Show>
        }
        placeholder="Antwort an Holzwerk Brandt schreiben …"
        onStart={() => setWriting(true)}
        actions={
          <Button variant="primary" icon="send">
            Senden
          </Button>
        }
      >
        {writing() ? <div id="text" contentEditable /> : undefined}
      </Composer>
      <p id="next">Guten Tag Frau Solberg,</p>
    </div>
  ),
  root,
);
window.__k2Mounted = true;
