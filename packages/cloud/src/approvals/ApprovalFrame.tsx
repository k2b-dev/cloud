import {
  Button,
  ButtonLink,
  type ChatDecisionAnswer,
  type ChatDecisionFact,
  type ChatDecisionReason,
  type ChatOutcomeTone,
  LocaleProvider,
  NoticeRow,
  type NoticeRowProps,
} from "@k2b/ui";
import { createEffect, createMemo, createSignal, type JSX, on, onCleanup, Show, untrack, useContext } from "solid-js";
import { type ActionText, actionPlainText } from "../ai/chat/action-card";
import { actionMessages } from "../ai/chat/action-messages";
import { ChatProposalContext } from "./chat-proposal";

export type ApprovalFrameState = "open" | "sending" | "decided" | "expired" | "loading";
/** State metadata is for accessibility; the visible sentence says the state exactly once. */
export type ApprovalFrameStatus = { tone: ChatOutcomeTone | "expired"; label: string; icon?: string };
export type ApprovalFrameAction = Omit<ChatDecisionAnswer, "onSelect"> & {
  filled?: boolean;
  disabled?: boolean;
} & ({ onSelect: ChatDecisionAnswer["onSelect"]; href?: never } | { href: string; onSelect?: never });

/**
 * The one approval form: an icon, a sentence, one quiet line and at most two controls. Full proposals live behind "See everything"; a direct secondary
 * decision can remain on the card. The frame owns presentation and interaction, never rights or transport.
 */
export type ApprovalFrameProps = {
  locale: string;
  state: ApprovalFrameState;
  mode?: "approve" | "edit";
  source: { name: string; icon: string; accent?: string };
  status?: ApprovalFrameStatus;
  sentence?: ActionText | string;
  reason: ChatDecisionReason;
  quietTitle?: string;
  details?: {
    label: string;
    context?: string;
    reason?: JSX.Element;
    content: JSX.Element | (() => JSX.Element);
    note?: { text: string; icon?: string };
    load?: () => Promise<void>;
  };
  notes?: readonly ChatDecisionReason[];
  meta?: readonly ChatDecisionFact[];
  /**
   * A head line above the sentence that names the kind and the app ("Freigabe · Grids") in every state, and when the
   * open request expires ("Läuft ab in 10 Min.") at its end. Without it the frame keeps the pause row's form.
   */
  head?: { expires?: string };
  confirm?: ApprovalFrameAction;
  decline?: ChatDecisionAnswer;
  /** A direct secondary decision; `shortLabel` is used in narrow containers. It never requires the proposal. */
  secondary?: ChatDecisionAnswer & { shortLabel?: string };
  /** Capability proposals keep their detail link in the quiet line, away from the two decisions. */
  detailsPlacement?: "action" | "quiet";
  back?: ChatDecisionAnswer;
  link?: { label: string; href: string };
  more?: readonly ChatDecisionAnswer[];
  remember?: ChatDecisionAnswer;
  unavailable?: ChatDecisionReason;
  waiting?: ChatDecisionReason;
  onAnswerError?: (error: unknown) => void;
  anchorId?: string | number;
  /**
   * The phone's height: `false` takes the content's, `"lines"` keeps room for two lines of each text, for a card that
   * changes without the person's click. By default the card holds the height it reached until the person's own answer is
   * final; its receipt then takes its content's height at once, as one that is final when it is first drawn. Loading
   * always keeps its room.
   */
  reserve?: NoticeRowProps["reserve"];
  /** The person answered here and the answer was accepted; a decision made elsewhere, a refused answer and an expiry are not theirs. */
  own?: boolean;
  alert?: boolean;
  quietAlert?: boolean;
  /** A domain-specific main control, e.g. a public SplitButton; NoticeRow still owns its placement. */
  actions?: NoticeRowProps["actions"];
  resultAnchor?: boolean;
};

