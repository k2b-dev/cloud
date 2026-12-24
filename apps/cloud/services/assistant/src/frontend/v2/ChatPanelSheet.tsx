import type { AiProject } from "@k2b/cloud/ai";
import { BottomSheet, bottomSheetOptions, dialogCore, IconButton, useLocale } from "@k2b/ui";
import type { JSX } from "solid-js";
import type { ChatSidebarState } from "../AssistantChatSidebar";
import { type ChatPanelActions, ChatPanelContent, createChatPanel } from "./ChatPanelV2";
import { chatPanelMessages } from "./chat-panel-messages";

/**
 * The chat's side panel as a sheet from below where the chat has no room beside it, such as on the phone (approved
 * mockup cloud-dev/v2-assistant-panel-tabs, `.sheet`): the same tabs and bodies, Close at the tab row's end. Its Back
 * entry closes it; an action that leaves the sheet (open, jump) runs only after the sheet and its history entry are
 * gone. While open it keeps what the person reads; news wait behind "New · n".
 */
export const openChatPanelSheet = async (props: {
  state: ChatSidebarState;
  actions: ChatPanelActions;
  project?: AiProject | null;
  onAddFiles?: () => void;
  wrap?: (children: () => JSX.Element) => JSX.Element;
}) => {
  let after: (() => void) | undefined;
  await dialogCore.open<void>(
    (close, context) => {
      const leave =
        <A extends unknown[]>(run: (...args: A) => void) =>
        (...args: A) => {
          after = () => run(...args);
          close();
        };
      const actions: ChatPanelActions = {
        sidebar: {
          ...props.actions.sidebar,
          onOpenSecrets: props.actions.sidebar.onOpenSecrets && leave(props.actions.sidebar.onOpenSecrets),
          onOpenProjectFile: props.actions.sidebar.onOpenProjectFile && leave(props.actions.sidebar.onOpenProjectFile),
          onOpenReferences: props.actions.sidebar.onOpenReferences && leave(props.actions.sidebar.onOpenReferences),
          onOpenKnowledge: props.actions.sidebar.onOpenKnowledge && leave(props.actions.sidebar.onOpenKnowledge),
        },
        onOpen: leave(props.actions.onOpen),
        onJump: leave(props.actions.onJump),
        onOpenAll: leave(props.actions.onOpenAll),
        onOpenSources: leave(props.actions.onOpenSources),
        onOpenContext: leave(props.actions.onOpenContext),
        onCatchUp: props.actions.onCatchUp,
      };
      const dismiss = () => void context.requestDismiss();
      const Sheet = () => {
        const locale = useLocale();
        const t = () => chatPanelMessages.resolve([locale()]).t;
        const panel = createChatPanel({ state: props.state, project: () => props.project, frozen: () => true });
        return (
          <BottomSheet onDismiss={dismiss}>
            <BottomSheet.Body>
              {/* The sheet stands outside the page's v2 root, as v2's own overlays do: it brings the root for the tokens. */}
              <div class="k2-ui gv-sheet" data-k2b-primary="ai">
                <ChatPanelContent
                  panel={panel}
                  actions={actions}
                  place="sheet"
                  onAddFiles={props.onAddFiles ? leave(props.onAddFiles) : undefined}
                  end={
                    <IconButton class="gv-end" size="sm" label={t().close} onClick={dismiss}>
                      <i class="ti ti-x" aria-hidden="true" />
                    </IconButton>
                  }
                />
              </div>
            </BottomSheet.Body>
          </BottomSheet>
        );
      };
      return props.wrap ? props.wrap(() => <Sheet />) : <Sheet />;
    },
    { ...bottomSheetOptions, history: true },
  );
  after?.();
};
