import { isComposingKey } from "@k2b/stdlib/browser";
import { LocaleProvider } from "@k2b/ui";
import { Button, Check, Dialog, Facts, Field, Input, Notice, overlayParent, Section, Text } from "@k2b/ui/v2";
import { createSignal, For, type JSX, Show } from "solid-js";
import { render } from "solid-js/web";
import type { AiMessageFeedbackReason } from "../types";
import type { AiChatMessageDialogs } from "./message-actions";
import { aiMessageDialogMessages } from "./message-dialog-messages";
import { assistantResponseInfo } from "./message-info-data";
import { displayToolName, formatWorkedDuration, userContentWithEditedVisibleText, userVisibleTextFromMessage } from "./message-utils";
import { aiChatMessages } from "./messages";

/** The control that has the focus, and where it stands among its row's actions. */
const focused = () => {
  const opener = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
  const row = opener?.parentElement;
  return { opener, row, action: opener?.getAttribute("aria-label"), place: row ? [...row.children].indexOf(opener!) : -1 };
};

/** What opened the dialog that made way for a question: the dialog that comes back gives the focus back there. */
let leftFrom: ReturnType<typeof focused> | undefined;

/**
 * One v2 dialog of a message's actions, opened from code: in a v2 scope of its own where the focused control stands (as
 * `Dialog.confirm`), for as long as it is open. `Dialog` takes the focus and gives it back to what opened it. A message
 * draws its actions anew when what they say changes ("Negative Bewertung entfernen" after the feedback was sent): the
 * focus then goes to the control that took the opener's place in its row. A message sent again replaces the one that
 * opened the dialog: the focus goes to the same action of the newest message, else to the chat's field.
 */
const show = (locale: string, body: (close: () => void, leave: () => void, host: HTMLElement) => JSX.Element, from = focused()) => {
  const { opener, row, action, place } = from;
  const host = document.createElement("div");
  host.className = "k2-ui";
  host.style.display = "contents";
  overlayParent().append(host);
  let stop = () => {};
  const close = () => {
    stop();
    host.remove();
    requestAnimationFrame(() => {
      if (!opener || opener.isConnected) return;
      // The dialog's own return may have picked another control of the new message; only a dialog keeps the focus.
      if (document.activeElement?.closest("[role='dialog'], [role='alertdialog']")) return;
      const takers = action ? [...document.querySelectorAll<HTMLElement>(`[aria-label="${CSS.escape(action)}"]:not(:disabled)`)] : [];
      const next = row?.isConnected ? row.children[place] : takers.at(-1);
      const field = document.querySelector<HTMLElement>(".k2b-chat-composer textarea:not([aria-hidden='true'])");
      (next instanceof HTMLElement ? next : field)?.focus();
    });
  };
  // Closed to make way for a question: the opener has the focus at once, so the question gives it back there.
  const leave = () => {
    leftFrom = from;
    close();
    if (opener?.isConnected) opener.focus();
  };
  stop = render(() => <LocaleProvider locale={locale}>{body(close, leave, host)}</LocaleProvider>, host);
};

/**
 * A step that sends: busy while it runs, and on failure the dialog stays open with the reason as a notice above its
 * buttons (the server failed, not what the person entered) and the same primary to try again; it closes once it sent.
 */
