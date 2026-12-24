import { Avatar, Button, Popover, Text } from "@k2b/ui/v2";
import { For, Show } from "solid-js";
import type { MailTextEditorActions } from "../MailTextEditor";
import type { mailComposerMessages } from "../mail-composer-messages";

type DraftText = ReturnType<typeof mailComposerMessages.resolve>["t"];

/** Only remote writers in this draft, distinct from viewers of the conversation. */
export function DraftWriters(props: { peers: { name: string }[]; text: DraftText }) {
  const label = () => props.text.writingAlong({ names: props.peers.map((peer) => peer.name).join(", "), count: props.peers.length });
  return (
    <Show when={props.peers.length}>
      <span data-mail-draft-peers role="status">
        <Popover tip={label()}>
          <Popover variant="ghost" label={label()} content={<Text>{label()}</Text>}>
            <Avatar.Stack people={props.peers.map(({ name }) => ({ name }))} label={label()} />
          </Popover>
        </Popover>
      </span>
    </Show>
  );
}

export function DraftFormatting(props: { text: DraftText; disabled: boolean; run: MailTextEditorActions["format"] }) {
  return (
    <For
      each={
        [
          { command: "bold", icon: "bold", label: props.text.formatBold },
          { command: "italic", icon: "italic", label: props.text.formatItalic },
          { command: "bulletList", icon: "list", label: props.text.formatList },
          { command: "link", icon: "link", label: props.text.formatLink },
        ] as const
      }
    >
      {(tool) => (
        <Button variant="ghost" icon={tool.icon} label={tool.label} disabled={props.disabled} onClick={() => props.run(tool.command)} />
      )}
    </For>
  );
}
