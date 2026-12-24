import { Button, Menu, Tabs } from "@k2b/ui/v2";
import { Show } from "solid-js";
import type { ChatPanelTab, ChatPanelTabId } from "./chat-panel-model";

/** One permanent overview and one replaceable detail. Both fit without a scrolling tab strip. */
export function ChatPanelTabs(props: {
  label: string;
  closeLabel: string;
  tabs: readonly ChatPanelTab[];
  current: ChatPanelTabId | null;
  detail: ChatPanelTabId | null;
  onClose: () => void;
  onChoose: (id: ChatPanelTabId) => void;
}) {
  const extra = () => props.tabs.find((tab) => tab.id === props.detail);
  return (
    <>
      <Tabs
        label={props.label}
        items={props.tabs
          .filter((tab) => tab.id === "live" || tab === extra())
          .map((tab) => ({
            label: tab.label,
            current: tab.id === props.current,
            onClick: () => props.onChoose(tab.id),
          }))}
      />
      <Show when={extra()}>
        <Button icon="x" variant="ghost" label={props.closeLabel} onClick={props.onClose} />
      </Show>
      <Show when={props.tabs.length > 1}>
        <Menu
          icon="plus"
          variant="ghost"
          label={props.label}
          items={props.tabs
            .filter((tab) => tab.id !== "live")
            .map((tab) => ({
              label: tab.label,
              onClick: () => props.onChoose(tab.id),
            }))}
        />
      </Show>
    </>
  );
}