const sending = (send: () => Promise<void>, close: () => void) => {
  const [busy, setBusy] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  const [reason, setReason] = createSignal("");
  const run = async () => {
    if (busy()) return;
    setBusy(true);
    setFailed(false);
    try {
      await send();
      close();
    } catch (error) {
      setReason(error instanceof Error ? error.message : "");
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return { busy, failed, reason, run };
};

const reasons: readonly {
  id: AiMessageFeedbackReason;
  label: "feedbackIncorrect" | "feedbackIgnoredRequest" | "feedbackIncomplete" | "feedbackWrongApp" | "feedbackSlow" | "feedbackOther";
}[] = [
  { id: "incorrect", label: "feedbackIncorrect" },
  { id: "did_not_follow_request", label: "feedbackIgnoredRequest" },
  { id: "incomplete", label: "feedbackIncomplete" },
  { id: "poor_tool_choice", label: "feedbackWrongApp" },
  { id: "too_slow", label: "feedbackSlow" },
  { id: "other", label: "feedbackOther" },
];

const hint = <K extends string>(key: K) => `${key}Hint` as `${K}Hint`;

/** Cloud's dialogs of a message's actions on v2, for a host's `AiChatActions.messageDialogs`. */
export const messageDialogsV2: AiChatMessageDialogs = {
  feedback: ({ locale, send }) =>
    show(locale, (close) => {
      const t = aiChatMessages(locale);
      const d = aiMessageDialogMessages(locale);
      const [chosen, setChosen] = createSignal<AiMessageFeedbackReason[]>([]);
      const [comment, setComment] = createSignal("");
      const valid = () => chosen().length > 0 || comment().trim().length > 0;
      const step = sending(() => send({ reasons: chosen(), comment: comment().trim() || null }), close);
      return (
        <Dialog
          title={t.feedbackTitle}
          open
          onOpenChange={(open) => !open && close()}
          foot={
            <>
              <Button onClick={close}>{t.cancel}</Button>
              <Button variant="primary" busy={step.busy()} disabled={!valid()} onClick={() => void step.run()}>
                {step.failed() ? t.actionTryAgain : t.feedbackSend}
              </Button>
            </>
          }
        >
          <Text>{t.feedbackIntro}</Text>
          <For each={reasons}>
            {(reason) => (
              <Check
                label={t[reason.label]}
                description={t[hint(reason.label)]}
                checked={chosen().includes(reason.id)}
                onChange={(on) => setChosen((now) => (on ? [...now, reason.id] : now.filter((each) => each !== reason.id)))}
              />
            )}
          </For>
          <Field name="comment" label={t.feedbackDetails} hint={t.feedbackDetailsHint}>
            <Input multiline rows={3} maxLength={1_000} value={comment()} onInput={setComment} />
          </Field>
          <Show when={step.failed()}>
            <Notice tone="bad">{d.feedbackFailed}</Notice>
          </Show>
        </Dialog>
      );
    }),

  messageInfo: ({ locale, entries }) =>
    show(locale, (close) => {
      const t = aiChatMessages(locale);
      const d = aiMessageDialogMessages(locale);
      const info = assistantResponseInfo(entries, locale);
      const number = (value: number) => value.toLocaleString(locale);
      const tokens = (value: number | null) => (value === null ? "–" : number(value));
      const issues = info?.issues ?? [];
      const issueTotal = issues.reduce((sum, issue) => sum + issue.count, 0);
      return (
        <Dialog
          title={t.actionMessageInfo}
          meta={t.infoSubtitle}
          open
          onOpenChange={(open) => !open && close()}
          foot={<Button onClick={close}>{t.close}</Button>}
        >
          <Show when={info} fallback={<Text muted>{t.infoUnknown}</Text>}>
            {(info) => (
              <>
                <Section level={3} title={d.infoDetails}>
                  <Facts items={info().meta} />
                </Section>
                <Show when={info().timing}>
                  {(timing) => (
                    <Section level={3} title={d.infoTiming}>
                      {/* Worked = writing + tool execution; waiting for approvals and answers is listed separately. */}
                      <Facts
                        items={[
                          { label: d.infoWorked, value: formatWorkedDuration(timing().totalElapsedMs), hint: d.infoWorkedHint },
                          { label: d.infoGeneration, value: formatWorkedDuration(timing().generationMs) },
                          {
                            label: d.infoToolTime,
                            value: timing().toolExecutionMs > 0 ? formatWorkedDuration(timing().toolExecutionMs) : "–",
                          },
                          {
                            label: d.infoWaiting,
                            value: timing().actionWaitMs > 0 ? formatWorkedDuration(timing().actionWaitMs) : "–",
                            hint: d.infoWaitingHint,
                          },
                          { label: d.infoWallClock, value: formatWorkedDuration(timing().wallMs) },
                          {
                            label: d.infoSpeed,
                            value:
                              timing().outputTokensPerSecond !== undefined
                                ? d.infoTokensPerSecond({
                                    value: timing().outputTokensPerSecond!.toLocaleString(locale, { maximumFractionDigits: 1 }),
                                  })
                                : "–",
                          },
                        ]}
                      />
                    </Section>
                  )}
                </Show>
                <Section level={3} title={d.infoUsage}>
                  <Facts
                    items={[
                      { label: d.infoInputTokens, value: tokens(info().usage.input) },
                      { label: d.infoOutputTokens, value: tokens(info().usage.output) },
                      { label: d.infoTotalTokens, value: tokens(info().usage.total) },
                      { label: d.assistantTurns, value: number(info().turns) },
                      { label: d.toolCalls, value: number(info().toolCallCount) },
                      {
                        label: d.toolIssues,
                        value:
                          issues.length > 0
                            ? `${number(issueTotal)} · ${issues.map((issue) => `${issue.count} ${issue.label}`).join(" · ")}`
                            : t.none,
                      },
                    ]}
                  />
                </Section>
                <Show when={info().tools.length > 0}>
                  <Section level={3} title={d.infoTools} summary={d.infoToolsHint}>
                    <Facts
                      items={info().tools.map((tool) => ({ label: displayToolName(tool.name, locale), value: `${number(tool.count)}×` }))}
                    />
                  </Section>
                </Show>
              </>
            )}
          </Show>
        </Dialog>
      );
    }),

  editAndRetry: ({ locale, entry, draft: resumed, send }) =>
    show(
      locale,
      (close, leave, host) => {
        const t = aiChatMessages(locale);
        const d = aiMessageDialogMessages(locale);
        // The edited words go without the message's quotes, which the server keeps as it checked them.
        const [draft, setDraft] = createSignal(resumed?.text ?? userVisibleTextFromMessage(entry.message, entry.meta?.quotes));
        const content = () => userContentWithEditedVisibleText(entry.message, draft());
        const step = sending(() => send({ content: content() }, { text: draft(), leave }), close);
        if (resumed?.send) queueMicrotask(() => void step.run());
        // Back from the question the cursor is in the words again, also on a phone, where a dialog opens without it.
        else if (resumed) requestAnimationFrame(() => host.querySelector("textarea")?.focus());
        return (
          <Dialog
            title={d.retryTitle}
            open
            onOpenChange={(open) => !open && close()}
            foot={
              <>
                <Button onClick={close}>{t.cancel}</Button>
                <Button
                  variant="primary"
                  icon="refresh"
                  busy={step.busy()}
                  disabled={content().length === 0}
                  onClick={() => void step.run()}
                >
                  {d.retrySend}
                </Button>
              </>
            }
          >
            <Field name="message" label={d.retryPrompt} hint={entry.meta?.quotes?.length ? d.retryPromptHintQuotes : d.retryPromptHint}>
              <Input multiline rows={8} value={draft()} onInput={setDraft} />
            </Field>
            <Show when={step.failed()}>
              <Notice tone="bad">{step.reason() || t.retryFailed}</Notice>
            </Show>
          </Dialog>
        );
      },
      resumed ? leftFrom : undefined,
    ),

  fork: ({ locale, title, create }) =>
    show(locale, (close) => {
      const t = aiChatMessages(locale);
      const d = aiMessageDialogMessages(locale);
      const [name, setName] = createSignal(title);
      const step = sending(() => create(name().trim()), close);
      // Enter and the button send through here: a chat needs a name.
      const submit = () => {
        if (name().trim()) void step.run();
      };
      return (
        <Dialog
          title={t.forkTitle}
          open
          onOpenChange={(open) => !open && close()}
          foot={
            <>
              <Button onClick={close}>{t.cancel}</Button>
              <Button variant="primary" busy={step.busy()} disabled={!name().trim()} onClick={submit}>
                {step.failed() ? t.actionTryAgain : t.forkConfirm}
              </Button>
            </>
          }
        >
          <Field name="title" label={t.forkName}>
            <Input
              value={name()}
              maxLength={120}
              onInput={setName}
              onKeyDown={(event) => event.key === "Enter" && !isComposingKey(event) && submit()}
            />
          </Field>
          <Show when={step.failed()}>
            <Notice tone="bad">{d.forkFailed}</Notice>
          </Show>
        </Dialog>
      );
    }),
};
