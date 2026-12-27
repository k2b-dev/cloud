import { createSignal, For, type JSX, Show } from "solid-js";
import { render } from "solid-js/web";
import { Choice, Inline, Mark, Picture, TileButton } from "../src/v2";

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const people = ["Lea Brandt", "Jonas Roth", "Mira Solberg"].map((name) => ({ name }));
const own = "var(--k2-app)";

type Card = { value: string; label: string; meta: string; picture?: JSX.Element; mark?: { icon: string } };
type Scene = { app: string; cards: () => Card[] };

const days = (state: (at: number) => "this" | "included" | undefined, texts = ["3", "10", "17", "24"], tone?: "bad") => (
  <Picture.Row>
    <For each={texts}>{(text, at) => <Picture.Day text={text} state={state(at())} tone={tone} />}</For>
  </Picture.Row>
);
const outside = (seal: JSX.Element) => (
  <>
    <Picture.House>
      <Picture.Sheet />
    </Picture.House>
    <Picture.Arrow from="left" />
    <Picture.Sign icon="server-2" corner={seal} />
  </>
);

/** Every picture that a dialog of Cloud shows, each drawn from the shared shapes alone. */
const scenes: Record<string, Scene> = {
  source: {
    app: "#1e40af",
    cards: () => [
      {
        value: "send",
        label: "Your system sends",
        meta: "A program reports as soon as there is something.",
        picture: (
          <>
            <Picture.Sign icon="server-2" />
            <Picture.Arrow from="left">
              <Picture.Value />
            </Picture.Arrow>
            <Picture.Sign icon="activity-heartbeat" color={own} />
          </>
        ),
      },
      {
        value: "fetch",
        label: "Pulse fetches",
        meta: "Pulse asks an address at regular intervals.",
        picture: (
          <>
            <Picture.Sign icon="server-2" corner={<Picture.Value />} />
            <Picture.Arrow from="right" />
            <Picture.Sign icon="activity-heartbeat" color={own} corner={<Picture.Seal icon="clock" />} />
          </>
        ),
      },
    ],
  },
  chat: {
    app: "#7c3aed",
    cards: () => [
      {
        value: "chat",
        label: "Chat",
        meta: "Only its members see it.",
        picture: (
          <>
            <Picture.Bubble>
              <Picture.Faces people={people} />
            </Picture.Bubble>
            <Picture.Gap />
            <Picture.Faces />
          </>
        ),
      },
      {
        value: "channel",
        label: "Channel",
        meta: "Others find it and read everything, also older messages.",
        picture: (
          <>
            <Picture.Bubble>
              <Mark icon="speakerphone" color={own} />
              <Picture.Lines />
            </Picture.Bubble>
            <Picture.Gap dotted />
            <Picture.Faces people={people.slice(0, 2)} />
          </>
        ),
      },
    ],
  },
  share: {
    app: "#1d4ed8",
    cards: () => [
      {
        value: "download",
        label: "Download",
        meta: "Others see the folder and get its files.",
        picture: (
          <>
            <Picture.Sign icon="folder" color={own} />
            <Picture.Arrow from="left">
              <Picture.Sheet />
            </Picture.Arrow>
            <Picture.Faces />
          </>
        ),
      },
      {
        value: "upload",
        label: "Upload",
        meta: "Others put files in, but do not see what is there.",
        picture: (
          <>
            <Picture.Sign icon="folder" color={own} />
            <Picture.Arrow from="right">
              <Picture.Sheet />
            </Picture.Arrow>
            <Picture.Faces />
          </>
        ),
      },
    ],
  },
  replace: {
    app: "#1d4ed8",
    cards: () => [
      {
        value: "new",
        label: "Only the new one",
        meta: "The two that exist stay as they are.",
        picture: (
          <Picture.Row>
            <Picture.File />
            <Picture.File />
            <Picture.File state="new" />
          </Picture.Row>
        ),
      },
      {
        value: "all",
        label: "All three",
        meta: "The two that exist are replaced.",
        picture: (
          <Picture.Row>
            <Picture.File state="replaced" />
            <Picture.File state="replaced" />
            <Picture.File state="new" />
          </Picture.Row>
        ),
      },
    ],
  },
  space: {
    app: "#4d7c0f",
    cards: () => [
      { value: "empty", label: "Empty", meta: "A list with “Open” and “Done”.", picture: <Picture.View kind="list" /> },
      { value: "tasks", label: "Tasks", meta: "A board: open, in progress, done.", picture: <Picture.View kind="board" /> },
      { value: "calendar", label: "Calendar", meta: "For dates: ideas, planned, done.", picture: <Picture.View kind="calendar" /> },
      { value: "project", label: "Project", meta: "A table with a backlog and a review.", picture: <Picture.View kind="table" /> },
    ],
  },
  key: {
    app: "#0284c7",
    cards: () => [
      {
        value: "all",
        label: "Everything you may do",
        meta: "It reads and changes in your name, in every app.",
        picture: (
          <>
            <Picture.Sign icon="key" />
            <Picture.Gap dotted />
            <Picture.Row>
              <Picture.Sign icon="mail" color="var(--k2-data-cyan)" />
              <Picture.Sign icon="folders" color="var(--k2-data-blue)" />
              <Picture.Sign icon="table" color="var(--k2-data-emerald)" />
            </Picture.Row>
          </>
        ),
      },
      {
        value: "models",
        label: "Only AI models",
        meta: "It asks the AI and sees none of your data.",
        picture: (
          <>
            <Picture.Sign icon="key" />
            <Picture.Gap dotted />
            <Picture.Sign icon="sparkles" color="var(--k2-ai)" />
          </>
        ),
      },
    ],
  },
  provider: {
    app: "#0284c7",
    cards: () => [
      {
        value: "private",
        label: "Private",
        meta: "Everything stays on your own servers.",
        picture: (
          <Picture.House>
            <Picture.Sign icon="server-2" />
          </Picture.House>
        ),
      },
      {
        value: "hosted",
        label: "Hosted",
        meta: "Goes outside. Apps with private data do not use it.",
        picture: outside(<Picture.Seal icon="shield-check" tone="ok" />),
      },
      {
        value: "open",
        label: "Without a promise",
        meta: "May train on what is sent. Only for code, never for people.",
        picture: outside(<Picture.Seal icon="shield-off" tone="warn" />),
      },
    ],
  },
  announcement: {
    app: "#0284c7",
    cards: () => [
      { value: "window", label: "Announcement", meta: "Opens once as a window.", picture: <Picture.Page shows="window" /> },
      { value: "banner", label: "Banner", meta: "Stays at the top until it is closed.", picture: <Picture.Page shows="banner" /> },
    ],
  },
  venue: {
    app: "#a16207",
    cards: () => [
      { value: "guests", label: "For guests", meta: "To read and scroll, on a phone or a computer.", picture: <Picture.Phone /> },
      { value: "monitor", label: "For a monitor", meta: "Fills the screen, is dark and does not scroll.", picture: <Picture.Monitor /> },
    ],
  },
  // cards of a Choice without a picture: with a sign, and without one
  plain: {
    app: "#2563eb",
    cards: () => [
      { value: "one", label: "With a sign", meta: "A sign before the words", mark: { icon: "folder" } },
      { value: "two", label: "Without a sign", meta: "Only words" },
    ],
  },
};

