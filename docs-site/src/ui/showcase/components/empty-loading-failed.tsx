import { Empty, type EmptyProps, Failed, type FailedProps, Illustration, List, Loading, type LoadingProps, Row } from "@k2b/ui/v2";
import { createSignal, For, Show } from "solid-js";
import { showcase } from "../showcase";

const people = [
  { name: "Lea Brandt", role: "Project lead", joined: "3 Dec" },
  { name: "Tom Adler", role: "Workshop", joined: "7 Dec" },
  { name: "Nora Lind", role: "Accounts", joined: "15 Dec" },
];

export default showcase((_: EmptyProps | LoadingProps | FailedProps) => null, {
  lead: "What stands in the place of the rows while there are none: nothing yet, still loading, or not loaded.",
  start: { state: "empty", action: true, illustration: false, lines: "2", avatar: true },
  options: [
    { name: "state", values: { empty: "Empty", loading: "Loading", failed: "Failed" } },
    { name: "illustration", label: "Picture (Empty, Failed)" },
    { name: "action", label: "Way out (Empty)" },
    { name: "lines", label: "Lines (Loading)", values: { "1": "One", "2": "Two" } },
    { name: "avatar", label: "Avatars (Loading)" },
  ],
  variants: {
    Empty: {},
    "Empty page": { illustration: true },
    "No action": { action: false },
    Loading: { state: "loading" },
    "Loading one line": { state: "loading", lines: "1", avatar: false },
    Failed: { state: "failed" },
    "Failed page": { state: "failed", illustration: true },
  },
  place: "pane",
  height: 340,
  example: (p) => {
    const [ready, setReady] = createSignal(false);
    const rows = () => (
      <List label="Members">
        <For each={people}>
          {(person) => <Row avatar={{ name: person.name }} lines={[person.name, person.role]} time={person.joined} />}
        </For>
      </List>
    );
    return p.state === "loading" ? (
      <Loading rows={4} lines={p.lines === "1" ? 1 : 2} lead={p.avatar ? "avatar" : undefined} time />
    ) : p.state === "failed" ? (
      <Show when={!ready()} fallback={rows()}>
        <Failed
          text="The members could not be loaded."
          illustration={p.illustration ? <Illustration name="error" /> : undefined}
          title={p.illustration ? "Something went wrong" : undefined}
          onRetry={() => setReady(true)}
        />
      </Show>
    ) : (
      <Show when={!ready()} fallback={rows()}>
        {p.illustration ? (
          <Empty
            illustration={<Illustration name="inbox" />}
            title="No members yet"
            text="Invite the people who work on this project."
            action={p.action ? { label: "Invite people", icon: "user-plus", onClick: () => setReady(true) } : undefined}
          />
        ) : (
          <Empty
            illustration={<Illustration name="welcome" />}
            text="This project has no members yet."
            action={p.action ? { label: "Invite people", icon: "user-plus", onClick: () => setReady(true) } : undefined}
          />
        )}
      </Show>
    );
  },
});
