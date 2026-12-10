import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Bar, Button, Pane, Section, Text, Workspace } from "../src/v2";

const root = document.getElementById("root");
if (!root) throw new Error("pane-default: #root is missing");
render(() => {
  const [preview, setPreview] = createSignal(true);
  return (
    <Workspace detail={400} head={<Bar start={<Text>Dokumente</Text>} />}>
      <Pane.Split>
        <Pane label="Liste" width={{ fixed: 360 }} foot={<Button>Liste speichern</Button>} footFixed>
          <Section title="Versionen">
            <Button onClick={() => setPreview(false)}>Version öffnen</Button>
          </Section>
        </Pane>
        <Pane
          detail
          detailDefault={preview()}
          label="Version 4"
          back={{
            label: "Zur Liste",
            href: "#list",
            onNavigate: () => {
              setPreview(true);
            },
          }}
          head={<Bar start={<Text type="lead">Version 4</Text>} />}
          foot={<Button>Version speichern</Button>}
          footFixed
        >
          <Section title="Beschreibung">
            <Text>Eine vorausgewählte Version.</Text>
          </Section>
        </Pane>
      </Pane.Split>
    </Workspace>
  );
}, root);
