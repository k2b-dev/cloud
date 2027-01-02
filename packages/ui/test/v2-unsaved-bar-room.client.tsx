import { createSignal, For, type JSX, Show } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { TextEditor } from "../src/text-editor/TextEditor";
import {
  Button,
  Canvas,
  CodeField,
  createSettings,
  DateInput,
  Field,
  FilterBar,
  Input,
  Pane,
  Pending,
  Row,
  Section,
  Select,
  SettingsBar,
  Table,
  Text,
  UnsavedBar,
  Workspace,
} from "../src/v2";
import { defineListQuery } from "../src/v2/list-query";

// Every kind of page that shows the bar of unsaved changes (src/v2/unsaved-bar-room.browser.test.ts). Each control brings
// the bar with its first change. `__unsavedRoom` names the page:
// `sections` a form in sections; `card` one white card longer than the window; `detail` a form as the open detail beside
// a list; `columns` a split that is all the pane holds, the bar under both columns; `list` a card as the first column of a
// split, on the phone in the page's own scroll; `nested` a form in a column that another pane scrolls; `drawn` a form
// that scrolls in a drawing of the whole pane, as in the settings of Files; `settings` the same with a `SettingsBar`, whose
// list of changes stands below the drawing, as in the Assistant's settings; `fill` a text that fills the pane and
// scrolls by itself; `map` a drawing that fills the pane; `table` a virtual table; `search` the same under its search,
// where it scrolls with the page; `short` a short form with a line at the bottom; `foot` a form with a fixed foot on the phone; `fab` a floating main action; `touch` a workspace for touch with its dock; `plain`, `grows`,
// `code`, `editor` and `pad` a text longer than the window: a plain field, one that grows, a CodeField, the TextEditor,
// and the TextEditor in a drawing of the whole pane that scrolls by itself.

export type UnsavedRoomPage =
  | "sections"
  | "card"
  | "detail"
  | "columns"
  | "list"
  | "nested"
  | "drawn"
  | "settings"
  | "fill"
  | "map"
  | "table"
  | "search"
  | "short"
  | "foot"
  | "fab"
  | "touch"
  | "plain"
  | "grows"
  | "code"
  | "editor"
  | "pad";

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __unsavedRoom: UnsavedRoomPage;
    /** Sets how many changes the bar counts; 0 takes it away. */
    __unsavedCount: (count: number) => void;
    /** Makes the next save fail with this reason. */
    __unsavedFail: (reason: string) => void;
  }
}

const page = window.__unsavedRoom;
const [count, setCount] = createSignal(0);
const [reason, setReason] = createSignal("");
window.__unsavedCount = setCount;
window.__unsavedFail = setReason;
const change = () => setCount((now) => Math.max(1, now));
const long = Array.from({ length: 120 }, (_, index) =>
  // some lines are too long for a phone and wrap there
  index % 7 === 3 ? `Zeile ${index + 1}: Guten Tag, vielen Dank für Ihre Nachricht vom Montag.` : `Zeile ${index + 1}: Guten Tag`,
).join("\n");

const TextField = (props: { name: string }) => {
  const [value, setValue] = createSignal("");
  return (
    <Field label={props.name} hint="Steht in jeder Nachricht.">
      <Input
        value={value()}
        onInput={(next) => {
          setValue(next);
          change();
        }}
      />
    </Field>
  );
};
const Fields = (props: { from: number; to: number }) => (
  <For each={Array.from({ length: props.to - props.from + 1 }, (_, index) => `Feld ${props.from + index}`)}>
    {(name) => <TextField name={name} />}
  </For>
);
const Choices = () => {
  const [tone, setTone] = createSignal("Kurz");
  const [due, setDue] = createSignal("2026-03-03");
  return (
    <>
      <Field label="Ton">
        <Select
          options={["Kurz", "Ausführlich", "Locker"]}
          value={tone()}
          onChange={(value) => {
            setTone(value);
            change();
          }}
        />
      </Field>
      <Field label="Fällig">
        <DateInput
          value={due()}
          onInput={(value) => {
            setDue(value);
            change();
          }}
        />
      </Field>
    </>
  );
};
const Long = () => {
  const [value, setValue] = createSignal(long);
  return (
    <Field label="Notiz">
      <Input
        multiline
        value={value()}
        onInput={(next) => {
          setValue(next);
          change();
        }}
      />
    </Field>
  );
};
const bar = () => (
  <UnsavedBar
    changes={{
      count,
      discard: () => setCount(0),
      save: async () => {
        if (reason()) throw new Error(reason());
        setCount(0);
      },
    }}
  />
);
const white: JSX.CSSProperties = {
  background: "var(--k2-surface)",
  border: "1px solid var(--k2-line)",
  "border-radius": "12px",
  padding: "20px",
  display: "grid",
  gap: "16px",
};
const ground: JSX.CSSProperties = { background: "var(--k2-canvas)", padding: "24px", "min-height": "100%" };

