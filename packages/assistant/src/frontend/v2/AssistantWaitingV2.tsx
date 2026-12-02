import type { AiOpenQuestion } from "@k2b/cloud/ai";
import Approvals from "@k2b/cloud/approvals/list";
import { useLocale } from "@k2b/ui";
import { type Action, Band, Button, Canvas, Empty, Failed, List, Loading, Pane, Row, Section, StatusRow, useToast } from "@k2b/ui/v2";
import { createMemo, createSignal, For, type JSX, onMount, Show } from "solid-js";
import type { WaitingAutomation } from "../../waiting-automations";
import { type AssistantApprovalsViewProps, createWaitingPage } from "../AssistantApprovalsView";
import { automationMessages } from "../AssistantWaitingAutomations";
import { WAITING_KIND_ICON } from "../AssistantWaitingStrip";
import { assistantMessages } from "../messages";
import { iconName } from "./assistant-nav";

/** An entry's title, which names its row and is how the controller finds that row (`waiting-questions-page.ts`). */
const EntryTitle = (props: { entry: { id: string; short: string } }) => (
  <span data-waiting-question={props.entry.id}>{props.entry.short}</span>
);

/** The entry of an id in a live list; while its row leaves, the last one it was. */
const byId = <T extends { id: string }>(list: () => readonly T[], id: string): (() => T) =>
  createMemo<T>((before) => list().find((item) => item.id === id) ?? before, list().find((item) => item.id === id)!);

/**
 * Waiting for you on v2: one statement of how much waits, then the approvals, the secrets and the versions Gustav asks
 * about, and the person's automations that need them, each a section of rows with the one way to act. The same state
 * as the v1 view (`createWaitingPage`), so the row above the field, its count and this page agree.
 */
