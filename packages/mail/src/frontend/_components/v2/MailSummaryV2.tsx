import { useLocale } from "@k2b/ui";
import type { MenuEntry, MenuItem } from "@k2b/ui/v2";
import { createMemo, createSignal, Index, type JSX, Match, onCleanup, onMount, Show, Switch } from "solid-js";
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

/** A deed of the summary: its words, what it does, and whether it waits. */
type Deed = { label: string; onClick: () => void; disabled?: boolean };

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
  generating: boolean;
  onEdit: () => void;
  onGenerate: (mode: MailSummaryGenerateMode) => void;
  onRemind?: (due: string) => void;
  /** Draws "…" with its entries: the reader's v2 `Menu`, placed in its drawing. */
  menu: (items: MenuEntry[]) => JSX.Element;
  children: JSX.Element;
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
  const textActions = (): Deed[] => {
    const next = props.state.nextStep;
    const remind = props.onRemind;
    // at most two show: editing first, then the reminder of a next step with a date, then writing it anew
    return [
      ...(props.canEdit ? [{ label: props.editLabel, onClick: props.onEdit }] : []),
      ...(next?.due && remind ? [{ label: t().remind, onClick: () => remind(next.due!) }] : []),
      ...(props.state.canGenerate ? [{ label: t().rewrite, disabled: props.generating, onClick: () => props.onGenerate("replace") }] : []),
    ];
  };
  // new messages since the text: continuing it is the one thing to do, and the first other deed stays beside it
  const update = (): Deed | undefined =>
    props.state.newMessagesSince > 0 && props.state.canGenerate
      ? { label: t().continue, disabled: props.generating, onClick: () => props.onGenerate("rolling") }
      : undefined;
  // "…" of the text: where it comes from as the heading over its deeds; without a deed the source alone, quiet
  const more = (): MenuEntry[] => {
    const source = mailSummarySource(props.state, t(), clock());
    const items = textActions().map(({ label, onClick, disabled }): MenuItem => ({ label, onClick, ...(disabled ? { disabled } : {}) }));
    if (items.length > 0) return source ? [{ title: source, items }] : items;
    return source ? [{ label: source, disabled: true }] : [];
  };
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
      {props.children}
      <Show when={props.state.nextStep}>
        {(next) => (
          <span class="next">
            <b>{`${t().nextStep}:`}</b> {next().text}
          </span>
        )}
      </Show>
      <Show when={props.state.newMessagesSince > 0}>
        <span class="sub">
          <i class="ti ti-arrow-up" aria-hidden="true" /> {t().newSince({ count: props.state.newMessagesSince })}
        </span>
      </Show>
      <Show when={props.state.status === "failed" || props.state.status === "limited"}>
        <span class={props.state.status === "failed" ? "sub bad" : "sub warn"}>
          {props.state.status === "failed" ? t().updateFailed : mailSummaryLimitText(props.state, t())}
        </span>
      </Show>
    </>
  );
  return (
    <Switch>
      <Match when={view() === "writing"}>
        <Brief title={props.title} tone="ai" deeds={[]}>
          {t().writing}
        </Brief>
      </Match>
      <Match when={view() === "failed"}>
        <Brief
          title={props.title}
          tone="bad"
          meta={mailSummaryFailureMeta(props.state, t(), locale()) || undefined}
          deeds={props.state.canGenerate ? [{ label: t().tryAgain, onClick: () => props.onGenerate("replace") }] : []}
        >
          {mailSummaryFailureText(props.state, t())}
        </Brief>
      </Match>
      <Match when={view() === "limited"}>
        {/* the day's limit is something that waits, no note of a person */}
        <Brief
          title={props.title}
          tone="warn"
          meta={allowanceMeta()}
          deeds={props.state.canGenerate ? [{ label: t().summarizeThisOne, onClick: () => props.onGenerate("replace") }] : []}
        >
          {mailSummaryLimitText(props.state, t())}
        </Brief>
      </Match>
      <Match when={view() === "text"}>
        {/* the name and the text alone (cloud-dev/mail-v3-study v3, V5): where the text comes from and its deeds wait
            behind "…"; new messages since the text keep "Fortschreiben" in sight, the one thing to do then */}
        <Brief
          title={props.title}
          tone={mailSummaryIsAi(props.state) ? "ai" : "person"}
          deeds={[]}
          primary={update()}
          more={more().length > 0 ? props.menu(more()) : undefined}
        >
          {body()}
        </Brief>
      </Match>
    </Switch>
  );
}

/** The mockup's `.brief` (PORT, cloud-dev/m-mail-v2 v2): a sign and the name, where it comes from, its deeds, then its words. */
function Brief(props: {
  title: string;
  tone: "ai" | "person" | "bad" | "warn";
  meta?: string | undefined;
  deeds: Deed[];
  primary?: Deed | undefined;
  /** "…" at the end of the name's line, with the rare things. */
  more?: JSX.Element | undefined;
  children?: JSX.Element;
}) {
  return (
    <div class={`brief ${props.tone}`} role="note" aria-label={props.title}>
      <div class="bh">
        <b>
          <i
            class={`ti ti-${props.tone === "bad" ? "alert-circle" : props.tone === "warn" ? "clock-pause" : "sparkles"}`}
            aria-hidden="true"
          />
          <Show when={props.tone === "bad" || props.tone === "warn"}>{props.title}</Show>
        </b>
        <Show when={props.meta}>
          <span class="bm">{props.meta}</span>
        </Show>
        <Show when={props.deeds.length > 0 || props.primary}>
          <span class="deeds">
            {/* by position: a deed's button keeps its element (and the focus a dialog gives back) when the deeds are
                built anew */}
            <Index each={props.deeds}>
              {(deed) => (
                <button type="button" disabled={deed().disabled} onClick={() => deed().onClick()}>
                  {deed().label}
                </button>
              )}
            </Index>
            <Show when={props.primary}>
              {(primary) => (
                <button type="button" class="primary" disabled={primary().disabled} onClick={() => primary().onClick()}>
                  {primary().label}
                </button>
              )}
            </Show>
          </span>
        </Show>
        <Show when={props.more}>
          <span class="more">{props.more}</span>
        </Show>
      </div>
      <div class="bt">{props.children}</div>
    </div>
  );
}