const Card = (props: { children: JSX.Element }) => (
  <Canvas label="Vorlage">
    <div data-port="" data-ground="" style={ground}>
      <div style={{ ...white, "max-width": "720px", margin: "0 auto" }}>
        <TextField name="Betreff" />
        {props.children}
        <TextField name="Letztes Feld" />
      </div>
    </div>
  </Canvas>
);

const Places = () => (
  <Pane label="Orte">
    <Section title="Orte">
      <Fields from={1} to={12} />
      <TextField name="Letztes Feld" />
    </Section>
    {bar()}
  </Pane>
);

const Articles = () => (
  <Table
    label="Artikel"
    columns={[
      { title: "Name", cell: (row) => row },
      { title: "Bestand", cell: () => "12" },
    ]}
    rows={Array.from({ length: 200 }, (_, index) => `Artikel ${index + 1}`)}
    rowKey={(row) => row}
    phone={(row) => ({ lines: [row, "12"] })}
    virtual={{}}
  />
);
const articles = defineListQuery({
  key: "articles",
  sort: { fixed: { field: "name", direction: "asc", label: "Name" } },
  search: { label: "Artikel suchen" },
  fields: {},
});

const pages: Record<UnsavedRoomPage, () => JSX.Element> = {
  sections: () => (
    <Pane label="Einstellungen">
      <Section title="Über dich">
        <Fields from={1} to={5} />
        <Choices />
      </Section>
      <Section title="Anweisungen">
        <Fields from={6} to={12} />
        <Long />
        <TextField name="Letztes Feld" />
      </Section>
      {bar()}
    </Pane>
  ),
  card: () => (
    <Pane label="Vorlage">
      <Card>
        <For each={long.split("\n").slice(0, 60)}>{(line) => <Text>{line}</Text>}</For>
      </Card>
      {bar()}
    </Pane>
  ),
  list: () => (
    <Pane.Split>
      <Pane label="Vorlage">
        <Card>
          <Fields from={1} to={14} />
        </Card>
        {bar()}
      </Pane>
      <Pane side label="Angaben" width={{ min: 260, default: 320 }}>
        <Row lines={["Angabe"]} />
      </Pane>
    </Pane.Split>
  ),
  nested: () => (
    <Pane label="Bericht">
      <Text>Bericht vom 3. März</Text>
      <Pane label="Angaben">
        <Section title="Angaben">
          <Fields from={1} to={14} />
          <TextField name="Letztes Feld" />
        </Section>
        {bar()}
      </Pane>
    </Pane>
  ),
  detail: () => (
    <Pane.Split>
      <Pane label="Vorlagen" width={{ min: 260, default: 320 }}>
        <For each={Array.from({ length: 30 }, (_, index) => `Vorlage ${index + 1}`)}>{(name) => <Row lines={[name]} />}</For>
      </Pane>
      <Pane detail label="Vorlage 1" back={{ label: "Vorlagen", onClick: () => {} }}>
        <Section title="Vorlage 1">
          <Fields from={1} to={14} />
          <TextField name="Letztes Feld" />
        </Section>
        {bar()}
      </Pane>
    </Pane.Split>
  ),
  columns: () => (
    <Pane label="Anmeldung">
      <Pane.Split>
        <Pane label="Einstellungen">
          <Section title="Einstellungen">
            <Fields from={1} to={14} />
            <TextField name="Letztes Feld" />
          </Section>
        </Pane>
        <Pane side label="Stand" width={{ min: 260, default: 320 }}>
          <For each={Array.from({ length: 30 }, (_, index) => `Ereignis ${index + 1}`)}>{(name) => <Row lines={[name]} />}</For>
        </Pane>
      </Pane.Split>
      {bar()}
    </Pane>
  ),
  drawn: () => (
    <Pane label="Einstellungen">
      <Canvas label="Einstellungen" height="fill">
        <div data-port="" style={{ "overflow-y": "auto", padding: "24px" }}>
          <Fields from={1} to={14} />
          <TextField name="Letztes Feld" />
        </div>
      </Canvas>
      {bar()}
    </Pane>
  ),
  settings: () => {
    const settings = createSettings();
    settings.add({
      changes: () => Array.from({ length: count() }, (_, index) => `Änderung ${index + 1}`),
      discard: () => setCount(0),
      save: async () => {
        if (reason()) throw new Error(reason());
        setCount(0);
      },
    });
    return (
      <Pane label="Einstellungen">
        <Canvas label="Einstellungen" height="fill">
          <div data-port="" style={{ "overflow-y": "auto", padding: "24px" }}>
            <Fields from={1} to={14} />
            <TextField name="Letztes Feld" />
          </div>
        </Canvas>
        <SettingsBar settings={settings} />
      </Pane>
    );
  },
  fill: () => (
    <Pane label="Notiz">
      <Canvas label="Notiz" height="fill">
        <textarea aria-label="Text" style={{ resize: "none", border: 0, padding: "16px", font: "16px/24px sans-serif" }} onInput={change}>
          {long}
        </textarea>
      </Canvas>
      {bar()}
    </Pane>
  ),
  map: () => (
    <Pane label="Karte">
      <Canvas label="Karte" height="fill">
        <div data-map="" style={{ background: "linear-gradient(#dbeafe, #bbf7d0)" }} />
      </Canvas>
      {bar()}
    </Pane>
  ),
  table: () => (
    <Pane label="Artikel">
      <Articles />
      {bar()}
    </Pane>
  ),
  search: () => (
    <Pane
      label="Artikel"
      above={<Pending label="Anstehend" items={[{ mark: { icon: "tool" }, label: "Nachbestellen", count: 2, detail: "Im Lager" }]} />}
      status={
        <FilterBar
          query={articles}
          state={articles.reset()}
          onChange={() => {}}
          search={<Input type="search" label="Artikel suchen" value="" onInput={() => {}} />}
        />
      }
    >
      <Articles />
      {bar()}
    </Pane>
  ),
  short: () => (
    <Pane label="Kurz">
      <TextField name="Letztes Feld" />
      <div data-low="" style={{ "margin-top": "auto", height: "40px" }}>
        <Text>Zuletzt geändert am 3. März</Text>
      </div>
      {bar()}
    </Pane>
  ),
  foot: () => (
    <Pane label="Lieferant" footFixed foot={<Button variant="primary">Anlegen</Button>}>
      <Section title="Lieferant">
        <Fields from={1} to={12} />
        <TextField name="Letztes Feld" />
      </Section>
      {bar()}
    </Pane>
  ),
  fab: () => <Places />,
  touch: () => <Places />,
  plain: () => (
    <Pane label="Text">
      <Section title="Text">
        <TextField name="Betreff" />
        <textarea
          aria-label="Text"
          rows={130}
          style={{ width: "100%", "box-sizing": "border-box", font: "16px/24px sans-serif" }}
          onInput={change}
        >
          {long}
        </textarea>
        <TextField name="Letztes Feld" />
      </Section>
      {bar()}
    </Pane>
  ),
  grows: () => {
    const fit = (area: HTMLTextAreaElement) => {
      area.style.height = "auto";
      area.style.height = `${area.scrollHeight}px`;
    };
    return (
      <Pane label="Text">
        <Section title="Text">
          <TextField name="Betreff" />
          <textarea
            aria-label="Text"
            ref={(area) => queueMicrotask(() => fit(area))}
            style={{ width: "100%", "box-sizing": "border-box", overflow: "hidden", resize: "none", font: "16px/24px sans-serif" }}
            onInput={(event) => {
              fit(event.currentTarget);
              change();
            }}
          >
            {long}
          </textarea>
          <TextField name="Letztes Feld" />
        </Section>
        {bar()}
      </Pane>
    );
  },
  code: () => {
    const [value, setValue] = createSignal(long);
    return (
      <Pane label="Abfrage">
        <Section title="Abfrage">
          <TextField name="Name" />
          <Field label="Text">
            <CodeField
              value={value()}
              maxRows={60}
              onInput={(next) => {
                setValue(next);
                change();
              }}
            />
          </Field>
          <TextField name="Letztes Feld" />
        </Section>
        {bar()}
      </Pane>
    );
  },
  editor: () => (
    <Pane label="Notiz">
      <Canvas label="Notiz">
        <div class="k2b-ui" data-port="" style={{ padding: "16px" }}>
          <TextEditor label="Text" initialValue={long.split("\n").join("\n\n")} maxLength={100_000} onChange={change} />
        </div>
      </Canvas>
      {bar()}
    </Pane>
  ),
  pad: () => (
    <Pane label="Notiz">
      <Canvas label="Notiz" height="fill">
        <div class="k2b-ui" data-port="" style={{ "overflow-y": "auto", padding: "16px" }}>
          <TextEditor label="Text" initialValue={long.split("\n").join("\n\n")} maxLength={100_000} onChange={change} />
        </div>
      </Canvas>
      {bar()}
    </Pane>
  ),
};

const root = document.getElementById("root");
if (!root) throw new Error("unsaved room: #root is missing");
render(
  () => (
    <LocaleProvider locale="de">
      <Workspace
        detail={page === "detail" ? true : undefined}
        touch={page === "touch"}
        primary={page === "fab" || page === "touch" ? { label: "Ort hinzufügen", icon: "plus" } : undefined}
      >
        <Show when={page} keyed>
          {(name) => pages[name]()}
        </Show>
      </Workspace>
    </LocaleProvider>
  ),
  root,
);
window.__k2Mounted = true;