export function ApprovalFrame(props: ApprovalFrameProps): JSX.Element {
  const t = () => actionMessages(props.locale);
  const chat = useContext(ChatProposalContext);
  let root: HTMLElement | undefined;
  let detailsAbort: AbortController | undefined;
  const [pending, setPending] = createSignal<"confirm" | "secondary" | null>(null);
  const [remembered, setRemembered] = createSignal(false);
  const [detailFailure, setDetailFailure] = createSignal(false);
  const [answerFailure, setAnswerFailure] = createSignal(false);
  createEffect(() => {
    if (chat && props.state !== "open") {
      setRemembered(false);
      setAnswerFailure(false);
      setDetailFailure(false);
    }
  });
  let focusOwned = false;
  onCleanup(() => detailsAbort?.abort());
  // A receipt takes its content's height at once after the person's own answer, and when it is first drawn as one. One
  // that becomes final by itself (decided elsewhere, expired) moves nothing below and keeps the height until then.
  const final = createMemo(
    () =>
      props.state === "expired" || (props.state === "decided" && ["done", "off", "error", "expired"].includes(props.status?.tone ?? "")),
  );
  const [drawnFinal, setDrawnFinal] = createSignal(untrack(final));
  // The same frame can ask again, such as for a code run's next website: that question is not the receipt drawn before.
  createEffect(() => {
    if (!final()) setDrawnFinal(false);
  });
  const compact = () => final() && (drawnFinal() || Boolean(props.own));
  const sentence = () =>
    props.state === "loading" && !props.sentence
      ? t().frameLoading
      : typeof props.sentence === "string"
        ? props.sentence
        : actionPlainText(props.sentence ?? []);
  const reason = createMemo(() => props.waiting ?? props.unavailable ?? props.reason);
  const quiet = () => (detailFailure() ? t().fullReviewFailed : answerFailure() ? t().frameAnswerFailed : reason().text);
  const quietTitle = (): string | undefined => {
    const text = quiet();
    return detailFailure() || answerFailure()
      ? typeof text === "string"
        ? text
        : undefined
      : (props.quietTitle ?? (typeof text === "string" ? text : undefined));
  };
  // read by the answer handlers too: as an owner's memos, since a condition the card is given (`confirm`, `waiting`)
  // makes a memo on every read outside an owner
  const waiting = createMemo(() => Boolean(props.waiting));
  const disabled = createMemo(() => Boolean(waiting() || props.unavailable || props.confirm?.disabled || props.confirm?.busy || pending()));
  // `details` and `remember` are read when a press answers or opens the full proposal, outside any owner: once here too
  const details = createMemo(() => props.details);
  const remember = createMemo(() => props.remember);
  // the full proposal reads the card's props after an await: these two through the memos, even when they are undefined
  const detailsProps = new Proxy(props, {
    get: (target, key, receiver) => (key === "details" ? details() : key === "remember" ? remember() : Reflect.get(target, key, receiver)),
  });
  const hasDetails = () =>
    Boolean(
      props.details || props.decline || props.back || props.more?.length || props.remember || props.notes?.length || props.meta?.length,
    );
  const restoreFocus = () => {
    if (!focusOwned || !root) return;
    const active = root.ownerDocument.activeElement;
    // A deliberate move to another control always wins, including one outside this card.
    if (
      active !== root.ownerDocument.body &&
      active !== root &&
      !(active && root.contains(active) && active.matches("[data-approval-primary]"))
    )
      return;
    const next = root.querySelector<HTMLElement>(
      chat && props.mode === "edit" && props.state === "open"
        ? "input:not([readonly]), textarea:not([readonly])"
        : "[data-approval-primary]:not(:disabled)",
    );
    (next ?? root).focus({ preventScroll: true });
  };
  createEffect(
    on(
      () => [props.state, props.mode, props.confirm?.label] as const,
      () => {
        queueMicrotask(restoreFocus);
      },
      { defer: true },
    ),
  );
  const invoke = async (answer: ChatDecisionAnswer, confirming = false) => {
    if (pending() || waiting() || (confirming && disabled())) return;
    focusOwned = Boolean(root?.contains(root.ownerDocument.activeElement)) || Boolean(detailsAbort);
    setPending(confirming ? "confirm" : "secondary");
    setAnswerFailure(false);
    try {
      const remembering = remember();
      const choice = confirming && remembered() && remembering && props.mode !== "edit" ? remembering : answer;
      await choice.onSelect();
    } catch (error) {
      setAnswerFailure(true);
      props.onAnswerError?.(error);
    } finally {
      setPending(null);
      queueMicrotask(restoreFocus);
    }
  };
  const showDetails = async () => {
    if (detailsAbort) return;
    setDetailFailure(false);
    const controller = new AbortController();
    detailsAbort = controller;
    try {
      const [{ openApprovalDetails }] = await Promise.all([import("./approval-details"), details()?.load?.()]);
      if (!controller.signal.aborted)
        await openApprovalDetails({
          props: detailsProps,
          invoke,
          remembered,
          setRemembered,
          pending,
          failed: answerFailure,
          signal: controller.signal,
        });
    } catch (error) {
      setDetailFailure(true);
      props.onAnswerError?.(error);
    } finally {
      if (detailsAbort === controller) detailsAbort = undefined;
      queueMicrotask(restoreFocus);
    }
  };
  const confirm = (): ApprovalFrameAction | undefined =>
    props.confirm ?? (props.state === "open" && props.more?.[0] ? { ...props.more[0], filled: false } : undefined);
  const directLink = () => (props.link && !props.decline && !props.back && !props.remember && !props.more?.length ? props.link : undefined);
  const button = (narrow: boolean) => (
    <Show keyed when={confirm()}>
      {(answer) =>
        answer.href ? (
          <ButtonLink
            data-approval-primary=""
            size={narrow ? "md" : "sm"}
            variant={answer.filled === false ? "secondary" : "ai"}
            wrap
            href={answer.href!}
          >
            {answer.label}
          </ButtonLink>
        ) : (
          <Button
            data-approval-primary=""
            size={narrow ? "md" : "sm"}
            variant={answer.filled === false || (props.state === "open" && props.mode === "edit") ? "secondary" : "ai"}
            wrap
            disabled={disabled()}
            loading={pending() === "confirm" || answer.busy}
            onClick={() => {
              if (props.state === "open" && props.mode === "edit") void showDetails();
              else if (answer.onSelect) void invoke({ ...answer, onSelect: answer.onSelect! }, true);
            }}
          >
            {answer.label}
          </Button>
        )
      }
    </Show>
  );
  const compactRow = () => (
    <LocaleProvider locale={props.locale}>
      <NoticeRow
        ref={(element) => {
          root = element;
        }}
        class="cloud-approval-frame"
        tone="ai"
        icon="ti ti-shield-check"
        data-approval-frame=""
        data-chat-approval={chat ? "" : undefined}
        data-outcome-tone={props.status?.tone}
        data-k2b-primary="ai"
        data-state={props.state}
        data-mode={props.mode ?? "approve"}
        data-chat-anchor={props.anchorId}
        data-review-result={props.resultAnchor ? "" : undefined}
        tabIndex={-1}
        aria-label={`${t().approvalKind} · ${props.source.name}`}
        // the head names the kind and the app in every state, so the row keeps its height when the state changes
        eyebrow={
          props.head
            ? { label: `${t().approvalKind} · ${props.source.name}`, ...(props.head.expires ? { end: props.head.expires } : {}) }
            : undefined
        }
        aria-busy={props.state === "loading" || props.state === "sending" || undefined}
        reserve={
          props.state === "loading" ? props.reserve || true : props.reserve === "lines" ? "lines" : props.reserve !== false && !compact()
        }
        children={
          <>
            <span role="status" aria-atomic="true">
              {props.alert ? "" : sentence()}
            </span>
            <span role="alert" aria-atomic="true">
              {props.alert ? sentence() : ""}
            </span>
          </>
        }
        detail={
          <>
            <span>{props.quietAlert || detailFailure() || answerFailure() ? "" : quiet()}</span>
            <span role="alert" aria-atomic="true">
              {props.quietAlert || detailFailure() || answerFailure() ? quiet() : ""}
            </span>
          </>
        }
        detailAction={
          props.detailsPlacement === "quiet" && hasDetails() ? (
            <button type="button" class="k2b-text-link" onClick={() => void showDetails()}>
              {t().seeEverything}
            </button>
          ) : undefined
        }
        detailTitle={quietTitle()}
        actions={
          props.actions ??
          (({ narrow }) => (
            <>
              <Show when={props.secondary}>
                {(answer) => (
                  <Button
                    size={narrow ? "md" : "sm"}
                    variant={narrow ? "secondary" : "link"}
                    wrap
                    disabled={Boolean(props.waiting || pending())}
                    loading={pending() === "secondary"}
                    onClick={() => void invoke(answer())}
                  >
                    {narrow && answer().shortLabel ? answer().shortLabel : answer().label}
                  </Button>
                )}
              </Show>
              <Show when={!props.secondary && props.detailsPlacement !== "quiet" && (props.link || hasDetails())}>
                <Show
                  when={directLink()}
                  fallback={
                    <Button size={narrow ? "md" : "sm"} variant={narrow ? "secondary" : "link"} wrap onClick={() => void showDetails()}>
                      {t().seeEverything}
                    </Button>
                  }
                >
                  {(link) => (
                    <ButtonLink size={narrow ? "md" : "sm"} variant={narrow ? "secondary" : "link"} wrap href={link().href}>
                      {link().label}
                    </ButtonLink>
                  )}
                </Show>
              </Show>
              {button(narrow)}
            </>
          ))
        }
      />
    </LocaleProvider>
  );
  if (!chat) return compactRow();
  const edit = createMemo(() => props.back);
  const primary = createMemo(() => props.confirm);
  const decline = createMemo(() => props.decline);
  // Keep the same fallback key for a compact request and its receipt so NoticeRow retains its measured height.
  return (
    <Show keyed when={props.state === "open" ? chat() : undefined} fallback={compactRow()}>
      {(Proposal) => (
        <LocaleProvider locale={props.locale}>
          <Proposal
            ref={(element) => {
              root = element;
            }}
            anchorId={props.anchorId}
            reason={quiet()}
            error={answerFailure() || detailFailure()}
            disabled={disabled()}
            waiting={waiting()}
            pending={pending()}
            remembered={remembered()}
            setRemembered={setRemembered}
            remember={remember()}
            edit={
              edit()
                ? () => {
                    const answer = edit();
                    if (answer) void invoke(answer);
                  }
                : undefined
            }
            cancel={(reset) => {
              setAnswerFailure(false);
              reset();
              root?.querySelector<HTMLElement>("[data-approval-edit]")?.focus({ preventScroll: true });
            }}
            confirm={() => {
              const answer = primary();
              if (answer?.onSelect) void invoke({ label: answer.label, onSelect: answer.onSelect }, true);
            }}
            decline={() => {
              const answer = decline();
              if (answer) void invoke(answer);
            }}
            details={() => void showDetails()}
          />
        </LocaleProvider>
      )}
    </Show>
  );
}
