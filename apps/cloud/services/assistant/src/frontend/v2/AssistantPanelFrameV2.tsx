import { registerContextAwareCommand } from "@k2b/cloud/browser/commands";
import { useLocale } from "@k2b/ui";
import { type Action, Canvas, Pane, Workspace } from "@k2b/ui/v2";
import { createEffect, Match, onCleanup, Show, Switch } from "solid-js";
import { panelViewLoads } from "#assistant-views";
import { assistantCommandMessages } from "../../commands";
import { assistantConversationHref } from "../assistant-navigation";
import { assistantSearchOptions } from "../assistant-search";
import type { AssistantWorkspaceParts } from "../assistant-workspace";
import { assistantMessages } from "../messages";
import { AppsView, loadViewsAhead } from "./AssistantViewsV2";
import AssistantWaitingV2 from "./AssistantWaitingV2";
import { assistantV2Messages } from "./assistant-v2-messages";
import { openInPlace } from "./open-in-place";

/**
 * The chat and its tabs scroll inside themselves and fill the Canvas without asking for their own height.
 * k2b-ui gap: #4407: a fill Canvas on the phone grows its pane with the drawing, so the drawing is laid out from its edges.
 */
const drawing = { position: "absolute", inset: "0", display: "flex", "flex-direction": "column", "min-height": "0" } as const;

/**
 * The panel's frame on v2 (`/app/assistant/panel`, `PanelLayout ui="v2"`): the chat and, while one is open, its tabs;
 * "Waiting for you" and Code take the chat's place as on the page, with the way back to the chat.
 * The panel is a narrow column beside the app, so it has no sidebar: the place bar, the place's Code, "Neuer Chat" and
 * "Alle Chats" (which opens the history here) stand with the chat, as in v1's panel. The chat and those parts are Cloud's shared
 * chat parts and the panel's own, drawn in the Canvas.
 */
export default function AssistantPanelFrameV2(frame: { w: AssistantWorkspaceParts }) {
  const w = frame.w;
  const locale = useLocale();
  const v2 = () => assistantV2Messages.resolve([locale()]).t;
  // As on the page: the tabs' pane has the one way back, the tabs say each title once and show the chat's context in
  // v2's rows, and the plan and the queue stand above the field as boxes. Where the panel has no room beside the chat, its
  // row names the chat and opens "Inhalte dieses Chats" as a sheet (approved mockup v2-assistant-panel-tabs, the phone).
  w.setContextHead(false);
  w.setTabsBackToChat(false);
  w.setV2Tabs(true);
  loadViewsAhead(panelViewLoads);
  const codeOpen = () => w.mainView() === "code" && !w.codeDetailShown();
  // A view stands in front of the tabs; its way back shows what was in front before it.
  const focused = () => w.mainView() !== "approvals" && !codeOpen() && w.artifactWorkspace.mobile() === "workspace";
  const tabsOpen = () => w.artifactWorkspace.state().tabs.length > 0;
  // The panel has no sidebar, so a view that takes the chat's place leads back to it.
  const backToChat = (): Action => {
    const open = w.chat.activeConversationId();
    // Without an open chat the panel's own start is the chat: going back creates none.
    return open
      ? {
          label: w.activeConversation()?.title ?? w.artifactCopy().chat,
          // A link, as in the sidebar: the address follows the chat, so a reload opens it and not the view again.
          href: assistantConversationHref(w.basePath, open),
          onNavigate: openInPlace(() => w.openAndFocusConversation(open)),
        }
      : { label: w.artifactCopy().chat, href: w.basePath };
  };
  // "New chat" and "All chats" stay under a view as they stand under the chat.
  const chatLinks = () => <w.PanelRow />;
  // The search of every chat on mod+shift+k while no chat is open, as v1's panel sidebar registered it; an open chat
  // registers the search of that chat on the same keys.
  createEffect(() => {
    if (w.chat.activeConversationId()) return;
    const commands = assistantCommandMessages.resolve([locale()]).t;
    onCleanup(
      registerContextAwareCommand({
        id: "assistant.search",
        title: assistantMessages.resolve([locale()]).t.searchChats,
        description: commands.searchChatsDescription,
        icon: "ti ti-search",
        shortcut: "mod+shift+k",
        action: { search: assistantSearchOptions(locale()) },
      }),
    );
  });
  // "Waiting for you" and Code take the chat's place beside the tabs, which stay mounted behind them: a run, or an
  // edited file that is not saved yet, is there again on the way back.
  return (
    <>
      <Workspace>
        <Pane.Split>
          {/* One pane at a time in the panel, as in v1: the pane in front is the detail, and v2 hides the other one (still
            mounted, so a run or an editor in a tab keeps its state). */}
          <Switch
            fallback={
              <Pane label={v2().chatPane} detail={tabsOpen() && !focused()}>
                <Canvas label={v2().chatPane} height="fill">
                  {/* The chat's own layout reads its width from this container (`assistant-chat`). */}
                  <div class="assistant-chat-pane" style={drawing}>
                    <w.MainContent />
                  </div>
                </Canvas>
              </Pane>
            }
          >
            <Match when={w.mainView() === "approvals"}>
              <AssistantWaitingV2
                detail={tabsOpen()}
                back={backToChat()}
                end={chatLinks()}
                initial={w.approvalsRendered() ? w.props.approvals.page : undefined}
                questions={() => w.waiting().entries}
                questionsPage={w.openQuestions}
                onJump={(question) => void w.jumpToQuestion(question)}
                initialAutomations={w.approvalsRendered() ? w.props.initialAutomations : undefined}
                timeZone={w.props.timeZone}
              />
            </Match>
            <Match when={codeOpen()}>
              <AppsView
                detail={tabsOpen()}
                back={backToChat()}
                end={chatLinks()}
                onCreateInChat={(prompt) => void w.createFromCodeView(prompt)}
                userId={w.props.userId}
                timeZone={w.props.timeZone}
                initial={w.codeRendered() ? w.props.code?.page : undefined}
                managed={w.codeRendered() ? w.props.code?.managed : undefined}
                stats={w.codeRendered() ? w.props.code?.stats : undefined}
              />
            </Match>
          </Switch>
          <Show when={tabsOpen()}>
            <Pane
              label={v2().tabsPane}
              detail={focused()}
              back={
                focused()
                  ? {
                      label: w.activeConversation()?.title ?? w.artifactCopy().chat,
                      onClick: () => {
                        w.artifactWorkspace.setMobile("chat");
                        w.focusComposer();
                      },
                    }
                  : undefined
              }
              width={{ min: 320, default: 680 }}
            >
              <Canvas label={v2().tabsPane} height="fill">
                <div style={drawing}>
                  <w.TabsContent />
                </div>
              </Canvas>
            </Pane>
          </Show>
        </Pane.Split>
      </Workspace>
      <w.ChatHistory />
    </>
  );
}
