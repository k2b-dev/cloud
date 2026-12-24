import {
  Button,
  Dialog,
  Empty,
  Field,
  Illustration,
  Inline,
  Input,
  List,
  MediaSplit,
  Notice,
  Preview,
  Prose,
  Row,
  Section,
  Steps,
  TileButton,
  Tools,
} from "@k2b/ui/v2";
import { createSignal, For, Match, Show, Switch } from "solid-js";
import { checkpoint } from "./checkpoints";
import { Screen, workflow } from "./screen";

const stations = [
  ["Clear exit", "Is the escape route clear?", "The way from your workstation to the door must stay clear.", "door-exit"],
  ["Extinguisher", "Can you reach the fire extinguisher?", "Check that it hangs in its marked place.", "fire-extinguisher"],
  ["First aid", "Is the first aid kit complete?", "Check the contents against the list in the lid.", "first-aid-kit"],
  ["Wrap-up", "Are the windows closed?", "Check both windows before you leave the workshop.", "window"],
];

export function NoteDialog(props: { title: string; initial: string; cancel: () => void; save: (value: string) => void }) {
  const [draft, edit] = createSignal(props.initial);
  const [error, warn] = createSignal("");
  let input: HTMLInputElement | HTMLTextAreaElement | undefined;
  function submit() {
    const note = draft().trim();
    if (!note) {
      warn("Describe the issue briefly.");
      input?.focus();
      return;
    }
    props.save(note);
  }
  return (
    <Dialog
      open
      title={props.title}
      onOpenChange={props.cancel}
      foot={
        <Tools>
          <Button onClick={props.cancel}>Cancel</Button>
          <Button variant="primary" icon="check" onClick={submit}>
            Save
          </Button>
        </Tools>
      }
    >
      <Field label="What did you notice?" required error={error() || undefined}>
        <Input
          multiline
          ref={(el) => {
            input = el;
          }}
          value={draft()}
          placeholder="Describe it briefly"
          onInput={(text) => {
            edit(text);
            warn("");
          }}
        />
      </Field>
    </Dialog>
  );
}

export default function Inspection() {
  const [step, go] = createSignal(0);
  const [reports, record] = createSignal<string[]>([]);
  const [editing, edit] = createSignal(false);
  const [completed, finish] = createSignal(false);
  const [log, read] = createSignal(false);
  const [reviewing, recheck] = createSignal(false);
  const review = () => step() === stations.length;
  const issues = () => reports().filter(Boolean).length;
  function save(note: string) {
    if (completed()) return;
    record((previous) => {
      const next = previous.slice();
      next[step()] = note;
      return next;
    });
    edit(false);
    go(reviewing() ? stations.length : step() + 1);
    recheck(false);
  }
  function previous() {
    if (completed()) read(false);
    else if (reviewing()) {
      recheck(false);
      go(stations.length);
    } else go((i) => Math.max(0, i - 1));
  }
  function reset() {
    record([]);
    go(0);
    read(false);
    finish(false);
    recheck(false);
  }
  return (
    <Screen
      title={workflow ? "Inspection round" : "Steps"}
      icon="clipboard-check"
      back={completed() ? (!log() ? undefined : previous) : step() > 0 || reviewing() ? previous : undefined}
      primary={
        completed()
          ? { label: log() ? "Close log" : "View log", icon: "list-check", onClick: () => read(!log()) }
          : review()
            ? { label: "Finish", icon: "check", onClick: () => finish(true) }
            : undefined
      }
    >
      <Show when={!completed()}>
        <Section title={review() ? "Review your round" : "Checkpoint " + (step() + 1) + " of " + stations.length}>
          <Steps
            label="Checkpoints"
            items={stations.map(([label], i) => ({ label, state: i === step() ? "now" : reports()[i] !== undefined ? "done" : "next" }))}
          />
        </Section>
      </Show>
      <Switch>
        <Match when={completed() && !log()}>
          <Empty
            fill
            illustration={<Illustration name="done" />}
            title="Inspection round complete."
            text={reports().length + " checkpoints in the log."}
            action={{ label: "New round", icon: "refresh", onClick: reset }}
          />
        </Match>
        <Match when={review()}>
          <Notice tone={issues() ? "warn" : "neutral"}>
            {!issues() ? "All checkpoints are fine." : issues() === 1 ? "One issue was recorded." : issues() + " issues were recorded."}
          </Notice>
          <List label="Log">
            <For each={stations}>
              {([label], i) => (
                <Row
                  icon={reports()[i()] ? "alert-triangle" : "check"}
                  lines={[label, reports()[i()] || "All good"]}
                  onOpen={
                    completed()
                      ? undefined
                      : () => {
                          recheck(true);
                          go(i());
                        }
                  }
                />
              )}
            </For>
          </List>
        </Match>
        <Match when={stations[step()]} keyed>
          {([name, question, desc, icon]) => (
            <>
              <MediaSplit media={<Preview label={name} icon={icon} image={checkpoint(step())} />}>
                <Prose>
                  <h2>{question}</h2>
                  <p>{desc}</p>
                  <Show when={reports()[step()] !== undefined}>
                    <p>Recorded · {reports()[step()] || "All good"}</p>
                  </Show>
                </Prose>
                <Inline wrap>
                  <TileButton
                    label="All good"
                    description={reviewing() ? "Return to review" : "Go to the next checkpoint"}
                    icon="check"
                    onClick={() => save("")}
                  />
                  <TileButton label="Report an issue" description="Leave a short note" icon="alert-triangle" onClick={() => edit(true)} />
                </Inline>
              </MediaSplit>
              <Show when={editing()}>
                <NoteDialog title={"Report an issue · " + name} initial={reports()[step()] ?? ""} save={save} cancel={() => edit(false)} />
              </Show>
            </>
          )}
        </Match>
      </Switch>
    </Screen>
  );
}
