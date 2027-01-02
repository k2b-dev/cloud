import { useLocale } from "@k2b/ui";
import { List, Row, Section } from "@k2b/ui/v2";
import { For, Show } from "solid-js";
import type { AssistantChatContextSnapshot } from "../../chat-context";
import type { ChatSidebarActions } from "../AssistantChatSidebar";
import { chatSidebarMessages } from "../chat-sidebar-messages";
import { memoryLines } from "./memory-lines";

/**
 * "Kontext" of a chat on v2, the tab "In diesem Chat" opens: the Skills it used, what it remembered, and
 * its secrets. The same data and deeds as v1's details (`ChatContextDetails`).
 */
export default function ChatContextDetailsV2(props: { snapshot: AssistantChatContextSnapshot; actions: ChatSidebarActions }) {
  const locale = useLocale();
  const copy = () => chatSidebarMessages.resolve([locale()]).t;
  return (
    <>
      <Show when={props.snapshot.skills.length > 0}>
        <Section icon="puzzle" title={copy().skillsUsed} count={props.snapshot.skills.length}>
          <List label={copy().skillsUsed}>
            <For each={props.snapshot.skills}>
              {(skill) => (
                <Row
                  icon="puzzle"
                  lines={skill.description ? [skill.name, skill.description] : [skill.name]}
                  meta={copy().skillTurns({ count: skill.turns })}
                />
              )}
            </For>
          </List>
        </Section>
      </Show>
      <Show when={props.snapshot.memories.length > 0}>
        <Section icon="bulb" title={copy().memoriesFromChat} count={props.snapshot.memories.length}>
          <List label={copy().memoriesFromChat}>
            <For each={props.snapshot.memories}>{(memory) => <Row icon="bulb" lines={memoryLines(memory.content)} />}</For>
          </List>
        </Section>
      </Show>
      <Show when={props.actions.onOpenSecrets}>
        <List label={copy().secrets}>
          <Row icon="key" lines={[copy().secrets]} onOpen={() => props.actions.onOpenSecrets?.()} />
        </List>
      </Show>
    </>
  );
}
