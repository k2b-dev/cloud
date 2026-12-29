import { createSignal, For, Show } from "solid-js";
import { announce, Bar, Button, Dialog, Field, Input, Pane, Seam, Section, Select, Text, Workspace } from "../src/v2";

// The v2 dialog in the place the mockup puts it: it asks before something is discarded, opened from a button in the
// head that stays on the phone. `<html data-long>` gives the dialog more content than fits, so it scrolls.
// `<html data-to-end>` adds a button whose press scrolls the dialog's host, as a scroll into view does.
// `__k2Shorten()` takes that content away again, so the open dialog gets shorter; `__k2Lengthen()` brings it. `<html data-two>` puts a second Workspace beside it; `__k2Drop(1 | 2)` takes one away, `__k2Ask()` asks
// `Dialog.confirm` from outside both and writes the answer to `<body data-answer>`. `<html data-opened>` has the dialog
// "Neuer Zugang" open from the start, as a page whose address names the dialog ("…/keys/new").

declare global {
  interface Window {
    __k2Drop?: (which: 1 | 2) => void;
    __k2Ask?: () => void;
    /** Asks with a signal, which `__k2Abort` aborts. */
    __k2AskWithSignal?: () => void;
    __k2Abort?: () => void;
    __k2Shorten?: () => void;
    /** Announces news to assistive technology, politely or at once. */
    __k2Announce?: (text: string, assertive?: boolean) => void;
    __k2Lengthen?: () => void;
  }
}

export function Demo() {
  const [first, setFirst] = createSignal(true);
  const [second, setSecond] = createSignal(document.documentElement.dataset.two !== undefined);
  window.__k2Drop = (which) => (which === 1 ? setFirst : setSecond)(false);
  window.__k2Announce = (text, assertive) => announce(text, { assertive });
  const ask = (signal?: AbortSignal) =>
    void Dialog.confirm({ title: "Weiter?", confirm: "Ja", signal }).then((answer) => {
      document.body.dataset.answer = String(answer);
    });
  window.__k2Ask = () => ask();
  window.__k2AskWithSignal = () => {
    const controller = new AbortController();
    window.__k2Abort = () => controller.abort();
    ask(controller.signal);
  };
  return (
    <>
      <Show when={first()}>
        <Order />
      </Show>
      <Show when={second()}>
        <Workspace>
          <Pane label="Zweite Fläche">
            <Text>Ein zweiter Arbeitsbereich auf derselben Seite.</Text>
          </Pane>
        </Workspace>
      </Show>
    </>
  );
}

