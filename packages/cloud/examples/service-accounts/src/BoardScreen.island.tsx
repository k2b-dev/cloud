import { ServiceAccounts } from "@k2b/cloud/access/v2";
import { api } from "@k2b/cloud/browser";
import { navigateTo } from "@k2b/ssr/nav";
import { mutation } from "@k2b/stdlib/solid";
import { Bar, Button, confirm, Field, Input, Nav, Pane, Section, Text, Workspace } from "@k2b/ui/v2";
import { createSignal, Show } from "solid-js";
import type { Api } from "./api";
import type { readBoard } from "./boards";

type BoardWithLevel = Extract<Awaited<ReturnType<typeof readBoard>>, { ok: true }>["data"];

const client = api.create<Api>({ baseUrl: "/api/notice-boards" });

export default function BoardScreen(props: { board: BoardWithLevel }) {
  const { id, title, level } = props.board;
  const [saved, setSaved] = createSignal({ notice: props.board.notice, writtenBy: props.board.writtenBy });
  const [notice, setNotice] = createSignal(props.board.notice);

  const save = mutation.create({
    mutation: async (_: void) => {
      const response = await client.boards[":id"].notice.$put({ param: { id }, json: { notice: notice() } });
      if (!response.ok) throw new Error("The notice was not saved. Try again.");
      setSaved(await response.json());
    },
  });
  const remove = mutation.create({
    mutation: async (_: void) => {
      const response = await client.boards[":id"].$delete({ param: { id } });
      if (!response.ok) throw new Error("The board was not deleted. Try again.");
      navigateTo("/app/notice-boards");
    },
  });
  const askToRemove = async () => {
    const agreed = await confirm({
      title: `Delete “${title}”?`,
      description: "Its service accounts end with it, and their API keys stop working at once.",
      confirm: "Delete board",
      danger: true,
    });
    if (agreed) await remove.mutate();
  };

  return (
    <Workspace
      sidebar={
        <Nav
          title="Notice boards"
          icon="pinned"
          groups={[{ items: [{ label: "All boards", icon: "list", href: "/app/notice-boards" }] }]}
        />
      }
    >
      <Pane
        label={title}
        head={
          <Bar
            start={<Text type="lead">{title}</Text>}
            end={
              <Show when={level === "admin"}>
                <Button danger icon="trash" mutation={remove} failed={(error) => error.message} action={askToRemove}>
                  Delete board
                </Button>
              </Show>
            }
          />
        }
      >
        <Section title="Notice" summary={`Written by ${saved().writtenBy}`}>
          <Show when={level !== "read"} fallback={<Text>{saved().notice}</Text>}>
            <Field label="Text">
              <Input multiline value={notice()} maxLength={2000} onInput={setNotice} />
            </Field>
            <Button
              variant="primary"
              disabled={notice().trim() === "" || notice() === saved().notice}
              mutation={save}
              failed={(error) => error.message}
              action={() => void save.mutate()}
            >
              Save
            </Button>
          </Show>
        </Section>
        {/* All that the page does for service accounts. The section loads, creates and changes them itself. */}
        <Show when={level === "admin"}>
          <ServiceAccounts type="notice-boards.board" id={id} />
        </Show>
      </Pane>
    </Workspace>
  );
}
