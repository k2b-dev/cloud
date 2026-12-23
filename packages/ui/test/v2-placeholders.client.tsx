import { Show } from "solid-js";
import { render } from "solid-js/web";
import {
  Bar,
  Button,
  Dialog,
  Done,
  Empty,
  Failed,
  Field,
  Illustration,
  Input,
  List,
  Notice,
  Pane,
  Row,
  Section,
  StatusRow,
  Text,
  Workspace,
} from "../src/v2";

// The placeholders every app shares (placeholders.browser.test.ts), one screen per `body[data-case]`:
// - `detail`: a list beside a declared detail that is not open, so the workspace's own "Nichts ausgewählt" stands there;
// - `done`: a cleared inbox of open cases, so `Done` stands where the cases would; `done-split` the same list in a
//   `Pane.Split` beside a declared detail, the shape of a list-and-reader screen;
// - `plain-split`, `failed-split`: a state that does not say `fill`, alone in the only pane of a split;
// - `dialog`: a dialog whose content starts with a tinted notice and holds large type of the parts.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const head = () => <Bar start={<Text type="lead">Klärfälle</Text>} />;

const detail = () => (
  <Workspace detail head={head()}>
    <Pane.Split>
      <Pane label="Offene Fälle" status={<StatusRow lead="2 offen" />}>
        <List label="Offene Fälle">
          <Row icon="circle" lines={["Zahlung ohne Rechnung", "Holzwerk Brandt"]} href="#a" />
          <Row icon="circle" lines={["Adresse unklar", "Lackfabrik Nordhaus"]} href="#b" />
        </List>
      </Pane>
    </Pane.Split>
  </Workspace>
);

const done = () => (
  <Workspace head={head()}>
    <Pane label="Offene Fälle" status={<StatusRow lead="0 offen" />}>
      <Done />
    </Pane>
  </Workspace>
);

const doneSplit = () => (
  <Workspace detail head={head()}>
    <Pane.Split>
      <Pane label="Offene Fälle" status={<StatusRow lead="0 offen" />}>
        <Done />
      </Pane>
    </Pane.Split>
  </Workspace>
);

const dialog = () => (
  <Workspace>
    <Pane label="Posten">
      <Text>214 Posten</Text>
    </Pane>
    <Dialog
      title="Entsorgen erlauben"
      open
      onOpenChange={() => undefined}
      foot={
        <>
          <Button>Abbrechen</Button>
          <Button variant="primary">Erlauben</Button>
        </>
      }
    >
      <Notice tone="warn">Darf ab 16.03.2027 entsorgt werden.</Notice>
      <Text type="lead">Lager Nord</Text>
      <Section title="Posten">
        <Empty icon="package" title="Keine Posten" text="Alle Posten sind schon erlaubt." />
      </Section>
      <Field name="reason" label="Grund">
        <Input value="Frist abgelaufen" />
      </Field>
    </Dialog>
  </Workspace>
);

const emptyPane = () => (
  <Pane label="Dokumente">
    <Empty fill illustration={<Illustration name="upload" />} text="Ziehe ein Dokument hierher oder wähle eine Datei aus." />
  </Pane>
);
const empty = (split: boolean, primary: boolean) => (
  <Workspace primary={primary ? { label: "Datei auswählen", icon: "upload", href: "#choose" } : undefined}>
    {split ? (
      <Pane.Split>
        {emptyPane()}
        <Show when={false}>
          <Pane label="Vorschau">Details</Pane>
        </Show>
      </Pane.Split>
    ) : (
      emptyPane()
    )}
  </Workspace>
);

const plain = (failed: boolean) => (
  <Workspace primary={{ label: "Datei auswählen", icon: "upload", href: "#choose" }}>
    <Pane.Split>
      <Pane label="Dokumente">
        {failed ? (
          <Failed text="Die Dokumente konnten nicht geladen werden." onRetry={() => undefined} />
        ) : (
          <Empty
            illustration={<Illustration name="welcome" />}
            text="Du kannst {action}, damit andere es hier lesen."
            inlineAction={{ label: "ein Dokument hinzufügen", onClick: () => undefined }}
          />
        )}
      </Pane>
      <Show when={false}>
        <Pane label="Vorschau">Details</Pane>
      </Show>
    </Pane.Split>
  </Workspace>
);

const root = document.getElementById("root");
if (!root) throw new Error("placeholders: #root is missing");
const screens = {
  detail,
  done,
  "done-split": doneSplit,
  dialog,
  empty: () => empty(false, true),
  "empty-split": () => empty(true, true),
  "empty-no-action": () => empty(true, false),
  "plain-split": () => plain(false),
  "failed-split": () => plain(true),
} as const;
const name = document.body.dataset.case as keyof typeof screens;
render(screens[name], root);
window.__k2Mounted = true;
