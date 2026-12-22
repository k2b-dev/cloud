import { createSignal, For } from "solid-js";
import {
  Band,
  Bar,
  Button,
  Check,
  Chip,
  Choice,
  CodeInput,
  ColorInput,
  DateInput,
  DateTimeInput,
  Disclosure,
  Field,
  Group,
  ImageInput,
  Input,
  Lookup,
  Pane,
  Section,
  Select,
  Slider,
  TagsInput,
  Text,
  TimeInput,
  Workspace,
} from "../src/v2";

// The form controls of v2 beyond text, as a settings page uses them: a field with a reset deed, a select that is
// locked and one with a dimmed option, tags, an image, a code, a disclosure and a folded group. Each deed lands in
// `window.__deeds`, so a test reads what ran.

declare global {
  interface Window {
    __deeds?: string[];
    /** While set, reading a picked image or saving a tag waits for this promise. */
    __k2Gate?: Promise<void>;
  }
}

const did = (deed: string) => {
  window.__deeds = [...(window.__deeds ?? []), deed];
};

export function Demo() {
  const [session, setSession] = createSignal("7 Tage");
  const [tags, setTags] = createSignal(["werkstatt.example"]);
  const [labels, setLabels] = createSignal(["Archiv"]);
  const [savingLabels, setSavingLabels] = createSignal(false);
  const [labelError, setLabelError] = createSignal<string>();
  const [image, setImage] = createSignal<string | null>(null);
  const [dim, setDim] = createSignal(30);
  const [accent, setAccent] = createSignal("#b45309");
  const [banner, setBanner] = createSignal<string | null>(null);
  const [zoom, setZoom] = createSignal(30);
  const [original, setOriginal] = createSignal(20);
  const [locked, setLocked] = createSignal(false);
  const [notify, setNotify] = createSignal<string[]>(["mail"]);
  const [people, setPeople] = createSignal(["Anna Berg", "Jonas Wolf"]);
  return (
    <Workspace>
      <Pane label="Einstellungen">
        <Section title="Auswahl">
          <Check label="Karte auswählen" labelHidden />
          <Check label="Benachrichtigen" />
          {/* the page holds the state and asks first: a press changes nothing until it agrees */}
          <Check switch label="Erst fragen" checked={false} onChange={(next) => did(`asked ${next}`)} />
          <Check label="Einige gewählt" checked="mixed" onChange={(next) => did(`mixed asked ${next}`)} />
        </Section>
        <Band>
          <Field name="name" label="Name">
            <Input placeholder="Name der Verbindung" />
          </Field>
          <Field name="description" label="Beschreibung">
            <Input multiline rows={3} />
          </Field>
          <Field name="date" label="Datum">
            <DateInput value="2026-12-15" />
          </Field>
          <Field name="time" label="Uhrzeit">
            <TimeInput value="09:30" />
          </Field>
          <Field name="moment" label="Zeitpunkt">
            <DateTimeInput value="2026-12-15T09:30" />
          </Field>
          <Field name="person" label="Person">
            <Lookup label="Person" value={[]} onChange={() => {}} load={async () => ({ items: [] })} />
          </Field>
          <Field
            name="session"
            label="Sitzungsdauer"
            action={{
              label: "Auf Standard zurücksetzen",
              icon: "restore",
              onClick: () => {
                setSession("24 Stunden");
                did("reset");
              },
            }}
          >
            <Select options={["8 Stunden", "24 Stunden", "7 Tage"]} value={session()} onChange={setSession} />
          </Field>
          <Field
            name="password"
            label="Passwort"
            error="Benutzername oder Passwort stimmt nicht."
            action={{ label: "Passwort vergessen?", href: "#forgot" }}
          >
            <Input type="password" value="geheimnis12" onInput={() => did("password")} />
          </Field>
          <Field name="method" label="Verfahren" hint="Legt der Betreiber fest.">
            <Select options={["Passwort", "Passkey"]} value="Passwort" disabled onChange={() => did("method")} />
          </Field>
          <Field name="plan" label="Tarif">
            <Select
              options={[
                { value: "free", label: "Frei" },
                { value: "team", label: "Team", disabled: true },
                { value: "pro", label: "Pro" },
              ]}
              value="free"
              onChange={(value) => did(`plan:${value}`)}
            />
          </Field>
          <Field name="sender" label="Absender">
            <Select
              options={[
                "Annabelle Wohlgemuth-Lindqvist <annabelle.wohlgemuth-lindqvist@tischlerei-wohlgemuth-lindqvist.example>",
                "Büro <buero@tischlerei-wohlgemuth-lindqvist.example>",
              ]}
              value="Annabelle Wohlgemuth-Lindqvist <annabelle.wohlgemuth-lindqvist@tischlerei-wohlgemuth-lindqvist.example>"
              onChange={(value) => did(`sender:${value}`)}
            />
          </Field>
          <Field name="domains" label="Erlaubte Domains">
            <TagsInput
              value={tags()}
              onChange={(values) => {
                setTags(values);
                did(`tags:${values.join(",")}`);
              }}
              placeholder="z. B. firma.example"
            />
          </Field>
          <Field name="labels" label="Schlagwörter" error={labelError()}>
            <TagsInput
              value={labels()}
              suggestions={["Frühling", "Jahresende"]}
              disabled={savingLabels()}
              onDone={() => did("labels:done")}
              onChange={async (values) => {
                did(`labels:${values.join(",")}`);
                setLabelError(undefined);
                if (window.__k2Gate) {
                  setSavingLabels(true);
                  try {
                    await window.__k2Gate;
                  } catch {
                    setLabelError("Schlagwort nicht gespeichert.");
                    return;
                  } finally {
                    setSavingLabels(false);
                  }
                }
                setLabels(values.map((value) => value.replace(/\s+/gu, " ").normalize("NFC")));
              }}
            />
          </Field>
          <Field name="logo" label="Logo">
            <ImageInput
              value={image()}
              transform={async (file) => `data:text/plain,${encodeURIComponent(await file.text())}`}
              onChange={(value) => {
                setImage(value);
                did(`image:${value === null ? "none" : "set"}`);
              }}
            />
          </Field>
          <Field name="radius" label="Ecken">
            <Slider value={12} min={0} max={40} unit="px" />
          </Field>
          <Field name="dim" label="Abdunkeln">
            <Slider value={dim()} onChange={setDim} onCommit={(value) => did(`dim:${value}`)} min={0} max={100} step={10} />
          </Field>
          <Field name="accent" label="Akzentfarbe">
            <ColorInput
              value={accent()}
              onChange={setAccent}
              onCommit={(value) => did(`accent:${value}`)}
              swatches={["#0f766e", "#1d4ed8"]}
            />
          </Field>
          <Field name="code" label="Code vom anderen Gerät">
            <CodeInput onComplete={(code) => did(`code:${code}`)} />
          </Field>
        </Band>
        <Bar start={<Input type="search" label="Verbindungen suchen" />} end={<Button>Suchen</Button>} />
        {/* a form that sends what it holds: uncontrolled tags, a locked list, a required image, a slider and a colour */}
        {/* several to choose, at least one (outside the form below, whose other checks it would hold up) */}
        <Band>
          {/* several to choose, at least one */}
          <Field name="crew" label="Mannschaft" required>
            <Choice name="crew" multiple options={["Anna Berg", "Jonas Wolf"]} />
          </Field>
        </Band>
        {/* an address in a right-to-left page */}
        <div dir="rtl">
          <Band>
            <Field name="rtl-sender" label="المرسل">
              <Select
                options={["Anna Berg <anna.berg@werkstatt-lindqvist.example>"]}
                value="Anna Berg <anna.berg@werkstatt-lindqvist.example>"
                onChange={() => undefined}
              />
            </Field>
          </Band>
        </div>
        {/* people as chips with their remove button */}
        <Band>
          <Text type="body">
            <For each={people()}>
              {(name) => (
                <Chip
                  tag
                  remove={{
                    name,
                    onClick: () => {
                      setPeople((list) => list.filter((each) => each !== name));
                      did(`unassign:${name}`);
                    },
                  }}
                >
                  {name}
                </Chip>
              )}
            </For>
          </Text>
        </Band>
        <form id="sent" onSubmit={(event) => event.preventDefault()}>
          <Band>
            {/* people to choose, each with their face: one who is responsible, several who take part */}
            <Field name="owner" label="Zuständig">
              <Choice
                name="owner"
                value="anna"
                options={[
                  { value: "anna", label: "Anna Berg", person: { name: "Anna Berg", color: "#0f766e" } },
                  { value: "jonas", label: "Jonas Wolf", person: { name: "Jonas Wolf", color: "#7c3aed" } },
                  { value: "mia", label: "Mia Lindqvist-Oswald", person: { name: "Mia Lindqvist-Oswald" } },
                ]}
              />
            </Field>
            {/* held by the page: a form's reset must not show other boxes than the page holds */}
            <Field name="notify" label="Benachrichtigen">
              <Choice
                name="notify"
                multiple
                value={notify()}
                onChange={setNotify}
                options={[
                  { value: "mail", label: "Per Mail" },
                  { value: "push", label: "Auf dem Telefon" },
                ]}
              />
            </Field>
            <Field name="team" label="Beteiligt">
              <Choice
                name="team"
                multiple
                value={["jonas"]}
                options={[
                  { value: "anna", label: "Anna Berg", person: { name: "Anna Berg", color: "#0f766e" } },
                  { value: "jonas", label: "Jonas Wolf", person: { name: "Jonas Wolf", color: "#7c3aed" } },
                  { value: "mia", label: "Mia Lindqvist-Oswald", person: { name: "Mia Lindqvist-Oswald" } },
                ]}
              />
            </Field>
            <Field name="hosts" label="Server">
              <TagsInput value={["mx1.example"]} max={2} />
            </Field>
            {/* addresses as chips: typed, pasted several at once, "Name <address>" too */}
            <Field name="to" label="An">
              <TagsInput type="email" value={["anna.berg@werkstatt.example"]} />
            </Field>
            <Field name="cc" label="Kopie">
              <TagsInput type="email" max={3} onDone={() => did("cc:done")} />
            </Field>
            {/* addresses with suggestions to pick from while typing */}
            <Field name="bcc" label="Weitere Empfänger">
              <TagsInput type="email" suggestions={["lea@werkstatt.example", "tom@werkstatt.example"]} />
            </Field>
            <Field name="locked" label="Gesperrte Server">
              <TagsInput value={["mx9.example"]} disabled onDone={() => did("locked:done")} />
            </Field>
            <Field name="banner" label="Banner" required>
              <ImageInput
                value={banner()}
                onChange={setBanner}
                transform={async (file) => {
                  await window.__k2Gate;
                  return `data:text/plain,${encodeURIComponent(await file.text())}`;
                }}
              />
            </Field>
            <Field name="level" label="Stufe" hint="Wie stark abgedunkelt wird.">
              <Slider value={30} step={10} resetValue={0} onCommit={(value) => did(`level:${value}`)} />
            </Field>
            <Field name="zoom" label="Zoom">
              <Slider
                value={zoom()}
                onChange={(value) => {
                  setZoom(value);
                  did(`zoom:${value}`);
                }}
                onCommit={(value) => did(`saved:${value}`)}
                step={10}
                resetValue={original()}
                disabled={locked()}
              />
            </Field>
            <Field name="tone" label="Ton">
              <ColorInput value="#000000" />
            </Field>
          </Band>
        </form>
        <Section title="Fragen">
          <Button
            onClick={() => {
              setOriginal(80);
              setZoom(60);
            }}
          >
            Foto wechseln
          </Button>
          <Button onClick={() => setLocked(!locked())}>Zoom sperren</Button>
          <Disclosure title="Was passiert mit laufenden Sitzungen?">
            <Text type="body">Sie gelten bis zu ihrem Ende weiter.</Text>
          </Disclosure>
        </Section>
        <Section title="Lieferungen">
          <Group title="Lieferung 4711" folded>
            <Text type="body">Drei Pakete, zugestellt am 12. Nov.</Text>
          </Group>
        </Section>
      </Pane>
    </Workspace>
  );
}
