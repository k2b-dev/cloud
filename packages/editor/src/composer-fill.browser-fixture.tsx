import { Button, SplitButton, Text } from "@k2b/ui/v2";
import { For } from "solid-js";
import { render } from "solid-js/web";
import { Composer } from "./Composer";

// A new message's window as Mail fills it (cloud-dev/m-mail-v2, "Neue Nachricht"): the rows Von, An and Betreff above
// a text longer than the window, tools and Send in the foot, "Später senden" in Send's menu. The window is a fixed box
// of 640 × 560 px.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Writes?: number;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("composer-fill: #root is missing");
window.__k2Writes = 0;
render(
  () => (
    <div id="window" style={{ display: "flex", "flex-direction": "column", width: "640px", height: "560px" }}>
      <Composer
        variant="fill"
        label="Neue Nachricht"
        onWrite={() => {
          window.__k2Writes = (window.__k2Writes ?? 0) + 1;
        }}
        fields={[
          {
            label: "Von",
            value: (
              <>
                <Text>Kontakt</Text>
                <Text type="meta">kontakt@tischlerei-solberg.example</Text>
              </>
            ),
          },
          {
            label: "An",
            value: <Text>Petra Lindqvist</Text>,
            end: (
              <>
                <Button variant="text">Cc</Button>
                <Button variant="text">Bcc</Button>
              </>
            ),
          },
          { label: "Betreff", value: <Text>Termin Küche – Donnerstag 16 Uhr</Text> },
        ]}
        tools={<Button variant="ghost" icon="paperclip" label="Anhängen" />}
        actions={
          <SplitButton
            variant="primary"
            label="Weitere Sendeoptionen"
            action={{ label: "Senden", icon: "send" }}
            items={[{ title: "Später senden", items: [{ label: "Morgen früh" }] }]}
          />
        }
      >
        <div id="text" contentEditable>
          <For each={Array.from({ length: 60 }, (_, index) => index + 1)}>{(line) => <p>Zeile {line}</p>}</For>
        </div>
      </Composer>
    </div>
  ),
  root,
);
window.__k2Mounted = true;
