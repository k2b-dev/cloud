import { api } from "@k2b/cloud/browser";
import { navigateTo } from "@k2b/ssr/nav";
import { mutation } from "@k2b/stdlib/solid";
import { Button, Empty, Field, Illustration, Input, List, Nav, Pane, Row, Section, Workspace } from "@k2b/ui/v2";
import { createSignal, For, Show } from "solid-js";
import type { Api } from "./api";

const client = api.create<Api>({ baseUrl: "/api/notice-boards" });

export default function BoardsScreen(props: { boards: { id: string; title: string }[] }) {
  const [title, setTitle] = createSignal("");
  const create = mutation.create({
    mutation: async (_: void) => {
      const response = await client.boards.$post({ json: { title: title() } });
      if (!response.ok) throw new Error("The board was not created. Try again.");
      navigateTo(`/app/notice-boards/${(await response.json()).id}`);
    },
  });
  return (
    <Workspace sidebar={<Nav title="Notice boards" icon="pinned" groups={[]} />}>
      <Pane label="Notice boards">
        <Section title="New board">
          <Field label="Title">
            <Input value={title()} maxLength={120} onInput={setTitle} />
          </Field>
          <Button
            variant="primary"
            disabled={title().trim() === ""}
            mutation={create}
            failed={(error) => error.message}
            action={() => void create.mutate()}
          >
            Create board
          </Button>
        </Section>
        <Section title="Your boards">
          <Show
            when={props.boards.length > 0}
            fallback={
              <Empty
                illustration={<Illustration name="welcome" />}
                text="Boards that you create or that others share with you stand here."
              />
            }
          >
            <List label="Your boards">
              <For each={props.boards}>
                {(board) => <Row icon="pinned" lines={[board.title]} href={`/app/notice-boards/${board.id}`} />}
              </For>
            </List>
          </Show>
        </Section>
      </Pane>
    </Workspace>
  );
}
