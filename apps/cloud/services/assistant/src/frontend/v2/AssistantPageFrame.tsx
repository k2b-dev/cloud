import { pageViewLoads } from "#assistant-views";
import { assistantPrefsHref } from "../assistant-navigation";
import type { AssistantWorkspaceParts } from "../assistant-workspace";
import { useAssistantText } from "../ui-copy";
import AssistantFrameV2 from "./AssistantFrameV2";
import { AppsView, CodeProjectView, loadViewsAhead, PrefsView } from "./AssistantViewsV2";
import AssistantWaitingV2 from "./AssistantWaitingV2";

/**
 * The page's frame on v2 (`/app/assistant`): the sidebar, the head, the chat and its tabs, and Waiting for you,
 * around the parts the workspace shares with the panel. Only the page's island loads it.
 */
export default function AssistantPageFrame(frame: { w: AssistantWorkspaceParts }) {
  const w = frame.w;
  const _text = useAssistantText();
  // The chat's title and "In diesem Chat" stand in this frame's head, not in a row above the timeline.
  w.setContextHead(false);
  // The tabs' pane has the one way back on the phone; v1's own button above the tabs stays away.
  w.setTabsBackToChat(false);
  // The tabs say each title once (on the chip) and show the chat's context in v2's rows.
  w.setV2Tabs(true);
  loadViewsAhead(pageViewLoads);
  const deeds = w.chatDeeds;
  return (
    <>
      <AssistantFrameV2
        nav={{
          basePath: w.basePath,
          conversations: w.conversations,
          doneCount: () => w.sidebar.data()?.doneCount ?? w.props.initialDoneCount,
          timeZone: w.props.timeZone,
          renderedAt: w.props.renderedAt,
          activeConversationId: w.chat.activeConversationId,
          activeView: () => w.mainView() ?? "chat",
          waitingCount: () => w.waiting().total,
          hasPersonalCode: () => Boolean(w.props.code?.has),
          placeChats: () => w.sidebar.data()?.placeChats ?? w.props.initialPlaceChats ?? null,
          retryPlaceChats: () => void w.sidebar.refresh(),
          anyChats: () => {
            const counts = w.sidebar.data()?.counts ?? w.props.initialCounts;
            const places = w.sidebar.data()?.placeChats ?? w.props.initialPlaceChats;
            return (
              w.conversations().length > 0 ||
              (w.sidebar.data()?.doneCount ?? w.props.initialDoneCount) > 0 ||
              (places?.total ?? 0) > 0 ||
              Boolean(counts?.hasArchived)
            );
          },
          moreConversations: () => w.sidebar.data()?.moreConversations ?? w.props.initialMoreConversations ?? false,
          openConversation: w.openAndFocusConversation,
          openApprovals: w.openApprovals,
          openCode: w.openCode,
          editConversation: deeds.edit,
          archiveConversation: deeds.archive,
          archiveBlocker: w.archiveBlocker,
          openAllChats: (view = "all") => w.setAllChats(view),
          openPreferences: async () => {
            if (await w.mayLeavePrefs(assistantPrefsHref(w.basePath, "personalization"))) w.openPrefs("personalization");
          },
          onConversationUpdated: w.updateConversation,
        }}
        openContext={w.openChatContext}
        openChat={() => (w.mainView() ? null : (w.activeConversation() ?? null))}
        // No floating New chat: Code has its own main action ("Anlegen" in Gustav's plum, mockup code-projekte v21; look
        // rules).
        newChat={() => ({
          label: w.t().newChat,
          icon: "plus",
          disabled: w.newConversation.loading() || w.composerPicking() > 0,
          onClick: () => void w.createAndFocusConversation(),
        })}
        main={<w.MainContent />}
        view={() =>
          w.mainView() === "approvals"
            ? () => (
                <AssistantWaitingV2
                  initial={w.approvalsRendered() ? w.props.approvals.page : undefined}
                  questions={() => w.waiting().entries}
                  questionsPage={w.openQuestions}
                  onJump={(question) => void w.jumpToQuestion(question)}
                  initialAutomations={w.approvalsRendered() ? w.props.initialAutomations : undefined}
                  timeZone={w.props.timeZone}
                />
              )
            : w.mainView() === "code" && !w.codeDetailShown()
              ? () => (
                  <AppsView
                    // Creating in the chat stands in the content beside the exceptions (no head holds it).
                    onCreateInChat={(prompt) => void w.createFromCodeView(prompt)}
                    userId={w.props.userId}
                    timeZone={w.props.timeZone}
                    initial={w.codeRendered() ? w.props.code?.page : undefined}
                    managed={w.codeRendered() ? w.props.code?.managed : undefined}
                    stats={w.codeRendered() ? w.props.code?.stats : undefined}
                  />
                )
              : w.mainView() === "code" && w.props.code?.detail
                ? () => <CodeProjectView data={w.props.code!.detail!} pane={w.props.code!.detailPane} />
                : w.mainView() === "prefs"
                  ? () => (
                      <PrefsView
                        basePath={w.basePath}
                        tab={w.prefsTab()}
                        onTab={w.openPrefs}
                        skill={w.prefsSkill()}
                        onSkill={w.openSkill}
                        initial={w.prefsSeed()}
                        timeZone={w.props.timeZone}
                        renderedAt={w.props.renderedAt}
                        guardLeave={w.guardPrefs}
                      />
                    )
                  : null
        }
        tabs={{
          open: () => w.artifactWorkspace.state().tabs.length > 0,
          // The tabs are the open thing (the detail, the page on the phone) only while the controller shows them; the
          // server and the first render read the same state, so nothing jumps.
          focused: () => w.artifactWorkspace.mobile() === "workspace",
          back: () => ({
            label: w.activeConversation()?.title ?? w.artifactCopy().chat,
            // Back to the chat, and the focus with it: into the composer, never left on the page's body.
            onClick: () => {
              w.artifactWorkspace.setMobile("chat");
              w.focusComposer();
            },
          }),
          content: <w.TabsContent />,
        }}
      />
      <w.ChatHistory />
    </>
  );
}