const series = [
  { label: "Only this event", description: "The others stay.", state: (at: number) => (at === 1 ? "this" : undefined) },
  {
    label: "This and following",
    description: "Earlier events stay.",
    state: (at: number) => (at === 1 ? "this" : at > 1 ? "included" : undefined),
  },
  { label: "All events", description: "Also the past ones.", state: (at: number) => (at === 1 ? "this" : "included") },
] satisfies { label: string; description: string; state: (at: number) => "this" | "included" | undefined }[];

const Demo = () => {
  const only = new URLSearchParams(location.search).get("scene");
  const [answers, setAnswers] = createSignal<string[]>([]);
  return (
    <form onSubmit={(event) => event.preventDefault()}>
      <For each={Object.entries(scenes).filter(([name]) => !only || only === name)}>
        {([name, scene]) => {
          const [value, setValue] = createSignal(scene.cards()[0]!.value);
          return (
            <section data-scene={name} style={{ "--k2-app": scene.app }}>
              <Choice name={name} label={name} cards options={scene.cards()} value={value()} onChange={setValue} />
            </section>
          );
        }}
      </For>
      <Show when={!only || only === "series"}>
        <section data-scene="series" style={{ "--k2-app": "#4d7c0f" }}>
          <Inline wrap>
            <For each={series}>
              {(item) => (
                <TileButton
                  label={item.label}
                  description={item.description}
                  picture={days(item.state)}
                  onClick={() => setAnswers([...answers(), item.label])}
                />
              )}
            </For>
          </Inline>
        </section>
        <section data-scene="states" style={{ "--k2-app": "#4d7c0f" }}>
          <Inline wrap>
            <TileButton
              label="Delete all"
              description="By month"
              picture={days(() => "included", ["Oct", "Nov", "Dec"], "bad")}
              pressed
              onClick={() => {}}
            />
            <TileButton
              label="Delete one"
              description="Not possible"
              disabled
              picture={days((at) => (at === 1 ? "this" : undefined), ["Oct", "Nov", "Dec"], "bad")}
              onClick={() => setAnswers([...answers(), "disabled"])}
            />
          </Inline>
        </section>
        <output>{answers().join(", ")}</output>
      </Show>
    </form>
  );
};

render(Demo, document.getElementById("root")!);
window.__k2Mounted = true;