function Order() {
  const [open, setOpen] = createSignal(false);
  const [preview, setPreview] = createSignal(340);
  const [secret, setSecret] = createSignal(document.documentElement.dataset.opened !== undefined);
  const [made, setMade] = createSignal(false);
  const [kind, setKind] = createSignal("Neubau");
  const [answer, setAnswer] = createSignal("keine");
  const remove = async () =>
    setAnswer(
      (await Dialog.confirm({
        title: document.documentElement.dataset.name ? `„${document.documentElement.dataset.name}“ löschen?` : "Auftrag löschen?",
        description: "Der Auftrag und seine Positionen werden gelöscht.",
        confirm: "Löschen",
        danger: true,
      }))
        ? "ja"
        : "nein",
    );
  const [long, setLong] = createSignal(document.documentElement.dataset.long !== undefined);
  window.__k2Shorten = () => setLong(false);
  window.__k2Lengthen = () => setLong(true);
  return (
    <Workspace
      head={
        <Bar
          start={
            <Text type="row" weight="strong">
              Neuer Auftrag
            </Text>
          }
          end={
            <Button keep onClick={() => setOpen(true)}>
              Abbrechen
            </Button>
          }
        />
      }
    >
      <Pane label="Neuer Auftrag">
        <Section title="Auftrag">
          <Field name="kind" label="Art">
            <Select options={["Neubau", "Reparatur", "Montage"]} value={kind()} onChange={setKind} />
          </Field>
          <Field name="material" label="Material" required>
            <Select options={["Eiche", "Buche", "Kiefer"]} placeholder="Wählen" />
          </Field>
          <Field name="customer" label="Kunde">
            <Input value="Familie Oswald" />
          </Field>
          <Field name="payer" label="Zahler">
            <Select options={["Familie Oswald", "Stadtwerke Auental"]} value="Familie Oswald" />
          </Field>
          <Text>Antwort: {answer()}</Text>
          <Bar
            end={
              <>
                <Button onClick={() => setSecret(true)}>Zugang anlegen</Button>
                <Button onClick={remove}>Löschen</Button>
              </>
            }
          />
        </Section>
      </Pane>
      <Dialog
        title="Auftrag verwerfen?"
        // `<html data-wide>`: the wide dialog of a list or a table (720 px)
        wide={document.documentElement.dataset.wide !== undefined}
        // `<html data-stage>`: a whole task in columns (choosing files), with a status line in its foot
        stage={document.documentElement.dataset.stage !== undefined}
        {...(document.documentElement.dataset.stage !== undefined && { status: "3 Dateien · 1,5 von 25 MB" })}
        open={open()}
        onOpenChange={setOpen}
        foot={
          <>
            <Button onClick={() => setOpen(false)}>Weiter bearbeiten</Button>
            <Button variant="primary" onClick={() => setOpen(false)}>
              Verwerfen
            </Button>
          </>
        }
      >
        {document.documentElement.dataset.stage !== undefined ? (
          // the columns a stage's content lays out itself; the middle one holds more than fits and scrolls on its own
          // the preview's width is the column after its seam (`Seam after`)
          <div
            data-stage-columns=""
            style={{
              display: "grid",
              "grid-template-columns": `208px minmax(0, 1fr) 1px ${preview()}px`,
              "grid-template-rows": "minmax(0, 1fr)",
              "min-height": "0",
            }}
          >
            <nav aria-label="Orte">Dateien</nav>
            <div data-stage-folder="" style={{ overflow: "auto", "min-height": "0" }}>
              <For each={Array.from({ length: 60 }, (_, index) => index + 1)}>
                {(line) => <div style={{ height: "40px" }}>Rechnung {line}.pdf</div>}
              </For>
            </div>
            <Seam label="Breite der Vorschau" after value={preview()} onChange={setPreview} min={280} reset={340} max={() => 560} />
            <aside aria-label="Vorschau">Rechnung 1.pdf</aside>
          </div>
        ) : (
          <Text>Die Angaben gehen verloren. Ein verworfener Auftrag lässt sich nicht wiederherstellen.</Text>
        )}
        {/* `<html data-to-end>`: a button whose press scrolls the dialog's host, as a calendar's step that scrolls its day
            into view does where the host does not snap back at once (iOS, #4167); the browsers of the tests snap a
            script's `scrollIntoView` back themselves, so the press scrolls the host as that scroll would */}
        {document.documentElement.dataset.toEnd !== undefined ? (
          <Button onClick={(event) => event.currentTarget.closest(".k2-dialog")?.parentElement?.scrollBy({ top: -240 })}>
            Zur ersten Zeile
          </Button>
        ) : null}
        <For each={long() ? Array.from({ length: 24 }, (_, index) => index + 1) : []}>
          {(line) => <Text>Position {line}: Korpus, Front und Beschläge.</Text>}
        </For>
      </Dialog>
      {/* a secret shown once: a stray press outside must not lose it; title and foot change once it is made */}
      {/* `<html data-buttons-only>`: Escape does not close it either */}
      {/* `<html data-name>`: its title and the question of "Löschen" name a thing, whose name can be long */}
      {/* `<html data-sign>`: the dialog is about one thing and carries its sign and one line of facts in its head */}
      <Dialog
        title={
          made()
            ? "Zugang erstellt"
            : document.documentElement.dataset.name
              ? `${document.documentElement.dataset.name} ist bereit`
              : document.documentElement.dataset.sign === "long"
                ? "Neuer Zugang für das Dienstkonto Code von Werkstatt Lindenstraße Nord und Ersatzteillager"
                : "Neuer Zugang"
        }
        mark={document.documentElement.dataset.sign !== undefined ? { icon: "key", color: "#c2410c" } : undefined}
        meta={document.documentElement.dataset.sign !== undefined ? "Werkstatt · Dienstkonto Code von Werkstatt" : undefined}
        open={secret()}
        onOpenChange={(next) => {
          setSecret(next);
          if (!next) setMade(false);
        }}
        dismissible={document.documentElement.dataset.buttonsOnly !== undefined ? "buttons" : false}
        foot={
          <Show
            when={made()}
            fallback={
              <Button variant="primary" onClick={() => setMade(true)}>
                Anlegen
              </Button>
            }
          >
            <Button
              variant="primary"
              onClick={() => {
                setSecret(false);
                setMade(false);
              }}
            >
              Fertig
            </Button>
          </Show>
        }
      >
        <Text>Der Schlüssel wird nur jetzt gezeigt.</Text>
        <Field name="key" label="Schlüssel">
          <Input value="k2b_live_7Q4mX9" />
        </Field>
      </Dialog>
    </Workspace>
  );
}
