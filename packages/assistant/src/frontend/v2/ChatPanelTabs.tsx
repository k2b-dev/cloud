import { Tabs } from "@k2b/ui/v2";
import type { ChatPanelTab, ChatPanelTabId } from "./chat-panel-model";

/**
 * The side panel's tab row: v2's `Tabs` (their look, focus ring and the fold into "Mehr" where the panel is narrow), so
 * the drawn panel around them keeps only what the mockup adds.
 */
export function ChatPanelTabs(props: {
  label: string;
  tabs: readonly ChatPanelTab[];
  current: ChatPanelTabId | null;
  onChoose: (id: ChatPanelTabId) => void;
}) {
  return (
    <Tabs
      label={props.label}
      items={props.tabs.map((tab) => ({
        label: tab.label,
        count: tab.count,
        current: tab.id === props.current,
        onClick: () => props.onChoose(tab.id),
      }))}
    />
  );
}