export default function AssistantWaitingV2(
  props: AssistantApprovalsViewProps & {
    total: () => number;
    /** The way back to the chat where no sidebar leads there (the side panel). */
    back?: Action;
    /** Stands in front of the panel's tabs, which stay mounted behind it. */
    detail?: boolean;
    /** The side panel's row of "New chat" and "All chats" under the view, as under the chat. */
    end?: JSX.Element;
  },
) {
  const locale = useLocale();
  const t = () => assistantMessages.resolve([locale()]).t;
  const a = () => automationMessages.resolve([locale()]).t;
  const toast = useToast();
  const page = createWaitingPage(props);
  // Where the controller finds an entry's title after loading more, to focus its row (a v2 Pane and Row take no ref).
  onMount(() => page.setElement(document.body));
  // The one count of what waits, the same as the sidebar's badge and the row above the field.
  const total = () => props.total();
  const [restoring, setRestoring] = createSignal<string | null>(null);
  const restore = async (chat: { id: string; title: string }) => {
    if (restoring()) return;
    setRestoring(chat.id);
    const response = await fetch(`/api/ai/conversations/${encodeURIComponent(chat.id)}/restore`, {
      method: "POST",
      credentials: "same-origin",
    }).catch(() => null);
    if (!response?.ok) {
      setRestoring(null);
      toast(a().restoreFailedTitle, { status: "bad", retry: () => restore(chat) });
      return;
    }
    toast(a().restored({ title: chat.title }), { status: "ok" });
    await page.refreshAutomations();
    setRestoring(null);
  };
  // A component, not a call in the JSX: a call reads the entries where it stands, so every live change would build the
  // list anew and take the focus from its rows.
  const QuestionRows = (rows: { questions: readonly AiOpenQuestion[] }) => (
    <List label={t().waitingForYou}>
      {/* By id: an entry that changes (its chat's new title) is a new object, and its row stays the same row. */}
      <For each={rows.questions.map((question) => question.id)}>
        {(id) => {
          const question = byId(() => rows.questions, id);
          return (
            <Row
              icon={iconName(WAITING_KIND_ICON[question().kind], "alert-circle")}
              lines={
                question().conversationTitle
                  ? [<EntryTitle entry={question()} />, t().waitingInChat({ title: question().conversationTitle! })]
                  : [<EntryTitle entry={question()} />]
              }
              onOpen={() => props.onJump(question())}
              action={{ label: t().waitingView, onClick: () => props.onJump(question()) }}
            />
          );
        }}
      </For>
    </List>
  );
  const automationAction = (entry: WaitingAutomation) =>
    entry.archivedChat
      ? {
          label: a().restoreChat,
          disabled: restoring() !== null,
          onClick: () => void restore(entry.archivedChat!),
        }
      : entry.href
        ? { label: entry.reason === "chat_missing" ? a().chooseChat : a().view, href: entry.href }
        : undefined;
  return (
    <Pane
      label={t().waitingForYou}
      detail={props.detail}
      back={props.back}
      wideBack={Boolean(props.back)}
      // The statement only stands when it is true: not while the page loads, not beside a failed read.
      status={
        <Show when={!page.loading() && page.approvals()}>
          <StatusRow lead={t().waitingStatus({ count: total() })} facts={[{ value: t().waitingLead }]} />
        </Show>
      }
    >
      <Show when={!page.loading()} fallback={<Loading rows={3} lines={2} />}>
        <Show when={page.approvals()} fallback={<Failed text={`${t().waitingFailed} ${t().waitingFailedHint}`} onRetry={page.retry} />}>
          {(approvals) => (
            <Show when={!page.empty()} fallback={<Empty icon="mood-check" text={t().waitingEmptyHint} />}>
              <Show when={approvals().count > 0}>
                <Section icon="shield-check" title={t().waitingApprovals} count={approvals().count}>
                  {/* k2b-ui gap: the shared approval list on v2 comes with #4200 (@k2b/cloud/approvals/v2); until then
                      v1's list draws itself here. Keyed by the page read, as in v1. */}
                  <Canvas label={t().waitingApprovals}>
                    {/* Inside the drawing the list keeps the pane's text edge. This padding and the Canvas go with #4200,
                        whose v2 list stands on the pane's edge by itself. */}
                    <div style={{ padding: "0 var(--k2-edge, 20px)" }}>
                      <Show when={approvals()} keyed>
                        {(current) => <Approvals app="assistant" initial={current} />}
                      </Show>
                    </div>
                  </Canvas>
                </Section>
              </Show>
              <Show when={page.secrets().length > 0}>
                <Section icon="key" title={t().waitingSecrets} count={page.secrets().length}>
                  <QuestionRows questions={page.secrets()} />
                </Section>
              </Show>
              <Show when={page.versions().length > 0}>
                <Section icon="power" title={t().waitingVersions} count={page.versions().length}>
                  <QuestionRows questions={page.versions()} />
                </Section>
              </Show>
              <Show when={page.automationsShow()}>
                <Section icon="stack-2" title={a().heading} count={page.shownAutomations()?.length}>
                  <Show when={page.shownAutomations()} fallback={<Failed text={a().failed} onRetry={page.loadAutomations} />}>
                    {(entries) => (
                      <List label={a().heading}>
                        <For each={entries().map((entry) => entry.id)}>
                          {(id) => {
                            const entry = byId(entries, id);
                            return (
                              <Row
                                icon="alert-circle"
                                lines={
                                  entry().reason
                                    ? [
                                        <EntryTitle entry={entry()} />,
                                        entry().archivedChat ? a().chat_missing_archived : a()[entry().reason!],
                                      ]
                                    : [<EntryTitle entry={entry()} />]
                                }
                                href={entry().archivedChat ? entry().href : undefined}
                                action={automationAction(entry())}
                              />
                            );
                          }}
                        </For>
                      </List>
                    )}
                  </Show>
                </Section>
              </Show>
            </Show>
          )}
        </Show>
      </Show>
      <Show
        when={page.paging().failed}
        fallback={
          <Show when={page.paging().cursor}>
            <Band>
              <Button variant="text" icon="chevron-down" busy={page.paging().loading} onClick={() => void page.loadMore()}>
                {t().waitingLoadMore}
              </Button>
            </Band>
          </Show>
        }
      >
        <Failed text={t().waitingFailed} onRetry={() => void page.loadMore()} />
      </Show>
      <Show when={props.end} keyed>
        {(end) => (
          <Canvas label={t().waitingForYou}>
            {/* Quiet buttons with a padding of their own: their symbols stand on the pane's text edge. */}
            <div style={{ padding: "8px 0" }}>{end}</div>
          </Canvas>
        )}
      </Show>
    </Pane>
  );
}
