import { For, render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Bar, Check, createDraft, Field, Input, Pane, Section, Select, Text, UnsavedBar, Workspace } from "../src/v2";

// A settings form as Gustav's settings have it, long enough that its column scrolls: the values in a draft, and the
// floating bar of its unsaved changes last in the pane. `__saveFails` makes the next saves fail, `__saveStepsBack` makes
// them step back (a preview closed), `__saveMs` makes them take longer; `__saves` keeps what was sent.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __saveFails?: boolean;
    /** What a failed save says, a lost connection unless set. */
    __saveReason?: string;
    /** How long a save takes, 50 ms unless set. */
    __saveMs?: number;
    __saveStepsBack?: boolean;
    __saves?: unknown[];
    /** The boxes of the bar's buttons, one entry per frame, as a test records them. */
    __unsavedFrames?: { left: number; top: number; right: number; bottom: number }[][];
  }
}

const more = Array.from({ length: 10 }, (_, index) => `Hinweis ${index + 1}`);
const stored = {
  name: "Mira Solberg",
  tone: "Kurz und sachlich",
  remember: true,
  ...Object.fromEntries(more.map((label) => [label, ""])),
} as Record<string, string | boolean>;

const root = document.getElementById("root");
if (!root) throw new Error("unsaved bar: #root is missing");
window.__saves = [];
render(() => {
  const draft = createDraft(stored);
  const text = (key: string) => String(draft.value()[key] ?? "");
  return (
    <LocaleProvider locale="de">
      <Workspace head={<Bar start={<Text type="body">Gustav-Einstellungen</Text>} />}>
        <Pane label="Gustav-Einstellungen">
          <Section title="Über dich">
            <Field name="name" label="Name">
              <Input value={text("name")} onInput={(value) => draft.set("name", value)} />
            </Field>
            <Field name="tone" label="Ton">
              <Select
                options={["Kurz und sachlich", "Ausführlich", "Locker"]}
                value={text("tone")}
                onChange={(value) => draft.set("tone", value)}
              />
            </Field>
            <Field name="remember" label="Erinnerungen">
              <Check
                label="Gustav merkt sich, was du ihm sagst"
                checked={draft.value().remember === true}
                onChange={(checked) => draft.set("remember", checked)}
              />
            </Field>
          </Section>
          <Section title="Anweisungen">
            <For each={more}>
              {(label) => (
                <Field name={label} label={label}>
                  <Input value={text(label)} onInput={(value) => draft.set(label, value)} />
                </Field>
              )}
            </For>
          </Section>
          <UnsavedBar
            draft={draft}
            onSave={async (value) => {
              await new Promise((done) => setTimeout(done, window.__saveMs ?? 50));
              if (window.__saveFails) throw new Error(window.__saveReason ?? "Verbindung unterbrochen.");
              if (window.__saveStepsBack) return false;
              window.__saves?.push(value);
            }}
          />
        </Pane>
      </Workspace>
    </LocaleProvider>
  );
}, root);
window.__k2Mounted = true;
