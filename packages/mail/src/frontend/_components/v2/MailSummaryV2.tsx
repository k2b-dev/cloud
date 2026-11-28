import { useLocale } from "@k2b/ui";
import { type Action, Icon, Notice, Text, type TwoActions } from "@k2b/ui/v2";
import { createMemo, createSignal, Match, onCleanup, onMount, Show, Switch } from "solid-js";
import type { ConversationContentSummary } from "../../../service/conversation-summary";
import type { MailSummaryGenerateMode } from "../MailConversationSummaryCard";
import { mailSummaryMessages } from "../mail-summary-messages";
import {
  mailSummaryFailureMeta,
  mailSummaryFailureText,
  mailSummaryIsAi,
  mailSummaryLimitText,
  mailSummarySource,
  mailSummaryView,
} from "../mail-summary-presentation";

/** At most two deeds: the first two that apply. */
const two = (actions: readonly Action[]): TwoActions | undefined =>
  actions.length === 0 ? undefined : actions.length === 1 ? [actions[0]!] : [actions[0]!, actions[1]!];

/**
 * The open conversation's summary on UI v2, in the states of v1's card (`mail-summary-presentation`): its text with
 * where it comes from, or "being written", a failure with Retry, or the daily limit with "Diese zusammenfassen". New
 * messages since the text offer to continue it; a next step with a date offers a reminder. Plum only for the AI's.
 */
export default function MailSummaryV2(props: {
  state: ConversationContentSummary;
  title: string;
  /** The reader's own word for editing, as its other deeds are named ("Bearbeiten"). */
  editLabel: string;
  canEdit: boolean;
  editing: boolean;
  generating: boolean;
  onEdit: () => void;
  onGenerate: (mode: MailSummaryGenerateMode) => void;
  onRemind?: (due: string) => void;
}) {
  const locale = useLocale();
  const t = createMemo(() => mailSummaryMessages.resolve([locale()]).t);
  // "vor 5 Min." follows the clock while the conversation stays open
  const [clock, setClock] = createSignal(Date.now());
  onMount(() => {
    const timer = setInterval(() => setClock(Date.now()), 60_000);
    onCleanup(() => clearInterval(timer));
  });
  const view = () => mailSummaryView(props.state, props.generating);
  const textActions = (): Action[] => {
    const next = props.state.nextStep;
    const remind = props.onRemind;
    // at most two show: editing first, then the reminder of a next step with a date, then writing it anew
    return [
      ...(props.canEdit ? [{ label: props.editLabel, disabled: props.editing, onClick: props.onEdit }] : []),
      ...(next?.due && remind ? [{ label: t().remind, onClick: () => remind(next.due!) }] : []),
      ...(props.state.canGenerate ? [{ label: t().rewrite, disabled: props.generating, onClick: () => props.onGenerate("replace") }] : []),
    ];
  };
  // new messages since the text: continuing it is the one thing to do, and the first other deed stays beside it
  const update = (): Action | undefined =>
    props.state.newMessagesSince > 0 && props.state.canGenerate
      ? { label: t().continue, disabled: props.generating, onClick: () => props.onGenerate("rolling") }
      : undefined;
  const allowanceMeta = () => {
    const allowance = props.state.allowance;
    return allowance && !allowance.unlimited && allowance.usedPercent !== null
      ? `${t().countsOnAllowance} · ${t().allowanceUsed({ percent: Math.round(allowance.usedPercent) })}`
      : t().countsOnAllowance;
  };
  // The text, then its next step (the label stressed), then quiet lines about the text itself: what came since, which
  // "Fortschreiben" takes in, and an update that failed or waits.
  const body = () => (
    <>
      {props.state.summary}
      <Show when={props.state.nextStep}>
        {(next) => (
          <>
            <br />
            <Text weight="medium">{`${t().nextStep}:`}</Text> {next().text}
          </>
        )}
      </Show>
      <Show when={props.state.newMessagesSince > 0}>
        <br />
        <Text type="meta" muted>
          <Icon name="arrow-up" /> {t().newSince({ count: props.state.newMessagesSince })}
        </Text>
      </Show>
      <Show when={props.state.status === "failed" || props.state.status === "limited"}>
        <br />
        <Text type="meta" tone={props.state.status === "failed" ? "bad" : "warn"}>
          {props.state.status === "failed" ? t().updateFailed : mailSummaryLimitText(props.state, t())}
        </Text>
      </Show>
    </>
  );
  return (
    <Switch>
      <Match when={view() === "writing"}>
        <Notice tone="ai" title={props.title}>
          {t().writing}
        </Notice>
      </Match>
      <Match when={view() === "failed"}>
        <Notice
          tone="bad"
          title={props.title}
          meta={mailSummaryFailureMeta(props.state, t(), locale()) || undefined}
          actions={props.state.canGenerate ? [{ label: t().tryAgain, onClick: () => props.onGenerate("replace") }] : undefined}
        >
          {mailSummaryFailureText(props.state, t())}
        </Notice>
      </Match>
      <Match when={view() === "limited"}>
        <Notice
          // the day's limit is something that waits, no note of a person
          tone="warn"
          title={props.title}
          meta={allowanceMeta()}
          actions={props.state.canGenerate ? [{ label: t().summarizeThisOne, onClick: () => props.onGenerate("replace") }] : undefined}
        >
          {mailSummaryLimitText(props.state, t())}
        </Notice>
      </Match>
      <Match when={view() === "text"}>
        <Show
          when={update()}
          fallback={
            <Notice
              tone={mailSummaryIsAi(props.state) ? "ai" : "note"}
              title={props.title}
              meta={mailSummarySource(props.state, t(), clock()) || undefined}
              actions={two(textActions())}
            >
              {body()}
            </Notice>
          }
        >
          {(continueIt) => (
            <Notice
              tone={mailSummaryIsAi(props.state) ? "ai" : "note"}
              title={props.title}
              meta={mailSummarySource(props.state, t(), clock()) || undefined}
              actions={textActions().length > 0 ? [textActions()[0]!] : undefined}
              primary={continueIt()}
            >
              {body()}
            </Notice>
          )}
        </Show>
      </Match>
    </Switch>
  );
}
